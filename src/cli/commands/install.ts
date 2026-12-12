import { cli } from 'cleye';
import { dim } from 'ansis';
import { getInstallSize } from '../../install/index.js';
import { detectPackageManager } from '../../utils/package-manager.js';
import { GroupByType, groupPackages } from '../../utils/grouping.js';
import {
	SortByType,
	comparePackages,
	defaultSortBy,
} from '../../utils/sorting.js';
import {
	renderPackagesTable,
	renderGroupedPackagesTable,
} from '../ui/packages-table.js';
import { packageManagerFlag } from '../flags.js';

const formatTime = (ms: number): string => {
	if (ms < 1000) {
		return `${Math.round(ms)}ms`;
	}
	return `${(ms / 1000).toFixed(1)}s`;
};

const install = () => cli({
	parameters: ['<packages...>'],
	flags: {
		packageManager: packageManagerFlag,
		sortBy: {
			type: SortByType,
			alias: 's',
			description: 'Sort by property:direction',
			default: 'size:desc,name:asc',
		},
		groupBy: {
			type: GroupByType,
			alias: 'g',
			description: 'Group packages by (scope, license, author, level)',
		},
		verbose: {
			type: Boolean,
			alias: 'v',
			description: 'Show dependency paths for transitive dependencies',
		},
		json: {
			type: Boolean,
			description: 'JSON output',
		},
	},
	help: {
		description: 'Install packages in a temp directory and measure their size',
		examples: [
			'pkg-size install lodash',
			'pkg-size install react react-dom',
			'pkg-size install @babel/core typescript',
			'pkg-size install lodash --package-manager=pnpm',
			'pkg-size install @babel/core --group-by=scope',
			'pkg-size install vue react --group-by=level',
			'pkg-size install lodash --json',
		],
	},
}, async (argv) => {
	const { packages } = argv._;
	const {
		groupBy,
		json,
		verbose,
	} = argv.flags;
	const packageManager = argv.flags.packageManager ?? detectPackageManager();

	// cleye doesn't parse default values through type function
	const sortBy = typeof argv.flags.sortBy === 'string' ? defaultSortBy : argv.flags.sortBy;

	if (!json) {
		console.log('');
		console.log(dim(`Installing with ${packageManager}...`));
	}

	const data = await getInstallSize(packages, {
		packageManager,
		verbose,
	});

	data.packages.sort(comparePackages(sortBy));

	const statusMessage = `Completed in ${formatTime(data.installTime)}`;

	if (groupBy) {
		const groups = groupPackages(data.packages, groupBy);

		if (json) {
			console.log(JSON.stringify({
				...data,
				groups,
			}));
			return;
		}

		renderGroupedPackagesTable(groups, data.totalSize, groupBy, {
			statusMessage,
			verbose,
			sortBy,
		});
		return;
	}

	if (json) {
		console.log(JSON.stringify(data));
		return;
	}

	renderPackagesTable(data.packages, data.totalSize, {
		statusMessage,
		verbose,
	});
});

export default install;
