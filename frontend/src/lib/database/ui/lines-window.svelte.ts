// The window over a long view's lines, a table's or a list's: the lines are cut into chunks and only those near the
// scroller's window are drawn, each other run of chunks standing as a gap of its height; a chunk drawn once keeps its
// measured height, and one above the window that changes moves the scroller by as much, so what is read stays put. The
// lines kept drawn (the focus's, an editor's) are drawn wherever the window is. Printing draws all. The view draws the
// `items` it is given, each line in an element of its body wearing `data-chunk`; the arithmetic is `window.ts`'s.

import { flushSync, tick, untrack } from 'svelte';

import { scrollerOf, windowOf } from './scroller';
import { CHUNK, anchorShift, chunkCount, chunkHeights, chunkOf, chunkTops, chunksIn, drawnChunks, segments, widened } from './window';

/** What the window is told by its view. */
export interface WindowSpec<L extends { key: string }> {
	lines(): readonly L[];
	/** The height a line is estimated at before it is drawn, px. */
	estimate(line: L): number;
	/** The lines drawn wherever the window is, by index. */
	pinned(): readonly number[];
	/** What the heights hang on beside the lines (columns, widths, wraps): the measured ones are forgotten when it changes. */
	layout(): string;
	/** The element whose nearest scrolling ancestor is the scroller. */
	host(): HTMLElement | undefined;
	/** The element holding the drawn lines and the gaps, each line's element wearing `data-chunk`. */
	body(): HTMLElement | undefined;
	/** A line's height, for how many lines a page is. */
	lineHeight: number;
}

/** What stands in the body, in order: a gap for chunks not drawn, or a line. */
export type WindowItem<L> =
	| { kind: 'gap'; key: string; height: number }
	| { kind: 'line'; key: string; line: L; index: number; chunk: number };

export class LinesWindow<L extends { key: string }> {
	/** Lines a page is: the window's height in lines. */
	pageLines = $state(20);
	/** The page is being printed: every line is drawn. */
	printing = $state(false);

	#spec: WindowSpec<L>;
	#range = $state<{ first: number; last: number } | null>({ first: 0, last: 1 });
	/** Heights measured, by chunk: kept while the layout stands. */
	#measured = new Map<number, number>();
	#measures = $state(0);
	#layoutKey = '';
	#scroller: Element | null = null;
	/** Whether the scroller stood at its end when last scrolled: a change of heights keeps it there. */
	#atEnd = false;
	#frame = 0;
	/** Items made before, by key: one is used again while its line and place are the same. */
	#itemCache = new Map<string, WindowItem<L> & { kind: 'line' }>();

	#count = $derived.by(() => chunkCount(this.#spec.lines().length));
	#estimates = $derived.by(() => {
		const lines = this.#spec.lines();
		const out = new Array<number>(this.#count).fill(0);
		for (let i = 0; i < lines.length; i++) out[chunkOf(i)] += this.#spec.estimate(lines[i]);
		return out;
	});
	#heights = $derived.by(() => {
		void this.#measures;
		for (const index of [...this.#measured.keys()]) if (index >= this.#count) this.#measured.delete(index);
		return chunkHeights(this.#estimates, this.#measured);
	});
	#drawn = $derived.by(() => drawnChunks(this.#range, this.#spec.pinned().map((i) => chunkOf(i)), this.#count, this.printing));

	/** What the body draws. */
	readonly items: WindowItem<L>[] = $derived.by(() => {
		const lines = this.#spec.lines();
		const out: WindowItem<L>[] = [];
		const next = new Map<string, WindowItem<L> & { kind: 'line' }>();
		for (const s of segments(this.#heights, this.#drawn)) {
			if (s.kind === 'gap') {
				out.push({ kind: 'gap', key: `gap:${s.first}`, height: s.height });
				continue;
			}
			const to = Math.min(lines.length, (s.index + 1) * CHUNK);
			for (let i = s.index * CHUNK; i < to; i++) {
				const line = lines[i];
				const was = this.#itemCache.get(line.key);
				const item = was !== undefined && was.line === line && was.index === i ? was : { kind: 'line' as const, key: line.key, line, index: i, chunk: s.index };
				next.set(line.key, item);
				out.push(item);
			}
		}
		this.#itemCache = next;
		return out;
	});

	/** Made while its view is set up: each draw is measured once it stands. */
	constructor(spec: WindowSpec<L>) {
		this.#spec = spec;
		$effect(() => {
			void this.items;
			untrack(() => this.measure());
		});
	}

	/** The element that scrolls the view up and down, as last found. */
	get scroller(): Element | null {
		return this.#scroller;
	}

	/** The window in the view's own height, before it is widened. */
	#viewSpan(): { from: number; to: number } | null {
		const body = this.#spec.body();
		if (!body || this.#scroller === null) return null;
		const b = body.getBoundingClientRect();
		const w = windowOf(this.#scroller);
		return { from: w.top - b.top, to: w.bottom - b.top };
	}

	/** Draw what is near the scroller's window now; the scroller is found again, as the page around the view may change. */
	update(): void {
		const host = this.#spec.host();
		if (!host) return;
		this.#scroller = scrollerOf(host);
		const span = this.#viewSpan();
		if (span === null) return;
		this.pageLines = Math.max(1, Math.floor((span.to - span.from) / this.#spec.lineHeight) - 1);
		const wide = widened(span.from, span.to, 1);
		const next = chunksIn(chunkTops(this.#heights), wide.from, wide.to);
		const range = this.#range;
		if (next?.first !== range?.first || next?.last !== range?.last) this.#range = next;
	}

	/** Update the window at the next frame, once however often asked. */
	schedule = (): void => {
		if (this.#frame !== 0) return;
		this.#frame = requestAnimationFrame(() => {
			this.#frame = 0;
			this.update();
		});
	};

	/** A scroll of the page or of an element around the view (not the view's own, sideways). */
	#onScroll = (event: Event): void => {
		const host = this.#spec.host();
		const target = event.target;
		const around = target === document || (target instanceof Element && target !== host && host?.contains(target) !== true && target.contains(host ?? null));
		if (!around || !host) return;
		const s = scrollerOf(host);
		this.#scroller = s;
		this.#atEnd = s.scrollTop + s.clientHeight >= s.scrollHeight - 2;
		this.schedule();
	};

	/** Measure the drawn chunks; a change above the window moves the scroller by as much, one at its end stays there. */
	measure(): void {
		const el = this.#spec.body();
		if (!el || this.printing) return;
		const key = this.#spec.layout();
		if (key !== this.#layoutKey) {
			this.#layoutKey = key;
			this.#measured.clear();
		}
		const spans = new Map<number, { top: number; bottom: number }>();
		for (const child of el.children) {
			const chunk = (child as HTMLElement).dataset.chunk;
			if (chunk === undefined) continue;
			const c = Number(chunk);
			const top = (child as HTMLElement).offsetTop;
			const bottom = top + (child as HTMLElement).offsetHeight;
			const was = spans.get(c);
			spans.set(c, was === undefined ? { top, bottom } : { top: Math.min(was.top, top), bottom: Math.max(was.bottom, bottom) });
		}
		const before = this.#heights;
		let changed = false;
		for (const [c, s] of spans) {
			const h = s.bottom - s.top;
			if (Math.abs((this.#measured.get(c) ?? -1) - h) > 0.5) {
				this.#measured.set(c, h);
				changed = true;
			}
		}
		if (!changed) return;
		const after = chunkHeights(this.#estimates, this.#measured);
		const span = this.#viewSpan();
		const shift = span === null || this.#atEnd ? 0 : anchorShift(before, after, span.from);
		const stick = this.#atEnd;
		this.#measures++;
		void tick().then(() => {
			const s = this.#scroller;
			if (s === null) return;
			if (stick) s.scrollTop = s.scrollHeight;
			else if (shift !== 0) s.scrollTop += shift;
			this.update();
		});
	}

	/** Listen to the scroller, the sizes and printing, once the view is mounted; answers what stops it. */
	attach(): () => void {
		const host = this.#spec.host();
		if (host === undefined) return () => {};
		this.#scroller = scrollerOf(host);
		// Scroll events do not bubble: they are heard on their way down, from whichever scroller holds the view.
		document.addEventListener('scroll', this.#onScroll, { capture: true, passive: true });
		const sizes = new ResizeObserver(() => {
			this.measure();
			this.schedule();
		});
		const body = this.#spec.body();
		if (body !== undefined) sizes.observe(body);
		const before = (): void => {
			this.printing = true;
			flushSync();
		};
		const after = (): void => {
			this.printing = false;
		};
		window.addEventListener('resize', this.schedule);
		window.addEventListener('beforeprint', before);
		window.addEventListener('afterprint', after);
		this.update();
		return () => {
			document.removeEventListener('scroll', this.#onScroll, { capture: true });
			sizes.disconnect();
			window.removeEventListener('resize', this.schedule);
			window.removeEventListener('beforeprint', before);
			window.removeEventListener('afterprint', after);
			if (this.#frame !== 0) cancelAnimationFrame(this.#frame);
		};
	}
}
