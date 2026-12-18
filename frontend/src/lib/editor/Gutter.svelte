<!--
	offidia's gutter (ui-gutter.js): one floating `+`/`⋮⋮` handle, absolutely placed in `.blocks`, that follows
	the row under the pointer — on every `pointermove` over the page with no button down, while the pointer's x is
	within `[blocks.left − 96, blocks.right + 48]`. It hides when the pointer leaves the page, on any scroll or
	resize, on a key pressed in the page without Ctrl or Meta, and whenever the rows re-render — except while the
	block menu it opened is open: then it stays on its row, wearing the hover look.

	`+` adds a block and opens the slash menu in it: an empty `p` row takes the `/` in place (Alt not held), any
	other row gets a new `p` after its whole subtree (Alt: just before the row); closed without a pick, the menu
	takes the `/` back (`slash.ts`). `⋮⋮` is drag-blocks.js:6-34's press: prevented, and a release before the
	pointer moved 4px opens the block menu under the handle, the row wearing `data-picked`; a press that moved opens
	nothing — the drag is G3H's.
-->
<script lang="ts">
	import { untrack } from 'svelte';

	import { GripVertical, Plus } from '@lucide/svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { afterSubtree, restoreAt } from './block-actions';
	import { blockMenuEntries } from './block-menu';
	import { rowAtY } from './gutter';
	import type { RowBox } from './gutter';
	import type { PageModel } from './model/page';
	import { htmlToText } from './model/sanitize';
	import type { PageUndo } from './model/undo';
	import type { EditorNav } from './nav';
	import { slashTrigger } from './slash';

	let {
		model,
		undo,
		nav,
		area,
		blocks,
		version
	}: {
		model: PageModel;
		undo: PageUndo;
		nav: EditorNav;
		/** The page element the pointer is tracked over. */
		area: HTMLElement | null;
		/** The rows' box (`.blocks`): the gutter is placed in it. */
		blocks: HTMLElement | null;
		/** The editor's re-render counter: a change hides the gutter. */
		version: number;
	} = $props();

	/** The row the gutter stands beside, or null while hidden. */
	let shownId = $state<string | null>(null);
	let top = $state(0);
	let left = $state(0);
	/** The block menu this gutter opened is open: the gutter stays on its row. */
	let pinned = $state(false);
	let handle = $state<HTMLButtonElement | null>(null);

	/** The rendered rows as boxes, in page order (the rows sit top to bottom). */
	function rowBoxes(): RowBox[] {
		if (blocks === null) return [];
		return [...blocks.querySelectorAll<HTMLElement>(':scope > .blk[data-id]')].map((row) => {
			const rect = row.getBoundingClientRect();
			return { id: row.dataset.id ?? '', top: rect.top, bottom: rect.bottom };
		});
	}

	/** offidia's `onScrollerMove` (ui-gutter.js:37-47) without the mode, lock and column rules. */
	function onMove(event: PointerEvent): void {
		if (pinned || event.buttons !== 0 || blocks === null) return;
		const box = blocks.getBoundingClientRect();
		if (event.clientX < box.left - 96 || event.clientX > box.right + 48) {
			hide();
			return;
		}
		const id = rowAtY(rowBoxes(), event.clientY);
		if (id === undefined) hide();
		else show(id);
	}

	/** Stand the gutter beside row `id` (ui-gutter.js:66-76, without zoom): the left edge 48px before the row's
	 * indented text, the vertical centre on the first text line — a code block, or a row with no `.txt`, gets
	 * the row's top + 14. Rounded to whole pixels, relative to `.blocks`. */
	function show(id: string): void {
		if (blocks === null) return;
		const row = blocks.querySelector<HTMLElement>(`:scope > .blk[data-id="${CSS.escape(id)}"]`);
		if (row === null) return;
		const base = blocks.getBoundingClientRect();
		const rect = row.getBoundingClientRect();
		const indent = parseFloat(row.style.getPropertyValue('--indent')) || 0;
		left = Math.round(rect.left - base.left + indent * 26 - 48);
		let mid = rect.top + 14;
		const txt =
			row.dataset.type === 'code' ? null : row.querySelector<HTMLElement>(':scope > .txt, :scope > .body > .txt');
		if (txt !== null) {
			const cs = getComputedStyle(txt);
			const tRect = txt.getBoundingClientRect();
			mid = tRect.top + parseFloat(cs.paddingTop) + (parseFloat(cs.lineHeight) || 24) / 2;
		}
		top = Math.round(mid - base.top - 12);
		shownId = id;
	}

	function hide(): void {
		if (!pinned) shownId = null;
	}

	/** Any key pressed in the page without Ctrl or Meta hides the gutter (edit-keys.js:30). */
	function onKey(event: KeyboardEvent): void {
		if (!event.ctrlKey && !event.metaKey) hide();
	}

	$effect(() => {
		const el = area;
		if (el === null) return;
		el.addEventListener('pointermove', onMove);
		el.addEventListener('pointerleave', hide);
		el.addEventListener('keydown', onKey, true);
		document.addEventListener('scroll', hide, { capture: true, passive: true });
		window.addEventListener('resize', hide);
		return () => {
			el.removeEventListener('pointermove', onMove);
			el.removeEventListener('pointerleave', hide);
			el.removeEventListener('keydown', onKey, true);
			document.removeEventListener('scroll', hide, { capture: true });
			window.removeEventListener('resize', hide);
		};
	});

	// The rows re-rendered: the gutter hides, whatever it stood beside.
	$effect(() => {
		void version;
		untrack(hide);
	});

	/** `+` (ui-gutter.js:86-98, with the in-place rule of D-023): the row's indent and its whole subtree kept;
	 * an empty `p` (Alt not held) takes the `/` in place, any other row gets a new `p` after its subtree (Alt:
	 * just before the row); the slash menu opens in the `/`, which goes when nothing is picked. */
	function onAdd(event: MouseEvent): void {
		const id = shownId;
		if (id === null) return;
		const view = model.block(id);
		if (view === undefined) return;
		const before = restoreAt({ model, undo, nav }, id);
		const inPlace = !event.altKey && view.type === 'p' && htmlToText(view.html ?? '') === '';
		let target = id;
		if (inPlace) {
			undo.structural(before, () => model.setText(id, '/'));
		} else {
			const at = event.altKey ? { before: id } : afterSubtree(model, id);
			undo.structural(before, () => {
				target = model.insert(at, [{ type: 'p', html: '/', indent: view.indent }])[0] ?? '';
			});
		}
		if (target === '') return;
		nav.focus(target, 1);
		const el = nav.el(target);
		if (el === undefined) return;
		slashTrigger({ model, undo, nav, id: target, el }, true);
	}

	/** `⋮⋮` (drag-blocks.js:6-34): the press is prevented, so the caret stays where it was; a release before the
	 * pointer moved 4px opens the block menu, a press that moved opens nothing (the drag is G3H's). */
	function onHandleDown(event: PointerEvent): void {
		if (event.button !== 0 || shownId === null) return;
		event.preventDefault();
		const id = shownId;
		const x0 = event.clientX;
		const y0 = event.clientY;
		let moved = false;
		const move = (ev: PointerEvent): void => {
			if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) >= 4) moved = true;
		};
		const up = (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', cancel);
			if (!moved) openBlockMenu(id);
		};
		const cancel = (): void => {
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', cancel);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
	}

	/** The block menu under the handle (drag-blocks.js:31-34), an ordinary menu over the one block: `restoreAt`
	 * is taken here, at the release — the press was prevented, so the caret has not moved. While it is open the
	 * row wears `data-picked` and the gutter stays pinned to it; a press on the handle closes it through the
	 * kit's re-press rule. */
	function openBlockMenu(id: string): void {
		const node = handle;
		if (node === null) return;
		const ctx = { model, undo, nav };
		const before = restoreAt(ctx, id);
		const row = blocks?.querySelector<HTMLElement>(`:scope > .blk[data-id="${CSS.escape(id)}"]`) ?? null;
		pinned = true;
		row?.setAttribute('data-picked', '');
		openMenu(node, blockMenuEntries(ctx, [id], nav.pageId, before), {
			onClose: () => {
				pinned = false;
				row?.removeAttribute('data-picked');
			}
		});
	}
</script>

<div class="gutter" class:active={pinned} hidden={shownId === null} style:top="{top}px" style:left="{left}px">
	<button
		class="add"
		type="button"
		tabindex="-1"
		title={m.gutter_add()}
		aria-label={m.gutter_add()}
		onmousedown={(event) => event.preventDefault()}
		onclick={onAdd}
	>
		<Plus size={16} />
	</button>
	<button
		class="grip"
		type="button"
		tabindex="-1"
		title={m.gutter_handle()}
		aria-label={m.gutter_handle()}
		bind:this={handle}
		onpointerdown={onHandleDown}
	>
		<GripVertical size={16} />
	</button>
</div>

<style>
	/* offidia's gutter-select.css:2-6 and motion.css:104,117. */
	.gutter {
		position: absolute;
		z-index: 2;
		display: flex;
		animation: gutter-in 0.14s ease-out;
	}

	.gutter[hidden] {
		display: none;
	}

	@keyframes gutter-in {
		from {
			opacity: 0;
		}
	}

	.gutter button {
		width: 22px;
		height: 24px;
		border: 0;
		background: none;
		padding: 0;
		border-radius: 4px;
		color: var(--faint);
		display: grid;
		place-items: center;
		line-height: 1;
		transition: background-color 0.12s, color 0.12s;
	}

	.gutter .add {
		cursor: pointer;
	}

	.gutter .grip {
		cursor: grab;
		touch-action: none;
	}

	.gutter .add:hover,
	.gutter .grip:hover,
	.gutter.active .grip {
		background: var(--hover);
		color: var(--muted);
	}
</style>