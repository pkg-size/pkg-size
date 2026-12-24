import type { InstallSizeOptions } from '../install/types.js';
import { summarizeModules } from './modules.js';
import { moduleInstallSpec, parseBundleSelectors } from './selector.js';
import {
	bundleWarnings, withBundle, type BundleOptions, type BundleSession, type BundleSizes,
} from './index.js';

const scenario = (selector: string) => {
	const [source] = parseBundleSelectors([selector]);
	const [[subpath, names]] = source.entries;
	return {
		spec: moduleInstallSpec(source),
		subpath,
		exports: names && [...names],
	};
};

type CompareOptions = InstallSizeOptions & Pick<BundleOptions, 'sizes'>;

const summarize = async (
	session: BundleSession,
	version: string | null,
	{ subpath, exports: selection }: ReturnType<typeof scenario>,
	sizes: BundleOptions['sizes'],
) => {
	const { outputFiles, ...result } = await session.measure({
		subpath,
		exports: selection,
		sizes,
	});
	return {
		...result,
		version,
		exports: selection ?? '*' as const,
		warnings: bundleWarnings([result], result.externalImports),
		...summarizeModules(outputFiles),
	};
};

const difference = (baseline: BundleSizes, candidate: BundleSizes) => {
	const delta: BundleSizes = { size: candidate.size - baseline.size };
	for (const key of ['sizeGzip', 'sizeBrotli'] as const) {
		if (candidate[key] !== undefined && baseline[key] !== undefined) {
			delta[key] = candidate[key] - baseline[key];
		}
	}
	return delta;
};

export const compareBundles = async (
	baselineSelector: string,
	candidateSelector: string,
	options: CompareOptions = {},
) => {
	const before = scenario(baselineSelector);
	const after = scenario(candidateSelector);
	const measure = (input: ReturnType<typeof scenario>) => withBundle(
		input.spec,
		options,
		async session => summarize(session, await session.getVersion(), input, options.sizes),
	);
	// Different versions of the same package cannot share one consumer's dependency slot.
	const [baseline, candidate] = before.spec === after.spec
		? await withBundle(before.spec, options, async (session) => {
			const version = await session.getVersion();
			return [
				await summarize(session, version, before, options.sizes),
				await summarize(session, version, after, options.sizes),
			];
		})
		: [await measure(before), await measure(after)];
	return {
		unit: 'bytes' as const,
		delta: difference(baseline, candidate),
		baseline,
		candidate,
	};
};
