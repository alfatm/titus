// A pointer drag of an item of a database's view (offidia's `dbDrag`, db-drag.js): a board's card, a table's row by
// its handle, a list's row, a table's column by its header. Past 5 px the words of the item follow the pointer,
// `locate` says at each move where it would land, the line it draws and the element it marks; letting go drops it
// there. Let go within 5 px, it is a press (`click`). A touch begins the drag only after a long press, so a swipe still
// scrolls. Escape, the browser taking the pointer over (`pointercancel`) and the function answered drop nothing. Near
// the edges of `scroller` and `across` the view scrolls by itself, and the place is located again as it does.

export interface DragSpec<T> {
	/** The words that follow the pointer. */
	ghost: string;
	/** Scrolled by itself near its top and bottom. */
	scroller?: Element | null;
	/** Scrolled by itself near its left and right. */
	across?: Element | null;
	/** Where the item would land at the point: the target, the line to draw (its box in the window), the element to
	 * mark (it wears `data-drop-on`); null: nowhere. */
	locate(x: number, y: number): { target: T; line?: DOMRect; mark?: Element } | null;
	drop(target: T): void;
	/** Let go within 5 px. */
	click?(event: PointerEvent): void;
}

/** How far the pointer goes before a press becomes a drag. */
export const SLOP = 5;
/** How long a touch holds still before it drags. */
const LONG_PRESS_MS = 350;
/** How near an edge the view scrolls by itself. */
const EDGE = 48;
/** The fastest it scrolls, px a frame. */
const SPEED_MAX = 40;

/** What is inside the item but answers a press of its own: a link, a button, a field. */
const OWN_PRESS = 'a, button, input, textarea, select, [contenteditable="true"]';

/** The box of what scrolls as the pointer sees it: the window, for the document itself. */
function viewBox(el: Element): DOMRect {
	return el === document.scrollingElement ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : el.getBoundingClientRect();
}

/** A speed toward an edge: negative near the start, positive near the end, 0 in between. */
function edgeSpeed(at: number, start: number, end: number): number {
	const v = at < start + EDGE ? -(start + EDGE - at) / 3 : at > end - EDGE ? (at - end + EDGE) / 3 : 0;
	return Math.max(-SPEED_MAX, Math.min(SPEED_MAX, Math.round(v)));
}

/**
 * Begin a drag from `event`, a `pointerdown` on the item. Answers what ends it early, dropping nothing. A press of
 * another button, or one on a link, a button or a field inside the item, begins nothing.
 */
export function dragItem<T>(event: PointerEvent, spec: DragSpec<T>): () => void {
	const item = event.currentTarget instanceof Element ? event.currentTarget : null;
	const own = event.target instanceof Element ? event.target.closest(OWN_PRESS) : null;
	if (event.button !== 0 || (own !== null && own !== item && (item === null || item.contains(own)))) return () => {};
	const touch = event.pointerType === 'touch';
	// A mouse's press would select text on the way; a touch's must stay free to scroll.
	if (!touch) event.preventDefault();
	const pointer = event.pointerId;
	const x0 = event.clientX;
	const y0 = event.clientY;
	let x = x0;
	let y = y0;
	/** The drag has begun: past the slop, or a long press held. */
	let on = false;
	let done = false;
	let target: { value: T } | null = null;
	let ghost: HTMLElement | null = null;
	let line: HTMLElement | null = null;
	let marked: Element | null = null;
	let hold: ReturnType<typeof setTimeout> | null = null;
	let frame = 0;

	const mark = (el: Element | null): void => {
		if (marked === el) return;
		marked?.removeAttribute('data-drop-on');
		marked = el;
		marked?.setAttribute('data-drop-on', '');
	};

	const relocate = (): void => {
		const found = spec.locate(x, y);
		target = found === null ? null : { value: found.target };
		mark(found?.mark ?? null);
		if (line === null) return;
		const box = found?.line;
		line.hidden = box === undefined;
		if (box !== undefined) {
			line.style.left = `${Math.round(box.left)}px`;
			line.style.top = `${Math.round(box.top)}px`;
			line.style.width = `${Math.round(box.width)}px`;
			line.style.height = `${Math.max(2, Math.round(box.height))}px`;
		}
	};

	const step = (): void => {
		frame = 0;
		if (!on || done) return;
		let moved = false;
		const down = spec.scroller;
		if (down?.isConnected) {
			const box = viewBox(down);
			const v = edgeSpeed(y, box.top, box.bottom);
			const before = down.scrollTop;
			if (v !== 0) down.scrollTop += v;
			moved ||= down.scrollTop !== before;
		}
		const side = spec.across;
		if (side?.isConnected) {
			const box = viewBox(side);
			const v = edgeSpeed(x, box.left, box.right);
			const before = side.scrollLeft;
			if (v !== 0) side.scrollLeft += v;
			moved ||= side.scrollLeft !== before;
		}
		if (moved) {
			relocate();
			frame = requestAnimationFrame(step);
		}
	};

	const begin = (): void => {
		on = true;
		ghost = document.createElement('div');
		ghost.setAttribute('data-drag-ghost', '');
		ghost.setAttribute('aria-hidden', 'true');
		ghost.textContent = spec.ghost;
		ghost.style.cssText =
			'position:fixed;left:0;top:0;z-index:1000;pointer-events:none;max-width:260px;overflow:hidden;white-space:nowrap;' +
			'text-overflow:ellipsis;padding:4px 10px;border-radius:6px;background:var(--bg);color:var(--fg);font-size:14px;' +
			'box-shadow:var(--shadow);opacity:.9';
		line = document.createElement('div');
		line.setAttribute('data-drop-line', '');
		line.hidden = true;
		line.style.cssText = 'position:fixed;z-index:1000;pointer-events:none;background:var(--accent);border-radius:1px';
		document.body.append(ghost, line);
		document.body.style.setProperty('cursor', 'grabbing');
		follow();
	};

	const follow = (): void => {
		if (ghost !== null) ghost.style.transform = `translate(${x + 10}px, ${y + 6}px)`;
		relocate();
		if (frame === 0) frame = requestAnimationFrame(step);
	};

	const end = (): void => {
		if (done) return;
		done = true;
		if (hold !== null) clearTimeout(hold);
		if (frame !== 0) cancelAnimationFrame(frame);
		window.removeEventListener('pointermove', move, true);
		window.removeEventListener('pointerup', up, true);
		window.removeEventListener('pointercancel', end, true);
		window.removeEventListener('keydown', key, true);
		window.removeEventListener('touchmove', still, true);
		window.removeEventListener('contextmenu', quiet, true);
		ghost?.remove();
		line?.remove();
		mark(null);
		if (on) document.body.style.removeProperty('cursor');
	};

	const move = (ev: PointerEvent): void => {
		if (ev.pointerId !== pointer) return;
		x = ev.clientX;
		y = ev.clientY;
		if (!on) {
			const far = Math.abs(x - x0) + Math.abs(y - y0) >= SLOP;
			// A touch that moves before its long press is a swipe: the browser scrolls, nothing is dragged.
			if (far && touch) end();
			if (far && !touch) begin();
			return;
		}
		follow();
	};

	const up = (ev: PointerEvent): void => {
		if (ev.pointerId !== pointer) return;
		const was = on;
		const landed = target;
		end();
		if (!was) spec.click?.(ev);
		else if (landed !== null) spec.drop(landed.value);
	};

	const key = (ev: KeyboardEvent): void => {
		if (ev.key !== 'Escape') return;
		ev.preventDefault();
		ev.stopPropagation();
		end();
	};

	/** While a touch drags, the page does not scroll under it. */
	const still = (ev: TouchEvent): void => {
		if (on && ev.cancelable) ev.preventDefault();
	};

	/** A long press is no right click while it drags. */
	const quiet = (ev: Event): void => {
		if (!on) return;
		ev.preventDefault();
		ev.stopPropagation();
	};

	window.addEventListener('pointermove', move, true);
	window.addEventListener('pointerup', up, true);
	window.addEventListener('pointercancel', end, true);
	window.addEventListener('keydown', key, true);
	if (touch) {
		window.addEventListener('touchmove', still, { capture: true, passive: false });
		window.addEventListener('contextmenu', quiet, true);
		hold = setTimeout(() => {
			hold = null;
			if (!done) begin();
		}, LONG_PRESS_MS);
	}
	return end;
}

/** Call `done` once, when the drag begun now ends, however it ends: let go, cancelled, Escape. */
export function onDragEnd(done: () => void): void {
	const types = ['pointerup', 'pointercancel', 'keydown'] as const;
	const end = (event: Event): void => {
		if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
		for (const type of types) window.removeEventListener(type, end, true);
		done();
	};
	for (const type of types) window.addEventListener(type, end, true);
}
