import { isBuiltin } from 'node:module';
import path from 'node:path';
import zlib from 'node:zlib';
import { build, type RolldownOutput } from 'rolldown';
import {
	id as moduleId, importerId, include, or,
} from 'rolldown/filter';
import { getPackageEntryPoints } from 'pkg-entry-points';
import { withConsumer } from '../install/consumer.js';
import { readManifest } from '../install/utils/metadata.js';
import type { InstallSizeOptions } from '../install/types.js';
import { getModules } from './modules.js';
import { parseBundleSelectors, moduleInstallSpec, type BundleModule } from './selector.js';

export type BundleOptions = InstallSizeOptions & {
	subpath?: string;
	exports?: string[];

	/** Minified bytes are always included. Defaults to gzip. */
	sizes?: readonly ('size' | 'gzip' | 'brotli')[];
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

const bundle = async (directory: string, input: string, source?: string, minify = true) => {
	let unresolved: string | undefined;
	const resolved = new Map<string, string>();
	const commonJs = new Set<string>();
	const result = await build({
		cwd: directory,
		input,
		platform: 'browser',
		external: isBuiltin,
		write: false,
		output: {
			format: 'esm',
			minify,
			codeSplitting: false,
		},
		onLog: (_level, log) => {
			// Rolldown otherwise leaves missing dependencies outside the measured bundle.
			if (log.code === 'UNRESOLVED_IMPORT') {
				const importer = log.id?.split('node_modules/').at(-1);
				unresolved ??= `"${log.exporter ?? log.message}"${importer ? ` from ${importer}` : ''}`;
			}
		},
		plugins: [{
			name: 'consumer',
			resolveId: {
				filter: [include(or(moduleId(/consumer\.mjs$/), importerId(/consumer\.mjs$/)))],
				async handler(id, importer, options) {
					if (source !== undefined && id === input) {
						return input;
					}
					if (source === undefined || importer !== input) {
						return null;
					}
					// eslint-disable-next-line unicorn/no-this-outside-of-class -- Rolldown plugin context
					const target = await this.resolve(id, importer, {
						...options,
						skipSelf: true,
					});
					if (target) {
						resolved.set(id, target.id);
					}
					return target;
				},
			},
			buildEnd() {
				for (const [entry, id] of resolved) {
					// eslint-disable-next-line unicorn/no-this-outside-of-class -- Rolldown plugin context
					if (this.getModuleInfo(id)?.inputFormat === 'cjs') {
						commonJs.add(entry);
					}
				}
			},
			load: {
				filter: { id: /(?:consumer\.mjs|\.node)$/ },
				handler: (id) => {
					if (id.endsWith('.node')) {
						throw new Error(`Cannot bundle native Node.js addon "${path.basename(id)}" for the browser.`);
					}
					return id === input ? source : null;
				},
			},
		}],
	});
	if (unresolved) {
		throw new Error(`Cannot bundle for the browser: could not resolve ${unresolved}. Check missing dependencies and optional peers.`);
	}
	return {
		outputFiles: result.output,
		commonJs,
	};
};

const discoverExports = async (directory: string, entry: string) => {
	const { outputFiles } = await bundle(directory, entry);
	const chunk = outputFiles.find(file => file.type === 'chunk' && file.isEntry);
	if (chunk?.type !== 'chunk') {
		throw new Error(`No JavaScript entry for ${entry}`);
	}
	return chunk.exports;
};

export type BundleSizes = {
	size: number;
	sizeGzip?: number;
	sizeBrotli?: number;
};

const sizes = (files: RolldownOutput['output'], requested: BundleOptions['sizes'] = ['gzip']) => {
	const result: BundleSizes = { size: 0 };
	if (requested.includes('gzip')) {
		result.sizeGzip = 0;
	}
	if (requested.includes('brotli')) {
		result.sizeBrotli = 0;
	}
	for (const file of files) {
		const contents = file.type === 'chunk' ? file.code : file.source;
		result.size += Buffer.byteLength(contents);
		if (result.sizeGzip !== undefined) {
			result.sizeGzip += zlib.gzipSync(contents).length;
		}
		if (result.sizeBrotli !== undefined) {
			result.sizeBrotli += zlib.brotliCompressSync(contents).length;
		}
	}
	return result;
};

const measureOutput = (outputFiles: RolldownOutput['output'], requested: BundleOptions['sizes']) => {
	const fileNames = new Set(outputFiles.map(file => file.fileName));
	const externalImports = new Set<string>();
	for (const file of outputFiles) {
		if (file.type === 'chunk') {
			for (const specifier of [...file.imports, ...file.dynamicImports]) {
				if (!fileNames.has(specifier)) {
					externalImports.add(specifier);
				}
			}
		}
	}
	return {
		outputFiles,
		externalImports: [...externalImports].sort(),
		...sizes(outputFiles, requested),
	};
};

type Entry = {
	entry: string;
	exports: string[];
	unverifiedExports?: string[];
};

export const bundleWarnings = (entries: Entry[], externalImports: string[]) => {
	const warnings = entries.flatMap(entry => (entry.unverifiedExports
		? [`Unverified CommonJS exports from ${entry.entry}: ${entry.unverifiedExports.join(', ')}`]
		: []));
	if (externalImports.length) {
		warnings.push(`External imports not bundled: ${externalImports.join(', ')}`);
	}
	return warnings;
};

const bundleImports = (directory: string, entries: Entry[], minify = true) => {
	const aliases = new Set<string>();
	const statements: string[] = [];
	for (const { entry, exports: names } of entries) {
		const source = JSON.stringify(entry);
		if (!names.length) {
			statements.push(`import ${source};`);
		}
		for (const symbol of names) {
			let alias = symbol;
			while (aliases.has(alias)) {
				alias += `_${aliases.size}`;
			}
			aliases.add(alias);
			statements.push(`export {${JSON.stringify(symbol)} as ${JSON.stringify(alias)}} from ${source};`);
		}
	}
	return bundle(directory, path.join(directory, 'consumer.mjs'), statements.join('\n'), minify);
};

const measureEntries = async (directory: string, inputs: Entry[], requested: BundleOptions['sizes']) => {
	const { outputFiles, commonJs } = await bundleImports(directory, inputs);
	const entries = inputs.map((item) => {
		const unverifiedExports = commonJs.has(item.entry) ? item.exports.filter(name => name !== 'default') : [];
		return unverifiedExports.length
			? {
				...item,
				unverifiedExports,
			}
			: item;
	});
	return {
		entries,
		...measureOutput(outputFiles, requested),
	};
};

const createSession = (directory: string, name: string) => {
	let subpaths: string[] | undefined;
	const discover = async (subpath?: string) => {
		const entry = importPath(name, subpath);
		const names = await discoverExports(directory, entry);
		if (!subpaths) {
			const entries = await getPackageEntryPoints(path.join(directory, 'node_modules', name));
			subpaths = Object.keys(entries).filter(key => key.startsWith('./'));
		}
		return {
			entry,
			exports: names,
			subpaths,
		};
	};

	const measure = async ({ subpath, exports: selection, sizes: requested }: BundleOptions = {}) => {
		const entry = importPath(name, subpath);
		const names = selection ? [...new Set(selection)] : await discoverExports(directory, entry);
		if (selection && (!names.length || names.includes(''))) {
			throw new Error('Select at least one export');
		}
		const { entries, ...result } = await measureEntries(directory, [{
			entry,
			exports: names,
		}], requested);
		return {
			...entries[0],
			...result,
		};
	};
	return {
		name,
		getVersion: async () => {
			const manifest = await readManifest(path.join(directory, 'node_modules', name));
			return manifest.version ?? null;
		},
		discover,
		measure,
		measureImports: async (entries: Entry[], requested: BundleOptions['sizes'], minify?: boolean) => {
			const { outputFiles } = await bundleImports(directory, entries, minify);
			return sizes(outputFiles, requested);
		},
	};
};

export type BundleSession = ReturnType<typeof createSession>;

const installedSession = async (directory: string, spec: string) => {
	const consumer = await readManifest(directory);
	const [name] = Object.keys(consumer.dependencies ?? {});
	if (!name) {
		throw new Error(`Could not identify installed package: ${spec}`);
	}
	return createSession(directory, name);
};

export const withBundle = <T>(
	spec: string,
	options: InstallSizeOptions,
	run: (session: BundleSession) => Promise<T>,
) => withConsumer([spec], options, 'bundle', async ({ directory }) => (
	run(await installedSession(directory, spec))
));

export const getBundleSize = (spec: string, options: BundleOptions = {}) => (
	withBundle(spec, options, async (session) => {
		const { outputFiles, ...result } = await session.measure(options);
		return {
			...result,
			modules: await getModules(outputFiles),
		};
	})
);

export const getExports = (spec: string, options: BundleOptions = {}) => (
	withBundle(spec, options, session => session.discover(options.subpath))
);

const moduleName = async ({ kind, key }: BundleModule) => {
	if (kind === 'registry') {
		return key;
	}
	if (kind === 'opaque') {
		throw new Error('Measure tarballs and URLs separately');
	}
	const { name } = await readManifest(key);
	if (!name) {
		throw new Error(`Could not identify package name for local path: ${key}`);
	}
	return name;
};

export const prepareBundleQuery = async (selectors: string[]) => {
	const modules = parseBundleSelectors(selectors);
	const specs = modules.map(moduleInstallSpec);
	const [first] = modules;
	if (modules.length === 1 && first.entries.size === 1) {
		const [[subpath, names]] = first.entries;
		return {
			specs,
			measure: async (directory: string, requested: BundleOptions['sizes']) => {
				const session = await installedSession(directory, specs[0]);
				return session.measure({
					sizes: requested,
					subpath,
					exports: names && [...names],
				});
			},
		};
	}
	const names = await Promise.all(modules.map(moduleName));
	if (new Set(names).size !== names.length) {
		throw new Error('Cannot combine different sources for the same package name');
	}
	return {
		specs,
		measure: (directory: string, requested: BundleOptions['sizes']) => measureCombined(directory, modules, names, requested),
	};
};

const measureCombined = async (directory: string, modules: BundleModule[], names: string[], requested: BundleOptions['sizes']) => {
	const entries: Entry[] = [];
	for (const [index, group] of modules.entries()) {
		for (const [subpath, selection] of group.entries) {
			const entry = importPath(names[index], subpath);
			// `export *` would omit defaults and drop conflicting names.
			entries.push({
				entry,
				exports: selection ? [...selection] : await discoverExports(directory, entry),
			});
		}
	}
	return measureEntries(directory, entries, requested);
};
