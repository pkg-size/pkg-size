import { getPackageSize } from '../local/index.js';

const sizeProperties = {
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

export const measurePublish = async (packagePath: string, size: SizeType, ignoreFiles?: string) => {
	const distData = await getPackageSize(packagePath, {
		sizes: [size === 'raw' ? 'size' : size],
		ignoreFiles,
	});
	const sizeProperty = sizeProperties[size];
	return {
		distData,
		sizeProperty,
		totalSize: distData.files.reduce((sum, file) => sum + file[sizeProperty], 0),
	};
};
