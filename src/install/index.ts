import fsp from 'node:fs/promises';
import path from 'node:path';
import { withConsumer } from './consumer.js';
import { analyzeNodeModules } from './analyze-node-modules.js';
import type { InstallSizeResult, InstallSizeOptions } from './types.js';

const readPnpmVersion = async (directory: string) => {
	try {
		const metadata = await fsp.readFile(path.join(directory, 'node_modules/.modules.yaml'), 'utf8');
		// pnpm writes YAML or JSON depending on the version.
		return /^(?:packageManager: pnpm@| {2}"packageManager": "pnpm@)([\w.+-]+)/m.exec(metadata)?.[1];
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error;
		}
	}
};

export const getInstallSize = async (
	packages: string | string[],
	options: InstallSizeOptions = {},
): Promise<InstallSizeResult> => {
	const packageSpecs = Array.isArray(packages) ? packages : packages.trim().split(/\s+/);
	return withConsumer(packageSpecs, options, 'install', async consumer => ({
		...await analyzeNodeModules(consumer.directory),
		installTime: consumer.installTime,
		packageManager: consumer.packageManager,
		environment: {
			platform: process.platform,
			architecture: process.arch,
			nodeVersion: process.versions.node,
			...consumer.packageManager === 'pnpm' && { packageManagerVersion: await readPnpmVersion(consumer.directory) },
		},
	}));
};
