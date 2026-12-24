import packlist from 'npm-packlist';
import type { PackageJson } from 'type-fest';

export const getPacklist = (
	path: string,
	packageJson: PackageJson,
) => {
	// A manifest alone cannot tell npm-packlist which installed copies to bundle.
	for (const field of ['bundleDependencies', 'bundledDependencies'] as const) {
		const bundled = packageJson[field];
		if (Array.isArray(bundled) ? bundled.length > 0 : bundled) {
			throw new Error(`${path} declares ${field}. Measure the release archive instead: pkg-size install ./package.tgz`);
		}
	}
	return packlist({
		path,
		package: packageJson,
		edgesOut: new Map(),
	});
};
