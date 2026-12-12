import { getPackageSize } from '../local/index.js';

import { sizeProperties, type SizeType } from './flags.js';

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
