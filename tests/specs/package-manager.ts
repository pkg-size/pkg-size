import path from 'node:path';
import { createFixture } from 'fs-fixture';
import { describe, expect, test } from 'manten';
import { detectPackageManager } from '../../src/utils/package-manager.js';
import { pkgSizeCli } from '../utils/pkg-size.js';

export default () => {
	describe('Package manager', () => {
		test('uses the nearest project signal, preferring a declaration over sibling lockfiles', async () => {
			await using fixture = await createFixture({
				'package.json': '{"packageManager":"yarn@4.0.0"}',
				'package-lock.json': '',
				workspace: { 'package.json': '{}' },
				nested: {
					'package.json': '{"packageManager":"bun@1.0.0"}',
					'pnpm-lock.yaml': '',
				},
				ambiguous: {
					'yarn.lock': '',
					'pnpm-lock.yaml': '',
				},
			});
			expect(detectPackageManager(path.join(fixture.path, 'workspace'), 'npm/10')).toBe('yarn');
			expect(detectPackageManager(path.join(fixture.path, 'nested'), 'npm/10')).toBe('pnpm');
			expect(detectPackageManager(path.join(fixture.path, 'ambiguous'), 'npm/10')).toBe('npm');
		});

		test('falls back to the invoking manager or npm at the repository boundary', async () => {
			await using fixture = await createFixture({ '.git': {} });
			expect(detectPackageManager(fixture.path, 'pnpm/10 npm/?')).toBe('pnpm');
			expect(detectPackageManager(fixture.path, 'yarn/4 npm/?')).toBe('yarn');
			expect(detectPackageManager(fixture.path, '')).toBe('npm');
		});

		test('direct and scripted installs agree unless explicitly overridden', async () => {
			await using fixture = await createFixture({
				'package.json': '{"name":"local-test","version":"1.0.0"}',
				'pnpm-lock.yaml': '',
			});
			const environment = {
				platform: process.platform,
				architecture: process.arch,
				nodeVersion: process.versions.node,
			};
			for (const agent of ['', 'npm/1.0.0']) {
				const result = await pkgSizeCli(fixture.path, ['install', '.', '--json'], undefined, { npm_config_user_agent: agent });
				const data = JSON.parse(result.stdout);
				expect(data.packageManager).toBe('pnpm');
				expect(data.environment).toStrictEqual({
					...environment,
					packageManagerVersion: expect.stringMatching(/^\d+\.\d+\.\d+/),
				});
			}
			const override = await pkgSizeCli(fixture.path, ['install', '.', '-p', 'npm', '--json']);
			const data = JSON.parse(override.stdout);
			expect(data.packageManager).toBe('npm');
			expect(data.environment).toStrictEqual(environment);
		});
	});
};
