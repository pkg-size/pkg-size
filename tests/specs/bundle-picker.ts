import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import type { ReadStream, WriteStream } from 'node:tty';
import ansis from 'ansis';
import { describe, test, expect } from 'manten';
import { parseKeys, type Key } from '../../src/cli/ui/bundle-picker/keys.js';
import {
	createPickerState, computeLayout, ensureVisible, finishLoad, handleKey, selectionEntries,
	type PickerState, type View,
} from '../../src/cli/ui/bundle-picker/model.js';
import { renderFrame } from '../../src/cli/ui/bundle-picker/render.js';
import { pickExports } from '../../src/cli/ui/bundle-picker/index.js';
import type { BundleSession, BundleSizes } from '../../src/bundle/index.js';

const view: View = {
	width: 40,
	viewportHeight: 10,
};

const press = (state: PickerState, keys: string, size = view) => (
	parseKeys(keys).map(key => handleKey(state, key, size))
);

const keys = {
	up: '\u001B[A',
	down: '\u001B[B',
	right: '\u001B[C',
	left: '\u001B[D',
	backtab: '\u001B[Z',
} as const;

const createState = () => createPickerState(['.', './fp', './locale'], {
	subpath: '.',
	packageName: 'pkg',
	// 7 is the longest name: 13-column cells, 3 columns in 40 columns
	exports: ['add', 'addDays', 'format', 'parse', 'sub'],
});

const describeRows = (
	state: PickerState,
	width = view.width,
) => computeLayout(state, width).map((row) => {
	if (row.kind === 'items') {
		return row.cells.map(cell => cell.name).join(' ');
	}
	return row.kind === 'header' ? `# ${row.section.subpath}` : `! ${row.text}`;
});

export default () => {
	describe('bundle picker', () => {
		test('decodes raw key chunks and drops control sequences', () => {
			const parsed = parseKeys('\u001B[A\u001BOB\u001B[1;5C\u001B[Z\u001B[5~\u001B[6~\u001B[200~\u0007a ✓\r\t\u007F\u0003\u001B');
			const expected: Key[] = [
				{ name: 'up' },
				{ name: 'down' },
				{ name: 'right' },
				{ name: 'backtab' },
				{ name: 'pageup' },
				{ name: 'pagedown' },
				{
					name: 'char',
					char: 'a',
				},
				{ name: 'space' },
				{
					name: 'char',
					char: '✓',
				},
				{ name: 'enter' },
				{ name: 'tab' },
				{ name: 'backspace' },
				{ name: 'interrupt' },
				{ name: 'escape' },
			];
			expect(parsed).toStrictEqual(expected);
		});

		test('lays out the requested entry as row-major columns and others as collapsed headers', () => {
			const state = createState();
			expect(describeRows(state)).toStrictEqual([
				'# .',
				'add addDays format',
				'parse sub',
				'# ./fp',
				'# ./locale',
			]);
			expect(state.focus).toStrictEqual({
				subpath: '.',
				name: 'add',
			});
			// Narrow terminals fall back to fewer columns
			expect(describeRows(state, 20)[1]).toBe('add');
		});

		test('moves spatially across rows and sections', () => {
			const state = createState();
			press(state, keys.right + keys.right);
			expect(state.focus.name).toBe('format');
			// Right wraps to the next row in reading order
			press(state, keys.right);
			expect(state.focus.name).toBe('parse');
			press(state, keys.right + keys.up);
			expect(state.focus.name).toBe('addDays');
			// Down keeps the goal column, then crosses into the next section header
			press(state, keys.down);
			expect(state.focus.name).toBe('sub');
			press(state, keys.down);
			expect(state.focus).toStrictEqual({
				subpath: './fp',
				name: undefined,
			});
			press(state, keys.up);
			expect(state.focus.name).toBe('sub');
			press(state, '\t');
			expect(state.focus.subpath).toBe('./fp');
			press(state, '\t\t');
			expect(state.focus).toStrictEqual({
				subpath: '.',
				name: undefined,
			});
			press(state, keys.backtab);
			expect(state.focus.subpath).toBe('./locale');
		});

		test('discovers a section lazily and keeps other sections and selections', () => {
			const state = createState();
			press(state, ' ');
			expect(press(state, `\t${keys.down}\r`)).toStrictEqual([
				{ type: 'none' },
				{ type: 'none' },
				{
					type: 'discover',
					subpath: './locale',
				},
			]);
			expect(describeRows(state).slice(-2)).toStrictEqual(['# ./locale', '! Discovering exports…']);

			finishLoad(state, './locale', {
				status: 'loaded',
				exports: ['enUS', 'ja'],
			});
			expect(describeRows(state)).toStrictEqual([
				'# .',
				'add addDays format',
				'parse sub',
				'# ./fp',
				'# ./locale',
				'enUS ja',
			]);
			expect(press(state, `${keys.down} `)).toStrictEqual([{ type: 'none' }, { type: 'selection' }]);
			expect(selectionEntries(state)).toStrictEqual([
				{
					entry: 'pkg',
					exports: ['add'],
				},
				{
					entry: 'pkg/locale',
					exports: ['enUS'],
				},
			]);

			// Collapsing hides cells but keeps the selection
			press(state, `${keys.up}\r`);
			expect(describeRows(state).at(-1)).toBe('# ./locale');
			expect(state.selected.size).toBe(2);
			expect(press(state, ' ')).toStrictEqual([{ type: 'selection' }]);
			expect(selectionEntries(state).at(-1)).toStrictEqual({
				entry: 'pkg/locale',
				exports: ['enUS', 'ja'],
			});
			expect(describeRows(state).at(-1)).toBe('# ./locale');
			expect(press(state, ' ')).toStrictEqual([{ type: 'selection' }]);
			expect(selectionEntries(state)).toStrictEqual([{
				entry: 'pkg',
				exports: ['add'],
			}]);
		});

		test('can cancel select all during discovery without loading the section twice', () => {
			const state = createState();
			expect(press(state, '\t  ')).toStrictEqual([
				{ type: 'none' },
				{
					type: 'discover',
					subpath: './fp',
				},
				{ type: 'none' },
			]);
			finishLoad(state, './fp', {
				status: 'loaded',
				exports: ['a', 'b'],
			});
			expect(selectionEntries(state)).toStrictEqual([]);
		});

		test('retries a failed discovery', () => {
			const state = createState();
			press(state, '\t\t\r');
			finishLoad(state, './locale', {
				status: 'error',
				message: 'Cannot bundle',
			});
			expect(describeRows(state).at(-1)).toBe('! Cannot bundle');
			expect(press(state, '\r')).toStrictEqual([{
				type: 'discover',
				subpath: './locale',
			}]);
		});

		test('filters subpaths and loaded exports, then clears with Escape', () => {
			const state = createState();
			press(state, `${keys.right}/loc`);
			expect(state.editingFilter).toBe(true);
			expect(describeRows(state)).toStrictEqual(['# ./locale']);
			expect(state.focus).toStrictEqual({
				subpath: './locale',
				name: undefined,
			});

			// Matching exports in loaded sections stay reachable
			press(state, '\u007F\u007F\u007Fday');
			expect(describeRows(state)).toStrictEqual(['# .', 'addDays']);
			press(state, '\r');
			expect(state.editingFilter).toBe(false);
			press(state, keys.down);
			expect(state.focus.name).toBe('addDays');
			// Typed `q` is filter text while editing, not quit
			expect(press(state, '/q')).toStrictEqual([{ type: 'none' }, { type: 'none' }]);
			press(state, 'm');
			expect(state.filter).toBe('dayqm');
			expect(state.minify).toBe(true);
			expect(describeRows(state)).toStrictEqual([]);

			press(state, '\u001B');
			expect(state.filter).toBe('');
			expect(describeRows(state)).toHaveLength(5);
			expect(state.focus.name).toBe('addDays');
			expect(press(state, 'q\u0003')).toStrictEqual([{ type: 'finish' }, { type: 'abort' }]);
		});

		test('renders a fixed frame that keeps focus in view and strips control characters', () => {
			const exports = Array.from({ length: 60 }, (_, index) => `export${index}`);
			exports[59] = 'evil\u001B[2J';
			const state = createPickerState(['.'], {
				subpath: '.',
				packageName: 'pkg',
				exports,
			});
			const size = {
				width: 50,
				viewportHeight: 4,
			};
			// End reaches the last row; the goal column picks its first cell
			press(state, `\u001B[F${keys.right}${keys.right}`, size);
			expect(state.focus.name).toBe('evil\u001B[2J');
			const rows = computeLayout(state, size.width);
			ensureVisible(state, rows, size.viewportHeight);
			const frame = renderFrame({
				state,
				rows,
				width: size.width,
				height: 11,
				title: 'pkg\u0007',
				measurement: {
					status: 'done',
					sizes: {
						size: 2048,
						sizeGzip: 512,
					},
				},
			}).map(line => ansis.strip(line));

			expect(frame).toHaveLength(11);
			expect(frame.every(line => line.length <= size.width)).toBe(true);
			// eslint-disable-next-line no-control-regex
			expect(frame.some(line => /[\u0000-\u001F]/.test(line))).toBe(false);
			expect(frame[0]).toContain('pkg?');
			expect(frame.slice(2, 6).join('\n')).toContain('evil?[2J');
			expect(frame[7]).toMatch(/Total +2 kB +minified$/);
			expect(frame[8]).toMatch(/gzip +512 B/);
			expect(frame[7].indexOf('B')).toBe(frame[8].indexOf('B'));

			// Resizing keeps the focused export and scrolls it into view
			const wide = computeLayout(state, 80);
			ensureVisible(state, wide, size.viewportHeight);
			expect(state.focus.name).toBe('evil\u001B[2J');
			const focusRow = wide.findIndex(row => row.kind === 'items' && row.cells.some(cell => cell.name === state.focus.name));
			expect(focusRow).toBeGreaterThanOrEqual(state.scrollTop);
			expect(focusRow).toBeLessThan(state.scrollTop + size.viewportHeight);
		});

		test('finishing immediately after select all waits for discovery and its measurement', async () => {
			const input = Object.assign(new PassThrough(), { setRawMode: () => {} });
			const output = new PassThrough();
			const discovery = Promise.withResolvers<{ exports: string[] }>();
			const build = Promise.withResolvers<BundleSizes>();
			const session = {
				name: 'pkg',
				discover: async (subpath: string) => (subpath === '.'
					? {
						exports: ['a'],
						subpaths: ['./sub'],
					}
					: discovery.promise),
				measureImports: () => build.promise,
			} as unknown as BundleSession;
			const picking = pickExports({
				session,
				subpath: '.',
				sizes: ['gzip'],
				title: 'pkg',
				input: input as unknown as ReadStream,
				output: output as unknown as WriteStream,
			});
			await tick();
			input.write('\t q');
			await tick();
			discovery.resolve({ exports: ['b', 'c'] });
			await tick();
			build.resolve({ size: 42 });
			expect(await picking).toStrictEqual({
				type: 'finish',
				minify: true,
				selection: [{
					entry: 'pkg/sub',
					exports: ['b', 'c'],
				}],
				sizes: { size: 42 },
			});
		});

		test('compares subpaths separately and measures the combined selection once', async () => {
			const input = Object.assign(new PassThrough(), { setRawMode: () => {} });
			const output = new PassThrough();
			let screen = '';
			output.on('data', (chunk: Buffer) => {
				screen = ansis.strip(chunk.toString());
			});
			const builds: string[] = [];
			const session = {
				name: 'pkg',
				discover: async () => ({
					exports: ['a', 'b'],
					subpaths: ['./sub'],
				}),
				measureImports: async (entries: {
					entry: string;
					exports: string[];
				}[]) => {
					const query = entries.map(item => `${item.entry}:${item.exports.join('')}`).join(' ');
					builds.push(query);
					if (entries.length > 1) {
						return { size: 15 };
					}
					return { size: entries[0].exports.length * 10 };
				},
			} as unknown as BundleSession;
			const picking = pickExports({
				session,
				subpath: '.',
				sizes: ['gzip'],
				title: 'pkg',
				input: input as unknown as ReadStream,
				output: output as unknown as WriteStream,
			});
			const waitFor = async (text: string) => {
				while (!screen.includes(text)) {
					await tick();
				}
			};
			await waitFor('0 B / 20 B');
			input.write(' ');
			await waitFor('10 B / 20 B');
			// Clear the last selection and reselect it in the same input chunk.
			input.write('  \t\r');
			await waitFor('pkg/sub  0 of 2 exports selected  0 B / 20 B');
			input.write(`${keys.down} `);
			await waitFor('pkg/sub  1 of 2 exports selected  10 B / 20 B');
			expect(screen).toContain('pkg  1 of 2 exports selected  10 B / 20 B');
			expect(screen).toMatch(/Total +15 B/);
			input.write('q');
			await picking;
			expect(builds).toStrictEqual(['pkg:ab', 'pkg:a', 'pkg:a', 'pkg/sub:ab', 'pkg:a pkg/sub:a', 'pkg/sub:a']);
		});

		test('coalesces measurements, ignores stale results, and drains before returning', async () => {
			const rawMode: boolean[] = [];
			const input = Object.assign(new PassThrough(), {
				isTTY: true,
				setRawMode: (mode: boolean) => {
					rawMode.push(mode);
				},
			});
			let screen = '';
			const output = Object.assign(new PassThrough(), {
				columns: 60,
				rows: 12,
			});
			output.on('data', (chunk: Buffer) => {
				screen += chunk.toString();
			});
			const calls: {
				minify: boolean;
				entries: { exports: string[] }[];
				resolve: (sizes: BundleSizes) => void;
			}[] = [];
			const session = {
				name: 'pkg',
				discover: async () => ({
					entry: 'pkg',
					exports: ['a', 'b', 'c'],
					subpaths: ['./sub'],
				}),
				measureImports: (entries: { exports: string[] }[], sizes: string[], minify: boolean) => {
					if (!sizes.length) {
						return Promise.resolve({ size: 12 });
					}
					const { promise, resolve } = Promise.withResolvers<BundleSizes>();
					calls.push({
						minify,
						entries,
						resolve,
					});
					return promise;
				},
			} as unknown as BundleSession;
			const waitFor = async (condition: () => boolean) => {
				while (!condition()) {
					await tick();
				}
			};

			const picking = pickExports({
				session,
				subpath: '.',
				sizes: ['gzip'],
				title: 'pkg@1',
				input: input as unknown as ReadStream,
				output: output as unknown as WriteStream,
			});
			await waitFor(() => ansis.strip(screen).includes('○ a'));
			expect(ansis.strip(screen)).toMatch(/▾ pkg\s/);
			expect(ansis.strip(screen)).toContain('▸ pkg/sub');

			input.write(' ');
			await waitFor(() => calls.length === 1);
			calls[0].resolve({
				size: 4,
				sizeGzip: 3,
			});
			await waitFor(() => ansis.strip(screen).includes('4 B  minified'));
			expect(ansis.strip(screen)).toContain('1 of 3 exports selected  4 B / 12 B');
			expect(calls[0].minify).toBe(true);
			screen = '';
			input.write(`${keys.right} `);
			await tick();
			expect(calls).toHaveLength(2);
			expect(ansis.strip(screen)).toContain('4 B  minified  …');
			expect(ansis.strip(screen)).toContain('2 of 3 exports selected  4 B… / 12 B');
			expect(ansis.strip(screen)).toMatch(/gzip +3 B/);
			// Deselect both exports and reselect all three during the pending build.
			input.write(` ${keys.left}  ${keys.right} ${keys.right} `);
			await waitFor(() => screen.includes('3 selected'));
			expect(calls).toHaveLength(2);

			// The build finishes for a stale selection, so it reruns once
			calls[1].resolve({ size: 1 });
			await waitFor(() => calls.length === 3);
			expect(calls[2].entries).toStrictEqual([{
				entry: 'pkg',
				exports: ['a', 'b', 'c'],
			}]);

			input.write('mq');
			await tick();
			// Quitting waits for the running build before the session can be disposed
			const raced = await Promise.race([picking, tick().then(() => 'pending')]);
			expect(raced).toBe('pending');
			expect(rawMode).toStrictEqual([true, false]);

			calls[2].resolve({ size: 1 });
			await waitFor(() => calls.length === 4);
			expect(calls[3].entries).toStrictEqual(calls[2].entries);
			expect(calls[3].minify).toBe(false);
			calls[3].resolve({
				size: 3,
				sizeGzip: 2,
			});
			expect(await picking).toStrictEqual({
				type: 'finish',
				minify: false,
				selection: [{
					entry: 'pkg',
					exports: ['a', 'b', 'c'],
				}],
				sizes: {
					size: 3,
					sizeGzip: 2,
				},
			});
			expect(screen.endsWith('\u001B[?1049l')).toBe(true);
			expect(ansis.strip(screen)).not.toContain('1 B  minified');
		});
	});
};
