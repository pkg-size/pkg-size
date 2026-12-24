import { createInterface } from 'node:readline';
import { cli } from 'cleye';
import {
	bundleWarnings, withBundle, prepareBundleQuery, type BundleSession, type BundleOptions,
} from '../../bundle/index.js';
import { getModules } from '../../bundle/modules.js';
import { withConsumer } from '../../install/consumer.js';
import { parseBundleSelectors, moduleInstallSpec } from '../../bundle/selector.js';
import { formatBundleSizes } from '../ui/format.js';
import { pickExports } from '../ui/bundle-picker/index.js';
import { renderTotals } from '../ui/bundle-picker/render.js';
import { packageManagerFlag, SizeTypeValidator } from '../flags.js';

// Numbered prompt for piped input; terminals get the full-screen picker
const explore = async (session: BundleSession, subpath: string, sizes: BundleOptions['sizes']) => {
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
					: await session.measureImports([...selected.values()], sizes);
				const size = result?.size ?? 0;
				console.log([...selected.keys()].join(', ') || 'No exports selected');
				console.log(`${result ? formatBundleSizes(result) : '0 B'} (${size - previous} B change)`);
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
		size: {
			type: SizeTypeValidator,
			description: 'Compression to include with minified bytes (raw, gzip, brotli)',
			default: 'gzip' as const,
		},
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
	help: {
		description: 'Measure a minified browser ESM bundle. Quote selectors with braces.',
		examples: [
			"pkg-size bundle 'date-fns@4.1.0{format,parse}' --json",
			"pkg-size bundle '.{a}' './/sub{b}' --json",
		],
	},
}, async (argv) => {
	const selectors = argv._.selectors.length > 0 ? argv._.selectors : ['.'];
	const {
		interactive, json, packageManager, size,
	} = argv.flags;
	const sizes = size === 'raw' ? [] : [size];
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
		const { stdin, stdout } = process;
		await withBundle(installSpec, { packageManager }, async (session) => {
			if (!stdin.isTTY || !stdout.isTTY) {
				return explore(session, subpath, sizes);
			}
			const picked = await pickExports({
				session,
				subpath,
				sizes,
				title: installSpec,
				input: stdin,
				output: stdout,
			});
			if (picked.type === 'abort') {
				process.exitCode = 130;
				return;
			}
			const lines = picked.selection.map(({ entry, exports }) => `${entry}{${exports.join(',')}}`);
			console.log(lines.join('\n') || 'No exports selected');
			if (picked.sizes) {
				console.log(renderTotals({
					status: 'done',
					sizes: picked.sizes,
				}, picked.minify, stdout.columns).join('\n'));
			}
		});
		return;
	}
	const query = await prepareBundleQuery(selectors);
	const report = await withConsumer(query.specs, { packageManager }, 'bundle', async ({ directory }) => {
		const { outputFiles, ...result } = await query.measure(directory, sizes);
		if (json) {
			return JSON.stringify({
				...result,
				modules: await getModules(outputFiles),
			});
		}
		const entries = 'entry' in result ? [result] : result.entries;
		for (const warning of bundleWarnings(entries, result.externalImports)) {
			console.error(`Warning: ${warning}`);
		}
		return `${entries.map(item => item.entry).join(', ')}: ${formatBundleSizes(result)}`;
	});
	console.log(report);
});

export default bundle;
