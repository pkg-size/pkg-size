import { cli } from 'cleye';
import { underline, yellow, bold } from 'ansis';
import { measurePublish } from '../measure-publish.js';
import { SizeTypeValidator, type SizeType } from '../flags.js';
import type { FileEntry } from '../../local/types.js';
import { amberEarth, orange } from '../ui/colors.js';
import { formatSize } from '../ui/format.js';
import { printRows } from '../ui/table.js';

const sortByOptions = ['name', 'size'] as const;

type SortByOption = typeof sortByOptions[number];

const SortByValidator = (value: string): SortByOption => {
	if (!sortByOptions.includes(value as SortByOption)) {
		throw new Error(`Invalid sort property: "${value}". Must be: ${sortByOptions.join(', ')}`);
	}
	return value as SortByOption;
};

const compareFiles = (sortBy: keyof FileEntry) => (a: FileEntry, b: FileEntry) => {
	const aValue = a[sortBy];
	const bValue = b[sortBy];

	if (typeof aValue === 'number' && typeof bValue === 'number') {
		return bValue - aValue;
	}

	if (typeof aValue === 'string' && typeof bValue === 'string') {
		return aValue < bValue ? -1 : (aValue > bValue ? 1 : 0);
	}

	return 0;
};

const publish = () => cli({
	parameters: ['[path]'],
	flags: {
		size: {
			type: SizeTypeValidator,
			description: 'Size type to display (raw, gzip, brotli)',
			default: 'raw',
		},
		sortBy: {
			type: SortByValidator,
			alias: 's',
			description: 'Sort list by (name, size)',
			default: 'size' as const,
		},
		ignoreFiles: {
			type: String,
			alias: 'i',
			description: 'Exclude matching files from the list, total and tarball estimate.',
		},
		json: {
			type: Boolean,
			description: 'JSON output',
		},
	},
	help: {
		description: 'Analyze the publish size of a package (what gets uploaded to npm)',
		examples: [
			'pkg-size publish',
			'pkg-size publish ./path/to/package',
			'pkg-size publish --size=gzip',
			'pkg-size publish --json',
		],
	},
}, async (argv) => {
	const packagePath = argv._.path ?? process.cwd();
	const { sortBy, ignoreFiles, json } = argv.flags;
	const size = argv.flags.size as SizeType;

	const {
		distData, sizeProperty, totalSize,
	} = await measurePublish(packagePath, size, ignoreFiles);

	if (json) {
		console.log(JSON.stringify(distData));
		return;
	}

	console.log(`${bold('Package:')} ${distData.packagePath}`);

	if (distData.privatePackage) {
		console.log(yellow('Warning: This package is marked private in package.json.'));
	}

	const sortProperty = sortBy === 'size' ? sizeProperty : 'path';
	distData.files.sort(compareFiles(sortProperty));

	// Header with total size and file count (like install/analyze)
	const fileCount = distData.files.length;
	const fileLabel = fileCount === 1 ? 'File' : 'Files';

	console.log('');

	printRows(
		[
			[
				underline(amberEarth(`${formatSize(totalSize)}`)),
				underline(amberEarth(`${fileCount} ${fileLabel}`)),
			],
			['', ''],
			...distData.files.map(file => [
				formatSize(file[sizeProperty]),
				orange(file.path),
			]),
			['', ''],
			[
				formatSize(distData.tarballSize),
				bold('Tarball'),
			],
		],
		{ align: ['right', 'left'] },
	);
});

export default publish;
