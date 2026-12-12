import path from 'node:path';
import zlib from 'node:zlib';
import { build, type OutputFile } from 'esbuild';
import { getPackageEntryPoints } from 'pkg-entry-points';
import { withConsumer } from '../install/consumer.js';
import { readManifest } from '../install/utils/metadata.js';
import type { InstallSizeOptions } from '../install/types.js';
import { parseBundleSelectors, moduleInstallSpec, type BundleModule } from './selector.js';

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

const buildOptions = (directory: string) => ({
	absWorkingDir: directory,
	bundle: true,
	format: 'esm',
	minify: true,
	metafile: true,
	write: false,
	logLevel: 'silent',
	outfile: 'bundle.js',
}) as const;

// Resolve through the consumer's import conditions, including the default export.
const whole = async (directory: string, entry: string) => {
	const result = await build({
		...buildOptions(directory),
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
	return {
		exports: result.metafile.outputs['bundle.js'].exports,
		outputFiles: result.outputFiles,
	};
};

const sizes = (files: OutputFile[]) => {
	let size = 0;
	let sizeGzip = 0;
	let sizeBrotli = 0;
	for (const { contents } of files) {
		size += contents.length;
		sizeGzip += zlib.gzipSync(contents).length;
		sizeBrotli += zlib.brotliCompressSync(contents).length;
	}
	return {
		size,
		sizeGzip,
		sizeBrotli,
	};
};

type Entry = {
	entry: string;
	exports: string[];
};

const measureImports = async (directory: string, entries: Entry[]) => {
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
	const result = await build({
		...buildOptions(directory),
		stdin: {
			contents: statements.join('\n'),
			resolveDir: directory,
		},
	});
	return sizes(result.outputFiles);
};

const createSession = (directory: string, name: string) => {
	let subpaths: string[] | undefined;
	const discover = async (subpath?: string) => {
		const entry = importPath(name, subpath);
		const result = await whole(directory, entry);
		if (!subpaths) {
			const entries = await getPackageEntryPoints(path.join(directory, 'node_modules', name));
			subpaths = Object.keys(entries).filter(key => key.startsWith('./'));
		}
		return {
			entry,
			exports: result.exports,
			subpaths,
		};
	};

	const measure = async ({ subpath, exports: selection }: BundleOptions = {}) => {
		const entry = importPath(name, subpath);
		if (!selection) {
			const result = await whole(directory, entry);
			return {
				entry,
				exports: result.exports,
				...sizes(result.outputFiles),
			};
		}
		const names = [...new Set(selection)];
		if (!names.length || names.includes('')) {
			throw new Error('Select at least one export');
		}
		const entries = [{
			entry,
			exports: names,
		}];
		return {
			entry,
			exports: names,
			...await measureImports(directory, entries),
		};
	};
	return {
		discover,
		measure,
		measureImports: (entries: Entry[]) => measureImports(directory, entries),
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

export const measureBundleQuery = async (selectors: string[], options: InstallSizeOptions) => {
	const modules = parseBundleSelectors(selectors);
	const [first] = modules;
	if (modules.length === 1 && first.entries.size === 1) {
		const [[subpath, names]] = first.entries;
		return getBundleSize(moduleInstallSpec(first), {
			...options,
			subpath,
			exports: names && [...names],
		});
	}
	const names = await Promise.all(modules.map(moduleName));
	if (new Set(names).size !== names.length) {
		throw new Error('Cannot combine different sources for the same package name');
	}
	return withConsumer(modules.map(moduleInstallSpec), options, async ({ directory }) => {
		const entries: Entry[] = [];
		for (const [index, group] of modules.entries()) {
			for (const [subpath, selection] of group.entries) {
				const entry = importPath(names[index], subpath);
				// `export *` would omit defaults and drop conflicting names.
				const { exports } = selection ? { exports: [...selection] } : await whole(directory, entry);
				entries.push({
					entry,
					exports,
				});
			}
		}
		return {
			entries,
			...await measureImports(directory, entries),
		};
	});
};

export type BundleQueryResult = Awaited<ReturnType<typeof measureBundleQuery>>;
