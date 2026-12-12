import ansis from 'ansis';
import type { BundleSizes } from '../../../bundle/index.js';
import { formatSize } from '../format.js';
import {
	GAP, INDENT, MARK_WIDTH, allSelected, comparison, selectionKey, type PickerState, type Row,
} from './model.js';

// Short terminals share the title and filter row and omit the divider and extra hint.
const compact = (height: number) => height < 10;
export const getViewportHeight = (height: number) => (
	Math.max(1, height - (compact(height) ? 4 : 7))
);

export type Measurement =
	| { status: 'idle' }
	| {
		status: 'measuring';
		sizes?: BundleSizes;
	}
	| {
		status: 'done';
		sizes: BundleSizes;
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
	state: PickerState,
	width: number,
): Segment[] => {
	const { section, matches } = row;
	const label = `${section.expanded ? '▾' : '▸'} ${sanitize(section.entry)}`;
	const segments: Segment[] = [
		[focused ? '› ' : '  ', ansis.cyan],
		[label, focused ? ansis.cyan.bold : (section.expanded ? ansis.bold : undefined)],
	];
	const { load } = section;
	switch (load.status) {
		case 'loading': {
			segments.push([load.selectAll ? '  selecting all…' : '  discovering…', ansis.yellow]);
			break;
		}
		case 'error': {
			segments.push(['  failed, press enter to retry', ansis.red]);
			break;
		}
		case 'loaded': {
			const { names, full, selected } = comparison(state, section)!;
			const count = names.length;
			const total = load.exports.length;
			const bytes = (size: number | null | undefined) => {
				if (size === undefined) {
					return '…';
				}
				return size === null ? 'n/a' : formatSize(size);
			};
			const previous = load.selection?.minify === state.minify ? load.selection.size : undefined;
			const current = selected === undefined && typeof previous === 'number'
				? `${bytes(previous)}…`
				: bytes(selected);
			const labelSizes = `${current} / ${bytes(full)}`;
			const available = width - label.length - 2;
			const detail = `${count} of ${total} export${total === 1 ? '' : 's'} selected`;
			// Reserve space for both values so a pending measurement doesn't change the layout.
			const counts = detail.length + '    999.9 kB… / 999.9 kB'.length <= available
				? detail
				: `${count}/${total}`;
			segments.push([`  ${counts}`, ansis.dim]);
			const remaining = available - counts.length - 4;
			if (labelSizes.length <= remaining) {
				segments.push([`  ${labelSizes}`, ansis.cyan]);
			} else if (current.length <= remaining) {
				segments.push([`  ${current}`, ansis.cyan]);
			}
			if (matches !== undefined && matches < total) {
				const matchLabel = ` · ${matches} matching`;
				if (labelSizes.length + matchLabel.length <= remaining) {
					segments.push([matchLabel, ansis.dim]);
				}
			}
			break;
		}
		// Idle sections have no metadata until discovered
		default:
	}
	return segments;
};

const itemSegments = (
	row: Row & { kind: 'items' },
	state: PickerState,
	focusedName: string | undefined,
): Segment[] => {
	const segments: Segment[] = [[' '.repeat(INDENT)]];
	const labelWidth = row.cellWidth - GAP;
	for (const { name } of row.cells) {
		const checked = state.selected.has(selectionKey(row.section.subpath, name));
		const text = truncate(sanitize(name), labelWidth - MARK_WIDTH);
		const focused = name === focusedName;
		segments.push(
			[focused ? '› ' : '  ', ansis.cyan.bold],
			[checked ? '● ' : '○ ', checked || focused ? ansis.cyan : ansis.dim],
			[text, focused ? ansis.bold.underline : (checked ? ansis.cyan : undefined)],
			[' '.repeat(Math.max(0, row.cellWidth - MARK_WIDTH - text.length))],
		);
	}
	return segments;
};

export const renderTotals = (measurement: Measurement, minify: boolean, width: number) => {
	const sizes = measurement.status === 'done' || measurement.status === 'measuring' ? measurement.sizes : undefined;
	const total = sizes ? formatSize(sizes.size) : (measurement.status === 'error' ? '…' : '0 B');
	const lines = [compose([
		['  Total   ', ansis.bold],
		[total.padStart(9), ansis.cyan.bold],
		[minify ? '  minified' : '  unminified', ansis.dim],
	], width, measurement.status === 'measuring' ? '  …' : '')];
	if (measurement.status === 'error') {
		lines.push(compose([[`  ${sanitize(measurement.message.split('\n', 1)[0])}`, ansis.red]], width));
	} else if (sizes) {
		const compressed = sizes.sizeGzip ?? sizes.sizeBrotli;
		if (compressed !== undefined) {
			lines.push(compose([
				[sizes.sizeGzip === undefined ? '  Brotli  ' : '  gzip    ', ansis.dim],
				[formatSize(compressed).padStart(9)],
			], width));
		}
	}
	return lines;
};

const filterSegments = (state: PickerState): Segment[] => {
	if (!state.editingFilter && !state.filter) {
		return [];
	}
	const segments: Segment[] = [[' / ', ansis.cyan.bold], [sanitize(state.filter)]];
	if (state.editingFilter) {
		segments.push([' ', ansis.inverse]);
	}
	return segments;
};

const hints = (state: PickerState, width: number) => {
	const { editingFilter, focus } = state;
	if (editingFilter) {
		return ['', '  enter keep   esc clear'];
	}
	if (focus.name === undefined) {
		const section = state.sections.find(item => item.subpath === focus.subpath);
		const load = section?.load;
		const all = load?.status === 'loading'
			? load.selectAll
			: load?.status === 'loaded' && allSelected(state, focus.subpath, load.exports);
		const action = section?.expanded ? 'collapse' : 'expand';
		const toggle = `  space ${all ? 'clear' : 'select'} all`;
		if (width < 69) {
			return [`  enter ${action}   tab jump`, `${toggle}   q done`];
		}
		return ['', `${toggle}   enter ${action}   tab jump   / filter   m minify   q done`];
	}
	if (width < 69) {
		return ['  ↑↓←→ move   space toggle', '  / find   m minify   q done'];
	}
	return ['', '  ↑↓←→ move   space toggle   tab jump   / filter   m minify   q done'];
};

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
	const viewportHeight = getViewportHeight(height);
	const heading = compose([[`  ${sanitize(title)}`, ansis.bold]], width, `   ${state.selected.size} selected`);
	const filter = compose(filterSegments(state), width);
	const lines = compact(height) ? [filter || heading] : [heading, filter];
	const viewportEnd = lines.length + viewportHeight;

	const { focus } = state;
	for (const row of rows.slice(state.scrollTop, state.scrollTop + viewportHeight)) {
		const isFocusedSection = row.section.subpath === focus.subpath;
		let segments: Segment[];
		if (row.kind === 'header') {
			segments = headerSegments(
				row,
				isFocusedSection && focus.name === undefined,
				state,
				width,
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
	while (lines.length < viewportEnd) {
		lines.push('');
	}

	const [total, compressed = ''] = renderTotals(measurement, state.minify, width);
	const [movement, controls] = hints(state, width);
	if (!compact(height)) {
		lines.push(ansis.dim('─'.repeat(width)));
	}
	lines.push(total, compressed);
	if (!compact(height)) {
		lines.push(ansis.dim(movement.slice(0, width)));
	}
	lines.push(ansis.dim(controls.slice(0, width)));
	return lines.slice(0, height);
};
