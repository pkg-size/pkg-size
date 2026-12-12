import path from 'node:path';
import spawn, { type SubprocessError, type Result } from 'nano-spawn';

const cliPath = path.resolve('./dist/cli/index.mjs');

export const pkgSizeCli = (
	cwd: string,
	args: string[] = [],
	input?: string,
): Promise<Result | SubprocessError> => spawn(process.execPath, [cliPath, ...args], {
	cwd,
	input,
}).catch(error => error as SubprocessError);
