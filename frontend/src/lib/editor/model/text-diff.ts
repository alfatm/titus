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
	ytext.delete(start, endCur - start);
	if (endNext > start) ytext.insert(start, next.slice(start, endNext));
}
