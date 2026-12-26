import type { Key } from './keys.js';

/** Column where export cells start, aligned with the header's subpath text */
export const INDENT = 3;
export const GAP = 2;

/** Focus indicator, circle and surrounding space */
export const MARK_WIDTH = 4;
const MAX_NAME_WIDTH = 40;

export type Load =
	| { status: 'idle' }
	| {
		status: 'loading';
		selectAll: boolean;
	}
	| {
		status: 'loaded';
		exports: string[];
		fullSizes?: Map<boolean, number | null>;
		selection?: {
			minify: boolean;
			key: string;
			size: number | null;
		};
	}
	| {
		status: 'error';
		message: string;
	};

export type Section = {
	subpath: string;
	entry: string;
	load: Load;
	expanded: boolean;
};

/** Identifies the focused cell by name so it survives filtering and resizing */
type Focus = {
	subpath: string;

	/** Undefined focuses the section header */
	name: string | undefined;
};

export type PickerState = {
	sections: Section[];
	selected: Map<string, {
		subpath: string;
		name: string;
	}>;
	focus: Focus;

	/** Preferred column for vertical movement, like a text editor's goal column */
	goalX: number;
	filter: string;
	editingFilter: boolean;
	minify: boolean;
	scrollTop: number;
};

type Cell = {
	name: string;
	x: number;
};

export type Row =
	| {
		kind: 'header';
		section: Section;

		/** Matching export count while a filter is active */
		matches: number | undefined;
	}
	| {
		kind: 'items';
		section: Section;
		cells: Cell[];
		cellWidth: number;
	}
	| {
		kind: 'note';
		section: Section;
		text: string;
		tone: 'muted' | 'error';
	};

export type View = {
	width: number;
	viewportHeight: number;
};

export type Effect =
	| { type: 'none' }
	| {
		type: 'discover';
		subpath: string;
	}
	| { type: 'selection' }
	| { type: 'finish' }
	| { type: 'abort' };

const none: Effect = { type: 'none' };

export const selectionKey = (subpath: string, name: string) => `${subpath}\n${name}`;

export const createPickerState = (
	subpaths: string[],
	initial: {
		subpath: string;
		packageName: string;
		exports: string[];
	},
): PickerState => ({
	sections: subpaths.map(subpath => ({
		subpath,
		entry: initial.packageName + subpath.slice(1),
		expanded: subpath === initial.subpath,
		load: subpath === initial.subpath
			? {
				status: 'loaded',
				exports: initial.exports,
			}
			: { status: 'idle' },
	})),
	selected: new Map(),
	focus: {
		subpath: initial.subpath,
		name: initial.exports[0],
	},
	goalX: INDENT,
	filter: '',
	editingFilter: false,
	minify: true,
	scrollTop: 0,
});

const pushGrid = (rows: Row[], section: Section, names: string[], width: number) => {
	const contentWidth = Math.max(1, width - INDENT);
	let longest = 0;
	for (const name of names) {
		longest = Math.max(longest, name.length);
	}
	const cellWidth = Math.min(MARK_WIDTH + Math.min(longest, MAX_NAME_WIDTH) + GAP, contentWidth);
	// The last column needs no trailing gap
	const columns = Math.max(1, Math.floor((contentWidth + GAP) / cellWidth));
	for (let start = 0; start < names.length; start += columns) {
		rows.push({
			kind: 'items',
			section,
			cells: names.slice(start, start + columns).map((name, column) => ({
				name,
				x: INDENT + (column * cellWidth),
			})),
			cellWidth,
		});
	}
};

const note = (section: Section, text: string, tone: 'muted' | 'error'): Row => ({
	kind: 'note',
	section,
	text,
	tone,
});

const pushBody = (rows: Row[], section: Section, names: string[], width: number) => {
	const { load } = section;
	if (load.status === 'loading') {
		rows.push(note(section, 'Discovering exports…', 'muted'));
	} else if (load.status === 'error') {
		rows.push(note(section, load.message, 'error'));
	} else if (names.length === 0) {
		rows.push(note(section, 'No named exports', 'muted'));
	} else {
		pushGrid(rows, section, names, width);
	}
};

/**
 * Lays sections out as rows: a header per visible section, then row-major
 * export cells. A filter shows sections whose subpath matches, and loaded
 * sections with matching exports (expanded so the matches are reachable).
 */
export const computeLayout = (state: PickerState, width: number): Row[] => {
	const rows: Row[] = [];
	const query = state.filter.toLowerCase();
	for (const section of state.sections) {
		const { load } = section;
		const subpathMatches = section.subpath.toLowerCase().includes(query)
			|| (query.includes('/') && section.entry.toLowerCase().includes(query));
		let names: string[] = [];
		if (load.status === 'loaded') {
			names = subpathMatches
				? load.exports
				: load.exports.filter(name => name.toLowerCase().includes(query));
		}
		if (!subpathMatches && names.length === 0) {
			continue;
		}
		rows.push({
			kind: 'header',
			section,
			matches: query && load.status === 'loaded' ? names.length : undefined,
		});
		if (!section.expanded && subpathMatches) {
			continue;
		}
		pushBody(rows, section, names, width);
	}
	return rows;
};

type Position = {
	row: number;

	/** -1 for a header */
	cell: number;
};

const findPosition = (rows: Row[], { subpath, name }: Focus): Position | undefined => {
	for (const [index, row] of rows.entries()) {
		if (row.section.subpath !== subpath) {
			continue;
		}
		if (row.kind === 'header' && name === undefined) {
			return {
				row: index,
				cell: -1,
			};
		}
		if (row.kind === 'items' && name !== undefined) {
			const cell = row.cells.findIndex(item => item.name === name);
			if (cell !== -1) {
				return {
					row: index,
					cell,
				};
			}
		}
	}
};

const setFocus = (state: PickerState, row: Row, cell: number) => {
	state.focus = {
		subpath: row.section.subpath,
		name: row.kind === 'items' ? row.cells[cell].name : undefined,
	};
};

const focusX = (row: Row, cell: number) => (row.kind === 'items' ? row.cells[cell].x : 0);

const isFocusable = (row: Row) => row.kind !== 'note';

/** Keeps focus on a visible cell, falling back to its header, then the first row */
const normalizeFocus = (state: PickerState, rows: Row[]) => {
	if (findPosition(rows, state.focus)) {
		return;
	}
	const header = findPosition(rows, {
		subpath: state.focus.subpath,
		name: undefined,
	});
	if (header) {
		setFocus(state, rows[header.row], -1);
		return;
	}
	const first = rows.find(isFocusable);
	if (first) {
		setFocus(state, first, 0);
	}
};

const nextFocusableRow = (rows: Row[], from: number, delta: number) => {
	for (let index = from + delta; index >= 0 && index < rows.length; index += delta) {
		if (isFocusable(rows[index])) {
			return index;
		}
	}
};

const moveVertical = (
	state: PickerState,
	rows: Row[],
	position: Position,
	delta: number,
	steps: number,
) => {
	let target = position.row;
	for (let step = 0; step < steps; step += 1) {
		const next = nextFocusableRow(rows, target, delta);
		if (next === undefined) {
			break;
		}
		target = next;
	}
	if (target === position.row) {
		return;
	}
	const row = rows[target];
	let cell = 0;
	if (row.kind === 'items') {
		cell = row.cells.findLastIndex(item => item.x <= state.goalX);
		cell = Math.max(cell, 0);
	}
	setFocus(state, row, cell);
};

/** Moves through cells in reading order (row-major), crossing rows and sections */
const moveHorizontal = (state: PickerState, rows: Row[], position: Position, delta: number) => {
	const current = rows[position.row];
	let { row } = position;
	let cell = position.cell + delta;
	const lastCell = current.kind === 'items' ? current.cells.length - 1 : -1;
	if (current.kind === 'header' || cell < 0 || cell > lastCell) {
		const next = nextFocusableRow(rows, position.row, delta);
		if (next === undefined) {
			return;
		}
		row = next;
		const target = rows[row];
		cell = delta > 0 || target.kind !== 'items' ? 0 : target.cells.length - 1;
	}
	setFocus(state, rows[row], cell);
	state.goalX = focusX(rows[row], cell);
};

const jumpSection = (state: PickerState, rows: Row[], position: Position, delta: number) => {
	const headers = rows.flatMap((row, index) => (row.kind === 'header' ? [index] : []));
	const current = headers.findLastIndex(index => index <= position.row);
	// Tab from inside a section lands on the next header; Shift+Tab returns to its own
	const offset = delta < 0 && position.cell !== -1 ? 0 : delta;
	const target = headers[(current + offset + headers.length) % headers.length];
	setFocus(state, rows[target], -1);
};

export const allSelected = (state: PickerState, subpath: string, names: string[]) => (
	names.length > 0 && names.every(name => state.selected.has(selectionKey(subpath, name)))
);

const toggleExports = (state: PickerState, subpath: string, names: string[]): Effect => {
	if (!names.length) {
		return none;
	}
	const clear = allSelected(state, subpath, names);
	for (const name of names) {
		const key = selectionKey(subpath, name);
		if (clear) {
			state.selected.delete(key);
		} else {
			state.selected.set(key, {
				subpath,
				name,
			});
		}
	}
	return { type: 'selection' };
};

const activate = (state: PickerState, rows: Row[], position: Position, key: 'space' | 'enter'): Effect => {
	const row = rows[position.row];
	if (row.kind === 'items') {
		const { name } = row.cells[position.cell];
		return toggleExports(state, row.section.subpath, [name]);
	}
	const { section } = row;
	if (section.load.status === 'idle' || section.load.status === 'error') {
		section.load = {
			status: 'loading',
			selectAll: key === 'space',
		};
		section.expanded = key === 'enter';
		return {
			type: 'discover',
			subpath: section.subpath,
		};
	}
	if (key === 'space') {
		if (section.load.status === 'loading') {
			section.load.selectAll = !section.load.selectAll;
			return none;
		}
		return toggleExports(state, section.subpath, section.load.exports);
	}
	section.expanded = !section.expanded;
	return none;
};

const navigate = (state: PickerState, key: Key, view: View): Effect => {
	const rows = computeLayout(state, view.width);
	normalizeFocus(state, rows);
	const position = findPosition(rows, state.focus);
	if (!position) {
		return none;
	}
	if (key.name === 'space' || key.name === 'enter') {
		return activate(state, rows, position, key.name);
	}
	const page = Math.max(1, view.viewportHeight - 1);
	const vertical: Partial<Record<Key['name'], number>> = {
		up: -1,
		down: 1,
		pageup: -page,
		pagedown: page,
		home: -rows.length,
		end: rows.length,
	};
	const steps = vertical[key.name];
	if (steps !== undefined) {
		moveVertical(state, rows, position, Math.sign(steps), Math.abs(steps));
	} else if (key.name === 'left' || key.name === 'right') {
		moveHorizontal(state, rows, position, key.name === 'left' ? -1 : 1);
	} else if (key.name === 'tab' || key.name === 'backtab') {
		jumpSection(state, rows, position, key.name === 'tab' ? 1 : -1);
	}
	return none;
};

const setFilter = (state: PickerState, filter: string, view: View) => {
	state.filter = filter;
	normalizeFocus(state, computeLayout(state, view.width));
};

const editFilter = (state: PickerState, key: Key, view: View): Effect | undefined => {
	switch (key.name) {
		case 'char': {
			setFilter(state, state.filter + key.char, view);
			return none;
		}
		case 'backspace': {
			setFilter(state, [...state.filter].slice(0, -1).join(''), view);
			return none;
		}
		case 'enter': {
			state.editingFilter = false;
			return none;
		}
		case 'escape': {
			state.editingFilter = false;
			setFilter(state, '', view);
			return none;
		}
		case 'space': {
			return none;
		}
		default: {
			// Navigation keys leave the filter input and act on the list
			state.editingFilter = false;
		}
	}
};

export const handleKey = (state: PickerState, key: Key, view: View): Effect => {
	if (key.name === 'interrupt') {
		return { type: 'abort' };
	}
	if (state.editingFilter) {
		const effect = editFilter(state, key, view);
		if (effect) {
			return effect;
		}
	}
	if (key.name === 'char') {
		if (key.char === 'q') {
			return { type: 'finish' };
		}
		if (key.char === 'm') {
			state.minify = !state.minify;
			return { type: 'selection' };
		}
		if (key.char === '/') {
			state.editingFilter = true;
		}
		return none;
	}
	if (key.name === 'escape') {
		setFilter(state, '', view);
		return none;
	}
	return navigate(state, key, view);
};

/** Scrolls the viewport just enough to show the focused row */
export const ensureVisible = (state: PickerState, rows: Row[], viewportHeight: number) => {
	const position = findPosition(rows, state.focus);
	if (position) {
		if (position.row < state.scrollTop) {
			state.scrollTop = position.row;
		} else {
			// Reveal the first row of exports when expanding a header at the bottom.
			const row = rows[position.row];
			const preview = row.kind === 'header' && row.section.expanded && viewportHeight > 1;
			const bottom = position.row + (preview ? 1 : 0);
			state.scrollTop = Math.max(state.scrollTop, bottom - viewportHeight + 1);
		}
	}
	state.scrollTop = Math.max(0, Math.min(state.scrollTop, rows.length - viewportHeight));
};

export const finishLoad = (
	state: PickerState,
	subpath: string,
	load: Load & { status: 'loaded' | 'error' },
) => {
	const section = state.sections.find(item => item.subpath === subpath);
	if (!section || section.load.status !== 'loading') {
		return none;
	}
	const { selectAll } = section.load;
	section.load = load;
	return selectAll && load.status === 'loaded' ? toggleExports(state, subpath, load.exports) : none;
};

// Use discovery order so selecting all individually produces the same consumer as the heading.
const selectedNames = (state: PickerState, { subpath, load }: Section) => (
	load.status === 'loaded' ? load.exports.filter(name => state.selected.has(selectionKey(subpath, name))) : []
);

export const selectionEntries = (state: PickerState) => state.sections.flatMap((section) => {
	const names = selectedNames(state, section);
	return names.length
		? [{
			entry: section.entry,
			exports: names,
		}]
		: [];
});

/** Keep both full sizes, but only the last partial selection for each heading. */
export const comparison = (state: PickerState, section: Section) => {
	const { load } = section;
	if (load.status !== 'loaded') {
		return;
	}
	const { minify } = state;
	const names = selectedNames(state, section);
	const total = load.exports.length;
	const full = total === 0 ? 0 : load.fullSizes?.get(minify);
	const key = JSON.stringify(names);
	let selected = names.length === 0 ? 0 : full;
	if (names.length > 0 && names.length < total) {
		selected = load.selection?.minify === minify && load.selection.key === key
			? load.selection.size
			: undefined;
	}
	return {
		names,
		full,
		selected,
		save: (size: number | null, all: boolean) => {
			if (all) {
				load.fullSizes ??= new Map();
				load.fullSizes.set(minify, size);
			} else {
				load.selection = {
					minify,
					key,
					size,
				};
			}
		},
	};
};
