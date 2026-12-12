import path from 'node:path';
import zlib from 'node:zlib';
import { build } from 'esbuild';
import { getPackageEntryPoints } from 'pkg-entry-points';
import { withConsumer } from '../install/consumer.js';
import { readManifest } from '../install/utils/metadata.js';
import type { InstallSizeOptions } from '../install/types.js';

export type BundleOptions = InstallSizeOptions & {
	subpath?: string;
	exports?: string[];
};

const importPath = (name: string, subpath = '.') => {
	if (subpath === '.') {
		return name;
	}
	const parts = subpath.replace(/^\.\//, '').split('/');
	if (parts.some(part => !part || part === '.' || part === '..' || part.includes('\\'))) {
		throw new Error(`Invalid subpath: ${subpath}`);
	}
	return `${name}/${parts.join('/')}`;
};

const createSession = (directory: string, name: string) => {
	const options = {
		absWorkingDir: directory,
		bundle: true,
		format: 'esm',
		minify: true,
		metafile: true,
		write: false,
		outfile: 'bundle.js',
		logLevel: 'silent',
	} as const;

	// Resolve through the consumer's import conditions, including the default export.
	const whole = (entry: string) => build({
		...options,
		entryPoints: ['pkg-size:entry'],
		plugins: [{
			name: 'consumer',
			setup: (builder) => {
				builder.onResolve({ filter: /^pkg-size:entry$/ }, () => builder.resolve(entry, {
					resolveDir: directory,
					kind: 'import-statement',
				}));
			},
		}],
	});

	let subpaths: string[] | undefined;
	const discover = async (subpath?: string) => {
		const entry = importPath(name, subpath);
		const { metafile } = await whole(entry);
		if (!subpaths) {
			const entries = await getPackageEntryPoints(path.join(directory, 'node_modules', name));
			subpaths = Object.keys(entries).filter(key => key.startsWith('./'));
		}
		return {
			entry,
			exports: metafile.outputs['bundle.js'].exports,
			subpaths,
		};
	};

	const measure = async ({ subpath, exports: selection }: BundleOptions = {}) => {
		const entry = importPath(name, subpath);
		const names = [...new Set(selection)];
		if (selection && (names.length === 0 || names.includes(''))) {
			throw new Error('Select at least one export');
		}
		const aliases = new Set<string>();
		const statements = names.map((item, index) => {
			const separator = item.indexOf(':');
			const source = separator === -1 ? entry : importPath(name, item.slice(0, separator));
			const symbol = item.slice(separator + 1);
			let alias = symbol;
			while (aliases.has(alias)) {
				alias += `_${index}`;
			}
			aliases.add(alias);
			return `export {${JSON.stringify(symbol)} as ${JSON.stringify(alias)}} from ${JSON.stringify(source)};`;
		});
		const result = selection
			? await build({
				...options,
				stdin: {
					contents: statements.join('\n'),
					resolveDir: directory,
				},
			})
			: await whole(entry);
		let size = 0;
		let sizeGzip = 0;
		let sizeBrotli = 0;
		for (const { contents } of result.outputFiles) {
			size += contents.length;
			sizeGzip += zlib.gzipSync(contents).length;
			sizeBrotli += zlib.brotliCompressSync(contents).length;
		}
		return {
			entry,
			exports: selection ? names : result.metafile.outputs['bundle.js'].exports,
			size,
			sizeGzip,
			sizeBrotli,
		};
	};
	return {
		discover,
		measure,
	};
};

export type BundleSession = ReturnType<typeof createSession>;

export const withBundle = <T>(
	spec: string,
	options: InstallSizeOptions,
	run: (session: BundleSession) => Promise<T>,
) => withConsumer([spec], options, async ({ directory }) => {
	const consumer = await readManifest(directory);
	const [name] = Object.keys(consumer.dependencies ?? {});
	if (!name) {
		throw new Error(`Could not identify installed package: ${spec}`);
	}
	return run(createSession(directory, name));
});

export const getBundleSize = (spec: string, options: BundleOptions = {}) => (
	withBundle(spec, options, session => session.measure(options))
);

export const getExports = (spec: string, options: BundleOptions = {}) => (
	withBundle(spec, options, session => session.discover(options.subpath))
);
