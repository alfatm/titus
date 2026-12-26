// One member's filling of one form in this tab (D-067): the draft, kept by this browser over a reload until the row is
// made or the member clears it; the files the page holds for the file questions, which no reload keeps (the draft
// counts them, so the form can say a reload dropped some); the mode the member chose; and the row sent, until the server
// took it. The page keeps one for each form it shows, so a view shown again finds it as it was left.

import { TITLE_MAX_CHARS } from '#lib/import/fit';
import * as m from '#lib/paraglide/messages.js';
import { TEXT_MAX } from './types';
import type { Field } from './types';
import { NO_DRAFT, readDraft, withAnswer, writeDraft } from './form-answers';
import type { Answer, AnswerFault, Draft } from './form-answers';

/** Where drafts are kept: this browser's storage, or a test's map. */
export interface DraftStore {
	get(key: string): string | null;
	/** Null removes it. */
	set(key: string, text: string | null): void;
}

/** This browser's storage; a full or blocked one keeps the draft in memory alone. */
export const browserDrafts: DraftStore = {
	get(key) {
		try {
			return localStorage.getItem(key);
		} catch {
			return null;
		}
	},
	set(key, text) {
		try {
			if (text === null) localStorage.removeItem(key);
			else localStorage.setItem(key, text);
		} catch {
			/* Full or blocked: the draft stays in memory for this tab. */
		}
	}
};

/** A row sent from the form: its id, the draft as it was sent, and the files to upload into it once it stands. */
export interface Sent {
	row: string;
	draft: string | null;
	files: ReadonlyMap<string, readonly File[]>;
}

/** Which side of the form a member sees: building it, or filling it in. */
export type FormMode = 'edit' | 'fill';

export class FormFill {
	#draft = $state.raw<Draft>(NO_DRAFT);
	#held = $state.raw<ReadonlyMap<string, readonly File[]>>(new Map());
	#dropped = $state.raw<ReadonlyMap<string, number>>(new Map());
	#faults = $state.raw<ReadonlyMap<string, AnswerFault>>(new Map());
	#sent = $state.raw<Sent | null>(null);
	#done = $state<string | null>(null);
	/** The mode shown in this tab, the member's choice; null until the form is first drawn, which takes its own (*Fill in*
	 * once it was saved with questions). */
	mode = $state<FormMode | null>(null);

	readonly #key: string;
	readonly #store: DraftStore;

	constructor(key: string, store: DraftStore = browserDrafts) {
		this.#key = key;
		this.#store = store;
		const kept = readDraft(store.get(key));
		this.#draft = kept;
		// files are never kept: those the draft counts were dropped by the reload
		this.#dropped = kept.files;
	}

	/** The answers so far. */
	get draft(): Draft {
		return this.#draft;
	}
	/** The files the page holds, by question. */
	get held(): ReadonlyMap<string, readonly File[]> {
		return this.#held;
	}
	/** How many files a reload dropped, by question. */
	get dropped(): ReadonlyMap<string, number> {
		return this.#dropped;
	}
	/** Why each question could not be taken at the last *Submit*. */
	get faults(): ReadonlyMap<string, AnswerFault> {
		return this.#faults;
	}
	/** The row on its way, or refused; null: none. */
	get sent(): Sent | null {
		return this.#sent;
	}
	/** The row the last answers made: the form says so until filled in again. */
	get done(): string | null {
		return this.#done;
	}

	/** The files held, counted by question. */
	heldCounts(): Map<string, number> {
		return new Map([...this.#held].map(([prop, files]) => [prop, files.length]));
	}

	/** Answer `prop` (undefined: no answer); its fault goes. */
	answer(prop: string, answer: Answer | undefined): void {
		this.#draft = withAnswer(this.#draft, prop, answer);
		this.#unfault(prop);
		this.#keep();
	}

	/** Hold `files` for the file question `prop`, after those it holds. */
	addFiles(prop: string, files: readonly File[]): void {
		if (files.length === 0) return;
		const held = new Map(this.#held);
		held.set(prop, [...(held.get(prop) ?? []), ...files]);
		this.#held = held;
		this.#undrop(prop);
		this.#unfault(prop);
		this.#keep();
	}

	/** Let go the file at `at` of `prop`. */
	removeFile(prop: string, at: number): void {
		const held = new Map(this.#held);
		const rest = (held.get(prop) ?? []).filter((_, i) => i !== at);
		if (rest.length === 0) held.delete(prop);
		else held.set(prop, rest);
		this.#held = held;
		this.#keep();
	}

	/** *Clear*: every answer and file goes, and the draft with them. */
	clear(): void {
		this.#draft = NO_DRAFT;
		this.#held = new Map();
		this.#dropped = new Map();
		this.#faults = new Map();
		this.#keep();
	}

	/** The faults *Submit* found; none: they go. */
	fault(faults: ReadonlyMap<string, AnswerFault>): void {
		this.#faults = faults;
	}

	/** The answers went as row `row`; they stay on the screen until the server takes it. */
	send(row: string): void {
		this.#sent = { row, draft: writeDraft(this.#draft), files: this.#held };
		this.#done = null;
	}

	/** Whether the answers stand as they were sent: *Try again* then sends that same row again. */
	unchanged(): boolean {
		const sent = this.#sent;
		return sent !== null && sent.draft === writeDraft(this.#draft) && sent.files === this.#held;
	}

	/** The server took the row: the draft goes, the form says so; answers the files to upload into it. */
	taken(): ReadonlyMap<string, readonly File[]> {
		const sent = this.#sent;
		if (sent === null) return new Map();
		this.#sent = null;
		this.#done = sent.row;
		this.clear();
		return sent.files;
	}

	/** The row sent is left: given up, or about to be sent anew with what stands now. */
	unsend(): void {
		this.#sent = null;
	}

	/** *Fill in again*. */
	again(): void {
		this.#done = null;
	}

	#unfault(prop: string): void {
		if (!this.#faults.has(prop)) return;
		const faults = new Map(this.#faults);
		faults.delete(prop);
		this.#faults = faults;
	}

	#undrop(prop: string): void {
		if (!this.#dropped.has(prop)) return;
		const dropped = new Map(this.#dropped);
		dropped.delete(prop);
		this.#dropped = dropped;
	}

	#keep(): void {
		const files = new Map([...this.heldCounts(), ...[...this.#dropped].filter(([prop]) => !this.#held.has(prop))]);
		this.#store.set(this.#key, writeDraft({ answers: this.#draft.answers, files }));
	}
}

/** What a fault of an answer to `field` says at its question, as a cell says it. */
export function answerFaultText(fault: AnswerFault, field: Field, locale: string): string {
	switch (fault) {
		case 'required':
			return m.db_form_required_missing();
		case 'tick':
			return m.db_form_tick_missing();
		case 'number':
			return m.db_cell_number_bad();
		case 'long':
			return m.db_cell_text_long({ max: (field.type === 'title' ? TITLE_MAX_CHARS : TEXT_MAX).toLocaleString(locale) });
	}
}
