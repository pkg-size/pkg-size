import path from 'node:path';
import zlib from 'node:zlib';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { finished, pipeline } from 'node:stream/promises';
import tarFs from 'tar-fs';
import pMap from 'p-map';
import globToRegexp from 'glob-to-regexp';
import type { PackageJson } from 'type-fest';
import { getPacklist } from '../utils/get-packlist.js';
import type { FileEntry, PackageSizeResult, PackageSizeOptions } from './types.js';

const getTarballSize = async (
	packagePath: string,
	entries: string[],
) => {
	let totalSize = 0;
	const packStream = tarFs.pack(packagePath, {
		entries: entries.toSorted(),
		// Checkout time and the local user's IDs must not change a CI measurement.
		map: header => ({
			...header,
			name: `package/${header.name}`,
			mtime: new Date(0),
			uid: 0,
			gid: 0,
			// eslint-disable-next-line no-bitwise -- Preserve the executable bits.
			mode: header.mode & 0o111 ? 0o755 : 0o644,
		}),
	});
	const gzip = zlib.createGzip();
	gzip.on('data', (chunk: Buffer) => {
		totalSize += chunk.length;
	});
	await pipeline(packStream, gzip);
	await finished(gzip);
	return totalSize;
};

const getFileSizes = async ({ sizes, packagePath, filePath }: {
	sizes: string[];
	packagePath: string;
	filePath: string;
}): Promise<FileEntry> => {
	const result: FileEntry = {
		path: filePath,
		size: 0,
		sizeGzip: 0,
		sizeBrotli: 0,
	};

	const needsStream = sizes.includes('gzip') || sizes.includes('brotli');
	if (!needsStream && !sizes.includes('size')) {
		return result;
	}

	const fullFilePath = path.join(packagePath, filePath);
	if (!needsStream) {
		// Single syscall — no file I/O needed
		const stats = await fsp.stat(fullFilePath);
		result.size = stats.size;
		return result;
	}

	const fileStream = fs.createReadStream(fullFilePath);
	const compressors = [];
	if (sizes.includes('size')) {
		fileStream.on('data', (chunk) => {
			result.size += chunk.length;
		});
	}

	if (sizes.includes('gzip')) {
		const gzip = zlib.createGzip({ level: 9 });
		gzip.on('data', (chunk: Buffer) => {
			result.sizeGzip += chunk.length;
		});
		compressors.push(gzip);
	}

	if (sizes.includes('brotli')) {
		const brotli = zlib.createBrotliCompress();
		brotli.on('data', (chunk: Buffer) => {
			result.sizeBrotli += chunk.length;
		});
		compressors.push(brotli);
	}

	try {
		await Promise.all([
			finished(fileStream),
			...compressors.map(stream => finished(fileStream.pipe(stream))),
		]);
	} finally {
		fileStream.destroy();
		for (const stream of compressors) {
			stream.destroy();
		}
	}

	return result;
};

const defaultSizes = ['size', 'gzip'];

export const measurePackage = async (
	packagePath: string,
	options: PackageSizeOptions,
	includeTarball: boolean,
) => {
	packagePath = path.resolve(packagePath);

	const packageJsonPath = path.join(packagePath, 'package.json');
	let packageJson: PackageJson;
	try {
		packageJson = JSON.parse(await fsp.readFile(packageJsonPath, 'utf8')) as PackageJson;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to parse ${packageJsonPath}: ${message}`, { cause: error });
	}

	let filesList = await getPacklist(packagePath, packageJson);

	if (options.ignoreFiles) {
		const ignorePattern = globToRegexp(options.ignoreFiles, { extended: true });
		filesList = filesList.filter(filePath => !ignorePattern.test(filePath));
	}

	const sizes = options.sizes ?? defaultSizes;

	const [tarballSize, files] = await Promise.all([
		includeTarball ? getTarballSize(packagePath, filesList) : undefined,
		pMap(
			filesList,
			filePath => getFileSizes({
				sizes,
				packagePath,
				filePath,
			}),
			{ concurrency: 10 }, // To avoid Error: EMFILE, too many open files
		),
	]);

	return {
		packagePath,
		tarballSize,
		files,
		privatePackage: Boolean(packageJson.private),
	};
};

export const getPackageSize = async (
	packagePath: string,
	options: PackageSizeOptions = {},
): Promise<PackageSizeResult> => {
	const result = await measurePackage(packagePath, options, true);
	return {
		...result,
		tarballSize: result.tarballSize!,
	};
};
