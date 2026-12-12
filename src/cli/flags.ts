export const sizeProperties = {
	raw: 'size',
	gzip: 'sizeGzip',
	brotli: 'sizeBrotli',
} as const;

export type SizeType = keyof typeof sizeProperties;

export const SizeTypeValidator = (value: string): SizeType => {
	if (!Object.hasOwn(sizeProperties, value)) {
		throw new Error(`Invalid size type: "${value}". Must be: raw, gzip, or brotli`);
	}
	return value as SizeType;
};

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
