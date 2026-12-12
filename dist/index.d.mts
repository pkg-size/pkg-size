type ParsedAuthor = {
    name?: string;
    email?: string;
    url?: string;
};

type PackageFile = {
    path: string;
    size: number;
};
type PackageReference = {
    name: string;
    version: string;
};
type InstalledPackage = {
    name: string;
    version: string;
    size: number;
    files: PackageFile[];
    license?: string;
    author?: ParsedAuthor;
    repository?: string;
    homepage?: string;
    funding?: string;
    installedBy: PackageReference[];
    readonly level: number;
    path: string;
    dependencySize: number;
    dependencyCount: number;
};
type NodeModulesAnalysis = {
    packages: InstalledPackage[];
    totalSize: number;
};
type InstallSizeResult = NodeModulesAnalysis & {
    installTime: number;
    packageManager: string;
    environment: {
        platform: string;
        architecture: string;
        nodeVersion: string;
        packageManagerVersion?: string;
    };
};
type InstallSizeOptions = {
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

type BundleOptions = InstallSizeOptions & {
    subpath?: string;
    exports?: string[];
    /** Minified bytes are always included. Defaults to gzip. */
    sizes?: readonly ('size' | 'gzip' | 'brotli')[];
};
declare const getBundleSize: (spec: string, options?: BundleOptions) => Promise<{
    modules: {
        path: string;
        originalSize: number;
        renderedSize: number;
        renderedExports: string[];
    }[];
    size: number;
    sizeGzip?: number;
    sizeBrotli?: number;
    externalImports: string[];
    entry: string;
    exports: string[];
}>;
declare const getExports: (spec: string, options?: BundleOptions) => Promise<{
    entry: string;
    exports: string[];
    subpaths: string[];
}>;

type FileEntry = {
    path: string;
    size: number;
    sizeGzip: number;
    sizeBrotli: number;
};
type PackageSizeResult = {
    packagePath: string;
    tarballSize: number;
    files: FileEntry[];
    privatePackage: boolean;
};
type PackageSizeOptions = {
    /**
     * Which sizes to calculate. Defaults to ['size', 'gzip'].
     * Available: 'size', 'gzip', 'brotli'
     */
    sizes?: string[];
    /**
     * Glob pattern to exclude files from both files and tarballSize.
     */
    ignoreFiles?: string;
};

declare const getPackageSize: (packagePath: string, options?: PackageSizeOptions) => Promise<PackageSizeResult>;

declare const getInstallSize: (packages: string | string[], options?: InstallSizeOptions) => Promise<InstallSizeResult>;

declare const analyzeNodeModules: (directory: string, _packageManager?: string, _verbose?: boolean) => Promise<NodeModulesAnalysis>;

export { analyzeNodeModules, getBundleSize, getExports, getInstallSize, getPackageSize };
export type { BundleOptions, FileEntry, InstallSizeOptions, InstallSizeResult, InstalledPackage, NodeModulesAnalysis, PackageFile, PackageSizeOptions, PackageSizeResult };
