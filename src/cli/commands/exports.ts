import { cli } from 'cleye';
import { getExports } from '../../bundle/index.js';
import { bundleFlags } from '../flags.js';

const listExports = () => cli({
	parameters: ['[spec]'],
	flags: bundleFlags,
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

export default listExports;
