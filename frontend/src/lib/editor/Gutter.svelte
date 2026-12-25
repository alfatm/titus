<!--
	offidia's gutter (ui-gutter.js): one floating `+`/`⋮⋮` handle, absolutely placed in `.blocks`, that follows
	the row under the pointer — in a row of columns the one in the column under it (D-049) — on every `pointermove`
	over the page with no button down, while the pointer's x is within `[blocks.left − 96, blocks.right + 48]`; at
	the left edge of a gap between columns it hides, so the gap can be taken. It hides when the pointer leaves the page, on any scroll or
	resize, on a key pressed in the page without Ctrl or Meta, and whenever the rows re-render — except while the
	block menu it opened is open: then it stays on its row, wearing the hover look.

	`+` adds a block and opens the slash menu in it: an empty `p` row takes the `/` in place (Alt not held), any
	other row gets a new `p` after its whole subtree (Alt: just before the row); closed without a pick, the menu
	takes the `/` back (`slash.ts`). A `+` press that moves ≥ 5px starts the rubber band instead (`rubber.ts`);
	a press released without that move stays the `+` click. `⋮⋮` is drag-blocks.js:6-34's press: prevented, and
	a release before the pointer moved 4px opens the block menu under the handle, the row wearing `data-picked`;
	a press that moved drags the block with its whole subtree between the rows — the ghost, the drop line and
	the drop itself are `beginDrag`/`dragTo`/`endDrag` here, the geometry in `gutter.ts`'s `dropOn`; Escape
	or a pointercancel takes it back, and the distance dragged sideways sets the depth. Beside a block, or at a row's
	edge or gap, the line stands upright and the drop makes a new column there (D-049). Near the scroller's top or
	bottom edge the page runs on under the drag, a block's or a sidebar page's, and the line follows the rows under the
	pointer (`drag-scroll.ts`); the running ends with the drag.
-->
<script lang="ts">
	import { untrack } from 'svelte';

	import { GripVertical, Plus } from '@lucide/svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { closeMenu, openMenu } from '#lib/ui/menu-state.svelte';
	import { afterSubtree, dropAt, heads, members, restoreAt } from './block-actions';
	import { blockMenuEntries } from './block-menu';
	import { autoScrollAt, stopAutoScroll } from './drag-scroll';
	import { anchorOf, dropOn, rowAt } from './gutter';
	import type { Drop } from './gutter';
	import { columnsOf, holdsRow, isRow, placesOf } from './model/columns';
	import { overDropArea } from './media/drop';
	import type { ColumnPlace, PageModel, Place } from './model/page';
	import { htmlToText } from './model/sanitize';
	import type { PageUndo, Restore } from './model/undo';
	import { anyInFlight, moveBlocks } from './move-to';
	import type { EditorNav } from './nav';
	import { registerBodyDrop } from './page-drop';
	import { findScroller, startRubberBand } from './rubber';
	import { drawLine, dropParts, partBoxes, rowBox, rowEl, rowEls } from './rows';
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

	/** The sidebar drag's place and line live until the drop or cancellation; `bodyAt` is where its pointer last stood,
	 * read again as the page runs on under it. */
	let bodyTarget: { id: string; target: Drop } | null = null;
	let bodyLine: HTMLElement | null = null;
	let bodyAt: { x: number; y: number; id: string } | null = null;

	/** The page ran on under the sidebar drag's still pointer: its place and line are read again. */
	function bodyAgain(): void {
		if (bodyAt !== null) overBody(bodyAt.x, bodyAt.y, bodyAt.id);
	}

	function clearBody(): void {
		stopAutoScroll(bodyAgain);
		bodyAt = null;
		bodyTarget = null;
		bodyLine?.remove();
		bodyLine = null;
	}

	function overBody(x: number, y: number, id: string): boolean {
		const box = blocks;
		if (box === null) {
			clearBody();
			return false;
		}
		const page = area;
		if (page === null || !overDropArea(page, box, x, y)) {
			clearBody();
			return false;
		}
		const rect = box.getBoundingClientRect();
		const order = model.blocks();
		const own = order.find((one) => one.type === 'page' && one.page === id);
		const moving = new Set(own === undefined ? [] : members(model, [own.id]));
		const depth = own === undefined ? 0 : depthBelow(order, [...moving], own.indent);
		const opts = { fromSide: true, edge: page.getBoundingClientRect().left, whole: false };
		const target = dropOn(dropParts(box, moving), rect, x, y, x, depth, opts);
		bodyTarget = { id, target };
		if (bodyLine === null) {
			bodyLine = document.createElement('div');
			bodyLine.className = 'drop-line';
			document.body.append(bodyLine);
		}
		drawLine(bodyLine, target.line);
		bodyAt = { x, y, id };
		autoScrollAt(y, bodyAgain, findScroller(box));
		return true;
	}

	function dropBody(id: string): boolean {
		const held = bodyTarget;
		clearBody();
		if (held === null || held.id !== id || !nav.alive()) return false;
		const { target } = held;
		const anchor = anchorOf(target.place);
		if (anchor !== undefined && model.block(anchor) === undefined) return false;
		const order = model.blocks();
		const own = order.find((one) => one.type === 'page' && one.page === id);
		const ids = own === undefined ? [] : members(model, [own.id]);
		if (anchor !== undefined && ids.includes(anchor)) return false;
		const sel = nav.selection;
		const active = document.activeElement instanceof HTMLElement
			? document.activeElement.closest<HTMLElement>('[data-edit]')?.dataset.edit
			: undefined;
		const before: Restore = sel?.active ? { selection: [...sel.ids] }
			: active === undefined ? null : restoreAt({ model, undo, nav }, active);
		const place = target.place;
		if ('beside' in place) {
			if (own !== undefined && columnInPlace(ids, place)) return true;
			undo.structural(before, () => {
				if (own === undefined) model.newColumn(place, { insert: [{ type: 'page', indent: 0, page: id }] });
				else model.newColumn(place, { move: ids });
			});
			return true;
		}
		const at = dropAt(model, place, new Set(ids));
		if (own !== undefined && inPlace(ids, at, target.indent - own.indent)) return true;
		undo.structural(before, () => {
			if (own === undefined) {
				model.insert(at, [{ type: 'page', indent: target.indent, page: id }]);
			} else {
				model.move(ids, at, target.indent - own.indent);
			}
		});
		return true;
	}

	$effect(() => {
		if (nav.ops === null) return;
		return registerBodyDrop({ pageId: nav.pageId, over: overBody, drop: dropBody, clear: clearBody });
	});

	/** How many levels the rows `ids` reach below `head`, the depth of the first of them. */
	function depthBelow(order: readonly { id: string; indent: number }[], ids: readonly string[], head: number): number {
		const set = new Set(ids);
		return order.reduce((d, one) => (set.has(one.id) ? Math.max(d, one.indent - head) : d), 0);
	}

	/** How many levels the rows `ids` reach above `head`, the depth of the first of them: a later head shallower. */
	function depthAbove(order: readonly { id: string; indent: number }[], ids: readonly string[], head: number): number {
		const set = new Set(ids);
		return order.reduce((d, one) => (set.has(one.id) ? Math.max(d, head - one.indent) : d), 0);
	}

	/** Whether moving `ids` to `at`, each shifted by `shift` levels, leaves the page as it is: they stand one after
	 * another, the place is right beside them, and the block they land beside stands where the first of them stands. */
	function inPlace(ids: readonly string[], at: Place, shift: number): boolean {
		if (shift !== 0 || ids.length === 0) return false;
		const order = model.blocks();
		const first = order.findIndex((b) => b.id === ids[0]);
		if (first < 0 || order.slice(first, first + ids.length).some((b, k) => b.id !== ids[k])) return false;
		const next = order[first + ids.length]?.id;
		const prev = order[first - 1]?.id;
		const places = placesOf(order);
		const same = (other: string | undefined): boolean => {
			const a = places.get(ids[0]) ?? null;
			const b = other === undefined ? null : (places.get(other) ?? null);
			return a === null || b === null ? a === b : a.row === b.row && a.key === b.key;
		};
		if (at.after !== undefined) return at.after === prev && same(prev);
		if (at.before === undefined) return next === undefined && same(undefined);
		return at.before === next && (at.col === null ? same(undefined) : same(next));
	}

	/** Whether a new column at `at` of the blocks `ids` leaves the page as it is: they are the whole of one column of a
	 * row, and the place stands right beside it, on the side of the column next to it (D-049: dropped where it stands,
	 * nothing is written and the typing run stays open). */
	function columnInPlace(ids: readonly string[], at: ColumnPlace): boolean {
		const set = new Set(ids);
		for (const part of columnsOf(model.blocks())) {
			if (!isRow(part)) continue;
			const k = part.cols.findIndex((c) => c.blocks.some((b) => set.has(b.id)));
			if (k < 0) continue;
			const own = part.cols[k].blocks;
			if (own.length !== set.size || own.some((b) => !set.has(b.id))) return false;
			const next = at.side === 'left' ? part.cols[k + 1] : part.cols[k - 1];
			return next !== undefined && next.blocks.some((b) => b.id === at.beside);
		}
		return false;
	}

	/** offidia's `onScrollerMove` (ui-gutter.js:37-47) without the mode and lock rules: the row under the pointer, in
	 * a row of columns the one in the column under it; the left edge of a gap between columns is the gap's own, where
	 * the gutter hides so the gap can be taken. */
	function onMove(event: PointerEvent): void {
		if (pinned || event.buttons !== 0 || blocks === null) return;
		const box = blocks.getBoundingClientRect();
		if (event.clientX < box.left - 96 || event.clientX > box.right + 48) {
			hide();
			return;
		}
		for (const gap of blocks.querySelectorAll<HTMLElement>(':scope > .cols > .col-gap')) {
			const g = gap.getBoundingClientRect();
			if (event.clientX >= g.left && event.clientX < g.left + 9 && event.clientY >= g.top && event.clientY <= g.bottom) {
				hide();
				return;
			}
		}
		const id = rowAt(partBoxes(blocks, rowBox), event.clientX, event.clientY);
		if (id === undefined) hide();
		else show(id);
	}

	/** Stand the gutter beside row `id` (ui-gutter.js:66-76, without zoom): the left edge 48px before the row's
	 * indented text, the vertical centre on the first text line — a code block, or a row with no `.txt`, gets
	 * the row's top + 14. Rounded to whole pixels, relative to `.blocks`. */
	function show(id: string): void {
		if (blocks === null) return;
		const row = rowEl(blocks, id);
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

	/** The gutter goes until the pointer next moves over a row with no button down; a pinned one stays. The
	 * editor calls it as a band or a text drag begins. */
	export function hide(): void {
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

	/** `+`'s press (offidia's `onScrollerMouseDown`, :216-221): prevented as always, so the caret stays, and
	 * watched from here — once the pointer moved 5px the rubber band starts at the press (offidia starts the
	 * watch on the press itself); a press released without that move stays the `+` click. */
	function onAddDown(event: MouseEvent): void {
		const sel = nav.selection;
		const from = event.target instanceof Element ? event.target : null;
		if (event.button !== 0 || sel === undefined || from === null) {
			event.preventDefault();
			return;
		}
		endBand = startRubberBand(event, { selection: sel, blocks: () => blocks, hideGutter: hide }, findScroller(from), 4);
	}

	/** Ends the `+` press or its band, or does nothing once it has ended: the editor destroyed mid-press takes the
	 * band's window listeners, its box and `sel-dragging` with it, as `endPress` does for the handle. */
	let endBand: (() => void) | null = null;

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
	 * pointer moved 4px opens the block menu, a press that moved drags the covered selection or the block and
	 * its subtree between rows or onto a sidebar page. Escape — caught before the editor's keys — or a pointercancel
	 * cancels; every listener goes with the end of the press, however it ends — the editor's destruction
	 * included. */
	function onHandleDown(event: PointerEvent): void {
		if (event.button !== 0 || shownId === null) return;
		event.preventDefault();
		const id = shownId;
		const x0 = event.clientX;
		const y0 = event.clientY;
		let started = false;
		const move = (ev: PointerEvent): void => {
			if (!started) {
				if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
				beginDrag(id, x0);
				started = true;
			}
			dragTo(ev.clientX, ev.clientY);
		};
		const up = (): void => {
			const dragged = started;
			done();
			if (dragged) endDrag(true);
			else openBlockMenu(id);
		};
		const cancel = (): void => {
			done();
			endDrag(false);
		};
		const key = (ev: KeyboardEvent): void => {
			if (ev.key !== 'Escape') return;
			ev.preventDefault();
			ev.stopPropagation();
			done();
			endDrag(false);
		};
		const done = (): void => {
			endPress = null;
			window.removeEventListener('pointermove', move);
			window.removeEventListener('pointerup', up);
			window.removeEventListener('pointercancel', cancel);
			window.removeEventListener('keydown', key, true);
		};
		window.addEventListener('pointermove', move);
		window.addEventListener('pointerup', up);
		window.addEventListener('pointercancel', cancel);
		window.addEventListener('keydown', key, true);
		endPress = cancel;
	}

	/** The handle press in flight ends as a cancel, or null while none is: the editor destroyed mid-press or
	 * mid-drag takes its window listeners, the ghost, the drop line and the drag's body class with it. */
	let endPress: (() => void) | null = null;
	$effect(() => () => {
		endPress?.();
		endBand?.();
	});

	/** The drag in flight, or null. A module-private state object: the carried ids, the first head's depth, how
	 * many levels the carried rows reach below it and above it, the `Restore` taken at the press, the press's x, the ghost and the
	 * line, the last drop target, and the rendered rows wearing `data-dragging`. */
	interface DragState {
		ids: string[];
		headIndent: number;
		depth: number;
		rise: number;
		before: Restore;
		x0: number;
		ghost: HTMLElement;
		line: HTMLElement;
		rows: HTMLElement[];
		treeRow: HTMLElement | null;
		/** The carried rows hold two or more columns of one row: they land at full width only. */
		whole: boolean;
		target: Drop | { page: string } | null;
		/** The scroller the drag runs the page on in, where the pointer last stood, and the read of the drop again as
		 * the page runs on under it. */
		scroller: Element;
		x: number;
		y: number;
		again: () => void;
	}
	let drag: DragState | null = null;

	/** The press moved 4px: the drag begins (drag-blocks.js:35-60) — the open menu closes, the gutter stays on
	 * its row, the dragged rows go faint, and a ghost of up to five of them follows the pointer. */
	function beginDrag(id: string, x0: number): void {
		const box = blocks;
		if (box === null) return;
		closeMenu();
		const order = model.blocks();
		const start = model.index(id);
		if (start < 0) return;
		const sel = nav.selection;
		const selected = sel !== undefined && sel.active && sel.covered().has(id);
		const before: Restore = selected ? { selection: [...sel.ids] } : restoreAt({ model, undo, nav }, id);
		const ids = selected ? members(model, sel.heads()) : order.slice(start, model.subtreeEnd(id)).map((b) => b.id);
		if (!selected) sel?.clear();
		const headIndent = order[model.index(ids[0])].indent;
		const dragged = new Set(ids);
		const dragRows = rowEls(box).filter((row) => dragged.has(row.dataset.id ?? ''));
		const ghost = document.createElement('div');
		ghost.className = 'drag-ghost';
		ghost.style.width = `${Math.min(box.offsetWidth, 600)}px`;
		for (const row of dragRows.slice(0, 5)) {
			const clone = row.cloneNode(true) as HTMLElement;
			clone.removeAttribute('data-picked');
			for (const el of clone.querySelectorAll<HTMLElement>('[contenteditable], [data-edit]')) {
				el.removeAttribute('contenteditable');
				el.removeAttribute('data-edit');
			}
			ghost.append(clone);
		}
		if (dragRows.length > 5) {
			const more = document.createElement('div');
			more.className = 'ghost-more';
			more.textContent = m.drag_more({ n: dragRows.length - 5 });
			ghost.append(more);
		}
		const line = document.createElement('div');
		line.className = 'drop-line';
		line.hidden = true;
		document.body.append(ghost, line);
		document.body.classList.add('block-dragging');
		for (const row of dragRows) row.setAttribute('data-dragging', '');
		pinned = true;
		const again = (): void => {
			if (drag !== null) dragTo(drag.x, drag.y);
		};
		drag = {
			ids,
			headIndent,
			depth: depthBelow(order, ids, headIndent),
			rise: depthAbove(order, ids, headIndent),
			before,
			x0,
			ghost,
			line,
			rows: dragRows,
			treeRow: null,
			whole: holdsRow(order, ids),
			target: null,
			scroller: findScroller(box),
			x: x0,
			y: 0,
			again
		};
	}

	/** Every move, and every frame the page runs on under a pointer near the scroller's top or bottom edge: the ghost
	 * follows the pointer; sidebar rows take precedence over the body drop line, which follows the rows under it. */
	function dragTo(x: number, y: number): void {
		const state = drag;
		const box = blocks;
		if (state === null || box === null) return;
		state.x = x;
		state.y = y;
		state.ghost.style.left = `${x + 12}px`;
		state.ghost.style.top = `${y + 8}px`;
		const hit = document.elementFromPoint(x, y);
		const treeRow = nav.ops === null ? null : hit?.closest<HTMLElement>('.tnode[data-id]') ?? null;
		if (state.treeRow !== treeRow) {
			state.treeRow?.classList.remove('block-drop');
			state.treeRow = treeRow;
			treeRow?.classList.add('block-drop');
		}
		if (treeRow !== null) {
			state.target = { page: treeRow.dataset.id ?? '' };
			state.line.hidden = true;
			stopAutoScroll(state.again);
			return;
		}
		const rect = box.getBoundingClientRect();
		const opts = { fromSide: false, edge: area?.getBoundingClientRect().left ?? rect.left, whole: state.whole };
		const found = dropOn(dropParts(box, new Set(state.ids)), rect, x, y, state.x0, state.depth, opts);
		const target = 'beside' in found.place ? found : landed(found, state.rise, rect);
		state.target = target;
		drawLine(state.line, target.line);
		autoScrollAt(y, state.again, state.scroller);
	}

	/** The drop at the depth the first head lands at: one shift moves every carried row, so each head's subtree keeps
	 * its shape. `dropTarget` keeps the deepest row within `MAX_INDENT`; a later head shallower than the first, `rise`
	 * levels above it, holds the first that much deep, so the shallowest row stays at 0 or deeper. The line shows that
	 * depth. (Every row's depth lies in 0..`MAX_INDENT`, so one shift that keeps both always exists.) */
	function landed(target: Drop, rise: number, box: DOMRect): Drop {
		if (target.indent >= rise) return target;
		const left = box.left + rise * 26;
		return { ...target, indent: rise, line: { ...target.line, left, width: Math.max(40, box.width - rise * 26) } };
	}

	/** The end of the drag (drag-blocks.js:177-201): the ghost, the line, the faint rows and the body state go,
	 * the gutter unpins; with a target and a drop, one structural step moves the block and its subtree where the line
	 * stood (`dropTarget`'s place: before the row below the gap, or at a column's border after the row above, in its
	 * column) at the depth the drag set — opening a closed toggle it landed inside — and the selection or caret comes
	 * back as it was at the press. A drop in place records nothing. A sidebar drop uses the shared cross-page move. */
	function endDrag(drop: boolean): void {
		const state = drag;
		if (state === null) return;
		drag = null;
		stopAutoScroll(state.again);
		state.ghost.remove();
		state.line.remove();
		state.treeRow?.classList.remove('block-drop');
		for (const row of state.rows) row.removeAttribute('data-dragging');
		document.body.classList.remove('block-dragging');
		pinned = false;
		const target = drop ? state.target : null;
		if (target === null) return;
		if ('page' in target) {
			const ops = nav.ops;
			if (ops === null || target.page === nav.pageId) return;
			// what is carried is taken now, as the blocks were pressed, not once the pages have answered
			const carried = heads(model, state.ids);
			void ops.targets().then((targets) => {
				const page = targets.find((one) => one.id === target.page);
				if (page === undefined || !nav.alive()) return;
				// a block gone meanwhile (deleted, or moved away) or on its way to a page now is left out
				const moving = carried.filter((id) => model.block(id) !== undefined && !anyInFlight(model, [id]));
				if (moving.length > 0) return moveBlocks({ model, undo, nav }, moving, page, state.before);
			}).catch(() => {});
			return;
		}
		const { ids, headIndent, before } = state;
		const place = target.place;
		const anchor = anchorOf(place);
		if (anchor !== undefined && (model.block(anchor) === undefined || ids.includes(anchor))) return;
		if ('beside' in place) {
			if (columnInPlace(ids, place)) return;
			let moved: string[] = [];
			undo.structural(before, () => {
				moved = model.newColumn(place, { move: ids });
			});
			if (moved.length === 0) return;
		} else {
			const at = dropAt(model, place, new Set(ids));
			if (inPlace(ids, at, target.indent - headIndent)) return;
			undo.structural(before, () => {
				model.move(ids, at, target.indent - headIndent);
				const opener = target.after === null ? undefined : model.block(target.after);
				const closed = opener !== undefined && (opener.type === 'toggle' || opener.toggle === true) && opener.open !== true;
				if (closed && target.indent > opener.indent) model.set(opener.id, { open: true });
			});
		}
		if (before !== null && 'selection' in before) nav.selection?.select(before.selection, { keepFocus: true });
		else if (before !== null && 'caret' in before) nav.focus(before.caret.id, before.caret.offset);
	}

	/** The block menu under the handle (drag-blocks.js:31-34), an ordinary menu over the one block: `restoreAt`
	 * is taken here, at the release — the press was prevented, so the caret has not moved. While it is open the
	 * row wears `data-picked` and the gutter stays pinned to it; a press on the handle closes it through the
	 * kit's re-press rule. Over a row the block selection covers, the menu acts on every head of the selection
	 * with the selection kept at its undo point, and no `data-picked` is added — the covered rows wear the
	 * selection's paint already; over a row it does not cover, the selection clears first. */
	function openBlockMenu(id: string): void {
		const node = handle;
		if (node === null) return;
		const ctx = { model, undo, nav };
		const sel = nav.selection;
		if (sel !== undefined && sel.active && sel.covered().has(id)) {
			pinned = true;
			openMenu(node, blockMenuEntries(ctx, sel.heads(), nav.pageId, { selection: [...sel.ids] }), {
				onClose: () => {
					pinned = false;
				}
			});
			return;
		}
		sel?.clear();
		const before = restoreAt(ctx, id);
		const row = blocks === null ? null : rowEl(blocks, id);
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
		onmousedown={onAddDown}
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

	/* The drag's look (offidia's gutter-select.css:7-10, blocks.css:9 and the body rules of
	   gutter-select.css:12-14 — the grabbing cursor and the inert iframes are already global in app.css). */
	:global(.drag-ghost) {
		position: fixed;
		left: 0;
		top: 0;
		z-index: 70;
		pointer-events: none;
		opacity: 0.6;
		background: var(--bg);
		border-radius: 6px;
		box-shadow: var(--glass-shadow);
		padding: 2px 10px;
		max-height: 260px;
		overflow: hidden;
	}

	:global(.drag-ghost .ghost-more) {
		font-size: 12px;
		color: var(--muted);
		padding: 2px 4px;
	}

	:global(.drop-line) {
		position: fixed;
		z-index: 60;
		height: 4px;
		background: var(--accent);
		opacity: 0.6;
		border-radius: 2px;
		pointer-events: none;
	}

	:global(.blk[data-dragging]) {
		opacity: 0.3;
	}

	:global(.tnode.block-drop),
	:global(.tnode.tnode.block-drop:hover),
	:global(.tnode.tnode.block-drop.on) {
		background: var(--sel);
		box-shadow: inset 0 0 0 1px var(--accent);
	}

	:global(body.block-dragging .page),
	:global(body.block-dragging .page *) {
		user-select: none;
	}
</style>
