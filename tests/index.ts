import { describe } from 'manten';
import apiTests from './specs/api.js';
import cliTests from './specs/cli.js';
import packageUtilsTests from './specs/package-utils.js';
import sortingTests from './specs/sorting.js';
import parseAuthorTests from './specs/parse-author.js';
import bundlePickerTests from './specs/bundle-picker.js';

await describe(`Node ${process.version}`, () => {
	apiTests();
	cliTests();
	packageUtilsTests();
	sortingTests();
	parseAuthorTests();
	bundlePickerTests();
});
