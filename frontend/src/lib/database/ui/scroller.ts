// The scroller a table is windowed in or a board stands in: its nearest ancestor that scrolls up and down, else the page. An ancestor
// that only clips (an `overflow-x` alone makes `overflow-y` compute to `auto` too) and holds no more than it shows does
// not count, else a table inside such a wrapper would take the wrapper's whole height for its window and draw every row.

/** The element that scrolls `el` up and down: an ancestor, or the page's own scrolling element. */
export function scrollerOf(el: Element): Element {
	const page = document.scrollingElement ?? document.documentElement;
	for (let at = el.parentElement; at !== null && at !== document.body && at !== document.documentElement; at = at.parentElement) {
		const style = getComputedStyle(at);
		if (!/^(auto|scroll|overlay)$/.test(style.overflowY)) continue;
		if (at.scrollHeight > at.clientHeight + 1) return at;
	}
	return page;
}

/** Where the scroller's window stands on the screen, top and bottom. */
export function windowOf(scroller: Element): { top: number; bottom: number } {
	if (scroller === document.scrollingElement || scroller === document.documentElement) return { top: 0, bottom: window.innerHeight };
	const r = scroller.getBoundingClientRect();
	return { top: r.top + scroller.clientTop, bottom: r.top + scroller.clientTop + scroller.clientHeight };
}
