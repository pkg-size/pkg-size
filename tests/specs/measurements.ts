import fsp from 'node:fs/promises';
import { describe, expect, test } from 'manten';
import { createFixture } from 'fs-fixture';
import spawn from 'nano-spawn';
import { getBundleSize } from '../../src/index.js';
import { pkgSizeCli } from '../utils/pkg-size.js';

const manifest = {
	name: 'sample',
	version: '1.0.0',
};

export default () => {
	describe('Markdown checks', () => {
		test('publish markers survive a timestamp-only change', async () => {
			await using fixture = await createFixture({
				'pkg/package.json': JSON.stringify({
					...manifest,
					type: 'module',
					exports: './index.js',
				}),
				'pkg/index.js': 'export const abc=42;',
				'sizes.md': '<!-- pkg-size publish ./pkg -->?<!-- /pkg-size -->',
			});
			const run = (...args: string[]) => pkgSizeCli(fixture.path, ['markdown', 'sizes.md', ...args]);
			for (const file of ['pkg/package.json', 'pkg/index.js']) {
				await fsp.utimes(fixture.getPath(file), 1_700_000_000, 1_700_000_000);
			}
			expect('exitCode' in await run()).toBe(false);
			await fsp.utimes(fixture.getPath('pkg/index.js'), 1_700_000_042, 1_700_000_042);
			const check = await run('--check', '--json');
			expect('exitCode' in check).toBe(false);
			const { stale, markers } = JSON.parse(check.stdout);
			expect(stale).toBe(false);
			expect(markers[0].warnings).toEqual([]);
			expect(markers[0].replacement).toBe(markers[0].previous);
		});

		test('previews every marker without writing and identifies self-measurements', async () => {
			const source = [
				'# Sizes',
				'<!-- pkg-size publish --size raw -->?<!-- /pkg-size -->',
				'<!-- pkg-size install . -p npm -->?<!-- /pkg-size -->',
				'<!-- pkg-size bundle .{missing} -p npm -->?<!-- /pkg-size -->',
			].join('\n');
			await using fixture = await createFixture({
				'package.json': JSON.stringify(manifest),
				'index.js': 'module.exports = { a: 1 };',
				'README.md': source,
			});
			const run = (...args: string[]) => pkgSizeCli(fixture.path, ['markdown', 'README.md', './README.md', ...args]);
			const preview = await run('--json');
			const { markers, stale } = JSON.parse(preview.stdout);
			expect(stale).toBe(true);
			expect(markers).toHaveLength(3);
			expect(markers[0]).toEqual({
				file: 'README.md',
				line: 2,
				query: 'publish --size raw',
				previous: '?',
				replacement: `${markers[0].bytes} B`,
				bytes: expect.any(Number),
				warnings: [expect.stringContaining('includes this file')],
			});
			expect(markers[1].warnings[0]).toContain('includes this file');
			expect(markers[2].warnings).toEqual(['Unverified CommonJS exports from sample: missing']);
			const check = await run('--check', '--json');
			expect('exitCode' in check && check.exitCode).toBe(1);
			expect(JSON.parse(check.stdout)).toEqual({
				stale,
				markers,
			});
			const text = await run('--preview');
			expect(text.stdout).toContain('README.md:2');
			expect(text.stderr).toContain('includes this file');
			expect(await fixture.readFile('README.md', 'utf8')).toBe(source);
			const update = await run();
			expect('exitCode' in update).toBe(false);
			expect(update.stderr).toContain('includes this file');
			expect(await fixture.readFile('README.md', 'utf8')).not.toContain('?');
		}, 30_000);
	});

	describe('Measurement accuracy', () => {
		test('refuses to estimate a directory when the packlist cannot include bundled dependencies', async () => {
			await using fixture = await createFixture({
				'package.json': JSON.stringify({
					...manifest,
					dependencies: { child: '*' },
					bundleDependencies: ['child'],
				}),
				'node_modules/child/index.js': 'x'.repeat(4096),
				'node_modules/child/package.json': JSON.stringify({
					name: 'child',
					version: '1.0.0',
				}),
			});
			for (const command of ['publish', 'install']) {
				const result = await pkgSizeCli(fixture.path, [command, '.', '--json']);
				expect(result.stderr).toContain('.tgz');
				expect(result.stdout).toBe('');
			}
			await spawn('npm', ['pack', '--ignore-scripts'], { cwd: fixture.path });
			const archive = await pkgSizeCli(fixture.path, ['install', './sample-1.0.0.tgz', '-p', 'npm', '--json'], undefined, { npm_config_offline: 'true' });
			const installed = JSON.parse(archive.stdout);
			expect(installed.totalSize).toBeGreaterThan(4096);
			expect(installed.packages).toContainEqual(expect.objectContaining({ name: 'child' }));
		}, 30_000);

		test('recognizes the bundledDependencies alias and the boolean shorthand', async () => {
			for (const declaration of [{ bundledDependencies: ['child'] }, { bundleDependencies: true }]) {
				await using fixture = await createFixture({
					'package.json': JSON.stringify({
						...manifest,
						...declaration,
						dependencies: { child: '*' },
					}),
				});
				await expect(getBundleSize(fixture.path)).rejects.toThrow('pkg-size install ./package.tgz');
			}
		});

		test('a missing path cannot become a successful zero or overwrite a Markdown value', async () => {
			const source = '<!-- pkg-size analyze ./typo -->2 kB<!-- /pkg-size -->';
			await using fixture = await createFixture({ 'sizes.md': source });
			for (const args of [['analyze', './typo', '--json'], ['markdown', 'sizes.md']]) {
				const result = await pkgSizeCli(fixture.path, args);
				expect('exitCode' in result && result.exitCode).toBe(1);
				expect(result.stderr).toContain('typo');
			}
			expect(await fixture.readFile('sizes.md', 'utf8')).toBe(source);
			await fsp.mkdir(fixture.getPath('typo/node_modules'), { recursive: true });
			const empty = await pkgSizeCli(fixture.path, ['analyze', './typo', '--json']);
			expect(JSON.parse(empty.stdout).totalSize).toBe(0);
		});

		test('rejects missing installations and links-only scans', async () => {
			await using fixture = await createFixture({
				'package.json': JSON.stringify({ dependencies: { child: '*' } }),
				'child/package.json': '{}',
			});
			const missing = await pkgSizeCli(fixture.path, ['analyze', '--json']);
			expect(missing.stderr).toContain('Install the project');
			await fsp.mkdir(fixture.getPath('node_modules'));
			await fsp.symlink('../child', fixture.getPath('node_modules/child'), 'dir');
			const linked = await pkgSizeCli(fixture.path, ['analyze', '--json']);
			expect(linked.stderr).toContain('linked packages');
		});

		test('whole and explicit default use the same CommonJS consumer', async () => {
			await using fixture = await createFixture({
				'package.json': JSON.stringify({
					...manifest,
					type: 'commonjs',
				}),
				'index.js': 'module.exports = { a: 1, b: 2 };',
			});
			const whole = await getBundleSize(fixture.path);
			const selected = await getBundleSize(fixture.path, { exports: ['default'] });
			expect(whole).toEqual(selected);
		});

		test('flags unverified CommonJS names on the correct entry without flagging ESM', async () => {
			await using fixture = await createFixture({
				'package.json': JSON.stringify({
					...manifest,
					exports: {
						'.': './index.cjs',
						'./sub': './sub.mjs',
					},
				}),
				'index.cjs': 'module.exports = { a: 1 };',
				'sub.mjs': 'export const a = 1;',
			});
			const args = ['bundle', '.{a,typo,default}', './/sub{a}'];
			const json = await pkgSizeCli(fixture.path, [...args, '--json']);
			expect(JSON.parse(json.stdout).entries).toEqual([
				{
					entry: 'sample',
					exports: ['a', 'typo', 'default'],
					unverifiedExports: ['a', 'typo'],
				},
				{
					entry: 'sample/sub',
					exports: ['a'],
				},
			]);
			const text = await pkgSizeCli(fixture.path, args);
			expect(text.stderr).toContain('Unverified CommonJS exports from sample: a, typo');
		});
	});
};
