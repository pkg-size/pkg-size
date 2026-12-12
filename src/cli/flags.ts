const packageManagers = ['npm', 'pnpm', 'yarn'] as const;

type PackageManager = typeof packageManagers[number];

export const PackageManagerType = (value: string): PackageManager => {
	if (!packageManagers.includes(value as PackageManager)) {
		throw new Error(`Invalid package manager: "${value}". Must be: npm, pnpm, or yarn`);
	}
	return value as PackageManager;
};

export const packageManagerFlag = {
	type: PackageManagerType,
	alias: 'p',
	description: 'Package manager to use (npm, pnpm, yarn). Auto-detected by default.',
} as const;

export const bundleFlags = {
	packageManager: packageManagerFlag,
	subpath: {
		type: String,
		description: 'Import a package subpath, e.g. ./format',
	},
	json: {
		type: Boolean,
		description: 'JSON output',
	},
} as const;
