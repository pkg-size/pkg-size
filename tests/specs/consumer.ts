import fsp from 'node:fs/promises';
import { createFixture } from 'fs-fixture';
import { describe, expect, test } from 'manten';
import { pkgSizeCli } from '../utils/pkg-size.js';

const manifest = {
	name: '@example/local',
	version: '1.0.0',
};

const manager = `#!/bin/sh
echo 'ERR_PNPM_NO_OFFLINE_META missing metadata for example'
echo 'GET https://user:secret@registry.example/pkg?key=secret' >&2
echo 'Authorization: Bearer secret' >&2
echo 'Check the configured registry' >&2
exit 17
`;

export default () => {
	describe('Disposable consumer', () => {
		test('bundles only published files without invoking a manager', async () => {
			const marker = '<!-- pkg-size bundle . -p npm -->?<!-- /pkg-size -->';
			await using fixture = await createFixture({
				'package.json': JSON.stringify({
					...manifest,
					version: '0.0.0-semantic-release',
					files: ['index.js', 'missing.js'],
					exports: {
						'.': './index.js',
						'./missing': './missing.js',
						'./excluded': './excluded.js',
					},
					devDependencies: { undeclared: '*' },
					scripts: { prepare: 'exit 1' },
				}),
				'index.js': 'export const a = 1;',
				'excluded.js': 'export const b = 2;',
				'missing.js': 'import "undeclared";',
				'node_modules/undeclared/index.js': 'export default 1;',
				'README.md': marker,
				npm: manager,
			});
			await fsp.chmod(fixture.getPath('npm'), 0o755);
			const env = { PATH: fixture.path };
			const run = (...args: string[]) => pkgSizeCli(fixture.path, args, undefined, env);
			for (const command of ['bundle', 'exports']) {
				const result = await run(command, '.', '-p', 'npm', '--json');
				expect(JSON.parse(result.stdout).exports).toEqual(['a']);
			}
			for (const subpath of ['missing', 'excluded']) {
				const result = await run('bundle', `.//${subpath}`, '-p', 'npm', '--json');
				expect('exitCode' in result && result.exitCode).toBe(1);
				expect(result.stderr).not.toContain('ERR_PNPM');
			}
			expect('exitCode' in await run('markdown', 'README.md')).toBe(false);
			expect(await fixture.readFile('README.md', 'utf8')).not.toContain('?');
			await fixture.writeFile('README.md', `${marker}\n<!-- pkg-size install . -p npm -->?<!-- /pkg-size -->`);
			const mixed = await run('markdown', 'README.md');
			expect(mixed.stderr).toContain('missing metadata');
		});

		test('reports both installer streams without credentials or command arguments', async () => {
			await using fixture = await createFixture({ npm: manager });
			await fsp.chmod(fixture.getPath('npm'), 0o755);
			const result = await pkgSizeCli(fixture.path, ['install', 'https://user:secret@registry.example/pkg.tgz', '-p', 'npm', '--json'], undefined, { PATH: fixture.path });
			expect(result.stdout).toBe('');
			expect(result.stderr).toContain('exit code 17');
			expect(result.stderr).toContain('ERR_PNPM_NO_OFFLINE_META');
			expect(result.stderr).toContain('Check the configured registry');
			expect(result.stderr).not.toMatch(/secret|--ignore-scripts/);
		});

		test('selects script-disabled Yarn commands by the actual executable version', async () => {
			await using fixture = await createFixture({
				'package.json': '{"packageManager":"yarn@4.9.2"}',
				yarn: `#!/bin/sh
if [ "$1" = '--version' ]; then
  echo "$TEST_VERSION"
  exit 0
fi
echo "$1 $2 $YARN_NODE_LINKER $YARN_ENABLE_SCRIPTS"
exit 2
`,
			});
			await fsp.chmod(fixture.getPath('yarn'), 0o755);
			const run = (version: string) => pkgSizeCli(fixture.path, ['install', 'example', '--json'], undefined, {
				PATH: fixture.path,
				TEST_VERSION: version,
			});
			const modern = await run('4.9.2');
			expect(modern.stderr).toContain('add --mode=skip-build node-modules false');
			const classic = await run('1.22.22');
			expect(classic.stderr).toContain('add --ignore-scripts');
		});

		test('delegates dependency resolution, unsupported manifests and mixed inputs', async () => {
			await using fixture = await createFixture({ npm: manager });
			await fsp.chmod(fixture.getPath('npm'), 0o755);
			const run = (...specs: string[]) => pkgSizeCli(fixture.path, ['bundle', ...specs, '-p', 'npm', '--json'], undefined, { PATH: fixture.path });
			for (const fields of [
				{ dependencies: { a: '*' } },
				{ optionalDependencies: { a: '*' } },
				{ peerDependencies: { a: '*' } },
				{ bundledDependencies: [] },
				{ name: '../unsafe' },
				{ name: undefined },
				{ os: ['linux'] },
			]) {
				await fixture.writeFile('package.json', JSON.stringify({
					...manifest,
					...fields,
				}));
				const result = await run('.');
				expect(result.stderr).toContain('missing metadata');
			}
			await fixture.writeFile('package.json', JSON.stringify(manifest));
			const mixed = await run('.', 'other');
			expect(mixed.stderr).toContain('missing metadata');
		});
	});
};
