// Which part of a lost cell text one typist's tab puts back (D-031). The text is stored inline HTML several people may
// have written into, so the characters of one of them alone can be half a tag or half an entity: put back as they are,
// they would read as junk.

/** A tag, with its name and whether it closes, or an entity. An attribute's value may hold `>`. */
const TOKEN = /<(\/?)([a-z][a-z0-9]*)(?:"[^"]*"|[^"<>])*>|&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);/gi;

/**
 * For each character of the stored inline HTML `html`, whether the tab that typed the ones `ours` marks puts it back:
 * - a character of the text: when it is ours;
 * - an entity (one character to its reader): whole, when its first character is ours, so exactly one tab puts it back;
 * - a pair of tags: when both are ours to the last character and something between them is put back; else neither, and
 *   the words lose that formatting, never their letters;
 * - `<br>`: when it is all ours;
 * - a `<`, `>` or `&` that is part of none of these: never.
 */
export function ownMarkup(html: string, ours: readonly boolean[]): boolean[] {
	const keep = Array.from(ours);
	const open: Array<{ name: string; start: number; end: number; whole: boolean }> = [];
	const drop = (start: number, end: number): void => {
		keep.fill(false, start, end);
	};
	let read = 0;
	const strays = (end: number): void => {
		for (let i = read; i < end; i++) if (html[i] === '<' || html[i] === '>' || html[i] === '&') keep[i] = false;
	};
	for (const token of html.matchAll(TOKEN)) {
		const start = token.index;
		const end = start + token[0].length;
		strays(start);
		read = end;
		const name = token[2]?.toLowerCase();
		if (name === undefined) {
			keep.fill(ours[start], start, end);
			continue;
		}
		const whole = ours.slice(start, end).every(Boolean);
		if (name === 'br') {
			if (!whole) drop(start, end);
			continue;
		}
		if (token[1] === '') {
			open.push({ name, start, end, whole });
			continue;
		}
		const last = open.at(-1);
		if (last?.name !== name) {
			drop(start, end);
			continue;
		}
		open.length--;
		if (whole && last.whole && keep.slice(last.end, start).includes(true)) continue;
		drop(last.start, last.end);
		drop(start, end);
	}
	strays(html.length);
	for (const one of open) drop(one.start, one.end);
	return keep;
}
