import fs from 'node:fs';
import path from 'node:path';

const declaredManager = (directory: string) => {
	try {
		const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
		if (typeof manifest?.packageManager === 'string') {
			return /^(npm|pnpm|yarn)@.+$/.exec(manifest.packageManager)?.[1];
		}
	} catch (error) {
		if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error;
		}
	}
};

const lockfileManagers = (directory: string) => {
	const has = (name: string) => fs.statSync(
		path.join(directory, name),
		{ throwIfNoEntry: false },
	)?.isFile();
	const managers = [];
	if (has('package-lock.json') || has('npm-shrinkwrap.json')) {
		managers.push('npm');
	}
	if (has('pnpm-lock.yaml')) {
		managers.push('pnpm');
	}
	if (has('yarn.lock')) {
		managers.push('yarn');
	}
	return managers;
};

const projectManager = (directory: string) => {
	for (;;) {
		const declared = declaredManager(directory);
		if (declared) {
			return declared;
		}
		const managers = lockfileManagers(directory);
		if (managers.length === 1) {
			return managers[0];
		}
		const parent = path.dirname(directory);
		if (managers.length > 1 || parent === directory || fs.existsSync(path.join(directory, '.git'))) {
			return;
		}
		directory = parent;
	}
};

export const detectPackageManager = (
	directory = process.cwd(),
	agent = process.env.npm_config_user_agent || '',
): string => {
	const manager = projectManager(directory);
	if (manager) {
		return manager;
	}
	if (agent.startsWith('pnpm')) {
		return 'pnpm';
	}
	if (agent.startsWith('yarn')) {
		return 'yarn';
	}
	return 'npm';
};
