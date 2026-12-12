import fsp from 'node:fs/promises';
import type { RolldownOutput } from 'rolldown';
import pMap from 'p-map';

export const getModules = async (files: RolldownOutput['output']) => {
	const modules = files.flatMap(file => (file.type === 'chunk' ? Object.entries(file.modules) : []));
	const sources = modules.filter(([id]) => id.replaceAll('\\', '/').includes('/node_modules/'));
	return pMap(sources, async ([id, module]) => {
		// Rolldown prefixes the pre-minification code with a machine-specific path comment.
		const code = module.code ?? '';
		const start = code.startsWith('// ') ? code.indexOf('\n') + 1 : 0;
		const { size } = await fsp.stat(id);
		return {
			path: id.replaceAll('\\', '/').split('/node_modules/').at(-1)!,
			originalSize: size,
			renderedSize: Buffer.byteLength(code.slice(start)),
			renderedExports: module.renderedExports.sort(),
		};
	}, { concurrency: 32 });
};
