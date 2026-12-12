import fsp from 'node:fs/promises';
import { stripVTControlCharacters } from 'node:util';
import { describe, test, expect } from 'manten';
import { createFixture } from 'fs-fixture';
import { pkgSizeCli } from '../utils/pkg-size.js';
import { definePackageJson } from '../utils/package-json.js';

export default () => {
	describe('CLI', () => {
		describe('General', () => {
			test('externalizes Node built-ins but rejects missing packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'node-only',
						version: '1.0.0',
						exports: {
							'.': './index.mjs',
							'./missing': './missing.mjs',
							'./native': './native.mjs',
						},
					}),
					'index.mjs': 'export { readFile } from "node:fs"; export { join } from "path";',
					'missing.mjs': 'import "missing-package";',
					'native.mjs': 'import "./binding.node";',
					'binding.node': Buffer.from([255]),
				});
				const whole = await pkgSizeCli(fixture.path, ['bundle', '-p', 'npm', '--json']);
				const bundle = JSON.parse(whole.stdout);
				expect(bundle.exports).toEqual(['join', 'readFile']);
				expect(bundle.externalImports).toEqual(['node:fs', 'path']);
				expect(bundle.size).toBeGreaterThan(0);
				expect(bundle.sizeGzip).toBeGreaterThan(0);
				expect(bundle).not.toHaveProperty('sizeBrotli');
				const result = await pkgSizeCli(fixture.path, ['bundle', './/missing', '-p', 'npm', '--json']);
				expect('exitCode' in result && result.exitCode).toBe(1);
				expect(result.stdout).toBe('');
				expect(result.stderr).toContain('could not resolve "missing-package"');
				const native = await pkgSizeCli(fixture.path, ['bundle', './/native', '-p', 'npm', '--json']);
				expect(native.stdout).toBe('');
				expect(native.stderr).toContain('native Node.js addon "binding.node"');
			});

			test('bundles selected imports together and checks Markdown without writing', async () => {
				const marker = '<!-- pkg-size bundle .{a} .//sub{b} -p npm -->';
				const end = '<!-- /pkg-size -->';
				const example = '```md\n<!-- pkg-size example -->unchanged<!-- /pkg-size -->\n```';
				const source = `Start ${marker}?${end} and ${marker}?${end}.\n${example}\n`;
				const guide = `Ignore \`<!-- pkg-size example -->unchanged${end}\`.\n\n    <!-- pkg-size example -->unchanged${end}\n\nSize: ${marker}?${end}\n`;
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'local-test',
						version: '1.0.0',
						exports: {
							'.': {
								import: './index.js',
								require: './missing.cjs',
							},
							'./*': './entries/*.js',
							'./private': null,
						},
					}),
					'index.js': `export default "${'z'.repeat(1000)}"; export const a = 1;`,
					'entries/sub.js': 'export const b = 2;',
					'entries/private.js': 'export const hidden = 3;',
					'README.md': source,
					'guide.md': guide,
				});
				const run = (...args: string[]) => pkgSizeCli(fixture.path, args);
				const discovery = await run('exports', '.', '-p', 'npm', '--json');
				expect(JSON.parse(discovery.stdout)).toEqual({
					entry: 'local-test',
					exports: ['a', 'default'],
					subpaths: ['./sub'],
				});
				const selected = await run('bundle', '.{a}', './/sub{b}', '-p', 'npm', '--json');
				const result = JSON.parse(selected.stdout);
				expect(result.entries).toEqual([
					{
						entry: 'local-test',
						exports: ['a'],
					},
					{
						entry: 'local-test/sub',
						exports: ['b'],
					},
				]);
				expect(result.size).toBeLessThan(100);
				expect(result.modules).toEqual([
					{
						path: 'local-test/index.js',
						originalSize: Buffer.byteLength(`export default "${'z'.repeat(1000)}"; export const a = 1;`),
						renderedSize: Buffer.byteLength('const a = 1;\n'),
						renderedExports: ['a'],
					},
					{
						path: 'local-test/entries/sub.js',
						originalSize: Buffer.byteLength('export const b = 2;'),
						renderedSize: Buffer.byteLength('const b = 2;\n'),
						renderedExports: ['b'],
					},
				]);
				expect(result.sizeGzip).toBeGreaterThan(0);
				expect(result).not.toHaveProperty('sizeBrotli');
				const raw = await run('bundle', '.{a}', './/sub{b}', '-p', 'npm', '--size', 'raw', '--json');
				expect(JSON.parse(raw.stdout)).toEqual({
					entries: result.entries,
					externalImports: [],
					modules: result.modules,
					size: result.size,
				});
				const interactive = await pkgSizeCli(fixture.path, ['bundle', '.', '-i', '-p', 'npm', '--size', 'brotli'], '1\ncd ./sub\n1\n1\ncd .\n1\nq\n');
				expect(interactive.stdout).toContain(`.:a, ./sub:b\n${result.size} B minified`);
				expect(interactive.stdout).toContain(' Brotli');
				expect(interactive.stdout).not.toContain(' gzip');
				expect(interactive.stdout).toContain('No exports selected');
				const missing = await run('bundle', '.{missing}', '-p', 'npm');
				expect(missing.stderr).toContain('"missing" is not exported');
				const unknownFlag = await run('bundle', '.{a}', '--exports', 'a', '-p', 'npm');
				expect(unknownFlag.stderr).toContain('Unknown flag');
				const files = ['README.md', 'guide.md'];
				const read = () => Promise.all(files.map(file => fsp.readFile(`${fixture.path}/${file}`, 'utf8')));
				const missingFiles = await run('markdown');
				expect('exitCode' in missingFiles).toBe(true);
				const stale = await run('markdown', ...files, '--check');
				expect(stale.stderr).toContain('Stale measurements in README.md, guide.md');
				expect(await read()).toEqual([source, guide]);
				const update = await run('markdown', ...files);
				expect('exitCode' in update).toBe(false);
				expect(await read()).toEqual([source, guide].map(text => text.replaceAll('?', `${result.size} B`)));
				const check = await run('markdown', ...files, '--check');
				expect('exitCode' in check).toBe(false);
			}, 30_000);

			test('bundles multiple local packages in one query, resolving names from their own manifests', async () => {
				await using fixture = await createFixture({
					// Named so argument order (root, then pkg) is the reverse of
					// alphabetical name order (aaa-pkg, then zzz-root): a correct
					// mapping can't rely on dependency insertion/sort order.
					'package.json': definePackageJson({
						name: 'zzz-root',
						version: '1.0.0',
					}),
					'index.js': 'export const rootValue = 1; export default 42;',
					'pkg/package.json': definePackageJson({
						name: 'aaa-pkg',
						version: '1.0.0',
					}),
					'pkg/index.js': 'export const pkgValue = 2; export default 43;',
				});
				const run = (...args: string[]) => pkgSizeCli(fixture.path, args);
				const result = await run('bundle', '.{rootValue}', './pkg{pkgValue}', '-p', 'npm', '--json');
				const json = JSON.parse(result.stdout);
				expect(json.entries).toEqual(
					expect.arrayContaining([
						{
							entry: 'zzz-root',
							exports: ['rootValue'],
						},
						{
							entry: 'aaa-pkg',
							exports: ['pkgValue'],
						},
					]),
				);
				expect(json.entries).toHaveLength(2);
				const whole = await run('bundle', 'file:.', './pkg', '-p', 'npm', '--json');
				const explicit = await run('bundle', '.{default,rootValue}', './pkg{default,pkgValue}', '-p', 'npm', '--json');
				expect(JSON.parse(whole.stdout)).toEqual(JSON.parse(explicit.stdout));
			}, 30_000);

			test('repeated selections for the same subpath merge, and a whole selection wins', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'merge-test',
						version: '1.0.0',
					}),
					'index.js': 'export const a = 1; export const b = 2;',
				});
				const run = (...args: string[]) => pkgSizeCli(fixture.path, args);
				const merged = await run('bundle', '.{a}', '.{b}', '-p', 'npm', '--json');
				const mergedJson = JSON.parse(merged.stdout);
				expect(mergedJson.exports.sort()).toEqual(['a', 'b']);
				const wholeWins = await run('bundle', '.{a}', '.', '-p', 'npm', '--json');
				const wholeJson = JSON.parse(wholeWins.stdout);
				expect(wholeJson.exports.sort()).toEqual(['a', 'b']);
			}, 30_000);

			test('rejects malformed, conflicting, and empty bundle selectors', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'error-test',
						version: '1.0.0',
					}),
					'index.js': 'export const a = 1;',
				});
				const run = (...args: string[]) => pkgSizeCli(fixture.path, ['bundle', ...args, '-p', 'npm']);
				const emptyBraces = await run('date-fns{}');
				expect(emptyBraces.stderr).toContain('Malformed bundle selector');
				const trailingComma = await run('date-fns{a,}');
				expect(trailingComma.stderr).toContain('Malformed bundle selector');
				const emptyModule = await run('{a}');
				expect(emptyModule.stderr).toContain('Malformed bundle selector');
				const emptySelector = await run('');
				expect(emptySelector.stderr).toContain('Empty bundle selector');
				const conflictingVersions = await run('date-fns@4.1.0{format}', 'date-fns@4.2.0{parse}');
				expect(conflictingVersions.stderr).toContain('Conflicting versions for date-fns');
			});

			test('Markdown bundle marker shares the CLI selector parser', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'markdown-test',
						version: '1.0.0',
					}),
					'index.js': 'export const a = 1;',
					'sub/package.json': '{}',
					'sub/index.js': 'export const b = 2;',
					'README.md': 'Size: <!-- pkg-size bundle .{a} .//sub{b} -p npm -->?<!-- /pkg-size -->',
					'malformed.md': 'Size: <!-- pkg-size bundle .{} -p npm -->?<!-- /pkg-size -->',
					'rejected-flag.md': 'Size: <!-- pkg-size bundle .{a} --subpath ./sub -p npm -->?<!-- /pkg-size -->',
					'wrong-operation-flag.md': 'Size: <!-- pkg-size install . --size gzip -->?<!-- /pkg-size -->',
				});
				const run = (...args: string[]) => pkgSizeCli(fixture.path, args);
				const cli = await run('bundle', '.{a}', './/sub{b}', '-p', 'npm', '--json');
				const { size: cliSize, sizeGzip } = JSON.parse(cli.stdout);
				const compressed = await run('bundle', '.{a}', './/sub{b}', '-p', 'npm', '--size', 'brotli', '--json');
				const brotli = JSON.parse(compressed.stdout);
				expect(brotli.sizeBrotli).toBeGreaterThan(0);
				expect(brotli).not.toHaveProperty('sizeGzip');
				const marker = (size: string, value = '?') => `<!-- pkg-size bundle .{a} .//sub{b} -p npm --size ${size} -->${value}<!-- /pkg-size -->`;
				await fsp.writeFile(`${fixture.path}/sizes.md`, `${marker('gzip')} ${marker('brotli')}`);
				await run('markdown', 'README.md', 'sizes.md');
				expect(await fsp.readFile(`${fixture.path}/sizes.md`, 'utf8')).toBe(`${marker('gzip', `${sizeGzip} B`)} ${marker('brotli', `${brotli.sizeBrotli} B`)}`);
				expect(await fsp.readFile(`${fixture.path}/README.md`, 'utf8')).toBe(`Size: <!-- pkg-size bundle .{a} .//sub{b} -p npm -->${cliSize} B<!-- /pkg-size -->`);
				const malformed = await run('markdown', 'malformed.md');
				expect(malformed.stderr).toContain('Malformed bundle selector');
				const rejectedFlag = await run('markdown', 'rejected-flag.md');
				expect(rejectedFlag.stderr).toContain("Unknown option '--subpath'");
				const wrongOperationFlag = await run('markdown', 'wrong-operation-flag.md');
				expect(wrongOperationFlag.stderr).toContain('Unexpected option for install: --size');
			}, 30_000);

			test('Markdown counts nested and scoped packages but skips package manager metadata', async () => {
				await using fixture = await createFixture({
					'node_modules/@scope/a/index.js': 'abc',
					'node_modules/@scope/a/node_modules/b/index.js': 'de',
					'node_modules/.pnpm/c@1/node_modules/c/index.js': 'fg',
					'node_modules/.modules.yaml': 'ignored',
					'node_modules/@scope/a/node_modules/.bin/b': 'ignored',
					'sizes.md': '<!-- pkg-size analyze . -->?<!-- /pkg-size -->',
				});
				await pkgSizeCli(fixture.path, ['markdown', 'sizes.md']);
				expect(await fsp.readFile(`${fixture.path}/sizes.md`, 'utf8')).toBe('<!-- pkg-size analyze . -->7 B<!-- /pkg-size -->');
			});

			test('Markdown keeps tarball and file totals distinct across files', async () => {
				const marker = (options: string, value = '?') => `<!-- pkg-size publish ./pkg${options} -->${value}<!-- /pkg-size -->`;
				const manifest = definePackageJson({
					name: 'sample',
					version: '1.0.0',
				});
				const source = 'export default 1;';
				await using fixture = await createFixture({
					'pkg/package.json': manifest,
					'pkg/index.js': source,
					'sizes.md': `${marker('')} ${marker(' --size raw')}`,
					'gzip.md': marker(' --size gzip'),
				});
				const publish = await pkgSizeCli(fixture.path, ['publish', './pkg', '--size', 'gzip', '--json']);
				const { files, tarballSize } = JSON.parse(publish.stdout);
				const total = files[0].sizeGzip + files[1].sizeGzip;
				await pkgSizeCli(fixture.path, ['markdown', 'sizes.md', 'gzip.md']);
				expect(await fsp.readFile(`${fixture.path}/sizes.md`, 'utf8')).toBe(`${marker('', `${tarballSize} B`)} ${marker(' --size raw', `${manifest.length + source.length} B`)}`);
				expect(await fsp.readFile(`${fixture.path}/gzip.md`, 'utf8')).toBe(marker(' --size gzip', `${total} B`));
			});

			test('install . measures only published files without lifecycle scripts', async () => {
				const manifest = definePackageJson({
					name: 'local-test',
					version: '1.0.0',
					files: ['index.js'],
					scripts: {
						prepack: 'exit 1',
						prepare: 'exit 1',
						postinstall: 'exit 1',
					},
				});
				await using fixture = await createFixture({
					'package.json': manifest,
					'index.js': 'export default 1',
					'ignored.txt': 'not published',
				});
				const result = await pkgSizeCli(fixture.path, ['install', '.', '-p', 'npm', '--json']);
				expect('exitCode' in result).toBe(false);
				expect(JSON.parse(result.stdout).totalSize).toBe(Buffer.byteLength(manifest) + 16);
			}, 30_000);

			test('shows help with --help', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['--help']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('pkg-size');
				expect(result.stdout).toContain('publish');
				expect(result.stdout).toContain('install');
				expect(result.stdout).toContain('analyze');
			});

			test('shows version with --version', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['--version']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toMatch(/\d+\.\d+\.\d+/);
			});

			test('shows publish help with publish --help', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--help']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('--size');
				expect(result.stdout).toContain('--sort-by');
				expect(result.stdout).toContain('--json');
			});

			test('shows analyze help with human-readable --sort-by default', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--help']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('(default: "size:desc,name:asc")');
			});

			test('shows install help with human-readable --sort-by default', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', '--help']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('(default: "size:desc,name:asc")');
			});

			test('shows help when no subcommand provided', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, []);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('pkg-size');
				expect(result.stdout).toContain('publish');
				expect(result.stdout).toContain('install');
				expect(result.stdout).toContain('analyze');
			});

			test('shows help when invalid subcommand provided', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['invalid-command']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('pkg-size');
				expect(result.stdout).toContain('publish');
				expect(result.stdout).toContain('install');
				expect(result.stdout).toContain('analyze');
			});
		});

		describe('Error handling', () => {
			test('invalid --sort-by property', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--sort-by=invalid']);

				expect('exitCode' in result).toBe(true);
				if ('exitCode' in result) {
					expect(result.exitCode).toBe(1);
					expect(result.stderr).toBe('Error: Flag "--sort-by": Invalid sort property: "invalid". Must be: name, version, size, license, author, dependencySize, dependencyCount, level');
				}
			});

			test('invalid --sort-by direction', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--sort-by=size:up']);

				expect('exitCode' in result).toBe(true);
				if ('exitCode' in result) {
					expect(result.exitCode).toBe(1);
					expect(result.stderr).toBe('Error: Flag "--sort-by": Invalid sort direction: "up". Must be: asc, desc');
				}
			});

			test('invalid --group-by value', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=invalid']);

				expect('exitCode' in result).toBe(true);
				if ('exitCode' in result) {
					expect(result.exitCode).toBe(1);
					expect(result.stderr).toBe('Error: Flag "--group-by": Invalid group: "invalid". Must be: scope, license, author, level');
				}
			});

			test('invalid --size value', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--size=invalid']);

				expect('exitCode' in result).toBe(true);
				if ('exitCode' in result) {
					expect(result.exitCode).toBe(1);
					expect(result.stderr).toBe('Error: Flag "--size": Invalid size type: "invalid". Must be: raw, gzip, or brotli');
				}
			});

			test('invalid --sort-by value for publish', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--sort-by=invalid']);

				expect('exitCode' in result).toBe(true);
				if ('exitCode' in result) {
					expect(result.exitCode).toBe(1);
					expect(result.stderr).toBe('Error: Flag "--sort-by": Invalid sort property: "invalid". Must be: name, size');
				}
			});

			test('invalid --package-manager value', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'lodash', '--package-manager=invalid']);

				expect('exitCode' in result).toBe(true);
				if ('exitCode' in result) {
					expect(result.exitCode).toBe(1);
					expect(result.stderr).toBe('Error: Flag "--package-manager": Invalid package manager: "invalid". Must be: npm, pnpm, or yarn');
				}
			});
		});

		describe('publish', () => {
			test('outputs package sizes', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'module.exports = 1;',
				});

				const result = await pkgSizeCli(fixture.path, ['publish']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('Files'); // Header shows file count
				expect(result.stdout).toContain('Tarball'); // Footer shows tarball size
				expect(result.stdout).toContain('index.js');
				expect(result.stdout).toContain('package.json');
			});

			test('supports --json flag', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packagePath).toBe(fixture.path);
				expect(typeof json.tarballSize).toBe('number');
				expect(Array.isArray(json.files)).toBe(true);
			});

			test('supports --size=gzip flag', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--size=gzip', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const indexFile = json.files.find((file: { path: string }) => file.path === 'index.js');
				// Only gzip is calculated when --size=gzip
				expect(indexFile.size).toBe(0);
				expect(indexFile.sizeGzip).toBeGreaterThan(0);
				expect(indexFile.sizeBrotli).toBe(0);
			});

			test('supports --size=brotli flag', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--size=brotli', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const indexFile = json.files.find((file: { path: string }) => file.path === 'index.js');
				// Only brotli is calculated when --size=brotli
				expect(indexFile.size).toBe(0);
				expect(indexFile.sizeGzip).toBe(0);
				expect(indexFile.sizeBrotli).toBeGreaterThan(0);
			});

			test('--size=raw is the default (no compression calculated)', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const indexFile = json.files.find((file: { path: string }) => file.path === 'index.js');
				expect(indexFile.size).toBeGreaterThan(0);
				expect(indexFile.sizeGzip).toBe(0);
				expect(indexFile.sizeBrotli).toBe(0);
			});

			test('supports -i/--ignore-files flag', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'main',
					'types.d.ts': 'types',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--ignore-files', '*.d.ts', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const typesFile = json.files.find((file: { path: string }) => file.path === 'types.d.ts');
				expect(typesFile).toBeUndefined();
			});

			test('accepts package path as argument', async () => {
				await using fixture = await createFixture({
					subdir: {
						'package.json': definePackageJson({
							name: 'subdir-package',
							version: '1.0.0',
						}),
						'index.js': 'content',
					},
				});

				const subdirPath = `${fixture.path}/subdir`;
				const result = await pkgSizeCli(fixture.path, ['publish', subdirPath, '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packagePath).toBe(subdirPath);
			});

			test('supports -s/--sort-by flag for size sorting', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'small.js': 'x',
					'large.js': 'x'.repeat(100),
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--sort-by', 'size', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const jsFiles = json.files.filter((file: { path: string }) => file.path.endsWith('.js'));
				// Files should be sorted by size descending (large first)
				expect(jsFiles[0].path).toBe('large.js');
				expect(jsFiles[1].path).toBe('small.js');
			});

			test('supports --sort-by name for alphabetical sorting', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'zebra.js': 'content',
					'alpha.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--sort-by', 'name', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const jsFiles = json.files.filter((file: { path: string }) => file.path.endsWith('.js'));
				// Files should be sorted alphabetically
				expect(jsFiles[0].path).toBe('alpha.js');
				expect(jsFiles[1].path).toBe('zebra.js');
			});

			test('--sort-by size sorts by selected size type', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'small.js': 'x',
					'large.js': 'x'.repeat(100),
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--size=gzip', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const jsFiles = json.files.filter((file: { path: string }) => file.path.endsWith('.js'));
				// Files should be sorted by size descending (large first)
				expect(jsFiles[0].path).toBe('large.js');
				expect(jsFiles[1].path).toBe('small.js');
			});

			test('uses cwd when no path specified', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packagePath).toBe(fixture.path);
			});

			test('displays totals row', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'a.js': 'content',
					'b.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish']);

				expect('exitCode' in result).toBe(false);
				// Output should show totals (underlined values in the table)
				expect(result.stdout).toContain('a.js');
				expect(result.stdout).toContain('b.js');
			});

			test('shows warning for private packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
						private: true,
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('Warning: This package is marked private in package.json.');
			});

			test('does not show warning for public packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).not.toContain('Warning: This package is marked private in package.json.');
			});

			test('includes privatePackage in JSON output for private packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
						private: true,
					}),
					'index.js': 'content',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.privatePackage).toBe(true);
			});

			test('handles package with only package.json', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.files.length).toBe(1);
				expect(json.files[0].path).toBe('package.json');
			});

			test('handles empty files array in package.json', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
						files: [],
					}),
					'index.js': 'should be excluded',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.files.length).toBe(1);
				expect(json.files[0].path).toBe('package.json');
			});

			test('handles .npmignore that excludes all files', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					'index.js': 'content',
					'.npmignore': '*\n!package.json',
				});

				const result = await pkgSizeCli(fixture.path, ['publish', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.files.length).toBe(1);
				expect(json.files[0].path).toBe('package.json');
			});

			test('errors on corrupt package.json', async () => {
				await using fixture = await createFixture({
					'package.json': '{ invalid json }',
				});

				const result = await pkgSizeCli(fixture.path, ['publish']);
				const packageJsonPath = `${fixture.path}/package.json`;

				expect('exitCode' in result).toBe(true);
				if ('exitCode' in result) {
					expect(result.exitCode).toBe(1);
					expect(result.stderr).toContain(`Failed to parse ${packageJsonPath}:`);
				}
			});
		});

		describe('install', () => {
			test('supports --package-manager flag with npm', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'npm', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packageManager).toBe('npm');
				expect(json.packages.length).toBeGreaterThan(0);
				expect(json.totalSize).toBeGreaterThan(0);
			}, 30_000);

			test('supports --package-manager flag with pnpm', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				expect(json.packageManager).toBe('pnpm');
				expect(json.totalSize).toBeGreaterThan(0);
				expect(json.installTime).toBeGreaterThan(0);
				expect(json.packages).toHaveLength(2);

				const isOdd = json.packages.find((p: { name: string }) => p.name === 'is-odd');
				const isNumber = json.packages.find((p: { name: string }) => p.name === 'is-number');

				expect(isOdd).toBeDefined();
				expect(isOdd.installedBy).toEqual([]);

				expect(isNumber).toBeDefined();
				expect(isNumber.installedBy).toEqual([
					{
						name: 'is-odd',
						version: expect.any(String),
					},
				]);
			}, 30_000);

			test('supports --package-manager flag with yarn', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'yarn', '--json']);

				// Skip test if yarn is not installed in the environment
				if ('exitCode' in result && (result.stderr.includes('Command failed') || result.stderr.includes('spawn yarn ENOENT'))) {
					return;
				}

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packageManager).toBe('yarn');
				expect(json.packages.length).toBeGreaterThan(0);
			}, 60_000);

			test('handles scoped packages correctly', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				// @sindresorhus/is is a small scoped package
				const result = await pkgSizeCli(fixture.path, ['install', '@sindresorhus/is', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				// Verify we found the scoped package
				const scopedPkg = json.packages.find((p: { name: string }) => p.name === '@sindresorhus/is');
				expect(scopedPkg).toBeDefined();
				expect(scopedPkg.size).toBeGreaterThan(0);
			}, 30_000);

			test('sorts packages by name', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--sort-by', 'name', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				const names = json.packages.map((p: { name: string }) => p.name);
				// is-number comes before is-odd alphabetically
				expect(names).toEqual(['is-number', 'is-odd']);
			}, 30_000);

			test('renders human readable table', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).not.toContain('{');
				// Header shows total size and package count
				expect(result.stdout).toContain('Packages');
				expect(result.stdout).toContain('is-odd');
			}, 30_000);

			test('npm and pnpm report same packages and similar sizes', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const npmResult = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'npm', '--json']);
				const pnpmResult = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--json'], undefined, {
					pnpm_config_virtual_store_type: 'global',
					pnpm_config_enable_global_virtual_store: 'true',
				});

				expect('exitCode' in npmResult).toBe(false);
				expect('exitCode' in pnpmResult).toBe(false);

				const npmJson = JSON.parse(npmResult.stdout);
				const pnpmJson = JSON.parse(pnpmResult.stdout);

				// Both should report the same packages (is-odd + is-number)
				expect(npmJson.packages.length).toBe(2);
				expect(pnpmJson.packages.length).toBe(2);

				expect(npmJson.packages.some((p: { name: string }) => p.name === 'is-odd')).toBe(true);
				expect(npmJson.packages.some((p: { name: string }) => p.name === 'is-number')).toBe(true);
				expect(pnpmJson.packages.some((p: { name: string }) => p.name === 'is-odd')).toBe(true);
				expect(pnpmJson.packages.some((p: { name: string }) => p.name === 'is-number')).toBe(true);

				// Sizes should be identical
				const npmIsOdd = npmJson.packages.find((p: { name: string }) => p.name === 'is-odd');
				const pnpmIsOdd = pnpmJson.packages.find((p: { name: string }) => p.name === 'is-odd');
				expect(pnpmIsOdd.size).toBe(npmIsOdd.size);

				// Total sizes should be identical
				expect(pnpmJson.totalSize).toBe(npmJson.totalSize);
			}, 60_000);

			test('npm install shows transitive dependencies with --verbose', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'npm', '--verbose']);

				expect('exitCode' in result).toBe(false);
				// Should show "Installed by:" for transitive dependency
				expect(result.stdout).toContain('Installed by:');
				// is-number is a dependency of is-odd
				expect(result.stdout).toContain('is-odd');
				expect(result.stdout).toContain('is-number');
			}, 30_000);

			test('npm install JSON includes path array for transitive deps', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'npm', '--verbose', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				const isOdd = json.packages.find((p: { name: string }) => p.name === 'is-odd');
				const isNumber = json.packages.find((p: { name: string }) => p.name === 'is-number');

				expect(isOdd.installedBy).toEqual([]);
				expect(isNumber.installedBy).toEqual([
					{
						name: 'is-odd',
						version: expect.any(String),
					},
				]);
			}, 30_000);

			test('pnpm install shows transitive dependencies with --verbose', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--verbose']);

				expect('exitCode' in result).toBe(false);
				// Should show "Installed by:" for transitive dependency
				expect(result.stdout).toContain('Installed by:');
				expect(result.stdout).toContain('is-odd');
				expect(result.stdout).toContain('is-number');
			}, 30_000);

			test('pnpm install JSON includes path array for transitive deps', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				const isOdd = json.packages.find((p: { name: string }) => p.name === 'is-odd');
				const isNumber = json.packages.find((p: { name: string }) => p.name === 'is-number');

				expect(isOdd.installedBy).toEqual([]);
				expect(isNumber.installedBy).toEqual([
					{
						name: 'is-odd',
						version: expect.any(String),
					},
				]);
			}, 30_000);

			test('without --verbose hides dependency paths and empty lines', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm']);

				expect('exitCode' in result).toBe(false);
				// Should NOT show "Installed by:" without verbose
				expect(result.stdout).not.toContain('Installed by:');
				// Should show package names
				expect(result.stdout).toContain('is-odd');
				expect(result.stdout).toContain('is-number');
				// Should NOT have consecutive empty lines between packages
				expect(result.stdout).not.toMatch(/is-odd[^\n]*\n\n[^\n]*is-number/);
				expect(result.stdout).not.toMatch(/is-number[^\n]*\n\n[^\n]*is-odd/);
			}, 30_000);

			test('--verbose shows dependency paths on separate line with empty lines between packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--verbose']);

				expect('exitCode' in result).toBe(false);
				// Should show "Installed by:" for dependency path
				expect(result.stdout).toContain('Installed by:');
				// Should have empty lines between packages (verbose mode)
				// The output has empty rows between package entries
				const lines = result.stdout.split('\n');
				const packageLines = lines.filter(line => line.includes('is-odd') || line.includes('is-number'));
				expect(packageLines.length).toBeGreaterThanOrEqual(2);
			}, 30_000);

			test('--verbose shows author and license information', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'test-pkg': {
							'package.json': definePackageJson({
								name: 'test-pkg',
								version: '1.0.0',
								author: 'Test Author',
								license: 'MIT',
							}),
							'index.js': 'module.exports = 1;',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--verbose']);

				expect('exitCode' in result).toBe(false);
				// Should show "by" and author name
				expect(result.stdout).toContain('by');
				expect(result.stdout).toContain('Test Author');
				// Should show license
				expect(result.stdout).toContain('MIT');
			});

			test('without --verbose hides author and license information', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'test-pkg': {
							'package.json': definePackageJson({
								name: 'test-pkg',
								version: '1.0.0',
								author: 'Test Author',
								license: 'MIT',
							}),
							'index.js': 'module.exports = 1;',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze']);

				expect('exitCode' in result).toBe(false);
				// Should NOT show author info without verbose
				expect(result.stdout).not.toContain('Test Author');
				// Should NOT show license without verbose (check for MIT not preceded by test-pkg)
				expect(result.stdout).not.toMatch(/\bby\b/);
			});

			/**
			 * Non-verbose install output format documentation:
			 *
			 * Line 1: (empty)
			 * Line 2: "Installing with <pm>..." (progress message)
			 * Line 3: "Completed in Xms" (completion time)
			 * Line 4: (empty)
			 * Line 5: <total size>  <package count> Packages
			 * Line 6: (empty separator)
			 * Line 7: <size>  <package-a name+version>
			 * Line 8: <size>  <package-b name+version>
			 * Line 9: (empty at end)
			 *
			 * Key: packages on consecutive lines, NO empty lines between them
			 */
			test('non-verbose install output: packages on consecutive lines without empty lines', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--sort-by', 'name']);

				expect('exitCode' in result).toBe(false);

				const lines = result.stdout.split('\n');

				// Line 0: empty (leading newline)
				expect(lines[0]).toBe('');

				// Line 1: progress message "Installing with pnpm..."
				expect(lines[1]).toContain('Installing with pnpm');

				// Line 2: completion time "Completed in Xms"
				expect(lines[2]).toContain('Completed in');

				// Line 3: empty separator after progress messages
				expect(lines[3]).toBe('');

				// Line 4: header with total size and package count
				expect(lines[4]).toMatch(/\d.*2 Packages/);

				// Line 5: empty separator after header
				expect(lines[5]).toBe('');

				// Lines 6-7: packages on consecutive lines (no empty lines between them)
				// is-number comes before is-odd alphabetically
				expect(lines[6]).toContain('is-number');
				expect(lines[7]).toContain('is-odd');

				// Line 8: trailing empty line
				expect(lines[8]).toBe('');

				// Total lines: exactly 9
				expect(lines.length).toBe(9);
			}, 30_000);

			/**
			 * Verbose install output format documentation:
			 *
			 * Line 1: (empty)
			 * Line 2: "Installing with <pm>..." (progress message)
			 * Line 3: "Completed in Xms" (completion time)
			 * Line 4: (empty)
			 * Line 5: <total size>  <package count> Packages
			 * Line 6: (empty separator)
			 * --- Package 1 block (is-number, transitive dep) ---
			 * Line 7: <percentage>  <is-number name+version+links>
			 * Line 8: <size>        <path>
			 * Line 9:               Installed by: is-odd v<version>
			 * Line 10:              Dependencies: 0
			 * --- Empty line between packages ---
			 * Line 11: (empty)
			 * --- Package 2 block (is-odd, direct dep) ---
			 * Line 12: <percentage>  <is-odd name+version+links>
			 * Line 13: <size>        <path>
			 * Line 14:              Installed by: package.json
			 * Line 15:              Dependencies: 1 (Xkb)
			 * Line 16: (empty at end)
			 *
			 * Key: 4 lines per package, empty line ONLY between packages (not within)
			 */
			test('verbose install output: 4 lines per package, empty lines only between packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--sort-by', 'name', '--verbose']);

				expect('exitCode' in result).toBe(false);

				const lines = result.stdout.split('\n');

				// Line 0: empty (leading newline)
				expect(lines[0]).toBe('');

				// Line 1: progress message "Installing with pnpm..."
				expect(lines[1]).toContain('Installing with pnpm');

				// Line 2: completion time "Completed in Xms"
				expect(lines[2]).toContain('Completed in');

				// Line 3: empty separator after progress messages
				expect(lines[3]).toBe('');

				// Line 4: header with total size and package count
				expect(lines[4]).toMatch(/\d.*2 Packages/);

				// Line 5: empty separator after header
				expect(lines[5]).toBe('');

				// --- Package 1 (is-number, transitive dep, comes first alphabetically) ---
				// Line 6: percentage + name/version
				expect(lines[6]).toContain('is-number');

				// Line 7: size + path
				expect(lines[7]).toContain('node_modules');

				// Line 8: "Installed by:" showing is-odd
				expect(lines[8]).toContain('Installed by:');
				expect(lines[8]).toContain('is-odd');

				// Line 9: Dependencies count
				expect(lines[9]).toContain('Dependencies:');

				// --- Empty line between packages ---
				// Line 10: empty separator between packages
				expect(lines[10]).toBe('');

				// --- Package 2 (is-odd, direct dep) ---
				// Line 11: percentage + name/version
				expect(lines[11]).toContain('is-odd');

				// Line 12: size + path
				expect(lines[12]).toContain('node_modules');

				// Line 13: "Installed by:" showing package.json (direct dep)
				expect(lines[13]).toContain('Installed by:');
				expect(lines[13]).toContain('package.json');

				// Line 14: Dependencies count
				expect(lines[14]).toContain('Dependencies:');

				// Line 15: trailing empty line
				expect(lines[15]).toBe('');

				// Total lines: exactly 16
				expect(lines.length).toBe(16);
			}, 30_000);

			/**
			 * Verbose install with transitive dependencies documentation:
			 *
			 * For is-odd -> is-number chain:
			 * - is-number shows "Installed by: is-odd v<version>" since it's transitive
			 * - is-odd shows "Installed by: package.json" since it's direct
			 */
			test('verbose install output: shows dependency path for transitive deps', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['install', 'is-odd', '--package-manager', 'pnpm', '--verbose']);

				expect('exitCode' in result).toBe(false);

				const lines = result.stdout.split('\n');

				// Find is-number line (transitive dep of is-odd)
				const isNumberLineIndex = lines.findIndex(line => line.includes('is-number') && !line.includes('Installed by'));
				expect(isNumberLineIndex).toBeGreaterThan(-1);

				// Next line shows path, line after that shows "Installed by:" with is-odd info
				expect(lines[isNumberLineIndex + 1]).toContain('node_modules');
				expect(lines[isNumberLineIndex + 2]).toContain('Installed by:');
				expect(lines[isNumberLineIndex + 2]).toContain('is-odd');

				// Find is-odd line (direct dep)
				const isOddLineIndex = lines.findIndex(
					line => line.includes('is-odd')
						&& !line.includes('is-number')
						&& !line.includes('Installed by'),
				);
				expect(isOddLineIndex).toBeGreaterThan(-1);

				// Next line shows path, line after shows "Installed by: package.json" (direct dep)
				expect(lines[isOddLineIndex + 1]).toContain('node_modules');
				expect(lines[isOddLineIndex + 2]).toContain('Installed by:');
				expect(lines[isOddLineIndex + 2]).toContain('package.json');
			}, 30_000);
		});

		describe('analyze', () => {
			test('analyzes existing node_modules', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'some-package': {
							'package.json': definePackageJson({
								name: 'some-package',
								version: '1.0.0',
							}),
							'index.js': 'module.exports = 1;',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				expect(json).toEqual({
					packages: [
						{
							name: 'some-package',
							version: '1.0.0',
							size: expect.any(Number),
							installedBy: [],
							level: 0,
							path: 'node_modules/some-package',
							dependencySize: 0,
							dependencyCount: 0,
							files: expect.arrayContaining([
								{
									path: 'package.json',
									size: expect.any(Number),
								},
								{
									path: 'index.js',
									size: expect.any(Number),
								},
							]),
						},
					],
					totalSize: expect.any(Number),
				});
			});

			test('renders human readable table', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'some-package': {
							'package.json': definePackageJson({
								name: 'some-package',
								version: '1.0.0',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze']);

				expect('exitCode' in result).toBe(false);
				// Header shows total size and package count
				expect(result.stdout).toContain('Package');
				expect(result.stdout).toContain('some-package');
			});

			test('sorts packages by name', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'zebra-pkg': {
							'package.json': definePackageJson({
								name: 'zebra-pkg',
								version: '1.0.0',
							}),
							'index.js': 'content',
						},
						'alpha-pkg': {
							'package.json': definePackageJson({
								name: 'alpha-pkg',
								version: '1.0.0',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--sort-by', 'name', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				const names = json.packages.map((p: { name: string }) => p.name);
				expect(names).toEqual(['alpha-pkg', 'zebra-pkg']);
			});

			test('handles scoped packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'@scope': {
							'scoped-pkg': {
								'package.json': definePackageJson({
									name: '@scope/scoped-pkg',
									version: '1.0.0',
								}),
								'index.js': 'content',
							},
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packages[0].name).toBe('@scope/scoped-pkg');
			});

			test('accepts path argument', async () => {
				await using fixture = await createFixture({
					subdir: {
						'package.json': definePackageJson({
							name: 'test-package',
							version: '1.0.0',
						}),
						node_modules: {
							'some-package': {
								'package.json': definePackageJson({
									name: 'some-package',
									version: '1.0.0',
								}),
								'index.js': 'content',
							},
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', `${fixture.path}/subdir`, '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packages[0].name).toBe('some-package');
			});

			test('returns empty packages array when no node_modules', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);
				expect(json.packages).toEqual([]);
				expect(json.totalSize).toBe(0);
			});

			test('groups scoped packages by scope with --group-by=scope', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'@babel': {
							core: {
								'package.json': definePackageJson({
									name: '@babel/core',
									version: '1.0.0',
								}),
								'index.js': 'content',
							},
							parser: {
								'package.json': definePackageJson({
									name: '@babel/parser',
									version: '1.0.0',
								}),
								'index.js': 'content',
							},
						},
						'@types': {
							node: {
								'package.json': definePackageJson({
									name: '@types/node',
									version: '1.0.0',
								}),
								'index.js': 'content',
							},
						},
						lodash: {
							'package.json': definePackageJson({
								name: 'lodash',
								version: '1.0.0',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=scope', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				// Should have groups for @babel, @types, and ungrouped packages
				expect(json.groups).toBeDefined();
				expect(json.groups['@babel']).toBeDefined();
				expect(json.groups['@babel'].packages).toHaveLength(2);
				expect(json.groups['@types']).toBeDefined();
				expect(json.groups['@types'].packages).toHaveLength(1);
				expect(json.groups['(unscoped)']).toBeDefined();
				expect(json.groups['(unscoped)'].packages).toHaveLength(1);
			});

			test('displays grouped output in table format with --group-by=scope', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'@babel': {
							core: {
								'package.json': definePackageJson({
									name: '@babel/core',
									version: '1.0.0',
								}),
								'index.js': 'content',
							},
						},
						lodash: {
							'package.json': definePackageJson({
								name: 'lodash',
								version: '1.0.0',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=scope']);

				expect('exitCode' in result).toBe(false);
				// Group headers should be shown
				expect(result.stdout).toContain('@babel');
				expect(result.stdout).toContain('(unscoped)');
				// Scoped packages show short name under group header
				expect(result.stdout).toContain('core');
				// Unscoped packages show full name
				expect(result.stdout).toContain('lodash');
			});

			test('groups packages by license with --group-by=license', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'mit-pkg-1': {
							'package.json': definePackageJson({
								name: 'mit-pkg-1',
								version: '1.0.0',
								license: 'MIT',
							}),
							'index.js': 'content',
						},
						'mit-pkg-2': {
							'package.json': definePackageJson({
								name: 'mit-pkg-2',
								version: '1.0.0',
								license: 'MIT',
							}),
							'index.js': 'content',
						},
						'isc-pkg': {
							'package.json': definePackageJson({
								name: 'isc-pkg',
								version: '1.0.0',
								license: 'ISC',
							}),
							'index.js': 'content',
						},
						'no-license-pkg': {
							'package.json': definePackageJson({
								name: 'no-license-pkg',
								version: '1.0.0',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=license', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				expect(json.groups).toBeDefined();
				expect(json.groups.MIT).toBeDefined();
				expect(json.groups.MIT.packages).toHaveLength(2);
				expect(json.groups.ISC).toBeDefined();
				expect(json.groups.ISC.packages).toHaveLength(1);
				expect(json.groups['(unknown)']).toBeDefined();
				expect(json.groups['(unknown)'].packages).toHaveLength(1);
			});

			test('displays grouped output in table format with --group-by=license', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'mit-pkg': {
							'package.json': definePackageJson({
								name: 'mit-pkg',
								version: '1.0.0',
								license: 'MIT',
							}),
							'index.js': 'content',
						},
						'apache-pkg': {
							'package.json': definePackageJson({
								name: 'apache-pkg',
								version: '1.0.0',
								license: 'Apache-2.0',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=license']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('MIT');
				expect(result.stdout).toContain('Apache-2.0');
				expect(result.stdout).toContain('mit-pkg');
				expect(result.stdout).toContain('apache-pkg');
			});

			test('groups packages by author with --group-by=author', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'john-pkg-1': {
							'package.json': definePackageJson({
								name: 'john-pkg-1',
								version: '1.0.0',
								author: 'John Doe',
							}),
							'index.js': 'content',
						},
						'john-pkg-2': {
							'package.json': definePackageJson({
								name: 'john-pkg-2',
								version: '1.0.0',
								author: 'John Doe',
							}),
							'index.js': 'content',
						},
						'jane-pkg': {
							'package.json': definePackageJson({
								name: 'jane-pkg',
								version: '1.0.0',
								author: {
									name: 'Jane Smith',
									email: 'jane@example.com',
								},
							}),
							'index.js': 'content',
						},
						'no-author-pkg': {
							'package.json': definePackageJson({
								name: 'no-author-pkg',
								version: '1.0.0',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=author', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				expect(json.groups).toBeDefined();
				expect(json.groups['John Doe']).toBeDefined();
				expect(json.groups['John Doe'].packages).toHaveLength(2);
				expect(json.groups['Jane Smith']).toBeDefined();
				expect(json.groups['Jane Smith'].packages).toHaveLength(1);
				expect(json.groups['(unknown)']).toBeDefined();
				expect(json.groups['(unknown)'].packages).toHaveLength(1);
			});

			test('displays grouped output in table format with --group-by=author', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'john-pkg': {
							'package.json': definePackageJson({
								name: 'john-pkg',
								version: '1.0.0',
								author: 'John Doe',
							}),
							'index.js': 'content',
						},
						'jane-pkg': {
							'package.json': definePackageJson({
								name: 'jane-pkg',
								version: '1.0.0',
								author: 'Jane Smith',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=author']);

				expect('exitCode' in result).toBe(false);
				expect(result.stdout).toContain('John Doe');
				expect(result.stdout).toContain('Jane Smith');
				expect(result.stdout).toContain('john-pkg');
				expect(result.stdout).toContain('jane-pkg');
			});

			test('--group-by=author shows only author name, not email', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'test-pkg': {
							'package.json': definePackageJson({
								name: 'test-pkg',
								version: '1.0.0',
								author: 'John Doe <john@example.com> (https://example.com)',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=author']);

				expect('exitCode' in result).toBe(false);
				// Group header should show just the name
				expect(result.stdout).toContain('John Doe');
				// Email should not appear in output
				expect(result.stdout).not.toContain('john@example.com');
			});

			test('--group-by non-verbose: no indent for package names', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'test-pkg': {
							'package.json': definePackageJson({
								name: 'test-pkg',
								version: '1.0.0',
								license: 'MIT',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=license']);

				expect('exitCode' in result).toBe(false);
				const lines = result.stdout.split('\n');
				// Find the line with the package name
				const packageLine = lines.find(line => line.includes('test-pkg'));
				expect(packageLine).toBeDefined();
				const header = lines.find(line => line.includes('MIT'))!;
				expect(stripVTControlCharacters(packageLine!).indexOf('test-pkg')).toBe(stripVTControlCharacters(header).indexOf('MIT'));
			});

			test('--group-by verbose: packages are indented under group header', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'test-pkg': {
							'package.json': definePackageJson({
								name: 'test-pkg',
								version: '1.0.0',
								license: 'MIT',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=license', '--verbose']);

				expect('exitCode' in result).toBe(false);
				const lines = result.stdout.split('\n');
				// Find the line with the package name
				const packageLine = lines.find(line => line.includes('test-pkg'));
				expect(packageLine).toBeDefined();
				const header = lines.find(line => line.includes('MIT'))!;
				expect(stripVTControlCharacters(packageLine!).indexOf('test-pkg')).toBe(stripVTControlCharacters(header).indexOf('MIT') + 2);
			});

			test('--group-by default sorts groups by size descending', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						// Packages with licenses that sort differently by size vs alphabetically
						'zebra-license': {
							'package.json': definePackageJson({
								name: 'zebra-license',
								version: '1.0.0',
								license: 'Zlib',
							}),
							// Largest - 1000 bytes
							'index.js': 'x'.repeat(1000),
						},
						'alpha-license': {
							'package.json': definePackageJson({
								name: 'alpha-license',
								version: '1.0.0',
								license: 'Apache-2.0',
							}),
							// Smallest - 100 bytes
							'index.js': 'x'.repeat(100),
						},
						'mit-license': {
							'package.json': definePackageJson({
								name: 'mit-license',
								version: '1.0.0',
								license: 'MIT',
							}),
							// Medium - 500 bytes
							'index.js': 'x'.repeat(500),
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=license']);

				expect('exitCode' in result).toBe(false);
				// Default sortBy is size:desc, so groups appear by total size descending
				// Zlib (largest), MIT (medium), Apache-2.0 (smallest)
				const apacheIndex = result.stdout.indexOf('Apache-2.0');
				const mitIndex = result.stdout.indexOf('MIT');
				const zlibIndex = result.stdout.indexOf('Zlib');

				expect(apacheIndex).toBeGreaterThan(-1);
				expect(mitIndex).toBeGreaterThan(-1);
				expect(zlibIndex).toBeGreaterThan(-1);
				expect(zlibIndex).toBeLessThan(mitIndex);
				expect(mitIndex).toBeLessThan(apacheIndex);
			});

			test('--group-by with --sort-by allows descending group order', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'zlib-pkg': {
							'package.json': definePackageJson({
								name: 'zlib-pkg',
								version: '1.0.0',
								license: 'Zlib',
							}),
							'index.js': 'content',
						},
						'apache-pkg': {
							'package.json': definePackageJson({
								name: 'apache-pkg',
								version: '1.0.0',
								license: 'Apache-2.0',
							}),
							'index.js': 'content',
						},
						'mit-pkg': {
							'package.json': definePackageJson({
								name: 'mit-pkg',
								version: '1.0.0',
								license: 'MIT',
							}),
							'index.js': 'content',
						},
					},
				});

				// Explicitly sort by license descending
				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=license', '--sort-by=license:desc']);

				expect('exitCode' in result).toBe(false);
				// Groups should appear in reverse alphabetical order: Zlib, MIT, Apache-2.0
				const apacheIndex = result.stdout.indexOf('Apache-2.0');
				const mitIndex = result.stdout.indexOf('MIT');
				const zlibIndex = result.stdout.indexOf('Zlib');

				expect(apacheIndex).toBeGreaterThan(-1);
				expect(mitIndex).toBeGreaterThan(-1);
				expect(zlibIndex).toBeGreaterThan(-1);
				expect(zlibIndex).toBeLessThan(mitIndex);
				expect(mitIndex).toBeLessThan(apacheIndex);
			});

			test('--group-by with --sort-by=size:desc sorts groups by total size', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						// Zlib has largest size (should appear first with size:desc)
						'zlib-pkg': {
							'package.json': definePackageJson({
								name: 'zlib-pkg',
								version: '1.0.0',
								license: 'Zlib',
							}),
							'index.js': 'x'.repeat(1000),
						},
						// Apache has smallest size (should appear last with size:desc)
						'apache-pkg': {
							'package.json': definePackageJson({
								name: 'apache-pkg',
								version: '1.0.0',
								license: 'Apache-2.0',
							}),
							'index.js': 'x'.repeat(100),
						},
						// MIT has medium size
						'mit-pkg': {
							'package.json': definePackageJson({
								name: 'mit-pkg',
								version: '1.0.0',
								license: 'MIT',
							}),
							'index.js': 'x'.repeat(500),
						},
					},
				});

				// Sort by size:desc - groups should be sorted by total group size descending
				const result = await pkgSizeCli(fixture.path, ['analyze', '--group-by=license', '--sort-by=size:desc']);

				expect('exitCode' in result).toBe(false);
				// Groups should appear by total size descending: Zlib (1000), MIT (500), Apache-2.0 (100)
				// NOT alphabetically (Apache-2.0, MIT, Zlib)
				const apacheIndex = result.stdout.indexOf('Apache-2.0');
				const mitIndex = result.stdout.indexOf('MIT');
				const zlibIndex = result.stdout.indexOf('Zlib');

				expect(apacheIndex).toBeGreaterThan(-1);
				expect(mitIndex).toBeGreaterThan(-1);
				expect(zlibIndex).toBeGreaterThan(-1);
				expect(zlibIndex).toBeLessThan(mitIndex);
				expect(mitIndex).toBeLessThan(apacheIndex);
			});

			test('includes metadata in JSON output', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'full-metadata': {
							'package.json': definePackageJson({
								name: 'full-metadata',
								version: '1.0.0',
								license: 'MIT',
								author: 'Test Author',
							}),
							'index.js': 'content',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--json']);

				expect('exitCode' in result).toBe(false);
				const json = JSON.parse(result.stdout);

				expect(json.packages[0].license).toBe('MIT');
				expect(json.packages[0].author).toEqual({ name: 'Test Author' });
			});

			/**
			 * Non-verbose output format documentation:
			 *
			 * Line 1: (empty)
			 * Line 2: <total size>  <package count> Packages
			 * Line 3: (empty separator)
			 * Line 4: <size>  <package-a name+version>
			 * Line 5: <size>  <package-b name+version>
			 * Line 6: (empty at end)
			 *
			 * Key: packages on consecutive lines, NO empty lines between them
			 */
			test('non-verbose output: packages on consecutive lines without empty lines', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'package-a': {
							'package.json': definePackageJson({
								name: 'package-a',
								version: '1.0.0',
							}),
							'index.js': 'a',
						},
						'package-b': {
							'package.json': definePackageJson({
								name: 'package-b',
								version: '2.0.0',
							}),
							'index.js': 'b',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--sort-by', 'name']);

				expect('exitCode' in result).toBe(false);

				const lines = result.stdout.split('\n');

				// Line 0: empty (leading newline)
				expect(lines[0]).toBe('');

				// Line 1: header with total size and package count
				expect(lines[1]).toMatch(/\d.*2 Packages/);

				// Line 2: empty separator after header
				expect(lines[2]).toBe('');

				// Lines 3-4: packages on consecutive lines (no empty lines between them)
				expect(lines[3]).toContain('package-a');
				expect(lines[3]).toContain('v1.0.0');
				expect(lines[4]).toContain('package-b');
				expect(lines[4]).toContain('v2.0.0');

				// Line 5: trailing empty line
				expect(lines[5]).toBe('');

				// Total lines: exactly 6
				expect(lines.length).toBe(6);
			});

			/**
			 * Verbose output format documentation:
			 *
			 * Line 1: (empty)
			 * Line 2: <total size>  <package count> Packages
			 * Line 3: (empty separator)
			 * --- Package 1 block ---
			 * Line 4: <percentage>  <package-a name+version+author+license+links>
			 * Line 5: <size>        <path>
			 * Line 6:               Installed by: <path or "package.json">
			 * Line 7:               Dependencies: <count>
			 * --- Empty line between packages ---
			 * Line 8: (empty)
			 * --- Package 2 block ---
			 * Line 9: <percentage>  <package-b name+version+author+license+links>
			 * Line 10: <size>       <path>
			 * Line 11:              Installed by: <path or "package.json">
			 * Line 12:              Dependencies: <count>
			 * Line 13: (empty at end)
			 *
			 * Key: 4 lines per package, empty line ONLY between packages (not within)
			 */
			test('verbose output: 4 lines per package, empty lines only between packages', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'package-a': {
							'package.json': definePackageJson({
								name: 'package-a',
								version: '1.0.0',
								author: 'Author A',
								license: 'MIT',
							}),
							'index.js': 'a',
						},
						'package-b': {
							'package.json': definePackageJson({
								name: 'package-b',
								version: '2.0.0',
								author: 'Author B',
								license: 'ISC',
							}),
							'index.js': 'b',
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--sort-by', 'name', '--verbose']);

				expect('exitCode' in result).toBe(false);

				const lines = result.stdout.split('\n');

				// Line 0: empty (leading newline)
				expect(lines[0]).toBe('');

				// Line 1: header with total size and package count
				expect(lines[1]).toMatch(/\d.*2 Packages/);

				// Line 2: empty separator after header
				expect(lines[2]).toBe('');

				// --- Package 1 (package-a) ---
				// Line 3: percentage + name/version/author/license
				expect(lines[3]).toContain('package-a');
				expect(lines[3]).toContain('v1.0.0');
				expect(lines[3]).toContain('Author A');
				expect(lines[3]).toContain('MIT');

				// Line 4: size + path
				expect(lines[4]).toContain('node_modules');

				// Line 5: "Installed by:"
				expect(lines[5]).toContain('Installed by:');

				// Line 6: Dependencies count
				expect(lines[6]).toContain('Dependencies:');

				// --- Empty line between packages ---
				// Line 7: empty separator between packages
				expect(lines[7]).toBe('');

				// --- Package 2 (package-b) ---
				// Line 8: percentage + name/version/author/license
				expect(lines[8]).toContain('package-b');
				expect(lines[8]).toContain('v2.0.0');
				expect(lines[8]).toContain('Author B');
				expect(lines[8]).toContain('ISC');

				// Line 9: size + path
				expect(lines[9]).toContain('node_modules');

				// Line 10: "Installed by:"
				expect(lines[10]).toContain('Installed by:');

				// Line 11: Dependencies count
				expect(lines[11]).toContain('Dependencies:');

				// Line 12: trailing empty line
				expect(lines[12]).toBe('');

				// Total lines: exactly 13
				expect(lines.length).toBe(13);
			});

			/**
			 * Verbose output with transitive dependencies documentation:
			 *
			 * For a transitive dependency (has parent in path):
			 * Line N:   <percentage>  <name+version+links>
			 * Line N+1: <size>        <path>
			 * Line N+2:               Installed by: <parent name> v<parent version>
			 * Line N+3:               Dependencies: <count>
			 *
			 * The "Installed by:" line shows the dependency chain
			 */
			test('verbose output: shows dependency path for transitive deps', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'parent-pkg': {
							'package.json': definePackageJson({
								name: 'parent-pkg',
								version: '1.0.0',
							}),
							'index.js': 'parent',
							node_modules: {
								'child-pkg': {
									'package.json': definePackageJson({
										name: 'child-pkg',
										version: '2.0.0',
									}),
									'index.js': 'child',
								},
							},
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--sort-by', 'name', '--verbose']);

				expect('exitCode' in result).toBe(false);

				const lines = result.stdout.split('\n');

				// Find the child-pkg lines
				const childLineIndex = lines.findIndex(line => line.includes('child-pkg'));
				expect(childLineIndex).toBeGreaterThan(-1);

				// Next line shows path
				expect(lines[childLineIndex + 1]).toContain('node_modules');

				// Line after path shows "Installed by:" with parent info
				expect(lines[childLineIndex + 2]).toContain('Installed by:');
				expect(lines[childLineIndex + 2]).toContain('parent-pkg');
				expect(lines[childLineIndex + 2]).toContain('v1.0.0');

				// Following line should show Dependencies
				expect(lines[childLineIndex + 3]).toContain('Dependencies:');
			});

			/**
			 * Verbose output should show full dependency path without truncation.
			 * When a package has multiple parents, we show the first parent's path.
			 * The output should NOT show "(+ X others)" - it should show full paths.
			 */
			test('verbose output: shows full path without truncation', async () => {
				await using fixture = await createFixture({
					'package.json': definePackageJson({
						name: 'test-package',
						version: '1.0.0',
					}),
					node_modules: {
						'parent-a': {
							'package.json': definePackageJson({
								name: 'parent-a',
								version: '1.0.0',
							}),
							'index.js': 'a',
							node_modules: {
								'shared-dep': {
									'package.json': definePackageJson({
										name: 'shared-dep',
										version: '1.0.0',
									}),
									'index.js': 'shared',
								},
							},
						},
						'parent-b': {
							'package.json': definePackageJson({
								name: 'parent-b',
								version: '2.0.0',
							}),
							'index.js': 'b',
							node_modules: {
								'shared-dep': {
									'package.json': definePackageJson({
										name: 'shared-dep',
										version: '1.0.0',
									}),
									'index.js': 'shared',
								},
							},
						},
					},
				});

				const result = await pkgSizeCli(fixture.path, ['analyze', '--verbose']);

				expect('exitCode' in result).toBe(false);

				// Output should NOT contain truncation markers
				expect(result.stdout).not.toContain('(+');
				expect(result.stdout).not.toContain('others)');
			});
		});
	});
};
