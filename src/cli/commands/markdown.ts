import fsp from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { cli } from 'cleye';
import { findComments } from 'gfm-comments';
import { prepareBundleQuery } from '../../bundle/index.js';
import { resolveSpec, withConsumer } from '../../install/consumer.js';
import { detectPackageManager } from '../../utils/package-manager.js';
import { getInstalledBytes } from '../../install/utils/scanner.js';
import { measurePackage } from '../../local/index.js';
import { formatSize } from '../ui/format.js';
import { PackageManagerType, SizeTypeValidator, sizeProperties } from '../flags.js';

const prepare = async (query: string) => {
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
	const packageManager = manager === undefined
		? detectPackageManager()
		: PackageManagerType(manager);
	const specs = positionals.length > 0 ? positionals : ['.'];
	const [spec] = specs;
	if ((operation === 'publish' || operation === 'analyze') && positionals.length > 1) {
		throw new Error(`Expected one package: ${query}`);
	}
	switch (operation) {
		case 'install': {
			return {
				query,
				packageManager,
				specs: specs.map(resolveSpec),
				size: 'raw' as const,
			};
		}
		case 'bundle': {
			const size = SizeTypeValidator(values.size === 'size' ? 'raw' : values.size ?? 'raw');
			const bundle = await prepareBundleQuery(specs);
			return {
				query,
				packageManager,
				specs: bundle.specs,
				size,
				bundle: {
					selectors: JSON.stringify(specs),
					measure: bundle.measure,
				},
			};
		}
		case 'publish': {
			return {
				query,
				packagePath: path.resolve(spec),
				size: values.size === undefined ? undefined : SizeTypeValidator(values.size),
			};
		}
		case 'analyze': {
			return getInstalledBytes(spec);
		}
		default: {
			throw new Error(`Unknown measurement: ${query}`);
		}
	}
};

const measure = async (queries: Set<string>) => {
	const sizes = new Map<string, string>();
	const pending = [];
	const publications = [];
	for (const query of queries) {
		const result = await prepare(query);
		if (typeof result === 'number') {
			sizes.set(query, formatSize(result));
		} else if (result.packagePath === undefined) {
			pending.push(result);
		} else {
			publications.push(result);
		}
	}
	for (const [packagePath, items] of Map.groupBy(publications, item => item.packagePath)) {
		const requested = items.flatMap(({ size }) => (size ? [size === 'raw' ? 'size' : size] : []));
		const { files, tarballSize } = await measurePackage(
			packagePath,
			{ sizes: requested },
			items.some(item => !item.size),
		);
		for (const { query, size } of items) {
			const total = size
				? files.reduce((sum, file) => sum + file[sizeProperties[size]], 0)
				: tarballSize!;
			sizes.set(query, formatSize(total));
		}
	}
	// Keep install order and versions intact. Dispose each project before starting the next.
	const projects = Map.groupBy(pending, item => JSON.stringify([item.packageManager, item.specs]));
	for (const items of projects.values()) {
		const [{ specs, packageManager }] = items;
		const purpose = items.every(item => item.bundle) ? 'bundle' : 'install';
		await withConsumer(specs, { packageManager }, purpose, async ({ directory }) => {
			for (const group of Map.groupBy(items, item => item.bundle?.selectors).values()) {
				const { bundle } = group[0];
				if (!bundle) {
					const totalSize = await getInstalledBytes(directory);
					for (const { query } of group) {
						sizes.set(query, formatSize(totalSize));
					}
					continue;
				}
				const requested = group.map(item => item.size).filter(size => size !== 'raw');
				const result = await bundle.measure(directory, requested);
				for (const { query, size } of group) {
					sizes.set(query, formatSize(result[sizeProperties[size]]!));
				}
			}
		});
	}
	return sizes;
};

const markers = (source: string) => {
	const matches = [];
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
			offset = end;
			continue;
		}
		if (!closing || !query || contents) {
			throw new Error(`Invalid measurement marker: ${source.slice(start, end)}`);
		}
		matches.push({
			query,
			start: offset,
			end: start,
		});
		query = undefined;
	}
	if (query) {
		throw new Error(`Missing closing marker for ${query}`);
	}
	return matches;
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
	const files = [];
	const queries = new Set<string>();
	for (const file of new Set(argv._.files)) {
		const source = await fsp.readFile(file, 'utf8');
		const matches = markers(source);
		files.push({
			file,
			source,
			matches,
		});
		for (const { query } of matches) {
			queries.add(query);
		}
	}
	const sizes = await measure(queries);
	const changes = [];
	for (const { file, source, matches } of files) {
		let updated = '';
		let offset = 0;
		for (const { query, start, end } of matches) {
			updated += source.slice(offset, start) + sizes.get(query);
			offset = end;
		}
		updated += source.slice(offset);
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
