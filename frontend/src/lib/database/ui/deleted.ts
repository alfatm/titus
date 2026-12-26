// A property, an option, a view, an automation or a section of a row's page deleted says so with *Undo*, which brings back exactly that (D-052): Ctrl+Z may already
// have moved past it. Whoever offers the deletion — the database's page, a row's page — goes through here, over the
// database's document.

import * as Y from 'yjs';

import { LOCAL } from '#lib/editor/model/page';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

/** The entries this member's last change of a database marked deleted, and the toast that brings them back. */
export class Deletions {
	readonly #doc: Y.Doc;
	readonly #roots: Y.Map<unknown>[];
	/** What the last local change marked deleted. */
	#last: Y.Map<unknown>[] = [];
	readonly #onDeep = (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction): void => {
		if (tr.origin !== LOCAL) return;
		const marked = events.flatMap((event) =>
			event.target instanceof Y.Map && event.keys.has('deleted') && event.target.get('deleted') === true ? [event.target as Y.Map<unknown>] : []
		);
		if (marked.length > 0) this.#last = marked;
	};

	constructor(doc: Y.Doc) {
		this.#doc = doc;
		this.#roots = [doc.getMap('props'), doc.getMap('views'), doc.getMap('automations'), doc.getMap('sections')];
		for (const root of this.#roots) root.observeDeep(this.#onDeep);
	}

	/** Say `name` was deleted, with *Undo* bringing back what this member's last change marked deleted, and only that. */
	say(name: string): void {
		const marked = this.#last;
		this.#last = [];
		toast(m.db_deleted({ name }), {
			action: {
				label: m.toast_undo(),
				run: () => {
					this.#doc.transact(() => {
						for (const entry of marked) if (entry.get('deleted') === true) entry.delete('deleted');
					}, LOCAL);
				}
			}
		});
	}

	destroy(): void {
		for (const root of this.#roots) root.unobserveDeep(this.#onDeep);
	}
}
