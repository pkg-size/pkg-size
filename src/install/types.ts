import type { ParsedAuthor } from '../utils/parse-author.js';

export type PackageFile = {
	path: string;
	size: number;
};

export type PackageReference = {
	name: string;
	version: string;
};

export type InstalledPackage = {
	name: string;
	version: string;
	size: number;
	files: PackageFile[];
	license?: string;
	author?: ParsedAuthor;
	repository?: string;
	homepage?: string;
	funding?: string;
	// Dependency chain showing how this package was installed
	installedBy: PackageReference[];
	// Dependency level (0 = direct install, 1 = direct dependency, etc.)
	readonly level: number;
	// Filesystem path to the package directory (relative to cwd)
	path: string;
	dependencySize: number;
	dependencyCount: number;
};

export type NodeModulesAnalysis = {
	packages: InstalledPackage[];
	totalSize: number;
};

export type InstallSizeResult = NodeModulesAnalysis & {
	installTime: number;
	packageManager: string;
	environment: {
		platform: string;
		architecture: string;
		nodeVersion: string;
		packageManagerVersion?: string;
	};
};

export type InstallSizeOptions = {

	/**
	 * Defaults to the project declaration or lockfile, then the invoking manager, then npm.
	 * Available: 'npm', 'pnpm', 'yarn'
	 */
	packageManager?: string;

	/**
	 * Parent directory for creating the temporary install directory.
	 * Defaults to os.tmpdir().
	 */
	tempDirectory?: string;

	/**
	 * Dependency paths are always included, regardless of verbosity.
	 */
	verbose?: boolean;
};

// Internal type
export type SizeResult = {
	size: number;
	files: PackageFile[];
};
