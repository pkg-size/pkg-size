import path from 'node:path';
import spawn, { type SubprocessError, type Result } from 'nano-spawn';

const cliPath = path.resolve('./dist/cli/index.mjs');

export const pkgSizeCli = (
	cwd: string,
	args: string[] = [],
	input?: string,
	env?: NodeJS.ProcessEnv,
): Promise<Result | SubprocessError> => spawn(process.execPath, [cliPath, ...args], {
	cwd,
	input,
	env,
}).catch(error => error as SubprocessError);
