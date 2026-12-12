import ansis from 'ansis';
import type { BundleSizes } from '../../../bundle/index.js';
import { formatBundleSizes, formatSize } from '../format.js';
import {
	GAP, INDENT, MARK_WIDTH, selectionKey, type PickerState, type Row,
} from './model.js';

/** Title, filter or rule, status, and hints around the scrolling viewport */
export const CHROME_LINES = 4;

export type Measurement =
	| { status: 'idle' }
	| { status: 'measuring' }
	| {
		status: 'done';
		sizes: BundleSizes;
		delta: number;
	}
	| {
		status: 'error';
		message: string;
	};

type Segment = [text: string, style?: (text: string) => string];

// Package-controlled names and errors must not inject terminal control sequences
// eslint-disable-next-line no-control-regex
const controlCharacters = /[\u0000-\u001F\u007F-\u009F]/g;

export const sanitize = (text: string) => text.replaceAll(controlCharacters, '?');

/** Joins styled segments, cutting the plain text at `width` columns */
const compose = (segments: Segment[], width: number, suffix = '') => {
	let remaining = width;
	let line = '';
	for (const [text, style] of segments) {
		if (remaining <= 0) {
			break;
		}
		const part = text.length > remaining ? text.slice(0, remaining) : text;
		remaining -= part.length;
		line += style ? style(part) : part;
	}
	return suffix.length <= remaining ? line + ansis.dim(suffix) : line;
};

const truncate = (text: string, width: number) => (
	text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text
);

const headerSegments = (
	row: Row & { kind: 'header' },
	focused: boolean,
	selectedCount: number,
): Segment[] => {
	const { section, matches } = row;
	const label = `${section.expanded ? '▾' : '▸'} ${sanitize(section.subpath)}`;
	const segments: Segment[] = [
		[focused ? '>' : ' '],
		[label, focused ? ansis.inverse.bold : (section.expanded ? ansis.bold : undefined)],
	];
	const { load } = section;
	switch (load.status) {
		case 'loading': {
			segments.push(['  discovering…', ansis.yellow]);
			break;
		}
		case 'error': {
			segments.push(['  failed, press enter to retry', ansis.red]);
			break;
		}
		case 'loaded': {
			const count = load.exports.length;
			segments.push([`  ${count} export${count === 1 ? '' : 's'}`, ansis.dim]);
			if (matches !== undefined) {
				segments.push([` · ${matches} matching`, ansis.dim]);
			}
			break;
		}
		// Idle sections have no metadata until discovered
		default:
	}
	if (selectedCount > 0) {
		segments.push([` · ${selectedCount} selected`, ansis.green]);
	}
	return segments;
};

const itemSegments = (
	row: Row & { kind: 'items' },
	state: PickerState,
	focusedName: string | undefined,
): Segment[] => {
	const segments: Segment[] = [[' '.repeat(INDENT - 1)]];
	const labelWidth = row.cellWidth - GAP;
	for (const { name } of row.cells) {
		const checked = state.selected.has(selectionKey(row.section.subpath, name));
		const text = truncate(sanitize(name), labelWidth - MARK_WIDTH).padEnd(labelWidth - MARK_WIDTH);
		const mark = checked ? '[x]' : '[ ]';
		if (name === focusedName) {
			segments.push(['>'], [`${mark} ${text}`, checked ? ansis.inverse.green : ansis.inverse]);
		} else {
			segments.push(
				[` ${mark}`, checked ? ansis.green.bold : ansis.dim],
				[` ${text}`, checked ? ansis.green : undefined],
			);
		}
		segments.push([' '.repeat(GAP - 1)]);
	}
	return segments;
};

const statusSegments = (state: PickerState, measurement: Measurement, width: number): Segment[] => {
	const count = state.selected.size;
	const segments: Segment[] = [[` ${count} selected  `, ansis.bold]];
	switch (measurement.status) {
		case 'idle': {
			segments.push(['Select exports to measure their combined bundle', ansis.dim]);
			break;
		}
		case 'measuring': {
			segments.push(['measuring…', ansis.yellow]);
			break;
		}
		case 'done': {
			const total = formatBundleSizes(measurement.sizes);
			if (segments[0][0].length + total.length > width) {
				segments[0][0] = ` ${count}× `;
				segments.push([total.replace('minified', 'min'), ansis.cyan.bold]);
				return segments;
			}
			segments.push([total, ansis.cyan.bold]);
			const { delta } = measurement;
			if (delta !== 0) {
				segments.push([`  ${delta > 0 ? '+' : '-'}${formatSize(Math.abs(delta))}`, ansis.dim]);
			}
			break;
		}
		default: {
			segments.push([sanitize(measurement.message.split('\n', 1)[0]), ansis.red]);
		}
	}
	return segments;
};

const filterSegments = (state: PickerState, width: number): Segment[] => {
	if (!state.editingFilter && !state.filter) {
		return [['─'.repeat(width), ansis.dim]];
	}
	const segments: Segment[] = [[' / ', ansis.cyan.bold], [sanitize(state.filter)]];
	if (state.editingFilter) {
		segments.push([' ', ansis.inverse]);
	}
	return segments;
};

const hints = (editingFilter: boolean) => (
	editingFilter
		? ' type to filter · ↑↓ list · enter keep · esc clear'
		: ' ←↑↓→ move · space select/expand · tab section · / filter · esc clear · q done'
);

/** Renders exactly `height` lines, each at most `width` columns */
export const renderFrame = ({
	state, rows, width, height, title, measurement,
}: {
	state: PickerState;
	rows: Row[];
	width: number;
	height: number;
	title: string;
	measurement: Measurement;
}) => {
	const viewportHeight = Math.max(1, height - CHROME_LINES);
	const selectedCounts = new Map<string, number>();
	for (const { subpath } of state.selected.values()) {
		selectedCounts.set(subpath, (selectedCounts.get(subpath) ?? 0) + 1);
	}
	const entryCount = state.sections.length;
	const lines = [
		compose([
			[' pkg-size bundle ', ansis.bold],
			[sanitize(title), ansis.cyan],
		], width, `  ${entryCount} entry point${entryCount === 1 ? '' : 's'}`),
		compose(filterSegments(state, width), width),
	];

	const { focus } = state;
	for (const row of rows.slice(state.scrollTop, state.scrollTop + viewportHeight)) {
		const isFocusedSection = row.section.subpath === focus.subpath;
		let segments: Segment[];
		if (row.kind === 'header') {
			segments = headerSegments(
				row,
				isFocusedSection && focus.name === undefined,
				selectedCounts.get(row.section.subpath) ?? 0,
			);
		} else if (row.kind === 'items') {
			segments = itemSegments(row, state, isFocusedSection ? focus.name : undefined);
		} else {
			segments = [[' '.repeat(INDENT)], [sanitize(row.text), row.tone === 'error' ? ansis.red : ansis.dim]];
		}
		lines.push(compose(segments, width));
	}
	if (rows.length === 0) {
		lines.push(compose([[' '.repeat(INDENT)], ['No entry points or exports match the filter', ansis.dim]], width));
	}
	while (lines.length < 2 + viewportHeight) {
		lines.push('');
	}

	const status = statusSegments(state, measurement, width);
	const last = Math.min(rows.length, state.scrollTop + viewportHeight);
	const range = rows.length > viewportHeight ? `  rows ${state.scrollTop + 1}-${last} of ${rows.length}` : '';
	const help = width < 77 && !state.editingFilter ? ' ←↑↓→  space  tab  / find  q quit' : hints(state.editingFilter);
	lines.push(compose(status, width, range), compose([[help, ansis.dim]], width));
	return lines.slice(0, height);
};
