import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { stripVTControlCharacters } from 'node:util';
import spawn, { SubprocessError } from 'nano-spawn';
import tarFs from 'tar-fs';
import type { PackageJson } from 'type-fest';
import { getPacklist } from '../utils/get-packlist.js';
import { detectPackageManager } from '../utils/package-manager.js';
import { createDisposableDirectory } from './disposable-directory.js';
import type { InstallSizeOptions } from './types.js';

type Consumer = {
	directory: string;
	packageManager: string;
	installTime: number;
};

export const resolveSpec = (spec: string) => {
	if (!spec || spec.startsWith('-')) {
		throw new Error(`Invalid package spec: ${spec}`);
	}
	if (!path.isAbsolute(spec) && !/^(?:file:|\.{1,2}(?:[/\\]|$))/.test(spec) && (!spec.endsWith('.tgz') || spec.includes('://'))) {
		return spec;
	}
	return path.resolve(spec.replace(/^file:/, ''));
};

type OnPack = (directory: string, files: string[]) => void;

const prepareSpec = async (spec: string, directory: string, onPack?: OnPack) => {
	const source = resolveSpec(spec);
	if (!path.isAbsolute(source)) {
		return { source };
	}
	const stats = await fsp.stat(source);
	if (!stats.isDirectory()) {
		return { source };
	}
	// npm 10 can run prepare even with `npm pack --ignore-scripts`.
	const manifest: PackageJson = JSON.parse(await fsp.readFile(path.join(source, 'package.json'), 'utf8'));
	const entries = await getPacklist(source, manifest);
	if (onPack) {
		onPack(await fsp.realpath(source), entries);
	}
	const destination = await fsp.mkdtemp(path.join(directory, 'pack-'));
	const tarball = path.join(destination, 'package.tgz');
	await pipeline(
		tarFs.pack(source, {
			entries,
			map: header => ({
				...header,
				name: `package/${header.name}`,
			}),
		}),
		zlib.createGzip(),
		fs.createWriteStream(tarball),
	);
	return {
		source: tarball,
		manifest,
	};
};

const standaloneName = (manifest?: PackageJson) => {
	if (!manifest) {
		return;
	}
	const { name, version } = manifest;
	if (
		typeof name !== 'string'
		|| name.length > 214
		|| !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
		|| ['node_modules', 'favicon.ico'].includes(name)
		|| typeof version !== 'string'
		|| !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-z][a-z0-9-]*(?:\.(?:0|[1-9]\d*))?)?$/i.test(version)
	) {
		return;
	}
	// Leave install constraints and ambiguous dependency declarations to the manager.
	if (['bundleDependencies', 'bundledDependencies', 'peerDependenciesMeta', 'os', 'cpu', 'libc'].some(key => key in manifest)) {
		return;
	}
	const fields = [
		manifest.dependencies,
		manifest.optionalDependencies,
		manifest.peerDependencies,
	];
	if (fields.every(value => value === undefined || (
		value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0
	))) {
		return name;
	}
};

const install = async (
	packageManager: string,
	args: string[],
	cwd: string,
	env?: NodeJS.ProcessEnv,
) => {
	try {
		return await spawn(packageManager, args, {
			cwd,
			env,
		});
	} catch (error) {
		if (!(error instanceof SubprocessError)) {
			throw error;
		}
		// The command and the original error can contain authenticated specs.
		const reason = error.exitCode ? `exit code ${error.exitCode}` : error.signalName ?? (error.cause as NodeJS.ErrnoException)?.code;
		const output = new Set([error.stdout.trim(), error.stderr.trim()].filter(Boolean));
		const details = stripVTControlCharacters([...output].join('\n'))
			.replaceAll(/(\/\/)[^\s/]+@/g, '$1[redacted]@')
			.replaceAll(/(https?:\/\/[^\s?#]+)[?#]\S+/gi, '$1?[redacted]')
			.replaceAll(/((?:authorization|_auth(?:Token)?|password|token)["']?[ \t]*[:=]|(?:bearer|basic)[ \t]).+/gi, '$1[redacted]')
			.replaceAll(/npm_[a-z0-9]{36,}/gi, '[redacted]');
		throw new Error(`Command failed${reason ? ` (${reason})` : ''}: ${packageManager} ${args[0]}${details ? `\n${details}` : ''}`);
	}
};

const installYarn = async (sources: string[], directory: string) => {
	const { stdout } = await install('yarn', ['--version'], directory);
	if (stdout.startsWith('1.')) {
		return install('yarn', ['add', '--ignore-scripts', ...sources], directory);
	}
	return install('yarn', ['add', '--mode=skip-build', ...sources], directory, {
		YARN_NODE_LINKER: 'node-modules',
		YARN_ENABLE_SCRIPTS: 'false',
	});
};

const prepareConsumer = async (
	directory: string,
	packageManager: string,
	specs: string[],
	purpose: 'install' | 'bundle',
	onPack?: OnPack,
) => {
	const consumerManifest = path.join(directory, 'package.json');
	const sources = [];
	for (const spec of specs) {
		const { source, manifest } = await prepareSpec(spec, directory, onPack);
		const name = purpose === 'bundle' && specs.length === 1 && standaloneName(manifest);
		if (name) {
			await pipeline(
				fs.createReadStream(source),
				zlib.createGunzip(),
				tarFs.extract(path.join(directory, 'node_modules', name), {
					strip: 1,
					ignore: (_, header) => header?.type !== 'file' && header?.type !== 'directory',
				}),
			);
			await fsp.writeFile(consumerManifest, JSON.stringify({ dependencies: { [name]: `file:${source}` } }));
			return 0;
		}
		sources.push(source);
	}
	await fsp.writeFile(consumerManifest, '{}');
	if (packageManager === 'yarn') {
		const result = await installYarn(sources, directory);
		return result.durationMs;
	}
	const args = ['install', '--ignore-scripts'];
	if (packageManager === 'pnpm') {
		// The scanner needs files inside the project. Only share links for registry imports.
		const shared = purpose === 'bundle' && sources.every(source => /^(?:@[\w.-]+\/)?[\w.-]+(?:@[^/:\\]+)?$/.test(source));
		args.push(
			`--config.virtualStoreType=${shared ? 'global' : 'project'}`,
			`--config.enableGlobalVirtualStore=${shared}`,
		);
	}
	const result = await install(packageManager, [...args, ...sources], directory);
	return result.durationMs;
};

export const withConsumer = async <T>(
	specs: string[],
	options: InstallSizeOptions & { onPack?: OnPack },
	purpose: 'install' | 'bundle',
	measure: (consumer: Consumer) => Promise<T>,
): Promise<T> => {
	const packageManager = options.packageManager ?? detectPackageManager();
	await using project = await createDisposableDirectory(options.tempDirectory);
	const directory = path.resolve(project.path);
	const installTime = await prepareConsumer(
		directory, packageManager, specs, purpose, options.onPack,
	);
	return await measure({
		directory,
		packageManager,
		installTime,
	});
};
