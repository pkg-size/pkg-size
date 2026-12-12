import { withConsumer } from './consumer.js';
import { analyzeNodeModules } from './analyze-node-modules.js';
import type { InstallSizeResult, InstallSizeOptions } from './types.js';

export const getInstallSize = async (
	packages: string | string[],
	options: InstallSizeOptions = {},
): Promise<InstallSizeResult> => {
	const packageSpecs = Array.isArray(packages) ? packages : packages.trim().split(/\s+/);
	return withConsumer(packageSpecs, options, 'install', async consumer => ({
		...await analyzeNodeModules(consumer.directory),
		installTime: consumer.installTime,
		packageManager: consumer.packageManager,
	}));
};
