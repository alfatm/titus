// A version as the history panel shows its changes (Google Docs' and Notion's): the version's document with the
// blocks it removed written back in where they stood, and the mark of every block it added, removed or changed
// against the version before it, the base's text of each changed block for the character marks. A table it kept is
// compared cell by cell, by its rows' and columns' ids, the rows and columns it removed written back in its own
// document. Both documents are the panel's own; nothing here reaches the page.

import { diffBlocks, diffTable, tableSame } from '#lib/editor/model/diff';
import type { DiffMark, TableDiff, TitleDiff } from '#lib/editor/model/diff';
import type { PageModel } from '#lib/editor/model/page';
import type { TableView } from '#lib/editor/model/schema';
import { plainText, unitText } from '#lib/editor/text-marks';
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
	/** For each `chg` table of `model` whose rows, columns or cells differ from the base's: what changed, each
	 * changed cell's value the base's text (`unitText`, an equation one unit) instead of its HTML. A removed row or
	 * column is written back into `model`'s table (`revive`); one the table no longer holds is left out. */
	tables: Map<string, TableDiff>;
}

/** Table `id` of `model` against its base self: the diff, its removed rows and columns revived in `model` (those
 * that fail dropped), each changed cell's base HTML turned to text; null when nothing differs. */
function compareTable(model: PageModel, id: string, after: TableView, before: TableView): TableDiff | null {
	const diff = diffTable(after, before);
	if (tableSame(diff)) return null;
	model.editTable(id, (table) => {
		for (const which of ['rows', 'cols'] as const) {
			for (const [entry, mark] of diff[which]) {
				if (mark !== 'del') continue;
				const revived = table.revive(which, entry);
				if (!revived) diff[which].delete(entry);
			}
		}
	});
	for (const [key, html] of diff.cells) diff.cells.set(key, unitText(html));
	return diff;
}

/** Compare `update` (a version, as `version/get` sends it) with `baseUpdate`, the version before it — null for
 * the page's first version, where everything is added. Throws as `versionModel`; the base's document is freed in any
 * case, the version's too on a throw. */
export function compareModel(update: string, baseUpdate: string | null): Compared {
	const model = versionModel(update);
	let base: PageModel | null = null;
	try {
		base = baseUpdate === null ? null : versionModel(baseUpdate);
		return compared(model, base);
	} catch (error) {
		model.doc.destroy();
		throw error;
	} finally {
		base?.doc.destroy();
	}
}

/** `model`, a version, marked against `base`, the version before it (null: everything added). */
function compared(model: PageModel, base: PageModel | null): Compared {
	const baseBlocks = base?.blocks() ?? [];
	const byId = new Map(baseBlocks.map((block) => [block.id, block] as const));
	const rows = diffBlocks(model.blocks(), baseBlocks);
	const first = model.blocks()[0]?.id; // read before any write: a block inserted at the top moves nothing of it
	const marks = new Map<string, DiffMark>();
	const before = new Map<string, string>();
	const tables = new Map<string, TableDiff>();
	const counts: Record<DiffMark, number> = { add: 0, del: 0, chg: 0 };
	let prev: string | null = null;
	for (const row of rows) {
		let id: string | null = null;
		if (row.mark === 'del') {
			const { id: _id, pos: _pos, ...fields } = row.block;
			const anchor = prev !== null ? { after: prev } : first !== undefined ? { before: first } : {};
			// shown in the column it stood in, not in its neighbour's (D-049)
			const ids = model.insert({ ...anchor, col: fields.col ?? null }, [fields]);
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
				const after = row.block.table;
				const old = earlier?.table;
				const diff = after !== undefined && old !== undefined ? compareTable(model, id, after, old) : null;
				if (diff !== null) tables.set(id, diff);
			}
		}
		prev = id;
	}
	const title = base?.title() ?? '';
	const icon = base?.icon() ?? null;
	const differs = model.title() !== title || model.icon() !== icon;
	const titleDiff: TitleDiff = { mark: !differs ? null : base === null ? 'add' : 'chg', title, icon };
	return { model, marks, counts, title: titleDiff, before, tables };
}
