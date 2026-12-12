import fsp from 'node:fs/promises';
import path from 'node:path';
import { fdir as Fdir } from 'fdir';
import pMap from 'p-map';
import type { PackageFile, SizeResult } from '../types.js';

// Concurrency limit to avoid EMFILE (too many open files)
const statConcurrency = 100;

// Assign each file to the innermost package, including nested copies.
export const crawlNodeModulesOnce = async (
	nodeModulesPath: string,
): Promise<Map<string, SizeResult>> => {
	const allFiles = await new Fdir()
		.withRelativePaths()
		.withPathSeparator('/')
		.filter(file => !file.startsWith('.') || /^\.pnpm\/[^/]+\/node_modules\//.test(file))
		.crawl(nodeModulesPath)
		.withPromise();

	// Stat all files in parallel with concurrency limit
	const fileStats = await pMap(
		allFiles,
		async (relativePath): Promise<{ relativePath: string;
			size: number; }> => {
			const stats = await fsp.stat(path.join(nodeModulesPath, relativePath));
			return {
				relativePath,
				size: stats.size,
			};
		},
		{ concurrency: statConcurrency },
	);

	// Bucket files by package
	// Path format: "lodash/index.js" or "@scope/name/index.js"
	const packageFiles = new Map<string, PackageFile[]>();

	for (const { relativePath, size } of fileStats) {
		const boundary = '/node_modules/';
		const index = relativePath.lastIndexOf(boundary);
		const prefix = index === -1 ? '' : relativePath.slice(0, index + boundary.length);
		const local = relativePath.slice(prefix.length);
		if (relativePath.includes('/node_modules/.')) {
			continue;
		}
		const first = local.indexOf('/');
		const slash = local.startsWith('@') ? local.indexOf('/', first + 1) : first;
		if (slash === -1) {
			continue;
		}
		const packageName = prefix + local.slice(0, slash);
		const filePathInPackage = local.slice(slash + 1);

		if (!packageFiles.has(packageName)) {
			packageFiles.set(packageName, []);
		}
		packageFiles.get(packageName)!.push({
			path: filePathInPackage,
			size,
		});
	}

	// Calculate totals for each package
	const results = new Map<string, SizeResult>();
	for (const [packageName, files] of packageFiles) {
		let totalSize = 0;
		for (const file of files) {
			totalSize += file.size;
		}
		results.set(packageName, {
			size: totalSize,
			files,
		});
	}

	return results;
};
