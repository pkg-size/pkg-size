import fsp from 'node:fs/promises';
import path from 'node:path';
import { fdir as Fdir } from 'fdir';
import pMap from 'p-map';
import type { SizeResult } from '../types.js';

// Assign each file to the innermost package, including nested copies.
const packageEnd = (file: string) => {
	const boundary = '/node_modules/';
	const index = file.lastIndexOf(boundary);
	const start = index === -1 ? 0 : index + boundary.length;
	const first = file.indexOf('/', start);
	return file[start] === '@' && first !== -1 ? file.indexOf('/', first + 1) : first;
};

const scan = async (nodeModulesPath: string) => {
	const files = await new Fdir()
		.withErrors()
		.withRelativePaths()
		.withPathSeparator('/')
		.filter(file => (!file.startsWith('.') || /^\.pnpm\/[^/]+\/node_modules\//.test(file))
			&& !file.includes('/node_modules/.') && packageEnd(file) !== -1)
		.crawl(nodeModulesPath)
		.withPromise();
	if (!files.length) {
		const entries = await fsp.readdir(nodeModulesPath, { withFileTypes: true });
		const linked = entries.some(entry => !entry.name.startsWith('.') && entry.isSymbolicLink());
		const scopes = entries.filter(entry => entry.isDirectory() && entry.name.startsWith('@'));
		const scoped = await Promise.all(scopes.map(entry => fsp.readdir(
			path.join(nodeModulesPath, entry.name), { withFileTypes: true },
		)));
		if (linked || scoped.some(scope => scope.some(entry => entry.isSymbolicLink()))) {
			throw new Error(`No local package files found in ${nodeModulesPath}. Check for linked packages or an external store.`);
		}
	}
	const sizes = await pMap(files, async (file) => {
		const stats = await fsp.stat(path.join(nodeModulesPath, file));
		return stats.size;
	}, { concurrency: 100 });
	return {
		files,
		sizes,
	};
};

export const getInstalledBytes = async (directory: string) => {
	const { sizes } = await scan(path.join(directory, 'node_modules'));
	return sizes.reduce((sum, size) => sum + size, 0);
};

export const crawlNodeModulesOnce = async (nodeModulesPath: string) => {
	const { files, sizes } = await scan(nodeModulesPath);
	const results = new Map<string, SizeResult>();
	for (const [index, file] of files.entries()) {
		const slash = packageEnd(file);
		const key = file.slice(0, slash);
		let pkg = results.get(key);
		if (!pkg) {
			pkg = {
				size: 0,
				files: [],
			};
			results.set(key, pkg);
		}
		const size = sizes[index];
		pkg.size += size;
		pkg.files.push({
			path: file.slice(slash + 1),
			size,
		});
	}
	return results;
};
