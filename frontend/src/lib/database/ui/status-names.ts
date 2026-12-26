// The names a new status's options get. Apart from the other words of the databases (`labels.ts`), which bring every
// type's icon: the page's editor makes databases too, and does not load the icons for three words.

import * as m from '#lib/paraglide/messages.js';
import type { StatusNames } from '../edit';

/** The names a new status's three options get, in the member's language (offidia's `statusDefault`). */
export function statusNames(): StatusNames {
	return { todo: m.db_status_todo(), doing: m.db_status_doing(), done: m.db_status_done() };
}
