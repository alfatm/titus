// A version of a page as the history panel shows it: the server's update (`version/get`) loaded into a fresh
// document that nothing connects to the room, so nothing the preview does can reach the page.

import * as Y from 'yjs';

import { readDatabase } from '#lib/database/read';
import { NO_LAYOUT, readRowLayout } from '#lib/database/row-layout';
import type { RowLayout } from '#lib/database/row-layout';
import type { Database } from '#lib/database/types';
import { PageModel } from '#lib/editor/model/page';
import type { HistoryApi } from './history';

/** The bytes of an update the API sends as base64 (standard alphabet, padded). Throws on text that is not base64. */
export function decodeUpdate(base64: string): Uint8Array {
	const raw = atob(base64);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
	return bytes;
}

/** A page model over a fresh document holding the version. Throws when the update does not decode. */
export function versionModel(update: string): PageModel {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, decodeUpdate(update));
	return new PageModel(doc);
}

/** What a version of one of its rows reads of a database as it stands (D-073): its properties and the layout of its
 * rows' pages. */
export interface TodayDatabase {
	database: Database;
	layout: RowLayout;
}

/** Database `id` at its newest stored edit, read as the export reads a page: its newest version through the history,
 * which answers with the member's rights. Throws what the calls throw (no right, offline) and an update that does not
 * load; a database with no edit reads as holding nothing. The document made for the read is destroyed after it. */
export async function todayDatabase(api: Pick<HistoryApi, 'list' | 'get'>, id: string, signal?: AbortSignal): Promise<TodayDatabase> {
	const versions = await api.list({ id }, { signal });
	const newest = versions.versions[0];
	if (newest === undefined) return { database: { titleName: '', properties: [], views: [] }, layout: NO_LAYOUT };
	const answer = await api.get({ id, seq: newest.seq }, { signal });
	const model = versionModel(answer.update);
	try {
		return { database: readDatabase(model.doc), layout: readRowLayout(model.doc) };
	} finally {
		model.doc.destroy();
	}
}
