// A version as the history panel shows its changes (Google Docs' and Notion's): the version's document with the
// blocks it removed written back in where they stood, and the mark of every block it added, removed or changed
// against the version before it, the base's text of each changed block for the character marks. Both documents
// are the panel's own; nothing here reaches the page.

import { diffBlocks } from '#lib/editor/model/diff';
import type { DiffMark, TitleDiff } from '#lib/editor/model/diff';
import type { PageModel } from '#lib/editor/model/page';
import { plainText } from '#lib/editor/text-marks';
import { versionModel } from './version-doc';

export interface Compared {
	/** The version's document with the blocks it removed in place. */
	model: PageModel;
	/** The marked blocks of `model`, by id. */
	marks: Map<string, DiffMark>;
	counts: Record<DiffMark, number>;
	title: TitleDiff;
	/** For each `chg` block of `model` whose text differs from the base's: the base's text (`plainText`). */
	before: Map<string, string>;
}

/** Compare `update` (a version, as `version/get` sends it) with `baseUpdate`, the version before it — null for
 * the page's first version, where everything is added. Throws as `versionModel`. */
export function compareModel(update: string, baseUpdate: string | null): Compared {
	const model = versionModel(update);
	const base = baseUpdate === null ? null : versionModel(baseUpdate);
	const baseBlocks = base?.blocks() ?? [];
	const byId = new Map(baseBlocks.map((block) => [block.id, block] as const));
	const rows = diffBlocks(model.blocks(), baseBlocks);
	const first = model.blocks()[0]?.id; // read before any write: a block inserted at the top moves nothing of it
	const marks = new Map<string, DiffMark>();
	const before = new Map<string, string>();
	const counts: Record<DiffMark, number> = { add: 0, del: 0, chg: 0 };
	let prev: string | null = null;
	for (const row of rows) {
		let id: string | null = null;
		if (row.mark === 'del') {
			const { id: _id, pos: _pos, ...fields } = row.block;
			const anchor = prev !== null ? { after: prev } : first !== undefined ? { before: first } : {};
			const ids = model.insert(anchor, [fields]);
			if (ids.length > 0) id = ids[0] ?? null;
		} else {
			id = row.block.id;
		}
		if (id === null) continue; // a row that placed nothing: no mark, no anchor for the next one
		if (row.mark !== null) {
			marks.set(id, row.mark);
			counts[row.mark] += 1;
			if (row.mark === 'chg') {
				const earlier = byId.get(row.block.id);
				if (earlier !== undefined) {
					const was = plainText(earlier);
					const now = plainText(row.block);
					if (was !== now) before.set(id, was);
				}
			}
		}
		prev = id;
	}
	const title = base?.title() ?? '';
	const icon = base?.icon() ?? null;
	const differs = model.title() !== title || model.icon() !== icon;
	const titleDiff: TitleDiff = { mark: !differs ? null : base === null ? 'add' : 'chg', title, icon };
	base?.doc.destroy();
	return { model, marks, counts, title: titleDiff, before };
}