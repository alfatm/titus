// A button's press (D-071), shared by every owner of buttons: a database's view and a row's page, in the panel beside a
// view too. What is the same everywhere lives here: what the press needs read first, the press worked out and refused in
// words, the question past `PRESS_ASK` rows and the button's own questions, the parts written in turn, the rows made
// said with *Undo*, the icons set, what is opened. What differs is the owner's: how the cells of a part are written (a
// view through its rows' stores; a row's page the pressed row into its own document) and where a row is opened.
//
// After each question the rest is worked out again from the rows as they stand once it is answered, so a colleague's
// edit made while the question stood is read rather than overwritten; a fault found then stops the press, what was
// written before the question standing.

import { api } from '#lib/api';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';
import { PRESS_ASK, PRESS_MAX, planPress, pressDatabases } from '../buttons';
import type { Button, PressFrom, PressPart, PressWorld, PressWrite, StepFault } from '../buttons';
import type { DatabaseRows } from '../rows.svelte';
import type { PressQuestion } from './button-context';

/** What an owner of buttons gives their presses. */
export interface PressOwner {
	/** The page id of the database the buttons are of. */
	readonly id: string;
	/** Button `prop` and its name as said; undefined: no such button. */
	button(prop: string): { button: Button; name: string } | undefined;
	/** Why no button can be pressed here now, in words (the trash, a version, a locked row); undefined: they can. */
	off(): string | undefined;
	/** Have the rows of the databases `dbs` read for a press: answered once none of them is being read any more. */
	need(dbs: readonly string[]): Promise<void>;
	/** What a press of `row` reads, as it stands now; undefined: the row is not here. */
	world(row: string): Omit<PressWorld, 'newRow'> | undefined;
	/** A step's fault in words. */
	fault(fault: StepFault): string;
	/** Write a part's cells, one step of Ctrl+Z. */
	write(writes: readonly PressWrite[]): void;
	/** The rows' store of the database `db`: where a row made goes, and what its *Undo* trashes it from. */
	store(db: string): DatabaseRows | null;
	/** Open the row or page `row` (of the database `db`, null: none the press knows), as a page when `page`. */
	open(row: string, db: string | null, page: boolean): void;
}

/** How a press of one button of one row stands: its databases being read, or its steps running. */
type Running = 'reading' | 'running';

/** The presses of one owner's buttons. */
export class ButtonPresses {
	/** The presses under way, by `row prop`: a second press of one does nothing while it runs. */
	running = $state.raw<ReadonlyMap<string, Running>>(new Map());
	/** The question a press asks now; null while none. */
	question = $state<PressQuestion | null>(null);
	readonly #owner: PressOwner;

	constructor(owner: PressOwner) {
		this.#owner = owner;
	}

	/** Why `row`'s button `prop` cannot be pressed now, in words; undefined: it can. */
	off(row: string, prop: string): string | undefined {
		const here = this.#owner.off();
		if (here !== undefined) return here;
		const now = this.running.get(`${row} ${prop}`);
		return now === 'reading' ? m.db_btn_off_reading() : now === 'running' ? m.db_btn_off_running() : undefined;
	}

	/** Ask `question` and wait for the answer: true for its yes. */
	ask(question: Omit<PressQuestion, 'answer'>): Promise<boolean> {
		return new Promise((done) => {
			this.question = {
				...question,
				answer: (yes) => {
					this.question = null;
					done(yes);
				}
			};
		});
	}

	/**
	 * Press `row`'s button `prop`: what it needs read first, the button off while it is; then worked out, refused whole
	 * when a step is at fault or a database it needs cannot be read; asked first past `PRESS_ASK` rows, refused past
	 * `PRESS_MAX`; each part between two questions written as one step of Ctrl+Z, the rest worked out again after each
	 * question answered yes, and left undone after one answered no.
	 */
	async press(row: string, prop: string): Promise<void> {
		const owner = this.#owner;
		const key = `${row} ${prop}`;
		const found = owner.button(prop);
		const first = owner.world(row);
		if (owner.off() !== undefined || this.running.has(key) || found === undefined || first === undefined) return;
		const { button, name } = found;
		this.#mark(key, 'reading');
		const made = new Map<string, { id: string; db: string }>();
		const madeRows = new Map<string, string[]>();
		try {
			await owner.need(pressDatabases(button, first.database, owner.id));
			this.#mark(key, 'running');
			let from: PressFrom | null = { at: 0, made };
			let counted = false;
			while (from !== null) {
				const at: PressFrom = from;
				from = null;
				const world = owner.world(row);
				if (world === undefined) continue;
				const worked = planPress(button, { ...world, newRow: () => crypto.randomUUID() }, at);
				if ('fault' in worked) {
					toast(m.db_btn_refused({ n: worked.step + 1, why: owner.fault(worked.fault) }));
					continue;
				}
				if (worked.changes > PRESS_MAX) {
					toast(m.db_btn_too_many({ name, n: worked.changes }));
					continue;
				}
				if (!counted && worked.changes > PRESS_ASK) {
					counted = true;
					const yes = await this.ask({ title: m.db_btn_many_title({ n: worked.changes }), text: m.db_btn_many_body({ name, n: worked.changes }), ok: m.db_btn_many_ok(), cancel: '' });
					// worked out again over what stands once answered
					if (yes) from = at;
					continue;
				}
				counted = true;
				this.#write(worked.parts[0], made, madeRows);
				const ask = worked.asks[0];
				if (ask === undefined) continue;
				const yes = await this.ask({ title: name, text: ask.text === '' ? m.db_btn_ask_default() : ask.text, ok: ask.ok, cancel: ask.cancel });
				if (yes) from = { at: ask.step + 1, made };
			}
		} finally {
			this.#unmark(key);
			this.#sayMade(madeRows);
		}
	}

	/** Shut a question standing, answered no: the owner goes. */
	destroy(): void {
		this.question?.answer(false);
	}

	/** Write one part: its cells through the owner, its rows made, its icons set, then what it opens. */
	#write(part: PressPart, made: Map<string, { id: string; db: string }>, madeRows: Map<string, string[]>): void {
		const owner = this.#owner;
		owner.write(part.writes);
		for (const one of part.made) {
			const into = owner.store(one.db);
			const ids = into?.create(into.rows.at(-1)?.id ?? null, [{ id: one.id, title: one.title, icon: null, values: one.values }]) ?? [];
			if (!ids.includes(one.id)) continue;
			made.set(one.step, { id: one.id, db: one.db });
			madeRows.set(one.db, [...(madeRows.get(one.db) ?? []), ...ids]);
		}
		void setIcons(part.icons);
		for (const open of part.opens) {
			if ('url' in open) window.open(open.url, '_blank', 'noopener');
			else owner.open(open.row, open.db, open.page);
		}
	}

	/** The rows a press made, said with *Undo*, which trashes them. */
	#sayMade(madeRows: ReadonlyMap<string, string[]>): void {
		const n = [...madeRows.values()].reduce((sum, ids) => sum + ids.length, 0);
		if (n === 0) return;
		const owner = this.#owner;
		toast(m.db_btn_made({ n }), {
			action: {
				label: m.toast_undo(),
				run: () => {
					for (const [db, ids] of madeRows) void owner.store(db)?.trashMany(ids);
				}
			}
		});
	}

	#mark(key: string, now: Running): void {
		this.running = new Map([...this.running, [key, now]]);
	}

	#unmark(key: string): void {
		const next = new Map(this.running);
		next.delete(key);
		this.running = next;
	}
}

/** Set each row's icon, at most six at once; a refusal said once with how many. Not taken back by Ctrl+Z: a row's icon
 * is its page's header, written by its own call. */
async function setIcons(icons: PressPart['icons']): Promise<void> {
	let refused = 0;
	const queue = [...icons];
	const next = async (): Promise<void> => {
		for (let one = queue.shift(); one !== undefined; one = queue.shift()) {
			try {
				await api.pagesservice.setHeader.call({ id: one.row, icon: one.icon });
			} catch {
				refused++;
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(6, queue.length) }, next));
	if (refused > 0) toast(m.db_btn_icons_refused({ n: refused }));
}
