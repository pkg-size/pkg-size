import type { ReadStream, WriteStream } from 'node:tty';
import type { BundleOptions, BundleSession, BundleSizes } from '../../../bundle/index.js';
import { parseKeys } from './keys.js';
import {
	createPickerState, computeLayout, ensureVisible, finishLoad, handleKey,
	comparison, selectionEntries, type Row, type View,
} from './model.js';
import { getViewportHeight, renderFrame, type Measurement } from './render.js';

const ALT_SCREEN_ON = '\u001B[?1049h';
const ALT_SCREEN_OFF = '\u001B[?1049l';
const CURSOR_HIDE = '\u001B[?25l';
const CURSOR_SHOW = '\u001B[?25h';
const CURSOR_HOME = '\u001B[H';
const ERASE_LINE_END = '\u001B[K';
const ERASE_SCREEN_END = '\u001B[J';
const SYNC_START = '\u001B[?2026h';
const SYNC_END = '\u001B[?2026l';
const RESET_STYLE = '\u001B[0m';

type Outcome = 'finish' | 'abort';

type PickResult =
	| { type: 'abort' }
	| {
		type: 'finish';
		minify: boolean;
		selection: ReturnType<typeof selectionEntries>;
		sizes: BundleSizes | undefined;
	};

type TerminalView = View & { height: number };

/** Raw mode and the alternate screen, restored on dispose or process exit */
const openTerminal = (input: ReadStream, output: WriteStream) => {
	input.setRawMode(true);
	input.setEncoding('utf8');
	input.resume();
	output.write(ALT_SCREEN_ON + CURSOR_HIDE);
	let open = true;
	const restore = () => {
		if (!open) {
			return;
		}
		open = false;
		output.write(RESET_STYLE + CURSOR_SHOW + ALT_SCREEN_OFF);
		input.setRawMode(false);
		input.pause();
	};
	process.once('exit', restore);
	return {
		// Frames queued before disposal must not reach the restored screen
		write: (frame: string) => {
			if (open) {
				output.write(frame);
			}
		},
		[Symbol.dispose]: () => {
			process.off('exit', restore);
			restore();
		},
	};
};

type Listener = Parameters<NodeJS.EventEmitter['on']>[1];

const subscribe = (subscriptions: [NodeJS.EventEmitter, string, Listener][]) => {
	for (const [target, event, listener] of subscriptions) {
		target.on(event, listener);
	}
	return {
		[Symbol.dispose]: () => {
			for (const [target, event, listener] of subscriptions) {
				target.off(event, listener);
			}
		},
	};
};

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Full-screen export picker. Resolves after the terminal is restored and all
 * discovery and measurement builds have settled, so the caller can dispose
 * the session's install directory.
 */
export const pickExports = async ({
	session, subpath, sizes, title, input, output,
}: {
	session: BundleSession;
	subpath: string;
	sizes: BundleOptions['sizes'];
	title: string;
	input: ReadStream;
	output: WriteStream;
}): Promise<PickResult> => {
	const initial = await session.discover(subpath);
	const subpaths = ['.', ...initial.subpaths];
	if (!subpaths.includes(subpath)) {
		subpaths.splice(1, 0, subpath);
	}
	const state = createPickerState(subpaths, {
		subpath,
		packageName: session.name,
		exports: initial.exports,
	});

	// Every build promise lives here until it settles; disposal awaits them all
	const tasks = new Set<Promise<void>>();
	const track = (task: Promise<void>) => {
		tasks.add(task);
		task.then(
			() => tasks.delete(task),
			// Kept in the set so the drain below rethrows it
			() => {},
		);
	};

	let terminal: ReturnType<typeof openTerminal> | undefined;
	let renderQueued = false;
	let measurement: Measurement = { status: 'idle' };
	let comparing = false;
	// Run at most one extra, uncompressed build. Recheck visible headings after
	// each completion instead of queuing work for old selections or scroll positions.
	const compareVisible = async (rows: Row[]) => {
		const { minify } = state;
		for (const { kind, section } of rows) {
			const { load, entry } = section;
			if (kind !== 'header' || load.status !== 'loaded' || !load.exports.length) {
				continue;
			}
			const {
				names, full, selected, save,
			} = comparison(state, section)!;
			const all = names.length === load.exports.length || selected !== undefined;
			if (all && full !== undefined) {
				continue;
			}
			const version = selectionVersion;
			comparing = true;
			const size = await session.measureImports([{
				entry,
				exports: all ? load.exports : names,
			}], [], minify).then(
				bundle => bundle.size,
				// An unavailable comparison must not invalidate a successful combined build.
				() => null,
			);
			if (all ? !load.fullSizes?.has(minify) : version === selectionVersion) {
				save(size, all);
			}
			comparing = false;
			scheduleRender();
			return;
		}
	};
	const view = (): TerminalView => {
		const height = output.rows || 24;
		return {
			// One spare column avoids the pending-wrap state at the right margin
			width: Math.max(10, (output.columns || 80) - 1),
			height,
			viewportHeight: getViewportHeight(height),
		};
	};
	const render = () => {
		renderQueued = false;
		if (!terminal) {
			return;
		}
		const { width, height, viewportHeight } = view();
		const rows = computeLayout(state, width);
		ensureVisible(state, rows, viewportHeight);
		if (!comparing && measurement.status !== 'measuring') {
			track(compareVisible(rows.slice(state.scrollTop, state.scrollTop + viewportHeight)));
		}
		const lines = renderFrame({
			state,
			rows,
			width,
			height,
			title,
			measurement,
		});
		terminal.write(`${SYNC_START}${CURSOR_HOME}${lines.join(`${ERASE_LINE_END}\r\n`)}${ERASE_LINE_END}${ERASE_SCREEN_END}${SYNC_END}`);
	};
	// Coalesces bursts of keys and build completions into one frame per tick
	const scheduleRender = () => {
		if (!renderQueued) {
			renderQueued = true;
			setImmediate(render);
		}
	};

	// Coalesced measurement: one build at a time, rerun only for the latest selection
	let selectionVersion = 0;
	const measureLatest = async () => {
		let target = -1;
		while (target !== selectionVersion) {
			target = selectionVersion;
			const entries = selectionEntries(state);
			let next: Measurement;
			if (entries.length === 0) {
				next = { status: 'idle' };
			} else {
				try {
					const result: BundleSizes = await session.measureImports(entries, sizes, state.minify);
					next = {
						status: 'done',
						sizes: result,
					};
				} catch (error) {
					next = {
						status: 'error',
						message: errorMessage(error),
					};
				}
			}
			// A newer selection makes this result stale; loop to measure it instead
			if (target === selectionVersion) {
				measurement = next;
				if (entries.length === 1 && next.status === 'done') {
					const [{ entry, exports: names }] = entries;
					const section = state.sections.find(item => item.entry === entry);
					if (section?.load.status === 'loaded') {
						const all = names.length === section.load.exports.length;
						comparison(state, section)?.save(next.sizes.size, all);
					}
				}
			}
		}
	};
	const requestMeasurement = () => {
		selectionVersion += 1;
		if (measurement.status !== 'measuring') {
			measurement = {
				status: 'measuring',
				sizes: measurement.status === 'done' ? measurement.sizes : undefined,
			};
			track(measureLatest().finally(scheduleRender));
		}
	};

	let result: Outcome | undefined;
	const discover = (target: string) => {
		track(session.discover(target).then(
			(discovered) => {
				const effect = finishLoad(state, target, {
					status: 'loaded',
					exports: discovered.exports,
				});
				if (effect.type === 'selection' && result !== 'abort') {
					requestMeasurement();
				}
			},
			(error: unknown) => {
				finishLoad(state, target, {
					status: 'error',
					message: errorMessage(error),
				});
			},
		).finally(scheduleRender));
	};

	const { promise: outcome, resolve, reject } = Promise.withResolvers<Outcome>();
	const onData = (data: string) => {
		try {
			for (const key of parseKeys(data)) {
				const effect = handleKey(state, key, view());
				if (effect.type === 'finish' || effect.type === 'abort') {
					resolve(effect.type);
					return;
				}
				if (effect.type === 'discover') {
					discover(effect.subpath);
				} else if (effect.type === 'selection') {
					requestMeasurement();
				}
			}
			scheduleRender();
		} catch (error) {
			reject(error);
		}
	};
	const onSignal = () => resolve('abort');

	let failure: PromiseRejectedResult | undefined;
	try {
		using active = openTerminal(input, output);
		terminal = active;
		using _subscriptions = subscribe([
			[input, 'data', onData],
			[output, 'resize', scheduleRender],
			[process, 'SIGTERM', onSignal],
			[process, 'SIGHUP', onSignal],
		]);
		render();
		result = await outcome;
	} finally {
		terminal = undefined;
		if (tasks.size > 0) {
			process.stderr.write('Waiting for running builds to finish…\n');
		}
		// Builds read the install directory, which the caller disposes after this returns
		// A pending select-all can start a measurement after discovery completes.
		while (tasks.size > 0) {
			const pending = [...tasks];
			tasks.clear();
			const settled = await Promise.allSettled(pending);
			failure ??= settled.find(item => item.status === 'rejected');
		}
	}
	if (failure) {
		throw failure.reason;
	}

	if (result === 'abort') {
		return { type: 'abort' };
	}
	// Callbacks assign `measurement`, which control-flow narrowing cannot see
	const final = measurement as Measurement;
	if (final.status === 'error') {
		throw new Error(final.message);
	}
	return {
		type: 'finish',
		minify: state.minify,
		selection: selectionEntries(state),
		sizes: final.status === 'done' ? final.sizes : undefined,
	};
};
