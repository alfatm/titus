// Mouse selection over the rows (offidia's select-blocks.js:305-463): the rubber band drawn from a
// press on the page's own area or on the gutter's `+` (`startRubberBand`), the text drag that leaves
// its block for another and becomes a block selection of the spanned rows (`watchTextDrag`), and the
// autoscroll near the scroller's edge the two share (`autoScrollAt`). `PageEditor` starts the band and
// the text drag from its mousedown; `Gutter` starts the band from a `+` press that moved ≥ 5px.

import type { BlockSelection } from './block-select.svelte';

/** What the band and the text drag read from the editor: the selection, the rows' box (`.blocks`), read at
 * every move, and the gutter's hide, called once as the drag begins — the gutter then stands nowhere until the
 * pointer next moves with no button down, never back on the row the drag began on (offidia's `hideGutter`,
 * select-blocks.js:334 and :413). */
export interface DragHooks {
	selection: BlockSelection;
	blocks: () => HTMLElement | null;
	hideGutter: () => void;
}

/** The scroller a drag autoscrolls (offidia's `ui.scroller`): the nearest ancestor that scrolls in y,
 * or the document's when none does. */
export function findScroller(el: Element): Element {
	for (let node = el.parentElement; node !== null; node = node.parentElement) {
		const oy = getComputedStyle(node).overflowY;
		if (oy === 'auto' || oy === 'scroll') return node;
	}
	return document.scrollingElement ?? document.documentElement;
}

/** The scroller's visible box in viewport coordinates: the element's own box, or the viewport when the
 * document itself scrolls — its rect runs past the viewport and its top already carries the scroll. */
function scrollerBox(sc: Element): { top: number; bottom: number } {
	if (sc === document.documentElement) return { top: 0, bottom: window.innerHeight };
	const r = sc.getBoundingClientRect();
	return { top: r.top, bottom: r.bottom };
}

/** The rendered rows as elements, in page order (the rows sit in `.blocks` as `.blk[data-id]`). */
function rowEls(blocks: HTMLElement): HTMLElement[] {
	return [...blocks.querySelectorAll<HTMLElement>(':scope > .blk[data-id]')];
}

/** offidia's `rowNear` (ui-gutter.js:30-35) without columns: the last row whose top is at `y` (2px of
 * slack above), the first row above the page's top. */
function rowNear(blocks: HTMLElement, y: number): HTMLElement | null {
	let best: HTMLElement | null = null;
	for (const row of rowEls(blocks)) {
		if (row.getBoundingClientRect().top - 2 <= y) best = row;
		else break;
	}
	return best;
}

/** The ids of the rows whose box meets the band's vertical span (offidia's scan, select-blocks.js:410-419,
 * without columns). */
function rowsInSpan(blocks: HTMLElement, top: number, bottom: number): string[] {
	const ids: string[] = [];
	for (const row of rowEls(blocks)) {
		const rr = row.getBoundingClientRect();
		if (rr.bottom >= top && rr.top <= bottom) ids.push(row.dataset.id ?? '');
	}
	return ids;
}

/** The autoscroll in flight (offidia's `AS`, :447): one loop at a time, shared by the band and the text
 * drag — the speed per frame, the callback that re-picks the rows under the pointer, the scroller. */
const AS = { v: 0, raf: 0, cb: null as null | (() => void), sc: null as null | Element };

/** Within 48px of the scroller's top or bottom edge the scroller moves by a third of the distance, at
 * most 40px a frame (offidia's `autoScrollAt`, :448-456); the callback re-picks the rows as it goes. */
function autoScrollAt(y: number, cb: () => void, sc: Element): void {
	const r = scrollerBox(sc);
	const edge = 48;
	const v = y < r.top + edge ? -(r.top + edge - y) / 3 : y > r.bottom - edge ? (y - r.bottom + edge) / 3 : 0;
	AS.v = Math.max(-40, Math.min(40, Math.round(v)));
	AS.cb = cb;
	AS.sc = sc;
	if (AS.v !== 0 && AS.raf === 0) AS.raf = requestAnimationFrame(stepAutoScroll);
}

function stepAutoScroll(): void {
	AS.raf = 0;
	if (AS.v === 0 || AS.sc === null) return;
	const before = AS.sc.scrollTop;
	AS.sc.scrollTop += AS.v;
	if (AS.sc.scrollTop !== before && AS.cb !== null) AS.cb();
	AS.raf = requestAnimationFrame(stepAutoScroll);
}

/** The loop ends — on release, on Escape, and when the pointer leaves the edge zone (offidia's
 * `stopAutoScroll`, :462); a move outside the zone sets the speed to 0 and the frame stops itself. */
function stopAutoScroll(): void {
	AS.v = 0;
	AS.cb = null;
	AS.sc = null;
	cancelAnimationFrame(AS.raf);
	AS.raf = 0;
}

/** The click that follows a band drag is no click (offidia's swallow, :437-440): it must not open the
 * `+` under the release nor clear the selection. */
function swallowClick(): void {
	const swallow = (ev: MouseEvent): void => {
		ev.stopPropagation();
		ev.preventDefault();
	};
	window.addEventListener('click', swallow, true);
	setTimeout(() => window.removeEventListener('click', swallow, true), 0);
}

/** A primary press on the page's own area (or on the gutter's `+`): the press starts no text selection
 * (prevented, offidia's :369), and once the pointer moved 5px the fixed band is drawn from the press
 * point to it — its top edge keeps the document point as the scroller runs — and every visible row it
 * meets vertically is selected (`keepFocus`: the sink takes the focus on the release). A release before
 * the move is an ordinary click: nothing is selected and a selection standing at the press clears
 * (offidia's `had`, :372). Escape during the drag cancels it — the box goes, the selection clears. Answers the
 * press's end for an editor destroyed while it runs: the listeners, the box and `sel-dragging` go, the selection
 * is left alone; once the press has ended it does nothing. */
export function startRubberBand(e: MouseEvent, hooks: DragHooks, scroller: Element, threshold = 5): () => void {
	e.preventDefault();
	const selection = hooks.selection;
	const had = selection.active;
	const x0 = e.clientX;
	const y0 = e.clientY;
	// The press point in the scroller's document coordinates, so the band's top edge stands still in the
	// page while it scrolls (offidia's `y0`, :371, and `top0`, :392).
	const docY = y0 - scrollerBox(scroller).top + scroller.scrollTop;
	let x = x0;
	let y = y0;
	let box: HTMLElement | null = null;

	const update = (): void => {
		const rows = hooks.blocks();
		const r = scrollerBox(scroller);
		const top0 = docY + r.top - scroller.scrollTop;
		const top = Math.min(top0, y);
		const bottom = Math.max(top0, y);
		if (box !== null) {
			const vt = Math.max(r.top, top);
			const vb = Math.min(r.bottom, bottom);
			box.style.left = `${Math.min(x0, x)}px`;
			box.style.top = `${vt}px`;
			box.style.width = `${Math.abs(x - x0)}px`;
			box.style.height = `${Math.max(0, vb - vt)}px`;
		}
		// none met: `select` clears the standing selection, as offidia's no-row branch does (:420); the page follows the
		// pointer by the band's own autoscroll alone (:402)
		selection.select(rows === null ? [] : rowsInSpan(rows, top, bottom), { keepFocus: true, scroll: false });
		autoScrollAt(y, update, scroller);
	};

	const move = (ev: MouseEvent): void => {
		x = ev.clientX;
		y = ev.clientY;
		if (box === null) {
			if (Math.hypot(x - x0, y - y0) < threshold) return;
			box = document.createElement('div');
			box.className = 'rubber';
			document.body.append(box);
			document.body.classList.add('sel-dragging');
			hooks.hideGutter();
		}
		update();
	};

	const up = (): void => {
		done();
		stopAutoScroll();
		if (box === null) {
			// released without the band: an ordinary click — a selection standing at the press clears
			if (had) selection.clear();
			return;
		}
		box.remove();
		document.body.classList.remove('sel-dragging');
		if (selection.active) selection.select([...selection.ids]); // the sink takes the focus (:434)
		swallowClick();
	};

	const key = (ev: KeyboardEvent): void => {
		if (ev.key !== 'Escape') return;
		done();
		stopAutoScroll();
		if (box === null) return; // before the move the press was no drag: the click stands
		ev.preventDefault();
		ev.stopPropagation();
		box.remove();
		document.body.classList.remove('sel-dragging');
		selection.clear();
		swallowClick();
	};

	let ended = false;
	const done = (): void => {
		ended = true;
		window.removeEventListener('mousemove', move);
		window.removeEventListener('mouseup', up);
		window.removeEventListener('keydown', key, true);
	};

	window.addEventListener('mousemove', move);
	window.addEventListener('mouseup', up);
	window.addEventListener('keydown', key, true);
	return () => {
		if (ended) return;
		done();
		stopAutoScroll();
		box?.remove();
		box = null;
		document.body.classList.remove('sel-dragging');
	};
}

/** A primary press inside one block's `.txt` (offidia's `watchTextDrag`, :305-330): the text selection
 * is removed and the rows from the press row to the row under the pointer are selected (`range`) once
 * the drag leaves its block; the body wears `sel-dragging` (no user-select) and the gutter hides until
 * the release, where the sink takes the focus. Back inside the press row the block selection clears and
 * the browser's text selection resumes — the drag stops picking rows for the rest of its flight. Escape
 * ends the picking and the autoscroll too; the editor's own Escape rule answers the selection. */
export function watchTextDrag(id: string, hooks: DragHooks, scroller: Element): void {
	const selection = hooks.selection;
	let active = false;
	let returned = false;
	let lastY = 0;

	const update = (): void => {
		if (returned) return;
		const rows = hooks.blocks();
		if (rows === null) return;
		const row = rowNear(rows, lastY);
		if (!active) {
			if (row === null || row.dataset.id === id) return;
			active = true;
			document.body.classList.add('sel-dragging');
			hooks.hideGutter();
		}
		if (row === null) return;
		if (row.dataset.id === id) {
			returned = true;
			selection.clear();
			return;
		}
		// the focus stays where the press put it and the page does not jump to the focus row on every move
		// (offidia's `keepFocus: true, scroll: false`, :318); the release hands the sink the focus
		selection.range(id, row.dataset.id ?? '', { keepFocus: true, scroll: false });
		document.getSelection()?.removeAllRanges();
	};

	const move = (ev: MouseEvent): void => {
		if ((ev.buttons & 1) === 0) return stop();
		lastY = ev.clientY;
		update();
		if (active) autoScrollAt(lastY, update, scroller);
	};

	const stop = (): void => {
		done();
		stopAutoScroll();
		if (!active) return;
		document.body.classList.remove('sel-dragging');
		if (selection.active) selection.select([...selection.ids]); // the sink takes the focus (:328)
	};

	const key = (ev: KeyboardEvent): void => {
		if (ev.key !== 'Escape') return;
		returned = true;
		stopAutoScroll();
	};

	const done = (): void => {
		window.removeEventListener('mousemove', move);
		window.removeEventListener('mouseup', stop);
		window.removeEventListener('keydown', key, true);
	};

	window.addEventListener('mousemove', move);
	window.addEventListener('mouseup', stop);
	window.addEventListener('keydown', key, true);
}
