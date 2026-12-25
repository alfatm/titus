// The autoscroll every drag over the page shares (offidia's `autoScrollAt`, select-blocks.js:445-463): the rubber band,
// the text drag, the block dragged by its handle, a page dragged from the sidebar and files dragged from the desktop.
// Near the scroller's top or bottom edge the page runs on by itself under a still pointer, and the drag's callback
// re-reads what now stands under the pointer.

/** The scroller's visible box in viewport coordinates: the element's own box, or the viewport when the
 * document itself scrolls — its rect runs past the viewport and its top already carries the scroll. */
export function scrollerBox(sc: Element): { top: number; bottom: number } {
	if (sc === document.documentElement) return { top: 0, bottom: window.innerHeight };
	const r = sc.getBoundingClientRect();
	return { top: r.top, bottom: r.bottom };
}

/** The autoscroll in flight (offidia's `AS`, :447): one loop at a time — the speed per frame, the callback that re-reads
 * the drag's place under the pointer, the scroller. */
const AS = { v: 0, raf: 0, cb: null as null | (() => void), sc: null as null | Element };

/** Within 48px of the scroller's top or bottom edge the scroller moves by a third of the distance, at
 * most 40px a frame (offidia's `autoScrollAt`, :448-456); `cb` runs after each frame that moved it. Outside the edge
 * the speed is 0 and the loop stops by itself. */
export function autoScrollAt(y: number, cb: () => void, sc: Element): void {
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

/** The loop of the drag whose callback is `cb` ends (offidia's `stopAutoScroll`, :462): at its drop, its cancellation,
 * and its editor's end. Another drag's loop is left running. */
export function stopAutoScroll(cb: () => void): void {
	if (AS.cb !== cb) return;
	AS.v = 0;
	AS.cb = null;
	AS.sc = null;
	cancelAnimationFrame(AS.raf);
	AS.raf = 0;
}
