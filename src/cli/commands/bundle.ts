import { createInterface } from 'node:readline';
import { command } from 'cleye';
import {
	getBundleSize, getExports, withBundle, type BundleSession,
} from '../../bundle/index.js';
import { formatSize } from '../ui/format.js';
import { PackageManagerType } from './install.js';

const flags = {
	packageManager: {
		type: PackageManagerType,
		alias: 'p',
		description: 'Package manager (npm, pnpm, yarn)',
	},
	subpath: {
		type: String,
		description: 'Import a package subpath, e.g. ./format',
	},
	json: {
		type: Boolean,
		description: 'JSON output',
	},
} as const;

const report = ({ size, sizeGzip, sizeBrotli }: Awaited<ReturnType<typeof getBundleSize>>) => (
	`${formatSize(size)} minified, ${formatSize(sizeGzip)} gzip, ${formatSize(sizeBrotli)} Brotli`
);

const explore = async (session: BundleSession, subpath = '.') => {
	let current = await session.discover(subpath);
	const selected = new Set<string>();
	let previous = 0;
	const input = createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	const show = (filter = '') => {
		console.log(current.entry);
		for (const [index, name] of current.exports.entries()) {
			if (name.includes(filter)) {
				const mark = selected.has(`${subpath}:${name}`) ? 'x' : ' ';
				console.log(`[${mark}] ${index + 1} ${name}`);
			}
		}
		console.log('Toggle numbers, /filter, paths, cd <subpath>, or q to finish');
		input.prompt();
	};
	try {
		show();
		for await (const line of input) {
			const action = line.trim();
			if (action === 'q') {
				break;
			}
			if (action.startsWith('/')) {
				show(action.slice(1));
				continue;
			}
			if (action === 'paths') {
				console.log(['.', ...current.subpaths].join(' '));
			} else if (action.startsWith('cd ')) {
				const next = action.slice(3).trim();
				try {
					current = await session.discover(next);
					subpath = next;
				} catch (error) {
					console.error((error as Error).message);
				}
				show();
				continue;
			} else {
				for (const number of action.split(/[,\s]+/)) {
					const name = current.exports[Number(number) - 1];
					if (name && !selected.delete(`${subpath}:${name}`)) {
						selected.add(`${subpath}:${name}`);
					}
				}
				const result = selected.size === 0
					? undefined
					: await session.measure({
						exports: [...selected],
					});
				const size = result?.size ?? 0;
				console.log([...selected].join(', ') || 'No exports selected');
				console.log(`${result ? report(result) : '0 B'} (${size - previous} B change)`);
				previous = size;
			}
			input.prompt();
		}
	} finally {
		input.close();
	}
};

export const exportsCommand = command({
	name: 'exports',
	parameters: ['[spec]'],
	flags,
	help: { description: 'List browser ESM exports and declared subpaths' },
}, async (argv) => {
	const result = await getExports(argv._.spec ?? '.', argv.flags);
	if (argv.flags.json) {
		console.log(JSON.stringify(result));
	} else {
		console.log(result.entry, result.exports.join(', '));
		console.log('Subpaths:', result.subpaths.join(', '));
	}
});

export const bundleCommand = command({
	name: 'bundle',
	parameters: ['[spec]'],
	flags: {
		...flags,
		exports: {
			type: String,
			description: 'Comma-separated exports, optionally prefixed with subpath:',
		},
		interactive: {
			type: Boolean,
			alias: 'i',
			description: 'Toggle exports and measure the combined selection',
		},
	},
	help: { description: 'Measure a minified browser ESM bundle' },
}, async (argv) => {
	const spec = argv._.spec ?? '.';
	const {
		interactive, json, subpath, packageManager,
	} = argv.flags;
	if (interactive) {
		if (json || argv.flags.exports !== undefined) {
			throw new Error('Use interactive mode without --json or --exports');
		}
		await withBundle(spec, { packageManager }, session => explore(session, subpath));
		return;
	}
	const result = await getBundleSize(spec, {
		packageManager,
		subpath,
		exports: argv.flags.exports?.split(','),
	});
	console.log(json ? JSON.stringify(result) : `${result.entry}: ${report(result)}`);
});
