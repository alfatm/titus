// Where a chart's parts stand (D-066), offidia's drawing (db-view-chart.js) as coordinates: the ticks and the axis,
// the categories' words, each mark with what it says, the values written by the marks. The chart's figures and scale
// come from `chart.ts`; the component draws what this lays out, so nothing here touches the page.

import { markOf, niceTicks, tickLabel, valueRange } from '../../chart';
import type { Category, Chart, Figures, MarkInfo } from '../../chart';

/** The heights of the plot of a chart that is no horizontal bar (which grows with its categories). */
export const PLOT_HEIGHTS = { small: 240, medium: 340, large: 460 } as const;

/** About how wide `s` runs at `size` px: Han, Kana and Hangul are a full square, anything else a little over half. */
export function textWidth(s: string, size = 12): number {
	let w = 0;
	for (const ch of s) w += (ch.codePointAt(0) ?? 0) > 0x2e7f ? size : size * 0.58;
	return w;
}

/** `s` cut with `…` to run at most `max` px wide at `size`. */
export function fitText(s: string, max: number, size = 12): string {
	if (textWidth(s, size) <= max) return s;
	let out = '';
	for (const ch of s) {
		if (textWidth(`${out}${ch}…`, size) > max) break;
		out += ch;
	}
	return `${out}…`;
}

/** A bar rounded at its value's end only: `dir` is the way the value runs. */
export function barPath(x: number, y: number, w: number, h: number, radius: number, dir: 'up' | 'down' | 'left' | 'right'): string {
	const r = Math.max(0, Math.min(radius, w / 2, h / 2));
	if (r === 0) return `M${x},${y}h${w}v${h}h${-w}z`;
	if (dir === 'up') return `M${x},${y + h}V${y + r}q0,${-r} ${r},${-r}H${x + w - r}q${r},0 ${r},${r}V${y + h}z`;
	if (dir === 'down') return `M${x},${y}V${y + h - r}q0,${r} ${r},${r}H${x + w - r}q${r},0 ${r},${-r}V${y}z`;
	if (dir === 'right') return `M${x},${y}H${x + w - r}q${r},0 ${r},${r}V${y + h - r}q0,${r} ${-r},${r}H${x}z`;
	return `M${x + w},${y}H${x + r}q${-r},0 ${-r},${r}V${y + h - r}q0,${r} ${r},${r}H${x + w}z`;
}

export interface Text {
	x: number;
	y: number;
	text: string;
	anchor: 'start' | 'middle' | 'end';
	/** The whole words when `text` is cut. */
	full?: string;
	/** Degrees turned about its point. */
	rotate?: number;
}

export interface Line {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}

/** One mark: a bar's part, a line's point or a slice, with what a hover, a focus and a press on it say. */
export interface Mark {
	key: string;
	info: MarkInfo;
	fill: string;
	/** The shape: a bar's or a slice's path. */
	d?: string;
	/** A line's point. */
	dot?: { cx: number; cy: number; r: number };
	/** The area that takes the pointer beside the shape: a bar's band, a point's ring. */
	hit?: { x: number; y: number; width: number; height: number } | { cx: number; cy: number; r: number };
}

export interface Laid {
	width: number;
	height: number;
	grid: Line[];
	base?: Line;
	ticks: Text[];
	labels: Text[];
	lines: Array<{ d: string; stroke: string }>;
	marks: Mark[];
	values: Text[];
	/** A donut's total and its word, at its middle. */
	center?: { value?: Text; word: Text };
}

/** A figure in words. */
type Say = (v: number | null) => string;

/** Vertical bars or a line across `width` (wider when the categories need it: the plot then scrolls) and `height`. */
export function layCartesian(figures: Figures, chart: Chart, width: number, height: number, say: Say, locale: string): Laid {
	const cats = figures.categories;
	const n = cats.length;
	const line = chart.kind === 'line';
	const stacked = figures.multi && !line;
	const [rlo, rhi] = valueRange(figures, chart.kind);
	const ticks = niceTicks(rlo, rhi, height < 280 ? 4 : 5);
	const lo = ticks[0];
	const hi = ticks[ticks.length - 1];
	const tickWords = ticks.map((t) => tickLabel(t, locale, chart.y?.format));
	const mL = Math.ceil(Math.max(...tickWords.map((t) => textWidth(t, 11)))) + 12;
	const mR = 14;
	const mT = 22;
	const W = Math.max(width, mL + mR + n * (line ? 26 : 18));
	const band = (W - mL - mR) / Math.max(1, n);
	const maxLabel = Math.max(0, ...cats.map((c) => textWidth(c.label, 11)));
	const rot = maxLabel > band - 6;
	const mB = rot ? Math.min(84, Math.ceil(maxLabel * 0.66) + 18) : 26;
	const pH = height - mT - mB;
	const y = (v: number): number => mT + ((hi - v) / (hi - lo)) * pH;
	const y0 = y(0);
	const out: Laid = { width: W, height, grid: [], ticks: [], labels: [], lines: [], marks: [], values: [] };
	ticks.forEach((t, i) => {
		if (chart.grid && t !== 0) out.grid.push({ x1: mL, x2: W - mR, y1: y(t), y2: y(t) });
		out.ticks.push({ x: mL - 6, y: y(t) + 4, text: tickWords[i], anchor: 'end' });
	});
	out.base = { x1: mL, x2: W - mR, y1: y0, y2: y0 };
	const step = Math.max(1, Math.ceil((rot ? 16 : Math.min(maxLabel + 8, 60)) / band));
	cats.forEach((cat, i) => {
		if (i % step !== 0) return;
		const cx = mL + band * (i + 0.5);
		const ty = height - mB + 16;
		const text = rot ? fitText(cat.label, (mB - 14) / 0.66, 11) : fitText(cat.label, band * step - 4, 11);
		const label: Text = rot ? { x: cx, y: ty - 4, text, anchor: 'end', rotate: -40 } : { x: cx, y: ty, text, anchor: 'middle' };
		if (text !== cat.label) label.full = cat.label;
		out.labels.push(label);
	});
	const showValues = chart.values && (figures.additive || !stacked);
	const fits = (t: string): boolean => textWidth(t, 11) <= band - 2;
	if (line) {
		for (const s of figures.series) {
			const fill = figures.multi ? s.fill : (figures.series[0]?.fill ?? 'var(--ch-1)');
			let d = '';
			let pen = false;
			cats.forEach((cat, i) => {
				const cell = figures.multi ? cat.cells.get(s.key) : { value: cat.total };
				const v = cell?.value ?? (figures.additive ? 0 : null);
				if (v === null) {
					pen = false;
					return;
				}
				const px = mL + band * (i + 0.5);
				const py = y(v);
				d += `${pen ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`;
				pen = true;
				const own = figures.multi ? (cell === undefined ? null : s.key) : null;
				out.marks.push({
					key: `${cat.key}\u0000${s.key}`,
					info: markOf(figures, cat, own, say),
					fill,
					dot: { cx: px, cy: py, r: 4 },
					hit: { cx: px, cy: py, r: Math.min(14, Math.max(8, band / 2)) }
				});
				if (showValues && !figures.multi) {
					const t = say(v);
					if (fits(t)) out.values.push({ x: px, y: py - 9, text: t, anchor: 'middle' });
				}
			});
			out.lines.push({ d, stroke: fill });
		}
		return out;
	}
	const bw = Math.max(4, Math.min(band * 0.68, 56));
	cats.forEach((cat, i) => {
		const x = mL + band * i + (band - bw) / 2;
		if (!figures.multi) {
			const v = cat.total ?? 0;
			const top = Math.min(y(v), y0);
			const h = Math.max(Math.abs(y(v) - y0), v !== 0 ? 1.5 : 0);
			out.marks.push({
				key: cat.key,
				info: markOf(figures, cat, null, say),
				fill: cat.fill,
				d: barPath(x, top, bw, h, 4, v >= 0 ? 'up' : 'down'),
				hit: { x: mL + band * i, y: mT, width: band, height: pH }
			});
			if (showValues) {
				const t = say(cat.total);
				if (fits(t)) out.values.push({ x: x + bw / 2, y: v >= 0 ? top - 5 : top + h + 13, text: t, anchor: 'middle' });
			}
			return;
		}
		const up = stack(figures, cat, (a, b, v, end, s) => {
			let top = Math.min(y(a), y(b));
			let h = Math.abs(y(a) - y(b));
			// a gap of the ground between stacked parts
			if (a !== 0 && h > 3) {
				if (v > 0) h -= 2;
				else {
					top += 2;
					h -= 2;
				}
			}
			out.marks.push({ key: `${cat.key}\u0000${s.key}`, info: markOf(figures, cat, s.key, say), fill: s.fill, d: barPath(x, top, bw, Math.max(h, 1), end ? 4 : 0, v > 0 ? 'up' : 'down') });
		});
		if (showValues && figures.additive) {
			const t = say(cat.total);
			if (fits(t)) out.values.push({ x: x + bw / 2, y: y(up) - 5, text: t, anchor: 'middle' });
		}
	});
	return out;
}

/** Walk `cat`'s parts in their series' order, the positive ones stacked up from zero and the negative ones down, each
 * given its ends, its value, whether it ends its stack, and its series. Answers the top of the positive stack. */
function stack(figures: Figures, cat: Category, draw: (a: number, b: number, v: number, end: boolean, s: Figures['series'][number]) => void): number {
	const parts = figures.series.flatMap((s) => {
		const v = cat.cells.get(s.key)?.value ?? 0;
		return v === 0 ? [] : [{ s, v }];
	});
	const lastUp = parts.filter((p) => p.v > 0).pop();
	const lastDown = parts.filter((p) => p.v < 0).pop();
	let up = 0;
	let down = 0;
	for (const part of parts) {
		const a = part.v > 0 ? up : down;
		const b = a + part.v;
		if (part.v > 0) up = b;
		else down = b;
		draw(a, b, part.v, part === lastUp || part === lastDown, part.s);
	}
	return up;
}

/** Horizontal bars across `width`, as tall as their categories need. */
export function layHBars(figures: Figures, chart: Chart, width: number, say: Say, locale: string): Laid {
	const cats = figures.categories;
	const rowH = 30;
	const bh = 18;
	const [rlo, rhi] = valueRange(figures, chart.kind);
	const ticks = niceTicks(rlo, rhi, width < 480 ? 3 : 5);
	const lo = ticks[0];
	const hi = ticks[ticks.length - 1];
	const showValues = chart.values && (figures.additive || !figures.multi);
	const mL = Math.ceil(Math.min(Math.max(0, ...cats.map((c) => textWidth(c.label))) + 12, width * 0.34, 240));
	const mR = showValues ? Math.ceil(Math.max(0, ...cats.map((c) => textWidth(say(c.total), 11)))) + 14 : 16;
	const mT = 6;
	const mB = 24;
	const H = mT + cats.length * rowH + mB;
	const pW = Math.max(40, width - mL - mR);
	const x = (v: number): number => mL + ((v - lo) / (hi - lo)) * pW;
	const x0 = x(0);
	const out: Laid = { width: Math.max(width, mL + pW + mR), height: H, grid: [], ticks: [], labels: [], lines: [], marks: [], values: [] };
	for (const t of ticks) {
		if (chart.grid && t !== 0) out.grid.push({ x1: x(t), x2: x(t), y1: mT, y2: H - mB });
		out.ticks.push({ x: x(t), y: H - mB + 16, text: tickLabel(t, locale, chart.y?.format), anchor: 'middle' });
	}
	out.base = { x1: x0, x2: x0, y1: mT, y2: H - mB };
	cats.forEach((cat, i) => {
		const top = mT + rowH * i + (rowH - bh) / 2;
		const text = fitText(cat.label, mL - 12);
		const label: Text = { x: mL - 8, y: top + bh / 2 + 4, text, anchor: 'end' };
		if (text !== cat.label) label.full = cat.label;
		out.labels.push(label);
		let end: number;
		if (!figures.multi) {
			const v = cat.total ?? 0;
			const left = Math.min(x(v), x0);
			const w = Math.max(Math.abs(x(v) - x0), v !== 0 ? 1.5 : 0);
			out.marks.push({
				key: cat.key,
				info: markOf(figures, cat, null, say),
				fill: cat.fill,
				d: barPath(left, top, w, bh, 4, v >= 0 ? 'right' : 'left'),
				hit: { x: mL, y: mT + rowH * i, width: pW, height: rowH }
			});
			end = Math.max(x(v), x0);
		} else {
			const up = stack(figures, cat, (a, b, v, last, s) => {
				let left = Math.min(x(a), x(b));
				let w = Math.abs(x(a) - x(b));
				if (a !== 0 && w > 3) {
					if (v > 0) {
						left += 2;
						w -= 2;
					} else w -= 2;
				}
				out.marks.push({ key: `${cat.key}\u0000${s.key}`, info: markOf(figures, cat, s.key, say), fill: s.fill, d: barPath(left, top, Math.max(w, 1), bh, last ? 4 : 0, v > 0 ? 'right' : 'left') });
			});
			end = x(up);
		}
		if (showValues) out.values.push({ x: end + 6, y: top + bh / 2 + 4, text: say(cat.total), anchor: 'start' });
	});
	return out;
}

/** A donut across `width` and `height`: a slice a category by its share, the shares written beside the slices of 4% or
 * more, the total at its middle when the slices add up to it. `word` is what the middle says under the total. */
export function layDonut(figures: Figures, chart: Chart, width: number, height: number, say: Say, locale: string, word: string): Laid {
	const cats = figures.categories;
	const total = cats.reduce((a, c) => a + (c.total ?? 0), 0);
	const pad = chart.values ? 30 : 8;
	const R = Math.max(40, Math.min(width / 2 - (chart.values ? 54 : 8), height / 2 - pad));
	const r = R * 0.62;
	const cx = width / 2;
	const cy = height / 2;
	const at = (radius: number, a: number): [number, number] => [cx + radius * Math.sin(a), cy - radius * Math.cos(a)];
	const out: Laid = { width, height, grid: [], ticks: [], labels: [], lines: [], marks: [], values: [] };
	let a0 = 0;
	for (const cat of cats) {
		const frac = total === 0 ? 0 : (cat.total ?? 0) / total;
		const a1 = a0 + frac * Math.PI * 2;
		let d: string;
		if (frac > 0.9995) d = `M${cx},${cy - R}A${R},${R} 0 1 1 ${cx - 0.01},${cy - R}ZM${cx},${cy - r}A${r},${r} 0 1 0 ${cx + 0.01},${cy - r}Z`;
		else {
			const [x1, y1] = at(R, a0);
			const [x2, y2] = at(R, a1);
			const [x3, y3] = at(r, a1);
			const [x4, y4] = at(r, a0);
			const big = a1 - a0 > Math.PI ? 1 : 0;
			d = `M${x1},${y1}A${R},${R} 0 ${big} 1 ${x2},${y2}L${x3},${y3}A${r},${r} 0 ${big} 0 ${x4},${y4}Z`;
		}
		const share = Math.round(frac * 1000) / 10;
		out.marks.push({ key: cat.key, info: markOf(figures, cat, null, say, share), fill: cat.fill, d });
		if (chart.values && frac >= 0.04) {
			const mid = (a0 + a1) / 2;
			const [lx, ly] = at(R + 12, mid);
			const side = Math.sin(mid);
			out.values.push({ x: lx, y: ly + 4, text: `${share.toLocaleString(locale)}%`, anchor: side > 0.25 ? 'start' : side < -0.25 ? 'end' : 'middle' });
		}
		a0 = a1;
	}
	out.center = figures.additive
		? { value: { x: cx, y: cy + 2, text: say(total), anchor: 'middle' }, word: { x: cx, y: cy + 22, text: word, anchor: 'middle' } }
		: { word: { x: cx, y: cy + 4, text: word, anchor: 'middle' } };
	return out;
}

