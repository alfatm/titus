// The formulas of one view kept worked out between changes (D-057). A cell typed into a table of 10 000 rows changes one
// `Row`; every other `Row` comes back the very same object, so its results are taken from the last run instead of being
// worked out again. What every row's results lean on beside the row itself (the properties, the formulas, the words of
// the world: names, related rows, the clock) drops all that is kept when it changes.

import type { Database, Row, Words } from '../types';
import { fieldsOf, formulasOf, withFormulas, withResults } from './columns';
import type { Formula, FormulaColumn } from './columns';

/** Whether two columns' answers say the same. */
function sameColumns(a: ReadonlyMap<string, FormulaColumn>, b: ReadonlyMap<string, FormulaColumn>): boolean {
	if (a.size !== b.size) return false;
	for (const [id, column] of a) {
		if (JSON.stringify(column) !== JSON.stringify(b.get(id))) return false;
	}
	return true;
}

export class FormulaMemo {
	#database: Database | null = null;
	#words: Words | null = null;
	#formulas: Formula[] = [];
	#rows = new WeakMap<Row, Row>();
	#columns: ReadonlyMap<string, FormulaColumn> = new Map();
	#seen: Database | null = null;

	/** The rows' formulas worked out, as `withFormulas` answers them, and `database` as its readers see it
	 * (`withResults`). A row given before, the same object, under the same database and words, is not worked out again;
	 * the same database and the same `columns` come back while the formulas' types and faults stay. */
	work(
		database: Database,
		rows: readonly Row[],
		words: Words
	): { database: Database; rows: readonly Row[]; columns: ReadonlyMap<string, FormulaColumn> } {
		if (database !== this.#database) {
			const formulas = formulasOf(database);
			// a change of the views alone leaves the formulas' text, the properties they read and their results whole
			const same =
				this.#database !== null &&
				JSON.stringify(formulas) === JSON.stringify(this.#formulas) &&
				JSON.stringify(database.properties) === JSON.stringify(this.#database.properties) &&
				database.titleName === this.#database.titleName;
			if (!same) this.#rows = new WeakMap();
			this.#formulas = formulas;
			this.#database = database;
			this.#seen = null;
		}
		if (words !== this.#words) {
			this.#rows = new WeakMap();
			this.#words = words;
		}
		if (this.#formulas.length === 0) {
			if (this.#columns.size > 0) this.#columns = new Map();
			return { database, rows, columns: this.#columns };
		}
		const missing = rows.filter((row) => !this.#rows.has(row));
		if (missing.length > 0 || this.#seen === null) {
			const worked = withFormulas(missing, fieldsOf(database), this.#formulas, words);
			missing.forEach((row, i) => this.#rows.set(row, worked.rows[i]));
			if (this.#seen === null || !sameColumns(worked.columns, this.#columns)) {
				this.#columns = worked.columns;
				this.#seen = withResults(database, worked.columns);
			}
		}
		let changed = false;
		const out = rows.map((row) => {
			const done = this.#rows.get(row) ?? row;
			if (done !== row) changed = true;
			return done;
		});
		return { database: this.#seen ?? database, rows: changed ? out : rows, columns: this.#columns };
	}
}
