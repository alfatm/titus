// The search box of a view (D-054: the member's own, never kept): a row whose title or the text of any of its cells
// holds the query, case aside. A checkbox has no text to find.

import { shown } from './values';
import { fieldMap } from './types';
import type { Database, Row, Words } from './types';

/** The rows whose title or a cell's text holds `query`, in their order; all of them for a blank query. */
export function searchRows(rows: readonly Row[], query: string, database: Database, words: Words): Row[] {
	const q = query.trim().toLocaleLowerCase(words.locale);
	if (q === '') return [...rows];
	const fields = [...fieldMap(database).values()].filter((f) => f.type !== 'checkbox');
	return rows.filter((row) => fields.some((f) => shown(f, row, words).toLocaleLowerCase(words.locale).includes(q)));
}
