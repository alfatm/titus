// Templates of a database's rows (D-060): the default the database's document names, which of the templates stand, what
// a template's ⋯ offers under the lock, and where a page stands as a template. The list is the server's
// (`rowTemplates`), and nobody is told when it changes: it is read again each time it is shown and after each act of this
// tab. The default lives in the root map `page` of the database's document, written as the document's other settings
// are (`DatabaseEdit.setRowTemplate`), under an origin of its own so that it is a step of the view's Ctrl+Z and never of
// the title's.

import type * as Y from 'yjs';

import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';

/** The key of the default in the root map `page` of the database's document: a page id. */
export const ROW_TEMPLATE_KEY = 'row_template';

/** The origin of a change of the default: the view's undo takes it, the page's undo (which takes `LOCAL` changes of the
 * map `page`, the title's look and lock among them) does not. */
export const ROW_TEMPLATE: unique symbol = Symbol('titus.row-template');

/** The default as the database's document names it, standing or not; null for none. */
export function readRowTemplate(doc: Y.Doc): string | null {
	const named = doc.getMap('page').get(ROW_TEMPLATE_KEY);
	return typeof named === 'string' && named !== '' ? named : null;
}

/** Call `cb` after each change of the map `page` of `doc`, which holds the default; answers the unsubscribe. */
export function observeRowTemplate(doc: Y.Doc, cb: () => void): () => void {
	const page = doc.getMap('page');
	const onAfter = (tr: Y.Transaction): void => {
		if ([...tr.changed.keys()].some((type) => (type as unknown) === page)) cb();
	};
	doc.on('afterTransaction', onAfter);
	return () => doc.off('afterTransaction', onAfter);
}

/** The default that stands: the one named, when the standing templates hold it; none when they do not. While the list is
 * not read the one named stands: a creation from it is refused by the server when it is gone, and said. */
export function defaultOf(named: string | null, standing: readonly Page[] | undefined): string | null {
	if (named === null || standing === undefined) return named;
	return standing.some((one) => one.id === named) ? named : null;
}

/** The query of the database's templates that stand, in the order made. */
export function rowTemplatesOptions(databaseId: string): ReturnType<typeof api.databasesservice.rowTemplates.queryOptions> {
	return api.databasesservice.rowTemplates.queryOptions({ database_id: databaseId });
}

/** What a template's ⋯ may do. */
export type TemplateAct = 'edit' | 'duplicate' | 'default' | 'trash';

/** What a template's ⋯ offers: under the database's lock (D-039) no template is made and the default is not changed,
 * so *Duplicate* and *Set as default* are left out. */
export function templateActs(locked: boolean): TemplateAct[] {
	return locked ? ['edit', 'trash'] : ['edit', 'duplicate', 'default', 'trash'];
}

/** Where a page stands as a row template: the template itself or the page it stands under, and its database; null for a
 * page of no row template. `above` runs from the top down to the page's parent, as `places` answers it. */
export function rowTemplateIn(page: Page, above: readonly Page[]): { template: Page; database: string } | null {
	const root = above[0] ?? page;
	const database = root.template_of;
	return database === undefined || database === null || database === '' ? null : { template: root, database };
}
