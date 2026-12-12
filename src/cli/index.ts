import { cli } from 'cleye';
import packageJson from '../../package.json';
import { publishCommand } from './commands/publish.js';
import { installCommand } from './commands/install.js';
import { analyzeCommand } from './commands/analyze.js';
import { bundleCommand, exportsCommand } from './commands/bundle.js';
import { updateCommand } from './commands/update.js';

const main = async () => {
	const argv = cli({
		name: packageJson.name,
		version: packageJson.version,
		strictFlags: true,
		commands: [
			publishCommand,
			installCommand,
			analyzeCommand,
			bundleCommand,
			exportsCommand,
			updateCommand,
		],
		help: {
			examples: [
				'# Analyze publish size of current package',
				'pkg-size publish',
				'',
				'# Measure install size of npm packages',
				'pkg-size install lodash react',
				'',
				'# Analyze existing node_modules',
				'pkg-size analyze',
			],
		},
	});

	// Show help if no command was provided or an invalid command was used
	if (argv.command) {
		await argv;
	} else {
		argv.showHelp();
	}
};

main().catch((error) => {
	console.error('Error:', (error as Error).message);
	process.exitCode = 1;
});
