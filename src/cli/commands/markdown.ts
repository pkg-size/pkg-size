import fsp from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { cli } from 'cleye';
import { findComments } from 'gfm-comments';
import { bundleWarnings, prepareBundleQuery } from '../../bundle/index.js';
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
				packagePath: await fsp.realpath(spec),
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

type Measurement = {
	bytes: number;
	packed?: Set<string>;
	warnings?: string[];
};

const measure = async (queries: Set<string>) => {
	const sizes = new Map<string, Measurement>();
	const pending = [];
	const publications = [];
	for (const query of queries) {
		const result = await prepare(query);
		if (typeof result === 'number') {
			sizes.set(query, { bytes: result });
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
		const packed = new Set(files.map(file => path.resolve(packagePath, file.path)));
		for (const { query, size } of items) {
			const total = size
				? files.reduce((sum, file) => sum + file[sizeProperties[size]], 0)
				: tarballSize!;
			sizes.set(query, {
				bytes: total,
				packed,
			});
		}
	}
	// Keep install order and versions intact. Dispose each project before starting the next.
	const projects = Map.groupBy(pending, item => JSON.stringify([item.packageManager, item.specs]));
	for (const items of projects.values()) {
		const [{ specs, packageManager }] = items;
		const purpose = items.every(item => item.bundle) ? 'bundle' : 'install';
		const packed = new Set<string>();
		await withConsumer(specs, {
			packageManager,
			onPack: purpose === 'install'
				? (root, files) => {
					for (const file of files) {
						packed.add(path.resolve(root, file));
					}
				}
				: undefined,
		}, purpose, async ({ directory }) => {
			for (const group of Map.groupBy(items, item => item.bundle?.selectors).values()) {
				const { bundle } = group[0];
				if (!bundle) {
					const totalSize = await getInstalledBytes(directory);
					for (const { query } of group) {
						sizes.set(query, {
							bytes: totalSize,
							packed,
						});
					}
					continue;
				}
				const requested = group.map(item => item.size).filter(size => size !== 'raw');
				const result = await bundle.measure(directory, requested);
				const warnings = bundleWarnings('entries' in result ? result.entries : [result], result.externalImports);
				for (const { query, size } of group) {
					sizes.set(query, {
						bytes: result[sizeProperties[size]]!,
						warnings,
					});
				}
			}
		});
	}
	return sizes;
};

const markers = (source: string) => {
	const matches = [];
	let offset = 0;
	let line = 1;
	let lineOffset = 0;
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
			line += source.slice(lineOffset, start).split('\n').length - 1;
			lineOffset = start;
			offset = end;
			continue;
		}
		if (!closing || !query || contents) {
			throw new Error(`Invalid measurement marker: ${source.slice(start, end)}`);
		}
		matches.push({
			query,
			line,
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

const readFiles = async (paths: string[]) => {
	const files = [];
	const seen = new Set<string>();
	for (const file of paths) {
		const absolute = await fsp.realpath(file);
		if (!seen.has(absolute)) {
			seen.add(absolute);
			const source = await fsp.readFile(file, 'utf8');
			files.push({
				file,
				absolute,
				source,
				matches: markers(source),
			});
		}
	}
	return files;
};

type Document = Awaited<ReturnType<typeof readFiles>>[number];

const render = ({
	file, absolute, source, matches,
}: Document, sizes: Map<string, Measurement>) => {
	let updated = '';
	let offset = 0;
	const report = matches.map(({
		query, start, end, line,
	}) => {
		const { bytes, packed, warnings = [] } = sizes.get(query)!;
		const replacement = formatSize(bytes);
		updated += source.slice(offset, start) + replacement;
		offset = end;
		return {
			file,
			line,
			query,
			previous: source.slice(start, end),
			replacement,
			bytes,
			warnings: packed?.has(absolute)
				? ['The package includes this file. Updating it can change the measurement. Use an excluded document for a stable check.']
				: warnings,
		};
	});
	return {
		file,
		source,
		updated: updated + source.slice(offset),
		report,
	};
};

const printMarkers = (report: ReturnType<typeof render>['report'], preview: boolean) => {
	for (const {
		file, line, query, previous, replacement, warnings,
	} of report) {
		for (const warning of warnings) {
			console.error(`${file}:${line}: Warning: ${warning}`);
		}
		if (preview && previous !== replacement) {
			console.log(`${file}:${line}: ${query}: ${previous} → ${replacement}`);
		}
	}
};

const markdown = () => cli({
	parameters: ['<files...>'],
	flags: {
		preview: {
			type: Boolean,
			description: 'Show changed markers without writing',
		},
		json: {
			type: Boolean,
			description: 'Preview all markers as JSON without writing',
		},
		check: {
			type: Boolean,
			description: 'Fail if measurements are stale without writing',
		},
	},
	help: { description: 'Update or check size measurements in Markdown files' },
}, async (argv) => {
	const { check, preview, json } = argv.flags;
	const files = await readFiles(argv._.files);
	const queries = new Set(files.flatMap(file => file.matches.map(marker => marker.query)));
	const sizes = await measure(queries);
	const results = files.map(file => render(file, sizes));
	const changes = results.filter(item => item.source !== item.updated);
	const report = results.flatMap(item => item.report);
	const stale = changes.length > 0;
	if (json) {
		console.log(JSON.stringify({
			stale,
			markers: report,
		}));
	} else {
		printMarkers(report, Boolean(preview));
	}
	if (check && stale) {
		throw new Error(`Stale measurements in ${changes.map(change => change.file).join(', ')}`);
	}
	if (json || preview || check) {
		return;
	}
	for (const { file, source } of changes) {
		if (await fsp.readFile(file, 'utf8') !== source) {
			throw new Error(`${file} changed during measurement`);
		}
	}
	for (const { file, updated } of changes) {
		await fsp.writeFile(file, updated);
	}
});

export default markdown;
