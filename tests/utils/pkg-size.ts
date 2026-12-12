import path from 'node:path';
import spawn, { type SubprocessError, type Result } from 'nano-spawn';

const cliPath = path.resolve('./dist/cli/index.cjs');

export type PkgSizeCli = (
	cwd: string,
	args?: string[],
	input?: string,
) => Promise<Result | SubprocessError>;

export const createPkgSizeCli = (
	nodePath: string,
): PkgSizeCli => (
	cwd: string,
	args: string[] = [],
	input?: string,
) => spawn(nodePath, [cliPath, ...args], {
	cwd,
	stdin: input === undefined ? undefined : { string: input },
	env: {
		PATH: process.env.PATH,
	},
}).catch(error => error as SubprocessError);
