import path from 'node:path';

export type BundleModule = {
	kind: 'local' | 'registry' | 'opaque';
	key: string;
	version?: string;
	// An undefined selection includes the entire entry.
	entries: Map<string, Set<string> | undefined>;
};

type Source = Omit<BundleModule, 'entries'> & { subpath: string };

const parseLocal = (source: string): Source => {
	const local = source.replace(/^file:(?:\/\/)?/, '');
	const separator = local.indexOf('//');
	const directory = separator === -1 ? local : local.slice(0, separator);
	if (!directory || local.endsWith('//')) {
		throw new Error(`Malformed local bundle selector: ${source}`);
	}
	return {
		kind: directory.endsWith('.tgz') ? 'opaque' : 'local',
		key: path.resolve(directory),
		subpath: separator === -1 ? '.' : `./${local.slice(separator + 2)}`,
	};
};

const parseSource = (source: string): Source => {
	if (source.includes('://') && !source.startsWith('file:')) {
		return {
			kind: 'opaque',
			key: source,
			subpath: '.',
		};
	}
	if (path.isAbsolute(source) || /^(?:\.{1,2}(?:[/\\]|$)|file:)/.test(source) || source.endsWith('.tgz')) {
		return parseLocal(source);
	}
	const match = /^((?:@[^/@]+\/)?[^/@]+)(?:@([^/@]+))?(?:\/(.+))?$/.exec(source);
	if (!match) {
		throw new Error(`Invalid package selector: ${source}`);
	}
	const [, key, version, subpath] = match;
	return {
		kind: 'registry',
		key,
		version,
		subpath: subpath ? `./${subpath}` : '.',
	};
};

const parseSelector = (raw: string) => {
	if (!raw.trim()) {
		throw new Error('Empty bundle selector');
	}
	const match = /^([^{}]+)(?:\{([^{}]*)\})?$/.exec(raw);
	const selection = match?.[2]?.split(',').map(name => name.trim());
	if (!match || selection?.includes('')) {
		throw new Error(`Malformed bundle selector: ${raw}`);
	}
	return {
		...parseSource(match[1]),
		selection,
	};
};

export const parseBundleSelectors = (selectors: string[]) => {
	const modules = new Map<string, BundleModule>();
	for (const raw of selectors) {
		const {
			kind, key, version, subpath, selection,
		} = parseSelector(raw);
		let group = modules.get(key);
		if (!group) {
			group = {
				kind,
				key,
				entries: new Map(),
			};
			modules.set(key, group);
		}
		if (version && group.version && version !== group.version) {
			throw new Error(`Conflicting versions for ${key}: ${group.version} and ${version}`);
		}
		group.version ??= version;
		if (!selection || !group.entries.has(subpath)) {
			group.entries.set(subpath, selection && new Set(selection));
		} else {
			const names = group.entries.get(subpath);
			for (const name of selection) {
				names?.add(name);
			}
		}
	}
	return [...modules.values()];
};

export const moduleInstallSpec = ({ key, version }: BundleModule) => (
	version ? `${key}@${version}` : key
);
