import fsp from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { cli } from 'cleye';
import { findComments } from 'gfm-comments';
import { measureBundleQuery } from '../../bundle/index.js';
import { getInstallSize } from '../../install/index.js';
import { analyzeNodeModules } from '../../install/analyze-node-modules.js';
import { getPackageSize } from '../../local/index.js';
import { formatSize } from '../ui/format.js';
import { PackageManagerType } from '../flags.js';
import { measurePublish, SizeTypeValidator } from '../measure-publish.js';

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
			size: { type: 'string' },
		},
	});
	const allowedOptions: Partial<Record<string, string[]>> = {
		install: ['package-manager'],
		bundle: ['package-manager', 'size'],
		publish: ['size'],
		analyze: [],
	};
	for (const key of Object.keys(values)) {
		if (!allowedOptions[operation]?.includes(key)) {
			throw new Error(`Unexpected option for ${operation}: --${key}`);
		}
	}
	const manager = values['package-manager'];
	const packageManager = manager === undefined ? undefined : PackageManagerType(manager);
	const [spec = '.'] = positionals;
	if ((operation === 'publish' || operation === 'analyze') && positionals.length > 1) {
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
			const result = await measureBundleQuery(positionals.length > 0 ? positionals : ['.'], {
				packageManager,
			});
			return size === 'gzip' ? result.sizeGzip : (size === 'brotli' ? result.sizeBrotli : result.size);
		}
		case 'publish': {
			if (values.size !== undefined) {
				const result = await measurePublish(spec, SizeTypeValidator(values.size));
				return result.totalSize;
			}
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

const interpolate = async (source: string, sizes: Map<string, string>) => {
	let output = '';
	let offset = 0;
	let query: string | undefined;
	for (const {
		start, end, contentStart, contentEnd,
	} of findComments(source)) {
		const marker = /^(\/?)pkg-size(?:\s+(\S.*))?$/s.exec(source.slice(contentStart, contentEnd).trim());
		if (!marker) {
			continue;
		}
		const [, closing, contents] = marker;
		if (!closing && !query && contents) {
			query = contents;
			output += source.slice(offset, end);
			continue;
		}
		if (!closing || !query || contents) {
			throw new Error(`Invalid measurement marker: ${source.slice(start, end)}`);
		}
		if (!sizes.has(query)) {
			sizes.set(query, formatSize(await measure(query)));
		}
		output += sizes.get(query);
		offset = start;
		query = undefined;
	}
	if (query) {
		throw new Error(`Missing closing marker for ${query}`);
	}
	return output + source.slice(offset);
};

const markdown = () => cli({
	parameters: ['<files...>'],
	flags: {
		check: {
			type: Boolean,
			description: 'Fail if measurements are stale without writing',
		},
	},
	help: { description: 'Update or check size measurements in Markdown files' },
}, async (argv) => {
	const sizes = new Map<string, string>();
	const changes = [];
	for (const file of new Set(argv._.files)) {
		const source = await fsp.readFile(file, 'utf8');
		const updated = await interpolate(source, sizes);
		if (source !== updated) {
			changes.push({
				file,
				source,
				updated,
			});
		}
	}
	if (argv.flags.check && changes.length > 0) {
		throw new Error(`Stale measurements in ${changes.map(change => change.file).join(', ')}`);
	}
	for (const { file, source, updated } of changes) {
		if (await fsp.readFile(file, 'utf8') !== source) {
			throw new Error(`${file} changed during measurement`);
		}
		await fsp.writeFile(file, updated);
	}
});

export default markdown;
