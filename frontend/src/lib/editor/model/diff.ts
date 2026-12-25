// What a version of a page changed against the one before it, block by block, by id (offidia's compare,
// version-history.js:170-188, read the other way round: offidia compares with the page as it stands).
// A table kept by a version is compared by its rows' and columns' ids (D-031).

import { filterBlock, filterMarks } from './comment-marks';
import type { BlockView, TableView } from './schema';

/** `add`: only in the later page (it added the block); `del`: only in the earlier one (it removed the block);
 * `chg`: in both, with different content. */
export type DiffMark = 'add' | 'del' | 'chg';

export interface DiffRow {
	block: BlockView;
	mark: DiffMark | null;
}

/** The title's change between two pages, with what the earlier page had. */
export interface TitleDiff {
	/** `chg` when the title or the icon differs; `add` when there is no earlier page and the later one has either;
	 * null when neither differs. */
	mark: DiffMark | null;
	/** The earlier page's title: the empty string when there is no earlier page. */
	title: string;
	/** The earlier page's icon: null when it has none or there is no earlier page. */
	icon: string | null;
}

/** A block's content, for telling a change: every field but `id`, `pos` and `open`, its text and cells read past
 * their comment marks (a comment changes nothing in the text, D-035). */
export function blockSig(block: BlockView): string {
	const { id: _id, pos: _pos, open: _open, ...content } = block;
	return JSON.stringify(filterBlock(content));
}

/** offidia's `diffBlocks`: the later page's blocks in its order, each block only in `before` slotted in after the
 * later page's blocks that precede it there. */
export function diffBlocks(after: readonly BlockView[], before: readonly BlockView[]): DiffRow[] {
	const at = new Map(before.map((block, i) => [block.id, i] as const));
	const inAfter = new Set(after.map((block) => block.id));
	const out: DiffRow[] = [];
	let k = 0;
	const beforeOnly = (to: number): void => {
		for (; k < to; k += 1) {
			const block = before[k];
			if (!inAfter.has(block.id)) out.push({ block, mark: 'del' });
		}
	};
	for (const block of after) {
		const i = at.get(block.id);
		if (i === undefined) {
			out.push({ block, mark: 'add' });
			continue;
		}
		if (i >= k) {
			beforeOnly(i);
			k = i + 1;
		}
		out.push({ block, mark: blockSig(block) === blockSig(before[i]) ? null : 'chg' });
	}
	beforeOnly(before.length);
	return out;
}

/** What a version changed in a table it kept, by row and column ids. */
export interface TableDiff {
	/** Row id → `add` (only in the later table) or `del` (live in the earlier one, not in the later). */
	rows: Map<string, 'add' | 'del'>;
	/** Column id → the same, for columns. */
	cols: Map<string, 'add' | 'del'>;
	/** `${row}:${col}` → the earlier cell's stored HTML, for each cell whose row and column are live in both tables
	 * and whose stored HTML differs, comment marks read past. */
	cells: Map<string, string>;
}

/** Each id of `after` missing from `before` as `add`, each of `before` missing from `after` as `del`. */
function idMarks(after: readonly { id: string }[], before: readonly { id: string }[]): Map<string, 'add' | 'del'> {
	const out = new Map<string, 'add' | 'del'>();
	const was = new Set(before.map((entry) => entry.id));
	const now = new Set(after.map((entry) => entry.id));
	for (const id of now) if (!was.has(id)) out.set(id, 'add');
	for (const id of was) if (!now.has(id)) out.set(id, 'del');
	return out;
}

/** Compare a table with its earlier self by ids (D-031). Pure: no DOM. */
export function diffTable(after: TableView, before: TableView): TableDiff {
	const rows = idMarks(after.rows, before.rows);
	const cols = idMarks(after.cols, before.cols);
	const cells = new Map<string, string>();
	const earlier = new Map(before.rows.map((row) => [row.id, new Map(row.cells.map((c) => [c.col, c.html]))]));
	for (const row of after.rows) {
		const was = earlier.get(row.id);
		if (was === undefined) continue;
		for (const cell of row.cells) {
			const html = was.get(cell.col);
			// a comment on the cell's words is no change of them (D-035); the earlier HTML is kept as stored
			if (html !== undefined && filterMarks(html) !== filterMarks(cell.html)) {
				cells.set(`${row.id}:${cell.col}`, html);
			}
		}
	}
	return { rows, cols, cells };
}

/** Whether `diff` marks nothing. */
export function tableSame(diff: TableDiff): boolean {
	return diff.rows.size === 0 && diff.cols.size === 0 && diff.cells.size === 0;
}

/** One run of a text compared with an earlier one: kept, inserted, or deleted. */
export interface TextRun {
	kind: 'same' | 'ins' | 'del';
	text: string;
}

/** Past this many single-character edits the diff gives up on finding the kept characters: the changed middle
 * then reads as deleted and inserted whole. Bounds the work on a long block rewritten end to end. */
export const MAX_EDITS = 400;

/** An unchanged run shorter than this, between two changes, is drawn as changed. */
export const MIN_SAME = 3;

type Step = 'same' | 'del' | 'ins';

interface Same {
	kind: 'same';
	text: string;
}

interface Change {
	kind: 'change';
	del: string;
	ins: string;
}

/** Myers' O(ND) shortest edit script from `a` to `b`, one step per element, in order; null past `MAX_EDITS`. */
function myers(a: readonly string[], b: readonly string[]): Step[] | null {
	const n = a.length;
	const m = b.length;
	const max = Math.min(n + m, MAX_EDITS);
	const offset = max + 1;
	const v = new Int32Array(2 * max + 3);
	const trace: Int32Array[] = [];
	for (let d = 0; d <= max; d += 1) {
		trace.push(v.slice());
		for (let k = -d; k <= d; k += 2) {
			const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
			let x = down ? v[offset + k + 1] : v[offset + k - 1] + 1;
			let y = x - k;
			while (x < n && y < m && a[x] === b[y]) {
				x += 1;
				y += 1;
			}
			v[offset + k] = x;
			if (x >= n && y >= m) return backtrack(trace, offset, n, m);
		}
	}
	return null;
}

/** Walk `trace` back from the end to the start, one edit per round and the kept run before it. */
function backtrack(trace: readonly Int32Array[], offset: number, n: number, m: number): Step[] {
	const out: Step[] = [];
	let x = n;
	let y = m;
	for (let d = trace.length - 1; d > 0; d -= 1) {
		const v = trace[d];
		const k = x - y;
		const down = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]);
		const prevX = v[offset + (down ? k + 1 : k - 1)];
		const prevY = prevX - (down ? k + 1 : k - 1);
		while (x > prevX && y > prevY) {
			out.push('same');
			x -= 1;
			y -= 1;
		}
		out.push(down ? 'ins' : 'del');
		x = prevX;
		y = prevY;
	}
	for (; x > 0; x -= 1) out.push('same');
	return out.reverse();
}

/** The steps from `a` to `b`: the common head and tail kept, Myers over the middle, the middle replaced whole
 * when Myers gives up. */
function editSteps(a: readonly string[], b: readonly string[]): Step[] {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA -= 1;
		endB -= 1;
	}
	const middle = myers(a.slice(start, endA), b.slice(start, endB)) ?? [
		...new Array<Step>(endA - start).fill('del'),
		...new Array<Step>(endB - start).fill('ins')
	];
	return [...new Array<Step>(start).fill('same'), ...middle, ...new Array<Step>(a.length - endA).fill('same')];
}

/** What changed from `before` to `after`, by characters (code points: a pair is never cut): the runs in reading
 * order, each change as its deleted run, then its inserted one. A short unchanged run between two changes joins
 * them (`MIN_SAME`), so a rewritten word reads as one deletion and one insertion, not a comb of letters. */
export function diffText(before: string, after: string): TextRun[] {
	const a = Array.from(before);
	const b = Array.from(after);
	const groups: Array<Same | Change> = [];
	let i = 0;
	let j = 0;
	for (const step of editSteps(a, b)) {
		let last = groups[groups.length - 1];
		if (step === 'same') {
			if (last === undefined || last.kind !== 'same') {
				last = { kind: 'same', text: '' };
				groups.push(last);
			}
			last.text += a[i];
			i += 1;
			j += 1;
			continue;
		}
		if (last === undefined || last.kind !== 'change') {
			last = { kind: 'change', del: '', ins: '' };
			groups.push(last);
		}
		if (step === 'del') {
			last.del += a[i];
			i += 1;
		} else {
			last.ins += b[j];
			j += 1;
		}
	}
	const joined: Array<Same | Change> = [];
	for (const group of groups) {
		const kept = joined[joined.length - 1];
		const change = joined[joined.length - 2];
		const keptText = kept?.kind === 'same' ? kept.text : '';
		const short = kept?.kind === 'same' && Array.from(keptText).length < MIN_SAME;
		if (group.kind === 'change' && short && change?.kind === 'change') {
			change.del += keptText + group.del;
			change.ins += keptText + group.ins;
			joined.pop();
			continue;
		}
		joined.push(group);
	}
	const out: TextRun[] = [];
	for (const group of joined) {
		if (group.kind === 'same') {
			out.push({ kind: 'same', text: group.text });
			continue;
		}
		if (group.del !== '') out.push({ kind: 'del', text: group.del });
		if (group.ins !== '') out.push({ kind: 'ins', text: group.ins });
	}
	return out;
}