// Applying a whole-string edit to a shared `Y.Text` as the smallest change that turns the current content into
// the next: one delete and one insert between the common prefix and suffix. That is how the editor's keystroke
// reaches Yjs, and why two people typing in one block at different places both survive (D-005).

import type * as Y from 'yjs';

/**
 * Make `ytext` hold `next`, changing only the middle that differs. Equal strings change nothing and open no
 * transaction. Callers that want the change tracked by a local origin wrap this in their own transaction.
 */
export function applyStringDiff(ytext: Y.Text, next: string): void {
	const cur = ytext.toString();
	if (cur === next) return;
	let start = 0;
	const maxStart = Math.min(cur.length, next.length);
	while (start < maxStart && cur[start] === next[start]) start++;
	let endCur = cur.length;
	let endNext = next.length;
	while (endCur > start && endNext > start && cur[endCur - 1] === next[endNext - 1]) {
		endCur--;
		endNext--;
	}
	// Never cut a surrogate pair: Y.Text indexes UTF-16 units, and half a pair is stored as U+FFFD. The prefix
	// stops before a high surrogate, the suffixes start after one, so both halves move together.
	if (start > 0 && isHigh(cur.charCodeAt(start - 1))) start--;
	if (endCur < cur.length && isLow(cur.charCodeAt(endCur))) {
		endCur++;
		endNext++;
	}
	// A peer's `Y.Text` can also hold embeds, which `toString()` skips but its indexes count: when the two
	// lengths disagree, the string indexes of the change have to be mapped to `Y.Text` indexes before it is
	// applied, or the delete and the insert land in the wrong place.
	const mapped = ytext.length !== cur.length;
	const yStart = mapped ? yIndexOf(ytext, start) : start;
	// the end sits right after the last deleted character, so an embed between it and the next one stays
	const yEnd = !mapped ? endCur : endCur > start ? yIndexOf(ytext, endCur - 1) + 1 : yStart;
	ytext.delete(yStart, yEnd - yStart);
	if (endNext > start) ytext.insert(yStart, next.slice(start, endNext));
}

/** The `Y.Text` index of the `index`-th character of `ytext.toString()`, or the text's length when
 * `index` is the string's length: a string insert advances both the string and the `Y.Text`, an embed
 * only the `Y.Text`. An embed sitting exactly at a boundary counts as before the character that follows
 * it in the string, so an edit that starts right behind an embed starts after it and its delete cannot
 * cut the embed out. */
function yIndexOf(ytext: Y.Text, index: number): number {
	let seen = 0;
	let at = 0;
	for (const op of ytext.toDelta()) {
		if (typeof op.insert === 'string') {
			if (index < seen + op.insert.length) return at + (index - seen);
			seen += op.insert.length;
			at += op.insert.length;
		} else {
			at += 1;
		}
	}
	return at;
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;
