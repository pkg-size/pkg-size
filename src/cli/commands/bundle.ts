import { createInterface } from 'node:readline';
import { cli } from 'cleye';
import {
	withBundle, measureBundleQuery, type BundleSession, type BundleQueryResult,
} from '../../bundle/index.js';
import { parseBundleSelectors, moduleInstallSpec } from '../../bundle/selector.js';
import { formatSize } from '../ui/format.js';
import { packageManagerFlag } from '../flags.js';

const report = ({ size, sizeGzip, sizeBrotli }: Pick<BundleQueryResult, 'size' | 'sizeGzip' | 'sizeBrotli'>) => (
	`${formatSize(size)} minified, ${formatSize(sizeGzip)} gzip, ${formatSize(sizeBrotli)} Brotli`
);

const explore = async (session: BundleSession, subpath = '.') => {
	let current = await session.discover(subpath);
	const selected = new Map<string, {
		entry: string;
		exports: string[];
	}>();
	let previous = 0;
	const input = createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	const prompt = () => {
		// Piped input can reach EOF while a measurement is still running.
		if (process.stdin.isTTY && process.stdin.readable) {
			input.prompt();
		}
	};
	const show = (filter = '') => {
		console.log(current.entry);
		for (const [index, name] of current.exports.entries()) {
			if (name.includes(filter)) {
				const mark = selected.has(`${subpath}:${name}`) ? 'x' : ' ';
				console.log(`[${mark}] ${index + 1} ${name}`);
			}
		}
		console.log('Toggle numbers, /filter, paths, cd <subpath>, or q to finish');
		prompt();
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
						selected.set(`${subpath}:${name}`, {
							entry: current.entry,
							exports: [name],
						});
					}
				}
				const result = selected.size === 0
					? undefined
					: await session.measureImports([...selected.values()]);
				const size = result?.size ?? 0;
				console.log([...selected.keys()].join(', ') || 'No exports selected');
				console.log(`${result ? report(result) : '0 B'} (${size - previous} B change)`);
				previous = size;
			}
			prompt();
		}
	} finally {
		input.close();
	}
};

const bundle = () => cli({
	parameters: ['[selectors...]'],
	flags: {
		packageManager: packageManagerFlag,
		json: {
			type: Boolean,
			description: 'JSON output',
		},
		interactive: {
			type: Boolean,
			alias: 'i',
			description: 'Toggle exports and measure the combined selection',
		},
	},
	help: { description: 'Measure a minified browser ESM bundle' },
}, async (argv) => {
	const selectors = argv._.selectors.length > 0 ? argv._.selectors : ['.'];
	const { interactive, json, packageManager } = argv.flags;
	if (interactive) {
		if (json) {
			throw new Error('Use interactive mode without --json');
		}
		if (selectors.length > 1) {
			throw new Error('Use interactive mode with a single entry');
		}
		const [bundleModule] = parseBundleSelectors(selectors);
		const [[subpath, selection]] = bundleModule.entries;
		if (selection) {
			throw new Error('Use interactive mode without braces');
		}
		const installSpec = moduleInstallSpec(bundleModule);
		await withBundle(installSpec, { packageManager }, session => explore(session, subpath));
		return;
	}
	const result = await measureBundleQuery(selectors, { packageManager });
	if (json) {
		console.log(JSON.stringify(result));
	} else {
		const entry = 'entry' in result ? result.entry : result.entries.map(({ entry: name }) => name).join(', ');
		console.log(`${entry}: ${report(result)}`);
	}
});

export default bundle;
