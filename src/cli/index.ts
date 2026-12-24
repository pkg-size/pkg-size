import { cli } from 'cleye';
import packageJson from '../../package.json';

const main = () => cli({
	name: packageJson.name,
	version: packageJson.version,
	strictFlags: true,
	commands: {
		publish: {
			description: 'Measure the files published to npm',
			loader: () => import('./commands/publish.js'),
		},
		install: {
			description: 'Measure packages and their installed dependencies',
			loader: () => import('./commands/install.js'),
		},
		analyze: {
			description: 'Analyze an existing node_modules directory',
			loader: () => import('./commands/analyze.js'),
		},
		bundle: {
			description: 'Measure a minified browser ESM bundle',
			loader: () => import('./commands/bundle.js'),
		},
		compare: {
			description: 'Compare two browser bundle selectors',
			loader: () => import('./commands/compare.js'),
		},
		exports: {
			description: 'List browser ESM exports and declared subpaths',
			loader: () => import('./commands/exports.js'),
		},
		markdown: {
			description: 'Update or check size measurements in Markdown files',
			loader: () => import('./commands/markdown.js'),
		},
	},
	help: {
		examples: [
			'# Analyze publish size of current package',
			'pkg-size publish',
			'',
			'# Measure install size of npm packages',
			'pkg-size install lodash react',
			'pkg-size install . --json',
			'',
			'# Discover exports and compare imports of the current package',
			'pkg-size exports . --json',
			"pkg-size compare '.{a}' '.{a,b}' --json",
			'',
			'# Preview README measurements without writing',
			'pkg-size markdown ./README.md --preview',
			'',
			'# Analyze existing node_modules',
			'pkg-size analyze',
		],
	},
}, (argv) => {
	if (!argv.command) {
		argv.showHelp();
	}
});

main().catch((error) => {
	console.error('Error:', (error as Error).message);
	process.exitCode = 1;
});
