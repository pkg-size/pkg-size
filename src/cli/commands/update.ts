import fsp from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { command } from 'cleye';
import { getBundleSize } from '../../bundle/index.js';
import { getInstallSize } from '../../install/index.js';
import { analyzeNodeModules } from '../../install/analyze-node-modules.js';
import { getPackageSize } from '../../local/index.js';
import { formatSize } from '../ui/format.js';
import { PackageManagerType } from './install.js';

const measure = async (query: string) => {
	const [operation, ...args] = query.trim().split(/\s+/);
	const { positionals, values } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			'package-manager': {
				type: 'string',
				short: 'p',
			},
			exports: { type: 'string' },
			subpath: { type: 'string' },
			size: { type: 'string' },
		},
	});
	for (const key of Object.keys(values)) {
		if (operation !== 'bundle' && !(operation === 'install' && key === 'package-manager')) {
			throw new Error(`Unexpected option for ${operation}: --${key}`);
		}
	}
	const manager = values['package-manager'];
	const packageManager = manager === undefined ? undefined : PackageManagerType(manager);
	const [spec = '.'] = positionals;
	if (operation !== 'install' && positionals.length > 1) {
		throw new Error(`Expected one package: ${query}`);
	}
	switch (operation) {
		case 'install': {
			const result = await getInstallSize(positionals.length > 0 ? positionals : ['.'], {
				packageManager,
			});
			return result.totalSize;
		}
		case 'bundle': {
			const size = values.size ?? 'size';
			if (!['size', 'gzip', 'brotli'].includes(size)) {
				throw new Error(`Unknown bundle size: ${size}`);
			}
			const result = await getBundleSize(spec, {
				packageManager,
				subpath: values.subpath,
				exports: values.exports?.split(','),
			});
			return size === 'gzip' ? result.sizeGzip : (size === 'brotli' ? result.sizeBrotli : result.size);
		}
		case 'publish': {
			const result = await getPackageSize(spec, { sizes: [] });
			return result.tarballSize;
		}
		case 'analyze': {
			const result = await analyzeNodeModules(spec);
			return result.totalSize;
		}
		default: {
			throw new Error(`Unknown measurement: ${query}`);
		}
	}
};

const interpolate = async (source: string) => {
	const markers = /^ {0,3}(`{3,}|~{3,})(.*)|<!--\s*(\/?)pkg-size(?=\s|-->)(.*?)-->/gm;
	let fence = '';
	const sizes = new Map<string, string>();
	let output = '';
	let offset = 0;
	let query: string | undefined;
	for (const match of source.matchAll(markers)) {
		const [, delimiter, info, closing, contents] = match;
		if (delimiter) {
			if (!fence) {
				fence = delimiter;
			} else if (delimiter.startsWith(fence) && !info.trim()) {
				fence = '';
			}
			continue;
		}
		if (fence) {
			continue;
		}
		if (!closing && !query && contents.trim()) {
			query = contents.trim();
			output += source.slice(offset, match.index + match[0].length);
			continue;
		}
		if (!closing || !query || contents.trim()) {
			throw new Error(`Invalid measurement marker: ${match[0]}`);
		}
		if (!sizes.has(query)) {
			sizes.set(query, formatSize(await measure(query)));
		}
		output += sizes.get(query);
		offset = match.index;
		query = undefined;
	}
	if (query) {
		throw new Error(`Missing closing marker for ${query}`);
	}
	return output + source.slice(offset);
};

export const updateCommand = command({
	name: 'update',
	parameters: ['[file]'],
	flags: {
		check: {
			type: Boolean,
			description: 'Fail if measurements are stale without writing',
		},
	},
	help: { description: 'Update size measurements in a Markdown file' },
}, async (argv) => {
	const file = argv._.file ?? 'README.md';
	const source = await fsp.readFile(file, 'utf8');
	const updated = await interpolate(source);
	if (source !== updated) {
		if (argv.flags.check) {
			throw new Error(`Stale measurements in ${file}`);
		}
		if (await fsp.readFile(file, 'utf8') !== source) {
			throw new Error(`${file} changed during measurement`);
		}
		await fsp.writeFile(file, updated);
	}
});
