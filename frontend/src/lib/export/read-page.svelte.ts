// A page as an export reads it (D-037): the page open in this tab from the model the editor holds, every other one
// at its newest stored edit, read the way the trash view reads a page — `version/list`, then `version/get` at the
// newest version's `seq` — into a fresh document nothing connects to the room.

import { openDocument } from '#lib/collab/open-document.svelte';
import { readDatabase } from '#lib/database/read';
import { readRowValues } from '#lib/database/row-doc';
import type { Database, Value } from '#lib/database/types';
import type { BlockView } from '#lib/editor/model/schema';
import type { PageLook, PageModel } from '#lib/editor/model/page';
import type { HistoryApi } from '#lib/history/history';
import { historyApi } from '#lib/history/history';
import { versionModel } from '#lib/history/version-doc';

/** A page as an export reads it. */
export interface ReadPage {
	id: string;
	title: string;
	blocks: BlockView[];
	/** Its font, small text and cover, which the HTML and the PDF draw (D-039); absent: the default. */
	look?: PageLook;
	/** The tags it wears, by key, which the HTML and the PDF draw under the title (D-047); absent: none. */
	tags?: string[];
	/** Its properties and views as a database's document holds them, what a database's table and its rows' properties
	 * are written from (D-052); absent: none. */
	database?: Database;
	/** Its values as a row's document holds them (D-052); absent: none. */
	values?: ReadonlyMap<string, Value>;
}

export interface ReadDeps {
	/** `historyApi` by default. */
	history: Pick<HistoryApi, 'list' | 'get'>;
	/** `openDocument` by default. */
	open: { readonly id: string | null; readonly model: PageModel | null };
}

const DEPS: ReadDeps = { history: historyApi, open: openDocument };

/** What a page's model holds for an export. */
function readModel(id: string, model: PageModel): ReadPage {
	return {
		id,
		title: model.title(),
		blocks: model.blocks(),
		look: model.look(),
		tags: model.tags(),
		database: readDatabase(model.doc),
		values: readRowValues(model.doc)
	};
}

/** Page `id` as it stands now (D-037): the page open in this tab from its live model, typing not yet saved included;
 * any other page at its newest stored edit — the newest version's `seq` from `version/list`, the page at it from
 * `version/get` — which holds every edit the server acknowledged before the read. A page with no edit reads as
 * untitled and empty. Throws what the calls throw, and an update that does not load; `signal` aborts the calls. The
 * document made for the read is destroyed after it. */
export async function readPage(id: string, signal?: AbortSignal, deps: Partial<ReadDeps> = {}): Promise<ReadPage> {
	const { history, open } = { ...DEPS, ...deps };
	const live = open.id === id ? open.model : null;
	if (live !== null) return readModel(id, live);
	const versions = await history.list({ id }, { signal });
	const newest = versions.versions[0];
	if (newest === undefined) return { id, title: '', blocks: [] };
	const doc = await history.get({ id, seq: newest.seq }, { signal });
	const model = versionModel(doc.update);
	try {
		return readModel(id, model);
	} finally {
		model.doc.destroy();
	}
}
