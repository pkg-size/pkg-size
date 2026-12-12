import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import spawn from 'nano-spawn';
import tarFs from 'tar-fs';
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

const prepareSpec = async (spec: string, directory: string) => {
	const source = resolveSpec(spec);
	if (!path.isAbsolute(source)) {
		return source;
	}
	const stats = await fsp.stat(source);
	if (!stats.isDirectory()) {
		return source;
	}
	// npm 10 can run prepare even with `npm pack --ignore-scripts`.
	const manifest = JSON.parse(await fsp.readFile(path.join(source, 'package.json'), 'utf8'));
	const entries = await getPacklist(source, manifest);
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
	return tarball;
};

export const withConsumer = async <T>(
	specs: string[],
	options: InstallSizeOptions,
	measure: (consumer: Consumer) => Promise<T>,
): Promise<T> => {
	const packageManager = options.packageManager ?? detectPackageManager();
	await using project = await createDisposableDirectory(options.tempDirectory);
	const directory = path.resolve(project.path);
	await fsp.writeFile(path.join(directory, 'package.json'), '{}');
	const args = [packageManager === 'yarn' ? 'add' : 'install', '--ignore-scripts'];
	for (const spec of specs) {
		args.push(await prepareSpec(spec, directory));
	}
	const result = await spawn(packageManager, args, { cwd: directory });
	return await measure({
		directory,
		packageManager,
		installTime: result.durationMs,
	});
};
