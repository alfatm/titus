// How long a page is (offidia's `textStats` and `pageStatsEl`, view-page-look.js:430-481): its words, its characters
// with and without spaces, its blocks and the minutes it takes to read, and the same for what is selected on it. The
// text counted is what a reader sees: the title, every block's text (inside closed toggles too), table cells,
// captions, a file's name, a bookmark's title and description; an equation is one word and one character, whatever its
// TeX, and so is a date (D-044), whatever words it shows. Read when the ⋯ opens, never while typing.

import type { MenuEntry } from '#lib/ui/menu';
import { versionStamp } from '#lib/history/history';
import * as m from '#lib/paraglide/messages.js';
import { CAPTIONED, TEXT_TYPES } from './model/schema';
import type { BlockView } from './model/schema';
import { unitText } from './text-marks';

/** What one equation or date counts as: a character of the private use area, which the counted text is stripped of
 * first. */
const MATH = '\ue002';

/** Characters read one at a time, about 500 a minute: Han ideographs, kana and Hangul syllables (offidia's set). */
const IDEOGRAPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** A word of any alphabet read at about 220 a minute: letters, marks and digits, an apostrophe inside it, an equation. */
const WORD = /[\p{L}\p{M}\p{N}\ue002]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu;

/** The blocks that show their file's name. */
const NAMED: ReadonlySet<string> = new Set(['file', 'audio', 'pdf', 'bookmark']);

/** How long a text is. */
export interface TextStats {
	/** Runs of characters between spaces. */
	words: number;
	/** Characters, line breaks not counted. */
	chars: number;
	/** Characters, no white space counted. */
	noSpace: number;
	/** About how long it takes to read, in minutes. */
	minutes: number;
}

/** How long `text` is: an equation stands in it as `MATH` (`equationsAsOne`). Zero-width characters count as nothing;
 * characters are counted as a reader sees them, a surrogate pair as one. */
export function textStats(text: string): TextStats {
	const t = text.replace(/[\u200b\ufeff]/g, '');
	const ideographs = (t.match(IDEOGRAPH) ?? []).length;
	const words = (t.replace(IDEOGRAPH, ' ').match(WORD) ?? []).length;
	return {
		words: (t.match(/\S+/g) ?? []).length,
		chars: [...t.replace(/[\r\n]/g, '')].length,
		noSpace: [...t.replace(/\s/g, '')].length,
		minutes: ideographs / 500 + words / 220
	};
}

/** `text` as `unitText` reads it, each equation and date (its key between the private use marks) made one `MATH`. */
function equationsAsOne(text: string): string {
	return text.replace(/\ue002/g, '').replace(/\ue000[^\ue001]*\ue001/g, MATH);
}

/** The text a reader sees in `view`: a rich block's text, a code block's code, an equation as one, a table's cells, a
 * caption under what a block draws, a file's name, a bookmark's title and description; nothing for a divider, a link to
 * a page, a contents or a trail. Needs a DOM (the stored text is sanitised as it is drawn). */
export function blockText(view: BlockView): string {
	if (view.type === 'code') return view.text ?? '';
	if (view.type === 'equation') return (view.text ?? '').trim() === '' ? '' : MATH;
	if (view.type === 'table') {
		const cells = (view.table?.rows ?? []).flatMap((row) => row.cells.map((cell) => equationsAsOne(unitText(cell.html))));
		return cells.join('\n');
	}
	if (TEXT_TYPES.has(view.type)) return equationsAsOne(unitText(view.html ?? ''));
	if (!CAPTIONED.has(view.type)) return '';
	const caption = equationsAsOne(unitText(view.html ?? ''));
	const name = NAMED.has(view.type) && typeof view.name === 'string' ? view.name : '';
	const desc = view.type === 'bookmark' ? (view.desc ?? '') : '';
	return [name, desc, caption].filter((part) => part !== '').join('\n');
}

/** The whole page's text: its title over every block's, one line each. Needs a DOM. */
export function pageText(title: string, blocks: readonly BlockView[]): string {
	return [title, ...blocks.map(blockText)].join('\n');
}

/** What is selected on the page: its text, and how many blocks when whole blocks are selected (0 for selected words). */
export interface Selected {
	text: string;
	blocks: number;
}

/** The words `range` selects, as a reader sees them: an equation or a date as one, each block, table cell and line break a
 * line of its own, and nothing of what is drawn for the eye or the hand alone (`aria-hidden`, buttons). */
export function rangeText(range: Range): string {
	const part = range.cloneContents();
	for (const el of part.querySelectorAll('[aria-hidden="true"], button')) el.remove();
	// the text's own `MATH` characters go before the equations become them
	const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
		node.nodeValue = (node.nodeValue ?? '').replace(/\ue002/g, '');
	}
	for (const el of part.querySelectorAll('[data-tex], [data-date]')) el.replaceWith(MATH);
	// an equation block; an empty one shows only its hint
	for (const el of part.querySelectorAll('[data-eq]')) el.replaceWith(el.querySelector('.tex') === null ? '' : MATH);
	for (const el of part.querySelectorAll('br')) el.replaceWith('\n');
	for (const el of part.querySelectorAll('.blk, td, th')) el.append('\n');
	return part.textContent ?? '';
}

/** What the ⋯'s foot reads: the page's text and blocks, the selection, and the tree's creation and last edit. */
export interface StatsInput {
	title: string;
	blocks: readonly BlockView[];
	selected: Selected | null;
	/** When the page was made and by whom, as the tree tells it; null while the tree does not hold the page. */
	created: { at: string; by: string } | null;
	/** Its last edit, as the tree tells it; null likewise. */
	edited: { at: string; by: string } | null;
	now: Date;
	locale: string;
}

/** The ⋯'s foot (offidia's `pageStatsEl`): plain lines, the selection's first when words are selected, then the
 * page's words and blocks, its characters, its reading time, and who made and last edited it, when. */
export function statsNotes(input: StatsInput): MenuEntry[] {
	const n = (value: number): string => value.toLocaleString(input.locale);
	const words = (count: number): string => m.page_stats_words({ count, shown: n(count) });
	const blocks = (count: number): string => m.page_stats_blocks({ count, shown: n(count) });
	const chars = (s: TextStats): string => m.page_stats_chars({ count: s.chars, shown: n(s.chars), bare: n(s.noSpace) });
	const notes: string[] = [];
	const selected = input.selected;
	if (selected !== null && selected.text.trim() !== '') {
		const s = textStats(selected.text);
		const parts = [words(s.words), chars(s)];
		if (selected.blocks > 0) parts.push(blocks(selected.blocks));
		notes.push(m.page_stats_selected({ stats: parts.join(' · ') }));
	}
	const s = textStats(pageText(input.title, input.blocks));
	notes.push(`${words(s.words)} · ${blocks(input.blocks.length)}`);
	notes.push(chars(s));
	const minutes = Math.round(s.minutes);
	notes.push(s.minutes < 1 ? m.page_stats_read_short() : m.page_stats_read({ count: minutes, shown: n(minutes) }));
	if (input.created !== null) {
		notes.push(m.page_stats_created({ time: versionStamp(input.created.at, input.now, input.locale), name: input.created.by }));
	}
	if (input.edited !== null) {
		notes.push(m.page_last_edited({ time: versionStamp(input.edited.at, input.now, input.locale), name: input.edited.by }));
	}
	return notes.map((note) => ({ note }));
}
