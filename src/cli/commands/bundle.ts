import { createInterface } from 'node:readline';
import { cli } from 'cleye';
import {
	getBundleSize, withBundle, type BundleSession,
} from '../../bundle/index.js';
import { formatSize } from '../ui/format.js';
import { bundleFlags } from '../flags.js';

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
			prompt();
		}
	} finally {
		input.close();
	}
};

const bundle = () => cli({
	parameters: ['[spec]'],
	flags: {
		...bundleFlags,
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

export default bundle;
