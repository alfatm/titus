// What a board (D-053) works out beside its drawing: how many cards a column draws and the properties a card shows.
// What it shares with a table and a list (why a column takes no card, where a card lands) is `view-rows.ts`'s.

import type { Database, Field, View } from '../../types';
import { rowFields } from '../view-rows';

/** The cards a column draws at first, and the more each *Show more* adds. */
export const PAGE = 100;

/** The properties a card may show, in the view's order: those shown, the title and the one grouped by left out. */
export function cardFields(database: Database, view: View): Field[] {
	return rowFields(database, view, view.group);
}
