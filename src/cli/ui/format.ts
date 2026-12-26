import byteSize from 'byte-size';
import type { BundleSizes } from '../../bundle/index.js';

export const formatSize = (bytes: number): string => byteSize(bytes).toString();

export const formatBundleSizes = ({ size, sizeGzip, sizeBrotli }: BundleSizes) => {
	const parts = [`${formatSize(size)} minified`];
	if (sizeGzip !== undefined) {
		parts.push(`${formatSize(sizeGzip)} gzip`);
	}
	if (sizeBrotli !== undefined) {
		parts.push(`${formatSize(sizeBrotli)} Brotli`);
	}
	return parts.join(', ');
};
