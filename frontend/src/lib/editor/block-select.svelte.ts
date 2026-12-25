// The page's block selection (offidia's `BS`, select-blocks.js:4): the selected ids in screen order,
// where a range began (`anchor`) and where it ends (`focus`). A selected block covers its subtree —
// the deeper followers of an indent — and the subtree work is `block-actions.ts`'s `heads` and
// `members` (offidia's `selHeads` and `selCovered`). One instance per live editor; `PageEditor` owns
// it, the sink that takes its focus and keys, the paint of the covered rows and the window's key
// route. The sink is the editor's (`PageEditor` renders it), so the class asks for it: `select()`
// focuses it and selects its single space (offidia's `focusSink`, :45-54), and `clear()` lets it go
// when it holds the focus.

import { closeMenu } from '#lib/ui/menu-state.svelte';
import { bar } from './format-bar.svelte';
import { heads as selHeads, members } from './block-actions';
import type { PageModel } from './model/page';

export class BlockSelection {
	ids = $state<string[]>([]);
	anchor: string | null = null;
	focus: string | null = null;
	private readonly model: PageModel;
	/** The visible block ids in screen order (offidia's `blockRows()`): the rows a range or `all()` takes. */
	private readonly visible: () => readonly string[];
	/** The editor's sink, or null (none stands in a readonly page). */
	private readonly sink: () => HTMLTextAreaElement | null;

	constructor(model: PageModel, visible: () => readonly string[], sink: () => HTMLTextAreaElement | null) {
		this.model = model;
		this.visible = visible;
		this.sink = sink;
	}

	/** Whether any block stands selected. */
	get active(): boolean {
		return this.ids.length > 0;
	}

	/** The selected blocks not inside another selected block's subtree (offidia's `selHeads`), in page order. */
	heads(): string[] {
		return selHeads(this.model, this.ids);
	}

	/** Every id the selection covers, subtrees included (offidia's `selCovered`). */
	covered(): Set<string> {
		return new Set(members(this.model, this.heads()));
	}

	/** Select `ids` (ids no longer in the page dropped; none left = clear): anchor and focus default to
	 * the first and last. Hides the format bar and closes the open menu (offidia's `closeSlash`,
	 * select-blocks.js:73 — the slash and emoji menus take the block's inputs, and the sink is not the
	 * block), puts the focus on the sink unless `keepFocus`, and scrolls the focus row into view unless
	 * `scroll` is false (offidia's `selectBlocks`, :70-81). */
	select(
		ids: readonly string[],
		opts: { anchor?: string; focus?: string; keepFocus?: boolean; scroll?: boolean } = {}
	): void {
		const live = ids.filter((id) => this.model.block(id) !== undefined);
		if (live.length === 0) {
			this.clear();
			return;
		}
		bar.clear();
		closeMenu();
		this.ids = live;
		this.anchor =
			opts.anchor !== undefined && this.model.block(opts.anchor) !== undefined ? opts.anchor : live[0];
		this.focus =
			opts.focus !== undefined && this.model.block(opts.focus) !== undefined ? opts.focus : live[live.length - 1];
		if (opts.keepFocus !== true) this.focusSink();
		if (opts.scroll === false) return;
		document
			.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(this.focus)}"]`)
			?.scrollIntoView({ block: 'nearest' });
	}

	/** Select every visible row from `a` to `b` inclusive, anchor `a`, focus `b`, with `select`'s focus and
	 * scroll options (offidia's `selectRange`, :83-87); a row not on screen selects nothing. */
	range(a: string, b: string, opts: { keepFocus?: boolean; scroll?: boolean } = {}): void {
		const visible = this.visible();
		const i = visible.indexOf(a);
		const j = visible.indexOf(b);
		if (i < 0 || j < 0) return;
		this.select(visible.slice(Math.min(i, j), Math.max(i, j) + 1), { anchor: a, focus: b, ...opts });
	}

	/** Select every visible row (offidia's `selectAllBlocks`, :88). */
	all(): void {
		this.select(this.visible());
	}

	/** Add `id` to the selection or take it out when it stands in (offidia's toggle click,
	 * select-blocks.js:227-233): the focus goes to the toggled block while it stands in, and a selection
	 * left empty clears (`select`'s own rule). */
	toggle(id: string): void {
		const ids = this.ids.includes(id) ? this.ids.filter((one) => one !== id) : [...this.ids, id];
		this.select(ids, { focus: ids.includes(id) ? id : undefined });
	}

	/** Clear; the sink loses the focus if it holds it (offidia's `clearBlockSel`, :89-95). */
	clear(): void {
		if (this.ids.length === 0) return;
		this.ids = [];
		this.anchor = null;
		this.focus = null;
		const sink = this.sink();
		if (sink !== null && document.activeElement === sink) sink.blur();
	}

	/** offidia's `focusSink` (:45-54): the sink holds one space, focused without scrolling and selected —
	 * the selection's keys and copy land there. */
	private focusSink(): void {
		const sink = this.sink();
		if (sink === null) return;
		sink.value = ' ';
		sink.focus({ preventScroll: true });
		sink.select();
	}
}