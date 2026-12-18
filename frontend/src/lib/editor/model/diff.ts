// What a version of a page changed against the one before it, block by block, by id (offidia's compare,
// version-history.js:170-188, read the other way round: offidia compares with the page as it stands).

import type { BlockView } from './schema';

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

/** A block's content, for telling a change: every field but `id`, `pos` and `open`. */
export function blockSig(block: BlockView): string {
	const { id: _id, pos: _pos, open: _open, ...content } = block;
	return JSON.stringify(content);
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