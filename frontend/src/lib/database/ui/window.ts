// The arithmetic of a long view's window: its lines are cut into chunks of `CHUNK` lines, only the chunks near the
// scroller's window are drawn, and each chunk not drawn stands as a gap of its height. A chunk drawn once keeps the
// height it was measured at; one never drawn is estimated from what its lines are, scaled by how the drawn ones came
// out. A chunk above the window that changes its height moves the scroller by as much, so what is read stays put.
// No DOM: `LinesWindow` measures and scrolls, these functions say what and by how much.

/** Lines a chunk holds: small enough that drawing one more is cheap, large enough that a window holds few. */
export const CHUNK = 50;

/** How many chunks `lines` lines make. */
export function chunkCount(lines: number, size: number = CHUNK): number {
	return Math.ceil(Math.max(0, lines) / size);
}

/** The lines `[from, to)` of chunk `index`, of `lines` in all. */
export function chunkLines(index: number, lines: number, size: number = CHUNK): { from: number; to: number } {
	const from = index * size;
	return { from, to: Math.min(lines, from + size) };
}

/** The chunk line `line` stands in. */
export function chunkOf(line: number, size: number = CHUNK): number {
	return Math.floor(line / size);
}

/**
 * The height of each chunk: the measured one where there is one, else its estimate (`estimates`, from what its lines
 * are) times the ratio the measured chunks came out at against their own estimates (1 while none is measured).
 */
export function chunkHeights(estimates: readonly number[], measured: ReadonlyMap<number, number>): number[] {
	let real = 0;
	let guessed = 0;
	for (const [index, height] of measured) {
		const estimate = estimates[index];
		if (estimate === undefined || estimate <= 0) continue;
		real += height;
		guessed += estimate;
	}
	const ratio = guessed > 0 ? real / guessed : 1;
	return estimates.map((estimate, index) => measured.get(index) ?? estimate * ratio);
}

/** Where each chunk starts, and the whole height last: `heights.length + 1` numbers. */
export function chunkTops(heights: readonly number[]): number[] {
	const tops = [0];
	let at = 0;
	for (const h of heights) {
		at += h;
		tops.push(at);
	}
	return tops;
}

/**
 * The chunks that meet the span `[from, to)` of the table's own height (`tops` from `chunkTops`), as the first and the
 * last; null when there is none. A span past either end takes the chunk at that end, so a window scrolled past the
 * table still draws its edge.
 */
export function chunksIn(tops: readonly number[], from: number, to: number): { first: number; last: number } | null {
	const count = tops.length - 1;
	if (count <= 0) return null;
	const end = tops[count];
	if (to <= 0) return { first: 0, last: 0 };
	if (from >= end) return { first: count - 1, last: count - 1 };
	let first = 0;
	while (first < count - 1 && tops[first + 1] <= from) first++;
	let last = first;
	while (last < count - 1 && tops[last + 1] < to) last++;
	return { first, last };
}

/** The window widened by `screens` of its own height on each side: what is drawn ahead of a scroll. */
export function widened(from: number, to: number, screens: number): { from: number; to: number } {
	const span = Math.max(0, to - from);
	return { from: from - span * screens, to: to + span * screens };
}

/** What stands in the table's place, in order: a drawn chunk, or a gap for a run of chunks not drawn. */
export type Segment = { kind: 'chunk'; index: number } | { kind: 'gap'; first: number; height: number };

/** The drawn chunks and the gaps between them, each run of chunks not drawn one gap of their heights. */
export function segments(heights: readonly number[], drawn: ReadonlySet<number>): Segment[] {
	const out: Segment[] = [];
	let gap: { kind: 'gap'; first: number; height: number } | null = null;
	for (let index = 0; index < heights.length; index++) {
		if (drawn.has(index)) {
			gap = null;
			out.push({ kind: 'chunk', index });
		} else if (gap === null) {
			gap = { kind: 'gap', first: index, height: heights[index] };
			out.push(gap);
		} else gap.height += heights[index];
	}
	return out;
}

/** The chunks to draw: those of the window, those holding a line kept drawn (the focus, an editor), every one while
 * printing. */
export function drawnChunks(
	window: { first: number; last: number } | null,
	pinned: Iterable<number>,
	count: number,
	all: boolean
): Set<number> {
	const out = new Set<number>();
	if (all) {
		for (let i = 0; i < count; i++) out.add(i);
		return out;
	}
	if (window !== null) for (let i = window.first; i <= Math.min(window.last, count - 1); i++) out.add(i);
	for (const i of pinned) if (i >= 0 && i < count) out.add(i);
	return out;
}

/**
 * How far to scroll so that what is read stays put after chunks changed their heights: the sum of the changes of the
 * chunks wholly above `viewTop` (the window's top in the table's own height, before the change). `before` and `after`
 * are the heights of every chunk.
 */
export function anchorShift(before: readonly number[], after: readonly number[], viewTop: number): number {
	let shift = 0;
	let top = 0;
	for (let i = 0; i < before.length; i++) {
		const bottom = top + before[i];
		if (bottom > viewTop) break;
		shift += (after[i] ?? before[i]) - before[i];
		top = bottom;
	}
	return shift;
}
