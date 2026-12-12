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

export const getNodeModulesPackages = async (
	nodeModulesPath: string,
): Promise<InstalledPackage[]> => {
	const sizes = await crawlNodeModulesOnce(nodeModulesPath);
	if (sizes.size === 0) {
		return [];
	}
	const directory = await fsp.realpath(nodeModulesPath);
	const entries = await pMap([...sizes.keys()].sort(), async (key) => {
		const manifest = await readManifest(path.join(directory, key));
		const pkg: InstalledPackage = {
			name: key.split('/node_modules/').at(-1)!,
			path: `node_modules/${key}`,
			...sizes.get(key)!,
			...getPackageMetadata(manifest),
			installedBy: [],
			get level() { return this.installedBy.length; },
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
	for (const name of [...dependencyNames(root), ...Object.keys(root.devDependencies ?? {})]) {
		const direct = await resolve('', name);
		if (direct) {
			roots.add(direct);
		}
	}
	for (const { key, pkg, manifest } of entries) {
		const parent = byPath.get(key.slice(0, key.lastIndexOf('/node_modules/')));
		if (key.includes('/node_modules/') && parent) {
			children.get(parent)!.add(pkg);
			incoming.add(pkg);
		}
		for (const name of dependencyNames(manifest)) {
			const dependency = await resolve(key, name);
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
