// What a database's readers see, worked out in one order wherever it is shown: the relations first (each other side
// read backwards, the related rows a member does not see left out, D-055), then the rollups over them (D-061), then the
// formulas, which may read both (D-057). A view and a row's page each keep one of these and give it what they hold;
// neither spells the order. A rollup works out what it reads of a related database through one too, so a database
// further away is worked out in the same order (D-061). Between two calls what did not change is kept: a cell typed
// works out its one row.

import { seenAs, withResults } from './formula/columns';
import type { FormulaColumn, ResultColumn } from './formula/columns';
import { FormulaMemo } from './formula/memo';
import { withRelated } from './related';
import type { MirrorFault } from './related';
import { RollupMemo } from './rollup';
import type { RollupColumn, RollupSource } from './rollup';
import type { Database, Row, Words } from './types';

/** What a database's readers see is worked out from. */
export interface WorkAsk<W extends Words> {
	/** The database's page id. */
	id: string;
	/** The database as its document holds it. */
	database: Database;
	/** Its rows as they are held. */
	rows: readonly Row[];
	/** A related database's properties and rows, once both are read. */
	source: RollupSource;
	/** What is known of a related row (`Words.row`). */
	row: Words['row'];
	/** The words of the world, given which other sides cannot be read (`withRows`); called again only when this function
	 * or those faults change, so its words stay the same object while neither does. */
	words: (faults: ReadonlyMap<string, MirrorFault>) => W;
	/** The moment formulas read as now, when one reads the clock; absent, the words' own. */
	now?: Date;
	/** Where this database stands among those a rollup reads (`Reach`); absent: it is the one shown. */
	reach?: { depth: number; chain: readonly string[] };
}

/** What a database's readers see. */
export interface Worked<W extends Words> {
	/** Each formula and rollup under its result's type, a view's settings that no longer fit left out of what acts. */
	database: Database;
	/** The rows with each other side, rollup and formula among their values. */
	rows: readonly Row[];
	/** Each formula's and rollup's type, or its fault, by id. */
	columns: ReadonlyMap<string, ResultColumn>;
	/** The words of the world (`WorkAsk.words`), the same object while they and the faults stay. */
	words: W;
}

export class DatabaseWork<W extends Words> {
	readonly #rollups = new RollupMemo();
	readonly #formulas = new FormulaMemo();
	#faultsSaid = '';
	#faults: ReadonlyMap<string, MirrorFault> = new Map();
	#make: WorkAsk<W>['words'] | null = null;
	#words: W | null = null;
	#now: { words: W; now: Date; out: W } | null = null;
	#rolled: { database: Database; columns: ReadonlyMap<string, RollupColumn>; out: Database } | null = null;
	#seen: {
		database: Database;
		rollups: ReadonlyMap<string, RollupColumn>;
		formulas: ReadonlyMap<string, FormulaColumn>;
		out: Database;
		columns: ReadonlyMap<string, ResultColumn>;
	} | null = null;

	work(ask: WorkAsk<W>): Worked<W> {
		const related = withRelated(ask.rows, ask.id, ask.database, ask.source, ask.row);
		// the same faults keep the same words, so a cell typed does not drop what the rollups and formulas keep
		const said = JSON.stringify([...related.faults]);
		let words = this.#words;
		if (words === null || said !== this.#faultsSaid || ask.words !== this.#make) {
			this.#faultsSaid = said;
			this.#faults = related.faults;
			this.#make = ask.words;
			words = ask.words(this.#faults);
			this.#words = words;
		}
		const read = this.timed(words, ask.now);
		const reach = { id: ask.id, depth: ask.reach?.depth ?? 0, chain: ask.reach?.chain ?? [] };
		const rollups = this.#rollups.work(ask.database, related.rows, ask.source, read, reach);
		const rolled = this.rolled(ask.database, rollups.columns);
		const formulas = this.#formulas.work(rolled, rollups.rows, read);
		const seen = this.seen(ask.database, rollups.columns, formulas.columns);
		return { database: seen.out, rows: formulas.rows, columns: seen.columns, words };
	}

	/** `words` reading `now` as the moment, the same object while both stay. */
	private timed(words: W, now: Date | undefined): W {
		if (now === undefined) return words;
		if (this.#now === null || this.#now.words !== words || this.#now.now !== now) this.#now = { words, now, out: { ...words, now } };
		return this.#now.out;
	}

	/** `database` with each rollup under its result's type, as the formulas read it. */
	private rolled(database: Database, columns: ReadonlyMap<string, RollupColumn>): Database {
		const kept = this.#rolled;
		if (kept !== null && kept.database === database && kept.columns === columns) return kept.out;
		const out = columns.size === 0 ? database : { ...database, properties: database.properties.map((p) => (p.type === 'rollup' ? seenAs(p, columns.get(p.id)) : p)) };
		this.#rolled = { database, columns, out };
		return out;
	}

	private seen(
		database: Database,
		rollups: ReadonlyMap<string, RollupColumn>,
		formulas: ReadonlyMap<string, FormulaColumn>
	): { out: Database; columns: ReadonlyMap<string, ResultColumn> } {
		const kept = this.#seen;
		if (kept !== null && kept.database === database && kept.rollups === rollups && kept.formulas === formulas) return kept;
		const columns = new Map<string, ResultColumn>([...rollups, ...formulas]);
		this.#seen = { database, rollups, formulas, out: withResults(database, columns), columns };
		return this.#seen;
	}
}
