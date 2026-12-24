import { describe, expect, test } from 'manten';
import { createFixture } from 'fs-fixture';
import { compareBundles } from '../../src/index.js';
import { pkgSizeCli } from '../utils/pkg-size.js';

const manifest = {
	name: '@test/example',
	version: '1.2.3',
	type: 'module',
	exports: './index.js',
};

export default () => {
	describe('Bundle comparisons', () => {
		test('compares two measured bundles, not the sum of standalone exports', async () => {
			await using fixture = await createFixture({
				'package.json': JSON.stringify(manifest),
				'index.js': 'export { a } from "./a.js"; export { b } from "./b.js";',
				'a.js': 'import { shared } from "./shared.js"; export const a = () => shared(1);',
				'b.js': 'import { shared } from "./shared.js"; export const b = () => shared(2);',
				'shared.js': `export const shared = x => "${'abc'.repeat(500)}" + x;`,
			});
			const run = (...args: string[]) => pkgSizeCli(fixture.path, [...args, '--json']);
			const single = await run('bundle', '.{a}');
			const both = await run('bundle', '.{a,b}');
			const baseline = JSON.parse(single.stdout);
			const candidate = JSON.parse(both.stdout);
			const result = await run('compare', '.{a}', '.{a,b}');
			expect(result.stderr).toBe('');
			const data = JSON.parse(result.stdout);
			expect(data.delta).toEqual({
				size: candidate.size - baseline.size,
				sizeGzip: candidate.sizeGzip - baseline.sizeGzip,
			});
			expect(data.baseline.version).toBe('1.2.3');
			expect(data.candidate.entry).toBe('@test/example');
			expect(data.candidate.exports).toEqual(['a', 'b']);
			expect(data.candidate.contributors[0].path).toBe('@test/example/shared.js');
			expect(data.candidate).not.toHaveProperty('modules');
			expect(data.candidate.warnings).toEqual([]);
			const comparison = await compareBundles(`${fixture.path}{a}`, `${fixture.path}{a,b}`);
			expect(comparison).toEqual(data);
			const reverse = await run('compare', '.', '.{a}', '--size', 'raw');
			const reversed = JSON.parse(reverse.stdout);
			expect(reversed.delta).toEqual({ size: -data.delta.size });
			expect(reversed.baseline.exports).toBe('*');
			expect(reversed.baseline).not.toHaveProperty('sizeGzip');
		});

		test('isolates different releases and reports warnings for the affected side', async () => {
			await using fixture = await createFixture({
				'old/package.json': JSON.stringify(manifest),
				'old/index.js': 'export { readFile } from "node:fs";',
				'new/package.json': JSON.stringify({
					...manifest,
					version: '2.0.0',
					type: 'commonjs',
				}),
				'new/index.js': 'module.exports = { a: 1 };',
			});
			const args = ['compare', './old/', './new/{typo}', '--size', 'brotli'];
			const result = await pkgSizeCli(fixture.path, [...args, '--json']);
			const { baseline, candidate, delta } = JSON.parse(result.stdout);
			expect(baseline.version).toBe('1.2.3');
			expect(candidate.version).toBe('2.0.0');
			expect(baseline.externalImports).toEqual(['node:fs']);
			expect(candidate.warnings[0]).toContain('Unverified CommonJS exports');
			expect(delta.sizeBrotli).toBe(candidate.sizeBrotli - baseline.sizeBrotli);
			expect(delta).not.toHaveProperty('sizeGzip');
			const text = await pkgSizeCli(fixture.path, args);
			expect(text.stdout).toContain('Brotli');
			expect(text.stderr).toContain('typo');
		});

		test('limits the module list and rejects ambiguous extra arguments', async () => {
			const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
			await using fixture = await createFixture({
				'package.json': JSON.stringify(manifest),
				'index.js': names.map(name => `export * from "./${name}.js";`).join('\n'),
				...Object.fromEntries(names.map(name => [`${name}.js`, `export const ${name} = 1;`])),
			});
			const result = await pkgSizeCli(fixture.path, ['compare', '.{a}', '.', '--json']);
			const { candidate } = JSON.parse(result.stdout);
			expect(candidate.contributors).toHaveLength(5);
			expect(candidate.omittedModules).toBeGreaterThanOrEqual(2);
			const extra = await pkgSizeCli(fixture.path, ['compare', '.', '.', '.', '--json']);
			expect('exitCode' in extra && extra.exitCode).toBe(1);
		});
	});
};
