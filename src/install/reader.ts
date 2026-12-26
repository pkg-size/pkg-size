import fsp from 'node:fs/promises';
import path from 'node:path';
import pMap from 'p-map';
import type { PackageJson } from 'type-fest';
import type { InstalledPackage } from './types.js';
import { crawlNodeModulesOnce } from './utils/scanner.js';
import { getPackageMetadata, readManifest } from './utils/metadata.js';

const dependencyNames = (manifest: PackageJson) => Object.keys({
	...manifest.dependencies,
	...manifest.optionalDependencies,
	...manifest.peerDependencies,
});

// A shared package contributes once, to the first shortest path from a root.
const attributePackages = (
	roots: Set<InstalledPackage>,
	children: Map<InstalledPackage, Set<InstalledPackage>>,
) => {
	const parents = new Map<InstalledPackage, InstalledPackage>();
	const queue = [...roots];
	for (const parent of queue) {
		for (const child of children.get(parent)!) {
			if (roots.has(child) || parents.has(child)) {
				continue;
			}
			parents.set(child, parent);
			child.installedBy = [...parent.installedBy, {
				name: parent.name,
				version: parent.version,
			}];
			queue.push(child);
		}
	}

	for (const child of queue.reverse()) {
		const parent = parents.get(child);
		if (parent) {
			parent.dependencyCount += child.dependencyCount + 1;
			parent.dependencySize += child.dependencySize + child.size;
		}
	}
};

const resolveInstallation = async (nodeModulesPath: string) => {
	try {
		return await fsp.realpath(nodeModulesPath);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
			throw error;
		}
		// Preserve an empty analysis for an existing project with no dependencies.
		const project = path.dirname(nodeModulesPath);
		await fsp.stat(project);
		const manifest = await readManifest(project);
		if (dependencyNames(manifest).length || Object.keys(manifest.devDependencies ?? {}).length) {
			throw new Error(`Missing ${nodeModulesPath}. Install the project's dependencies first.`);
		}
	}
};

export const getNodeModulesPackages = async (
	nodeModulesPath: string,
): Promise<InstalledPackage[]> => {
	const directory = await resolveInstallation(nodeModulesPath);
	if (!directory) {
		return [];
	}
	const sizes = await crawlNodeModulesOnce(directory);
	const entries = await pMap([...sizes.keys()].sort(), async (key) => {
		const manifest = await readManifest(path.join(directory, key));
		const pkg: InstalledPackage = {
			name: key.split('/node_modules/').at(-1)!,
			path: `node_modules/${key}`,
			...sizes.get(key)!,
			...getPackageMetadata(manifest),
			installedBy: [],
			get level() { return pkg.installedBy.length; },
			dependencySize: 0,
			dependencyCount: 0,
		};
		return {
			key,
			pkg,
			manifest,
		};
	}, { concurrency: 32 });
	const byPath = new Map(entries.map(({ key, pkg }) => [key, pkg]));
	const children = new Map(entries.map(({ pkg }) => [pkg, new Set<InstalledPackage>()]));
	const incoming = new Set<InstalledPackage>();
	const hasStore = entries.some(({ key }) => key.startsWith('.pnpm/'));

	// Look up package directories without resolving an entry file or executing code.
	const resolve = async (key: string, name: string) => {
		if (!/^(?:@[^/\\]+\/)?[^/\\]+$/.test(name) || name.startsWith('.')) {
			return;
		}
		let prefix = key;
		while (prefix) {
			const nested = byPath.get(`${prefix}/node_modules/${name}`);
			if (nested) {
				return nested;
			}
			const separator = prefix.lastIndexOf('/node_modules/');
			prefix = separator === -1 ? '' : prefix.slice(0, separator);
			if (prefix.startsWith('.pnpm/')) {
				break;
			}
		}
		if (hasStore) {
			const link = path.join(directory, prefix, prefix ? 'node_modules' : '', name);
			const target = await fsp.realpath(link).catch(() => undefined);
			if (target) {
				return byPath.get(path.relative(directory, target).split(path.sep).join('/'));
			}
		}
		return byPath.get(name);
	};

	const root = await readManifest(path.dirname(directory));
	const roots = new Set<InstalledPackage>();
	const rootNames = [...dependencyNames(root), ...Object.keys(root.devDependencies ?? {})];
	// Preserve manifest order for shortest-path ties, regardless of link lookup order.
	for (const direct of await pMap(rootNames, name => resolve('', name), { concurrency: 32 })) {
		if (direct) {
			roots.add(direct);
		}
	}
	const dependencies = await pMap(entries, async ({ key, manifest }) => {
		const resolved = [];
		for (const name of dependencyNames(manifest)) {
			resolved.push(await resolve(key, name));
		}
		return resolved;
	}, { concurrency: 32 });
	for (const [index, { key, pkg }] of entries.entries()) {
		const parent = byPath.get(key.slice(0, key.lastIndexOf('/node_modules/')));
		if (key.includes('/node_modules/') && parent) {
			children.get(parent)!.add(pkg);
			incoming.add(pkg);
		}
		for (const dependency of dependencies[index]) {
			if (dependency) {
				children.get(pkg)!.add(dependency);
				incoming.add(dependency);
			}
		}
	}
	for (const { pkg } of entries) {
		if (!incoming.has(pkg)) {
			roots.add(pkg);
		}
	}
	attributePackages(roots, children);
	return [...byPath.values()];
};
