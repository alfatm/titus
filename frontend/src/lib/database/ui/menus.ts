// The rows of the database's plain menus, for `openMenu` (D-053): a column's calculation, offidia's grouping of them
// (db-calc.js `openCalcMenu`), and *Add a view* (db-popovers.js `openAddView`). Rows only: the owner opens the menu and
// stores; a row's action calls back.

import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry } from '#lib/ui/menu';
import { calcsFor } from '../calc';
import type { DatabaseEdit } from '../edit';
import { VIEW_KINDS } from '../types';
import type { Calc, Field } from '../types';
import { calcLabel, kindIcon, kindLabel } from './labels';

/** offidia's sections of the calculations. */
const SECTION: Readonly<Record<Calc, () => string>> = {
	count_all: m.db_calc_sec_count,
	count_values: m.db_calc_sec_count,
	unique: m.db_calc_sec_count,
	empty: m.db_calc_sec_count,
	not_empty: m.db_calc_sec_count,
	percent_empty: m.db_calc_sec_percent,
	percent_not_empty: m.db_calc_sec_percent,
	sum: m.db_calc_sec_number,
	average: m.db_calc_sec_number,
	median: m.db_calc_sec_number,
	min: m.db_calc_sec_number,
	max: m.db_calc_sec_number,
	range: m.db_calc_sec_number,
	earliest: m.db_calc_sec_date,
	latest: m.db_calc_sec_date,
	date_range: m.db_calc_sec_date,
	checked: m.db_calc_sec_checkbox,
	unchecked: m.db_calc_sec_checkbox,
	percent_checked: m.db_calc_sec_checkbox,
	percent_unchecked: m.db_calc_sec_checkbox
};

/** The menu of column `field`'s calculation: *None*, then the ones its type takes under offidia's sections, the current
 * one ticked. `onpick` gets the one picked; null: none. */
export function calcEntries(field: Field, current: Calc | undefined, onpick: (calc: Calc | null) => void): MenuEntry[] {
	const out: MenuEntry[] = [{ label: m.db_calc_none(), checked: current === undefined, action: () => onpick(null) }];
	let section = '';
	for (const calc of calcsFor(field)) {
		const heading = SECTION[calc]();
		if (heading !== section) {
			section = heading;
			out.push({ section: heading });
		}
		out.push({ label: calcLabel(calc).full, checked: current === calc, action: () => onpick(calc) });
	}
	return out;
}

/** The menu of *Add a view*: one row a kind, which adds a view of it named by its kind (an empty name, read in each
 * member's language) after the others and tells `onmade` its id. None on a locked database. */
export function newViewEntries(edit: DatabaseEdit | null, onmade: (viewId: string) => void): MenuEntry[] {
	if (edit === null) return [];
	return [
		{ section: m.db_view_add() },
		...VIEW_KINDS.map((kind) => ({
			label: kindLabel(kind),
			icon: kindIcon(kind),
			action: () => {
				const id = edit.addView(kind, '');
				if (id !== null) onmade(id);
			}
		}))
	];
}
