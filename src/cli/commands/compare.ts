import { cli } from 'cleye';
import { compareBundles } from '../../bundle/compare.js';
import { packageManagerFlag, SizeTypeValidator } from '../flags.js';
import { formatBundleSizes } from '../ui/format.js';

const signed = (bytes: number) => `${bytes > 0 ? '+' : ''}${bytes} B`;

const compare = () => cli({
	parameters: ['<baseline>', '<candidate>'],
	flags: {
		packageManager: packageManagerFlag,
		size: {
			type: SizeTypeValidator,
			description: 'Compression to include with minified bytes (raw, gzip, brotli)',
			default: 'gzip' as const,
		},
		json: {
			type: Boolean,
			description: 'Return byte deltas, resolved versions, top modules and warnings as JSON',
		},
	},
	help: {
		description: 'Compare two browser bundle selectors (candidate minus baseline)',
		examples: [
			"pkg-size compare '.{a}' '.{a,b}' --json",
			"pkg-size compare 'date-fns@4.1.0{format}' 'date-fns@4.1.0{format,parse}'",
		],
	},
}, async (argv) => {
	if (argv._.length !== 2) {
		throw new Error('Expected exactly two selectors: baseline and candidate');
	}
	const { size, packageManager, json } = argv.flags;
	const result = await compareBundles(argv._.baseline, argv._.candidate, {
		packageManager,
		sizes: size === 'raw' ? [] : [size],
	});
	if (json) {
		console.log(JSON.stringify(result));
		return;
	}
	for (const side of ['baseline', 'candidate'] as const) {
		const summary = result[side];
		const selection = summary.exports === '*' ? '' : `{${summary.exports.join(',')}}`;
		console.log(`${side}: ${summary.entry}${selection} (${summary.version ?? 'unknown version'}): ${formatBundleSizes(summary)}`);
		for (const warning of summary.warnings) {
			console.error(`${side}: Warning: ${warning}`);
		}
	}
	const { delta } = result;
	const changes = [`${signed(delta.size)} minified`];
	if (delta.sizeGzip !== undefined) {
		changes.push(`${signed(delta.sizeGzip)} gzip`);
	}
	if (delta.sizeBrotli !== undefined) {
		changes.push(`${signed(delta.sizeBrotli)} Brotli`);
	}
	console.log(`change: ${changes.join(', ')}`);
});

export default compare;
