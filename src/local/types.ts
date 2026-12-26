export type FileEntry = {
	path: string;
	size: number;
	sizeGzip: number;
	sizeBrotli: number;
};

export type PackageSizeResult = {
	packagePath: string;
	tarballSize: number;
	files: FileEntry[];
	privatePackage: boolean;
};

export type PackageSizeOptions = {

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
