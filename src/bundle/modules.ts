import fsp from 'node:fs/promises';
import type { RolldownOutput } from 'rolldown';
import pMap from 'p-map';

const renderedModules = (files: RolldownOutput['output']) => {
	const modules = files.flatMap(file => (file.type === 'chunk' ? Object.entries(file.modules) : []));
	const sources = modules.filter(([id]) => id.replaceAll('\\', '/').includes('/node_modules/'));
	return sources.map(([id, module]) => {
		// Rolldown prefixes the pre-minification code with a machine-specific path comment.
		const code = module.code ?? '';
		const start = code.startsWith('// ') ? code.indexOf('\n') + 1 : 0;
		return {
			id,
			path: id.replaceAll('\\', '/').split('/node_modules/').at(-1)!,
			renderedSize: Buffer.byteLength(code.slice(start)),
			module,
		};
	});
};

export const getModules = async (files: RolldownOutput['output']) => pMap(
	renderedModules(files),
	async ({
		id, path, renderedSize, module,
	}) => {
		const { size } = await fsp.stat(id);
		return {
			path,
			originalSize: size,
			renderedSize,
			renderedExports: module.renderedExports.sort(),
		};
	},
	{ concurrency: 32 },
);

export const summarizeModules = (files: RolldownOutput['output']) => {
	const modules = renderedModules(files);
	modules.sort((a, b) => (
		b.renderedSize - a.renderedSize || (a.path < b.path ? -1 : (a.path > b.path ? 1 : 0))
	));
	const contributors = modules.slice(0, 5).map(({ path, renderedSize }) => ({
		path,
		renderedSize,
	}));
	return {
		contributors,
		omittedModules: modules.length - contributors.length,
	};
};
