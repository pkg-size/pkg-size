export type Key =
	| {
		name: 'up' | 'down' | 'left' | 'right' | 'tab' | 'backtab' | 'enter' | 'space'
			| 'escape' | 'backspace' | 'pageup' | 'pagedown' | 'home' | 'end' | 'interrupt';
	}
	| {
		name: 'char';
		char: string;
	};

type KeyName = Exclude<Key['name'], 'char'>;

const finalKeys: Record<string, KeyName> = {
	A: 'up',
	B: 'down',
	C: 'right',
	D: 'left',
	H: 'home',
	F: 'end',
	Z: 'backtab',
};

const tildeKeys: Record<string, KeyName> = {
	1: 'home',
	4: 'end',
	5: 'pageup',
	6: 'pagedown',
	7: 'home',
	8: 'end',
};

const controlKeys: Record<string, KeyName> = {
	'\u0003': 'interrupt',
	'\r': 'enter',
	'\n': 'enter',
	'\t': 'tab',
	' ': 'space',
	'\u007F': 'backspace',
	'\b': 'backspace',
};

const isFinalByte = (code: number) => code >= 0x40 && code <= 0x7E;

/**
 * Decodes one raw-mode stdin chunk. Unknown escape sequences are consumed whole
 * so their bytes never reach the filter as text.
 */
export const parseKeys = (data: string): Key[] => {
	const keys: Key[] = [];
	let index = 0;
	while (index < data.length) {
		const character = data[index];
		if (character !== '\u001B') {
			const control = controlKeys[character];
			if (control) {
				keys.push({ name: control });
				index += 1;
				continue;
			}
			const codePoint = data.codePointAt(index)!;
			const text = String.fromCodePoint(codePoint);
			index += text.length;
			// Drop remaining C0 and C1 controls
			if (codePoint >= 0x20 && (codePoint < 0x7F || codePoint > 0x9F)) {
				keys.push({
					name: 'char',
					char: text,
				});
			}
			continue;
		}

		const introducer = data[index + 1];
		if (introducer === '[') {
			let end = index + 2;
			while (end < data.length && !isFinalByte(data.codePointAt(end)!)) {
				end += 1;
			}
			const parameters = data.slice(index + 2, end);
			const final = data[end];
			const name = final === '~' ? tildeKeys[parameters.split(';', 1)[0]] : finalKeys[final];
			if (name) {
				keys.push({ name });
			}
			index = end + 1;
			continue;
		}
		if (introducer === 'O' && index + 2 < data.length) {
			const name = finalKeys[data[index + 2]];
			if (name) {
				keys.push({ name });
			}
			index += 3;
			continue;
		}

		// A lone ESC, or ESC followed by an Alt-modified key: treat as Escape
		keys.push({ name: 'escape' });
		index += 1;
	}
	return keys;
};
