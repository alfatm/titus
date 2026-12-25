// The columns a table draws: the view's columns not hidden, in its order, each with its field and width.

import { fieldMap } from '../../types';
import type { Calc, Database, Field, View } from '../../types';

/** A column the table draws: its field, its width, whether it wraps, its calculation. */
export interface TableColumn {
	field: Field;
	width: number;
	wrap: boolean;
	calc?: Calc;
}

/** offidia's widths of a column the view gives none: the title wider. */
export const TITLE_WIDTH = 260;
export const COLUMN_WIDTH = 170;

/** The columns `view` shows, in its order: every live property and the title not hidden. */
export function columnsOf(database: Database, view: View): TableColumn[] {
	const fields = fieldMap(database);
	return view.columns.flatMap((c) => {
		const field = fields.get(c.prop);
		if (field === undefined || c.hidden) return [];
		return [{ field, width: c.width ?? (field.type === 'title' ? TITLE_WIDTH : COLUMN_WIDTH), wrap: c.wrap, calc: c.calc }];
	});
}
