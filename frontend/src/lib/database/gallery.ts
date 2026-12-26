// A gallery (D-062, offidia's `galleryView`, db-view-list-gallery.js): its rows as cards laid in lines across, as many
// a line as fit at the card size, one when two do not; what each card previews; and the walk of the arrows over the
// cards as they are laid out. No DOM: the view measures its width and hands it here.

import { COVER_POS_DEFAULT, coverBackground, coverIsPicture, coverOf, coverPosOf } from '#lib/editor/cover';
import { mediaUrl } from '#lib/editor/media/src';
import { filesOf, filesShown } from './files';
import { NO_COVER } from './types';
import type { CardSize, Database, Row, View } from './types';
import type { Line } from './ui/lines';

/** What a card size is drawn at, offidia's (`db-view-gallery.css`): the narrowest card, the gap between cards and the
 * height of the preview, px. */
export interface CardMetrics {
	min: number;
	gap: number;
	preview: number;
}

const METRICS: Readonly<Record<CardSize | 'medium', CardMetrics>> = {
	small: { min: 160, gap: 10, preview: 96 },
	medium: { min: 220, gap: 14, preview: 140 },
	large: { min: 320, gap: 18, preview: 210 }
};

/** The metrics of a view's card size. */
export function cardMetrics(size: CardSize | undefined): CardMetrics {
	return METRICS[size ?? 'medium'];
}

/** How many cards of `size` stand in a line `width` px wide: as many as fit at their narrowest, at least one. */
export function cardColumns(width: number, size: CardSize | undefined): number {
	const { min, gap } = cardMetrics(size);
	if (!Number.isFinite(width) || width <= 0) return 1;
	return Math.max(1, Math.floor((width + gap) / (min + gap)));
}

/** A card: a row's, or its group's *+ New* (the last of each group, the last of all when not grouped). */
export type Card = (Line & { kind: 'row' }) | (Line & { kind: 'add' });

/** A line of a gallery: cards across, a group's heading, or the words of an empty view. */
export type GalleryLine =
	| { kind: 'cards'; key: string; cards: Card[] }
	| (Line & { kind: 'head' })
	| (Line & { kind: 'empty' });

/** The group a card stands in, by key; null when not grouped. */
function groupKeyOf(card: Card): string | null {
	if (card.kind === 'row') return card.group;
	return card.group === null ? null : card.group.key;
}

/**
 * The lines of a gallery over `lines` (`viewLines` without calculations): the cards of each group, *+ New* last, cut
 * into lines of `columns`, each group starting a line of its own; headings and the empty view's words a line each. A
 * line of cards is keyed by its group and its place in it, so the same cards in the same place keep its identity.
 */
export function galleryLines(lines: readonly Line[], columns: number, cache: Map<string, GalleryLine & { kind: 'cards' }>): GalleryLine[] {
	const across = Math.max(1, Math.floor(columns));
	const out: GalleryLine[] = [];
	const next = new Map<string, GalleryLine & { kind: 'cards' }>();
	let run: Card[] = [];
	let runGroup: string | null = null;
	let runAt = 0;
	const flush = (): void => {
		if (run.length === 0) return;
		const key = `c:${runGroup ?? ''}:${runAt}`;
		const was = cache.get(key);
		const same = was !== undefined && was.cards.length === run.length && was.cards.every((card, i) => card === run[i]);
		const line = same ? was : { kind: 'cards' as const, key, cards: run };
		next.set(key, line);
		out.push(line);
		runAt++;
		run = [];
	};
	for (const line of lines) {
		if (line.kind === 'row' || line.kind === 'add') {
			const group = groupKeyOf(line);
			if (run.length > 0 && group !== runGroup) flush();
			if (group !== runGroup) runAt = 0;
			runGroup = group;
			run.push(line);
			if (run.length === across) flush();
			continue;
		}
		flush();
		runAt = 0;
		if (line.kind === 'head' || line.kind === 'empty') out.push(line);
	}
	flush();
	cache.clear();
	for (const [key, line] of next) cache.set(key, line);
	return out;
}

/** A place among a gallery's lines: the line and the card in it (0 on a heading). */
export interface CardAt {
	line: number;
	col: number;
}

/** How many stops line `line` holds: its cards, one for a heading, none for the empty view's words. */
function stopsOf(line: GalleryLine | undefined): number {
	if (line === undefined) return 0;
	if (line.kind === 'cards') return line.cards.length;
	return line.kind === 'head' ? 1 : 0;
}

/** The nearest line from `from` in direction `dir` that holds a stop; undefined past the end. */
function lineWithStops(lines: readonly GalleryLine[], from: number, dir: -1 | 1): number | undefined {
	for (let i = from; i >= 0 && i < lines.length; i += dir) if (stopsOf(lines[i]) > 0) return i;
	return undefined;
}

/** The key of the stop at `at`: a card's or a heading's line key; undefined where none stands. */
export function keyAt(lines: readonly GalleryLine[], at: CardAt): string | undefined {
	const line = lines[at.line];
	if (line === undefined) return undefined;
	if (line.kind === 'cards') return line.cards[at.col]?.key;
	return line.kind === 'head' ? line.key : undefined;
}

/** Where the stop keyed `key` stands; undefined when no line holds it. */
export function placeOf(lines: readonly GalleryLine[], key: string): CardAt | undefined {
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line.kind === 'head' && line.key === key) return { line: i, col: 0 };
		if (line.kind !== 'cards') continue;
		const col = line.cards.findIndex((card) => card.key === key);
		if (col >= 0) return { line: i, col };
	}
	return undefined;
}

/** The keys that walk the cards. */
export type WalkKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End' | 'PageUp' | 'PageDown';

/**
 * Where a key moves the focus from `at`, the cards as they are laid out: ← → to the stop before or after, across the
 * ends of lines; ↑ ↓ to the line above or below, onto the card in the same column or the last of a shorter line, a
 * heading being a line of one; Home and End to the first and the last stop; PageUp and PageDown `page` lines at a time.
 * Undefined: nowhere to go.
 */
export function walk(lines: readonly GalleryLine[], at: CardAt, key: WalkKey, page = 1): CardAt | undefined {
	const first = lineWithStops(lines, 0, 1);
	const last = lineWithStops(lines, lines.length - 1, -1);
	if (first === undefined || last === undefined) return undefined;
	const clampCol = (line: number, col: number): CardAt => ({ line, col: Math.min(col, stopsOf(lines[line]) - 1) });
	switch (key) {
		case 'Home':
			return { line: first, col: 0 };
		case 'End':
			return { line: last, col: stopsOf(lines[last]) - 1 };
		case 'ArrowRight': {
			if (at.col + 1 < stopsOf(lines[at.line])) return { line: at.line, col: at.col + 1 };
			const below = lineWithStops(lines, at.line + 1, 1);
			return below === undefined ? undefined : { line: below, col: 0 };
		}
		case 'ArrowLeft': {
			if (at.col > 0) return { line: at.line, col: at.col - 1 };
			const above = lineWithStops(lines, at.line - 1, -1);
			return above === undefined ? undefined : { line: above, col: stopsOf(lines[above]) - 1 };
		}
		case 'ArrowDown':
		case 'ArrowUp':
		case 'PageDown':
		case 'PageUp': {
			const dir = key === 'ArrowDown' || key === 'PageDown' ? 1 : -1;
			const steps = key === 'PageDown' || key === 'PageUp' ? Math.max(1, page) : 1;
			let line = at.line;
			for (let s = 0; s < steps; s++) {
				const found = lineWithStops(lines, line + dir, dir);
				if (found === undefined) break;
				line = found;
			}
			return line === at.line ? undefined : clampCol(line, at.col);
		}
	}
}

/** What a card shows above its title (D-062). */
export type CardPreview =
	/** The view previews nothing. */
	| { kind: 'none' }
	/** A picture, at `pos` (0 its top, 100 its bottom); what shows when it does not load: the text, or the box. */
	| { kind: 'picture'; url: string; pos: number; text: string }
	/** A preset cover: its background. */
	| { kind: 'fill'; background: string }
	/** A few lines of the page. */
	| { kind: 'text'; text: string }
	/** An empty box. */
	| { kind: 'box' };

/** What the server read of a row's page for its card; the answer of `rowPreviews`. */
export interface PagePreview {
	cover?: string | null;
	cover_pos?: number | null;
	image?: string | null;
	text: string;
}

/** Whether view `view`'s cards read their rows' pages: no files property and not `NO_COVER` previews them. */
export function readsPages(view: View): boolean {
	return view.kind === 'gallery' && view.cover === undefined;
}

/**
 * What `row`'s card shows in `view` of `database`: nothing under `NO_COVER`; under a files property, its first picture
 * (as `filesShown` tells one), else the box; else the page's own, as `page` says it (undefined: not read yet, the box):
 * its cover as its page shows it, its position kept; else its first picture; else its text; else the box. A picture's
 * text is what shows when it does not load.
 */
export function cardPreview(database: Database, view: View, row: Row, page: PagePreview | undefined): CardPreview {
	if (view.cover === NO_COVER) return { kind: 'none' };
	if (view.cover !== undefined) {
		const prop = database.properties.find((p) => p.id === view.cover && p.type === 'files');
		const picture = filesShown(filesOf(prop === undefined ? undefined : row.values.get(prop.id))).find((file) => file.picture && file.url !== undefined);
		return picture?.url === undefined ? { kind: 'box' } : { kind: 'picture', url: picture.url, pos: COVER_POS_DEFAULT, text: '' };
	}
	if (page === undefined) return { kind: 'box' };
	const text = page.text;
	const cover = coverOf(page.cover ?? undefined);
	const fill = coverBackground(cover);
	if (fill !== undefined) return { kind: 'fill', background: fill };
	const coverUrl = coverIsPicture(cover) ? mediaUrl(cover) : undefined;
	if (coverUrl !== undefined) return { kind: 'picture', url: coverUrl, pos: coverPosOf(page.cover_pos), text };
	const imageUrl = mediaUrl(page.image ?? undefined);
	if (imageUrl !== undefined) return { kind: 'picture', url: imageUrl, pos: COVER_POS_DEFAULT, text };
	return text === '' ? { kind: 'box' } : { kind: 'text', text };
}

/** The rows of cards in `lines`, for whose pages previews are asked. */
export function rowsOf(lines: Iterable<GalleryLine>): Row[] {
	const out: Row[] = [];
	for (const line of lines) {
		if (line.kind !== 'cards') continue;
		for (const card of line.cards) if (card.kind === 'row') out.push(card.row);
	}
	return out;
}
