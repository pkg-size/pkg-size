import { describe } from 'manten';
import apiTests from './specs/api.js';
import measurementTests from './specs/measurements.js';
import comparisonTests from './specs/compare.js';
import packageManagerTests from './specs/package-manager.js';
import cliTests from './specs/cli.js';
import packageUtilsTests from './specs/package-utils.js';
import sortingTests from './specs/sorting.js';
import parseAuthorTests from './specs/parse-author.js';
import bundlePickerTests from './specs/bundle-picker.js';
import consumerTests from './specs/consumer.js';

await describe(`Node ${process.version}`, () => {
	apiTests();
	measurementTests();
	comparisonTests();
	packageManagerTests();
	cliTests();
	packageUtilsTests();
	sortingTests();
	parseAuthorTests();
	bundlePickerTests();
	consumerTests();
});
