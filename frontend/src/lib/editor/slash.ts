// The slash menu: offidia's (`ui-slash.js`) over the block types Titus has. A `/` typed as `insertText` into
// a rich block opens it wherever the caret sits — at the start, after a letter, inside a URL — as Notion and
// AFFiNE do and the owner chose (C1b); code blocks and the title keep their `/` as plain text, and a `/`
// that arrives inside an input method's composition never opens it. Once open, the menu takes every input of
// the block — a composition's included: the text is written to the model as always, the menu refills, and no
// typing assist runs for it. A second `/` is part of the query, not a new menu. The `/query` stays ordinary
// text while the menu is open; a pick cuts it out and places the block in one undo step.
//
// A change from elsewhere to the block closes the menu (Titus only, `closeSlashIn`): the `/` offset it holds
// may no longer point at the `/`, and a pick must never delete text that is not the query.
//
// Departures from offidia the owner chose: D1 — a whitespace character right after the `/` closes the menu
// (a stray Enter in `a / b` must not pick whatever matches `b`); D2 — Notion's documented aliases join the
// keywords (`plain` for Text, `#`, `##`, `###` for the headings); D3 — under a query the matches are ranked
// by how well they match, the owner's choice over offidia's fixed order (as Outline and AFFiNE rank theirs),
// in five plain steps so a row's place can be told from its words (`matchRank`). Rows come in sections
// (`slashMenu`), so later lanes add theirs — the block actions (lane 3) — with no change to the layout,
// the matching or the miss rule; the colour rows (`color.ts`) are in. The rows left out come from the
// lanes that bring them: block actions (lane 3), sub-page and page link (lane 14), image and file
// (lane 20), table (lane 21), table of contents (v1-sized); the rest — bookmark, video, audio, PDF,
// embed, columns, breadcrumb, equations, templates, button, synced block and the databases — wait for
// after the first version.

import type { LucideIcon } from '@lucide/svelte';
import { Braces, Heading1, Heading2, Heading3, Lightbulb, List, ListOrdered, Minus, Play, Quote, SquareCheck, Type } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import { isSection } from '#lib/ui/menu';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { closeMenu, fillMenu, openMenu } from '#lib/ui/menu-state.svelte';
import { caretRect } from './arrows';
import { rangeOf } from './assist';
import type { AssistCtx } from './assist';
import { caretOffset } from './caret';
import { colorSection } from './color';
import type { BlockType } from './model/schema';

/** What a block row makes: a block type, or a toggle heading (offidia's `th1`..`th3`). */
export type SlashKind =
	| 'p' | 'h1' | 'h2' | 'h3' | 'bullet' | 'number' | 'todo' | 'toggle' | 'quote' | 'callout' | 'code' | 'divider'
	| 'th1' | 'th2' | 'th3';

/** One row of the slash menu, whatever it does: a block type here; a colour (L2c) or a block action (lane 3). */
export interface SlashRow {
	/** The row as drawn; its `action` runs the pick. */
	item: MenuItemData;
	/** What a query matches besides the label: aliases and keywords, English and Russian in every language. */
	words: readonly string[];
	/** Words matched only at their start, never inside (offidia's generic colour words, such as `color`). */
	prefixWords?: readonly string[];
}

/** A run of rows under one title, shown with the title while the query is empty. */
export interface SlashSection {
	title: string;
	rows: readonly SlashRow[];
}

/** The query as rows are ranked against it: trimmed, lower-cased, each run of whitespace one space. */
export function normalQuery(query: string): string {
	return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

/** How well `q` (from `normalQuery`, not empty) matches `row`, best first: 1 the label is `q`; 2 the label
 * starts with it; 3 a word of the label does; 4 a word or a prefix word does; 5 the label and the words,
 * joined, contain it; 0 no match. */
export function matchRank(q: string, row: SlashRow): number {
	const label = row.item.label.toLowerCase();
	if (label === q) return 1;
	if (label.startsWith(q)) return 2;
	const labelWord = label.split(' ').some((word) => word.startsWith(q));
	if (labelWord) return 3;
	const words = row.words.map((word) => word.toLowerCase());
	const starts = [...words, ...(row.prefixWords ?? [])].some((word) => word.toLowerCase().startsWith(q));
	if (starts) return 4;
	const inside = `${label} ${words.join(' ')}`.includes(q);
	return inside ? 5 : 0;
}

/** The rows that match `q`, best rank first; rows of one rank keep their order. */
export function rankRows(q: string, rows: readonly SlashRow[]): SlashRow[] {
	return rows
		.map((row, index) => ({ row, index, rank: matchRank(q, row) }))
		.filter((hit) => hit.rank > 0)
		.sort((a, b) => a.rank - b.rank || a.index - b.index)
		.map((hit) => hit.row);
}

interface SlashItem {
	kind: SlashKind;
	label: () => string;
	hint: () => string;
	icon: LucideIcon;
	/** Words the query also matches, English and Russian in every language (offidia's `kw`). */
	keywords: string;
}

/** *Basic blocks*: the first twelve rows of the table below, in its order. */
const BASIC_ITEMS: readonly SlashItem[] = [
	{ kind: 'p', label: () => m.slash_text(), hint: () => m.slash_text_hint(), icon: Type, keywords: 'text paragraph plain текст абзац параграф' },
	{ kind: 'h1', label: () => m.slash_h1(), hint: () => m.slash_h1_hint(), icon: Heading1, keywords: 'h1 heading title # заголовок' },
	{ kind: 'h2', label: () => m.slash_h2(), hint: () => m.slash_h2_hint(), icon: Heading2, keywords: 'h2 heading title ## заголовок' },
	{ kind: 'h3', label: () => m.slash_h3(), hint: () => m.slash_h3_hint(), icon: Heading3, keywords: 'h3 heading title ### заголовок' },
	{ kind: 'bullet', label: () => m.slash_bullet(), hint: () => m.slash_shortcut({ keys: '-' }), icon: List, keywords: 'bullet list ul список маркированный маркер' },
	{ kind: 'number', label: () => m.slash_number(), hint: () => m.slash_shortcut({ keys: '1.' }), icon: ListOrdered, keywords: 'number numbered ordered ol список нумерованный номер' },
	{ kind: 'todo', label: () => m.slash_todo(), hint: () => m.slash_shortcut({ keys: '[]' }), icon: SquareCheck, keywords: 'todo check task checkbox задача задачи дело чекбокс флажок' },
	{ kind: 'toggle', label: () => m.slash_toggle(), hint: () => m.slash_shortcut({ keys: '>>' }), icon: Play, keywords: 'toggle collapse раскрывающийся свернуть сворачиваемый' },
	{ kind: 'quote', label: () => m.slash_quote(), hint: () => m.slash_shortcut({ keys: '>' }), icon: Quote, keywords: 'quote blockquote цитата' },
	{ kind: 'callout', label: () => m.slash_callout(), hint: () => m.slash_callout_hint(), icon: Lightbulb, keywords: 'callout note выноска заметка примечание' },
	{ kind: 'code', label: () => m.slash_code(), hint: () => m.slash_shortcut({ keys: '```' }), icon: Braces, keywords: 'code snippet код фрагмент' },
	{ kind: 'divider', label: () => m.slash_divider(), hint: () => m.slash_shortcut({ keys: '---' }), icon: Minus, keywords: 'divider hr line separator разделитель линия черта' }
];
/** *Advanced blocks*: the three toggle headings. */
const ADVANCED_ITEMS: readonly SlashItem[] = [
	{ kind: 'th1', label: () => m.slash_toggle_heading({ n: '1' }), hint: () => m.slash_toggle_heading_hint(), icon: Heading1, keywords: 'toggle heading h1 раскрывающийся заголовок свернуть' },
	{ kind: 'th2', label: () => m.slash_toggle_heading({ n: '2' }), hint: () => m.slash_toggle_heading_hint(), icon: Heading2, keywords: 'toggle heading h2 раскрывающийся заголовок свернуть' },
	{ kind: 'th3', label: () => m.slash_toggle_heading({ n: '3' }), hint: () => m.slash_toggle_heading_hint(), icon: Heading3, keywords: 'toggle heading h3 раскрывающийся заголовок свернуть' }
];

const HEADING_OF: Readonly<Record<'th1' | 'th2' | 'th3', BlockType>> = { th1: 'h1', th2: 'h2', th3: 'h3' };

interface SlashState {
	assist: AssistCtx;
	/** The plain-text offset of the `/`. */
	start: number;
	/** The query the menu last filtered on ('' at open); a pick cuts exactly `/` + it. */
	query: string;
	/** The text after the caret at open. Typing, Backspace, paste and composition at the caret leave it as it was;
	 * a caret moved without a key (a touch trackpad, an IME arrow) or a drop changes it, and the menu closes
	 * rather than take that text into its query. */
	tail: string;
	/** Inputs in a row that found nothing. */
	miss: number;
}
/** The open slash menu, or null (offidia's `slash`). */
let slash: SlashState | null = null;

/** The entries for `query` over `sections` (ui-slash.js:59-69): with an empty query each section under its
 * title; with one, the matching rows of every section in one flat list, ranked by `matchRank`, best first. */
export function slashMenu(query: string, sections: readonly SlashSection[]): MenuEntry[] {
	const q = normalQuery(query);
	if (q === '') return sections.flatMap((section) => [{ section: section.title }, ...section.rows.map((row) => row.item)]);
	return rankRows(q, sections.flatMap((section) => section.rows)).map((row) => row.item);
}

/** The slash menu's entries for `query`: the block rows and the colour rows; `pick` runs for a chosen
 * block row, `paint` for a chosen colour row. */
export function slashEntries(
	query: string,
	pick: (kind: SlashKind) => void,
	paint: (color: string) => void
): MenuEntry[] {
	return slashMenu(query, [...blockSections(pick), colorSection(paint)]);
}

/** After a `/` typed into a rich block (`ctx.el` holds it, the caret right after it): open the slash menu,
 * wherever the `/` sits. */
export function slashTrigger(ctx: AssistCtx): void {
	const at = caretOffset(ctx.el);
	const tail = (ctx.el.textContent ?? '').slice(at);
	const state: SlashState = { assist: ctx, start: at - 1, query: '', tail, miss: 0 };
	const anchor = caretRect() ?? ctx.el.getBoundingClientRect();
	openMenu(anchor, slashEntries('', (kind) => applySlash(kind, state), (color) => paintSlash(color, state)), {
		keyboard: true,
		cls: 'menu-slash',
		onClose: () => {
			if (slash === state) slash = null;
		}
	});
	slash = state;
}

/** On every input while a slash menu is open (ui-slash.js:70-81): close it or refill it. True when one was open —
 * the input was the menu's, and no typing assist runs for it. */
export function updateSlash(): boolean {
	const state = slash;
	if (state === null) return false;
	const el = state.assist.el;
	const off = caretOffset(el);
	const text = el.textContent ?? '';
	const query = text.slice(state.start + 1, off);
	const gone =
		!el.isConnected ||
		off <= state.start ||
		text.charAt(state.start) !== '/' ||
		query.length > 24 ||
		/^\s/.test(query) ||
		text.slice(off) !== state.tail;
	if (gone) {
		closeMenu();
		return true;
	}
	state.query = query;
	const entries = slashEntries(query, (kind) => applySlash(kind, state), (color) => paintSlash(color, state));
	const found = entries.some((entry) => !isSection(entry));
	state.miss = found ? 0 : state.miss + 1;
	if (state.miss > 3) {
		closeMenu();
		return true;
	}
	fillMenu(entries);
	return true;
}

/** A change from elsewhere rewrote block `id`'s text: the slash menu open in it closes. */
export function closeSlashIn(id: string): void {
	if (slash !== null && slash.assist.id === id) closeMenu();
}

/** The block rows, as *Basic blocks* and *Advanced blocks*. */
function blockSections(pick: (kind: SlashKind) => void): SlashSection[] {
	const row = (item: SlashItem): SlashRow => ({
		item: { label: item.label(), hint: item.hint(), icon: item.icon, action: () => pick(item.kind) },
		words: [...item.keywords.split(' '), item.kind]
	});
	return [
		{ title: m.slash_section_basic(), rows: BASIC_ITEMS.map(row) },
		{ title: m.slash_section_advanced(), rows: ADVANCED_ITEMS.map(row) }
	];
}

/** offidia's `applyColorSlash` (ui-color.js:106-112): one undo step; the caret back where the `/` was. */
function paintSlash(color: string, state: SlashState): void {
	const { model, undo, nav, id, el } = state.assist;
	const view = model.block(id);
	if (view === undefined || !el.isConnected) return;
	const end = Math.max(caretOffset(el), state.start + 1);
	undo.structural({ caret: { id, offset: end } }, () => {
		rangeOf(el, state.start, end).deleteContents();
		model.setText(id, el.innerHTML);
		model.set(id, { color });
	});
	nav.focus(id, state.start);
}

/** offidia's `applySlash` (ui-slash.js:82-119) for the kinds Titus has: one undo step. */
function applySlash(kind: SlashKind, state: SlashState): void {
	const { model, undo, nav, id, el } = state.assist;
	const view = model.block(id);
	if (view === undefined || !el.isConnected) return;
	const end = state.start + 1 + state.query.length;
	const text = el.textContent ?? '';
	const intact = text.slice(state.start, end) === '/' + state.query;
	if (!intact) return;
	let focusId = '';
	undo.structural({ caret: { id, offset: end } }, () => {
		rangeOf(el, state.start, end).deleteContents();
		model.setText(id, el.innerHTML);
		const empty = (el.textContent ?? '').trim() === '';
		let target = id;
		if (!empty) target = model.insert({ after: id }, [{ type: 'p', indent: view.indent }])[0] ?? '';
		if (target === '') return;
		if (kind === 'divider') {
			model.convert(target, 'divider');
			focusId = model.insert({ after: target }, [{ type: 'p', indent: view.indent }])[0] ?? '';
			return;
		}
		focusId = target;
		if (kind === 'th1' || kind === 'th2' || kind === 'th3') {
			model.convert(target, HEADING_OF[kind]);
			model.set(target, { toggle: true, open: true });
			return;
		}
		model.convert(target, kind);
	});
	if (focusId !== '') nav.focus(focusId, 'end');
}