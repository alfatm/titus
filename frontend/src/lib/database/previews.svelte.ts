// What a gallery's cards show of their rows' pages (D-062), read by the server (`rowPreviews`) for the cards drawn: the
// client reads no row's document in a view. An answer is kept by row with the `editedAt` it was asked at, and asked
// again once that moves, the old one shown meanwhile; a card never waits for one. A row whose page this tab changed is
// asked again once the change is stored (`again`), not at the next reading of the rows. The rows wanted within one
// task are asked together, at most `PREVIEWS_BATCH` a call. A call that fails keeps nothing: its rows are asked again
// with the next rows wanted, never by a loop of their own.

import { SvelteMap } from 'svelte/reactivity';

import type { PagePreview } from './gallery';
import type { Row } from './types';

/** The most rows one call asks: the server's limit. */
export const PREVIEWS_BATCH = 100;

/** One answer of the server: a row's preview. */
export interface RowPreviewAnswer extends PagePreview {
	id: string;
}

/** Reads the previews of rows `ids` of database `databaseId`; an id left out has nothing to show. */
export type ReadPreviews = (databaseId: string, ids: string[]) => Promise<RowPreviewAnswer[]>;

export class RowPreviews {
	/** What each row shows, by id: the last answer for it; null when the server answered nothing for it. */
	#shown = new SvelteMap<string, PagePreview | null>();
	/** The `editedAt` each row's answer was asked at: kept apart from what shows, so asking reads nothing reactive. */
	#answered = new Map<string, string>();
	/** The `editedAt` each row is being asked at, and the call asking it: only the last call's answer is kept. */
	#asking = new Map<string, { at: string; call: number }>();
	/** Rows wanted since the last call went out, by id, with their `editedAt`. */
	#wanted = new Map<string, string>();
	#queued = false;
	#calls = 0;
	#database: () => string;
	#read: ReadPreviews;

	constructor(database: () => string, read: ReadPreviews) {
		this.#database = database;
		this.#read = read;
	}

	/** What `row`'s card shows: the last answer for it, whichever `editedAt` it was asked at; undefined before any. */
	get(row: string): PagePreview | undefined {
		return this.#shown.get(row) ?? undefined;
	}

	/** Ask for the rows among `rows` whose answer is not kept at their `editedAt` and not being asked at it, together
	 * with every other row wanted in this task. Reads nothing reactive: an effect calling it does not hang on it. */
	want(rows: readonly Row[]): void {
		for (const row of rows) {
			if (this.#answered.get(row.id) === row.editedAt || this.#asking.get(row.id)?.at === row.editedAt) continue;
			this.#wanted.set(row.id, row.editedAt);
		}
		this.#queue();
	}

	/** Ask again for `row`, whose page this tab changed and the server has stored: once, with the rows wanted in this
	 * task, at the `editedAt` it was last asked at; a call already out for it is answered by this one. A row never asked
	 * here (no card of it drawn) is not asked. */
	again(row: string): void {
		const at = this.#wanted.get(row) ?? this.#asking.get(row)?.at ?? this.#answered.get(row);
		if (at === undefined) return;
		this.#wanted.set(row, at);
		this.#queue();
	}

	#queue(): void {
		if (this.#wanted.size === 0 || this.#queued) return;
		this.#queued = true;
		queueMicrotask(() => this.#send());
	}

	/** Send the rows wanted, a call a batch. */
	#send(): void {
		this.#queued = false;
		const wanted = [...this.#wanted];
		this.#wanted.clear();
		const database = this.#database();
		for (let at = 0; at < wanted.length; at += PREVIEWS_BATCH) void this.#ask(database, wanted.slice(at, at + PREVIEWS_BATCH));
	}

	async #ask(database: string, batch: ReadonlyArray<[string, string]>): Promise<void> {
		this.#calls += 1;
		const call = this.#calls;
		for (const [id, at] of batch) this.#asking.set(id, { at, call });
		let answer: RowPreviewAnswer[] | null = null;
		try {
			answer = await this.#read(
				database,
				batch.map(([id]) => id)
			);
		} catch {
			answer = null;
		}
		const byId = new Map((answer ?? []).map((preview) => [preview.id, preview]));
		for (const [id, editedAt] of batch) {
			// A later call asked for this row meanwhile: its answer is that call's to keep.
			if (this.#asking.get(id)?.call !== call) continue;
			this.#asking.delete(id);
			if (answer === null) continue;
			const found = byId.get(id);
			const preview: PagePreview | null = found === undefined ? null : { cover: found.cover, cover_pos: found.cover_pos, image: found.image, text: found.text };
			this.#answered.set(id, editedAt);
			this.#shown.set(id, preview);
		}
	}
}
