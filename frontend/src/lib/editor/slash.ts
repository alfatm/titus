// The slash menu: offidia's (`ui-slash.js`) over the block types Titus has. A `/` typed as `insertText` into
// a rich block opens it wherever the caret sits — at the start, after a letter, inside a URL — as Notion and
// AFFiNE do and the owner chose (C1b); code blocks and the title keep their `/` as plain text, and a `/`
// that arrives inside an input method's composition never opens it. Once open, the menu takes every input of
// the block — a composition's included: the text is written to the model as always, the menu refills, and no
// typing assist runs for it. A second `/` is part of the query, not a new menu. The `/query` stays ordinary
// text while the menu is open; a pick cuts it out and places the block in one undo step. The gutter's `+`
// opens the menu too (G3B), and the `/` it wrote goes when nothing is picked. The *Actions* section runs the
// block actions on the menu's own block (owner C6 b), its *Turn into* row through a second menu.
//
// A change from elsewhere to the block closes the menu (Titus only, `closeSlashIn`): the `/` offset it holds
// may no longer point at the `/`, and a pick must never delete text that is not the query.
//
// Departures from offidia the owner chose: D1 — a whitespace character right after the `/` closes the menu
// (a stray Enter in `a / b` must not pick whatever matches `b`); D2 — Notion's documented aliases join the
// keywords (`plain` for Text, `#`, `##`, `###` for the headings); D3 — under a query the matches are ranked
// by how well they match, the owner's choice over offidia's fixed order (as Outline and AFFiNE rank theirs),
// in five plain steps so a row's place can be told from its words (`matchRank`). Rows come in sections
// (`slashMenu`), so later lanes add theirs with no change to the layout, the matching or the miss rule;
// the colour rows (`color.ts`), the block actions, the media rows (picture, video, audio, file, PDF, web bookmark,
// embed), the page rows (sub-page and page link), the table (D-031), the table of contents, the breadcrumb, an equation
// block, a Mermaid diagram (D-048), an equation inside the text, a date inside it (D-044), a date with a reminder (D-045),
// columns (D-049) and the databases (D-056) are in. Templates, button and synced block wait for after the first version.

import { Bookmark, DatabaseZap, FilePlus, FileSymlink, FileText, Globe, Image, Music, Paperclip, Repeat, Video } from '@lucide/svelte';
import type { LucideIcon } from '@lucide/svelte';
import * as m from '#lib/paraglide/messages.js';
import { isSection } from '#lib/ui/menu';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { closeMenu, fillMenu, openMenu } from '#lib/ui/menu-state.svelte';
import { caretRect } from './arrows';
import { afterSubtree } from './block-actions';
import { rangeOf } from './assist';
import type { AssistCtx } from './assist';
import { planDelete, planDuplicate, runPlan } from './block-actions';
import { newName, placesOf } from './model/columns';
import { ACTION_WORDS, actionItem, currentKind, turnRows } from './block-menu';
import { caretOffset } from './caret';
import { colorSection } from './color';
import { ADVANCED_ITEMS, BASIC_ITEMS, BREADCRUMB_ITEM, COLUMN_ITEMS, DATE_ITEM, EQUATION_BLOCK_ITEM, EQUATION_ITEM, MERMAID_ITEM, REMIND_ITEM, TABLE_ITEM, TOC_ITEM, columnCount, convertTo } from './kinds';
import type { SlashItem, SlashKind } from './kinds';
import type { NewDatabaseKind } from '#lib/database/create';
import { kindIcon, kindLabel } from '#lib/database/ui/labels';
import { anyInFlight, openMoveTo } from './move-to';
import { ACCEPT } from './media/files';
import type { MediaKind } from './media/files';
import { openLinkField } from './media/link-place';
import { pickFile } from './media/pick';
import { uploadAsset } from './media/upload';
import { uploads } from './media/uploads.svelte';
import type { UploadCtx } from './media/uploads.svelte';
import { chipAt, openFresh, openTexBlock } from './math-chip';
import { DATE_SEL, dateSpan, openDateChip } from './date-chip';
import { localDay } from './date-words';
import { dateText, remindAt } from './model/date';
import { databaseAt, openDatabaseLink, openPageLink, subPageAt } from './page-block';
import { cellKey } from './table-cell';

export type { SlashKind } from './kinds';

/** A row of *Media*: a file kind, opening its picker, or a web address's, opening the address field (D-043). */
export type SlashMedia = MediaKind | 'bookmark' | 'embed';

/** A row of *Database* (D-056): a new database of a kind shown here, or a standing one shown with views of its own. */
export type SlashDatabase = NewDatabaseKind | 'linked';

/** The block actions the slash menu offers (owner C6 b). */
export type SlashAction = 'duplicate' | 'delete' | 'moveto' | 'turn';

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
	/** The gutter's `+` opened this menu: closed without a pick, it takes its `/` back. */
	fromPlus: boolean;
	/** A row of this menu was picked: the close leaves the `/` to the pick. */
	picked: boolean;
	/** `'insert'` for the slash menu; `'turn'` for the *Turn into* menu its row opens, which any input closes. */
	mode: 'insert' | 'turn';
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

/** The slash menu's entries for `query`: the block rows, the colour rows and the block actions
 * (Duplicate, Delete, Turn into, and *Move to* after Delete when `moves`); `pick` runs for a chosen block
 * row, `paint` for a chosen colour row, `act` for a chosen action row. With `media`, the *Media* rows for
 * the two v1 kinds stand after *Basic blocks*, and `media` runs for a chosen one. With `pages`, the
 * *Pages* rows (sub-page, page link) stand right after *Media* — after *Basic blocks* when there is no
 * media — and `pages` runs for a chosen one; the caller offers them only where the editor has `nav.ops`. With
 * `columns`, the rows *2 columns* … *5 columns* close *Advanced blocks* (D-049). With `databases`, the *Database* rows
 * stand right after *Advanced blocks* — after them, so `/table` still finds the simple table first — and `databases`
 * runs for a chosen one; offered where the *Pages* rows are. */
export function slashEntries(
	query: string,
	pick: (kind: SlashKind) => void,
	paint: (color: string) => void,
	act: (action: SlashAction) => void,
	moves = false,
	media?: (kind: SlashMedia) => void,
	pages?: (row: 'subpage' | 'link') => void,
	columns = false,
	databases?: (row: SlashDatabase) => void
): MenuEntry[] {
	const [basic, advanced] = blockSections(pick, columns);
	return slashMenu(query, [
		basic,
		...(media === undefined ? [] : [mediaSection(media)]),
		...(pages === undefined ? [] : [pagesSection(pages)]),
		advanced,
		...(databases === undefined ? [] : [databaseSection(databases)]),
		colorSection(paint),
		actionSection(act, moves)
	]);
}

/** Whether the slash menu offers *Move to* for its block: the editor can reach other pages, and no move of
 * the block (or of a block above it) is running. */
function canMove(state: SlashState): boolean {
	const { nav, model, id } = state.assist;
	if (nav.ops === null) return false;
	return !anyInFlight(model, [id]);
}

/** Whether the slash menu offers the rows of columns: its block stands at the page's top at full width (D-049). */
function canColumn(state: SlashState): boolean {
	const { model, id } = state.assist;
	const view = model.block(id);
	return view !== undefined && view.indent === 0 && (placesOf(model.blocks()).get(id) ?? null) === null;
}

/** The *Pages* seam for this menu, or none while the editor cannot reach the pages around the open
 * one (`nav.ops` is null): the rows then stand out of the menu entirely. */
function pagePicker(state: SlashState): ((row: 'subpage' | 'link') => void) | undefined {
	return state.assist.nav.ops === null ? undefined : (row) => pickPageRow(row, state);
}

/** The *Database* seam for this menu, or none where the *Pages* rows stand out of it (`pagePicker`). */
function databasePicker(state: SlashState): ((row: SlashDatabase) => void) | undefined {
	return state.assist.nav.ops === null ? undefined : (row) => pickDatabaseRow(row, state);
}

/** A row of *Database*: the close leaves `/query` to the pick, then a kind makes a database and shows it here, or
 * *Linked view* opens its picker under the block's row. */
function pickDatabaseRow(row: SlashDatabase, state: SlashState): void {
	state.picked = true;
	if (row === 'linked') openDatabaseLink(state.assist, state.start, state.query);
	else void databaseAt(state.assist, state.start, state.query, row);
}

/** A row of *Pages*: the close leaves `/query` to the pick (`afterClose`'s rule), then *Sub-page*
 * makes a page and opens it, or *Link to page* opens its picker under the block's row. */
function pickPageRow(row: 'subpage' | 'link', state: SlashState): void {
	state.picked = true;
	if (row === 'subpage') void subPageAt(state.assist, state.start, state.query);
	else openPageLink(state.assist, state.start, state.query);
}

/** After a `/` typed into a rich block (`ctx.el` holds it, the caret right after it): open the slash menu,
 * wherever the `/` sits. `fromPlus`: the gutter's `+` opened this menu — closed without a pick, it takes back
 * the `/` it wrote. */
export function slashTrigger(ctx: AssistCtx, fromPlus = false): void {
	const at = caretOffset(ctx.el);
	const tail = (ctx.el.textContent ?? '').slice(at);
	const state: SlashState = {
		assist: ctx,
		start: at - 1,
		query: '',
		tail,
		miss: 0,
		fromPlus,
		picked: false,
		mode: 'insert'
	};
	const anchor = caretRect() ?? ctx.el.getBoundingClientRect();
	const moves = canMove(state);
	openMenu(
		anchor,
		slashEntries(
			'',
			(kind) => applySlash(kind, state),
			(color) => paintSlash(color, state),
			(action) => actSlash(action, state),
			moves,
			(kind) => applyMedia(kind, state),
			pagePicker(state),
			canColumn(state),
			databasePicker(state)
		),
		{
			keyboard: true,
			cls: 'menu-slash',
			onClose: () => {
				if (slash === state) slash = null;
				afterClose(state);
			}
		}
	);
	slash = state;
}

/** On every input while a slash menu is open (ui-slash.js:70-81): close it or refill it. True when one was open —
 * the input was the menu's, and no typing assist runs for it. */
export function updateSlash(): boolean {
	const state = slash;
	if (state === null) return false;
	// The *Turn into* menu has no query: any input closes it, and the input types as usual.
	if (state.mode === 'turn') {
		closeMenu();
		return false;
	}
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
	const moves = canMove(state);
	const entries = slashEntries(
		query,
		(kind) => applySlash(kind, state),
		(color) => paintSlash(color, state),
		(action) => actSlash(action, state),
		moves,
		(kind) => applyMedia(kind, state),
		pagePicker(state),
		canColumn(state),
		databasePicker(state)
	);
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
function blockSections(pick: (kind: SlashKind) => void, columns: boolean): [SlashSection, SlashSection] {
	const row = (item: SlashItem): SlashRow => ({
		item: { label: item.label(), hint: item.hint(), icon: item.icon, action: () => pick(item.kind) },
		words: [...item.keywords.split(' '), item.kind]
	});
	return [
		{ title: m.slash_section_basic(), rows: BASIC_ITEMS.map(row) },
		{
			title: m.slash_section_advanced(),
			rows: [
				...ADVANCED_ITEMS,
				TABLE_ITEM,
				TOC_ITEM,
				BREADCRUMB_ITEM,
				EQUATION_BLOCK_ITEM,
				MERMAID_ITEM,
				EQUATION_ITEM,
				DATE_ITEM,
				REMIND_ITEM,
				...(columns ? COLUMN_ITEMS : [])
			].map(row)
		}
	];
}

/** The *Media* section: offidia's rows 15-20, each file row opening the system's picker at once, offering the files of
 * its kind; *Web bookmark* and *Embed* asking for the address in a field under the block (D-043). */
function mediaSection(media: (kind: SlashMedia) => void): SlashSection {
	const row = (kind: SlashMedia, label: () => string, hint: () => string, icon: LucideIcon, keywords: string): SlashRow => ({
		item: { label: label(), hint: hint(), icon, action: () => media(kind) },
		words: [...keywords.split(' '), kind]
	});
	return {
		title: m.slash_section_media(),
		rows: [
			row('image', m.slash_image, m.slash_image_hint, Image, 'image picture photo img картинка изображение фото рисунок'),
			row('video', m.slash_video, m.slash_video_hint, Video, 'video movie mp4 видео ролик фильм'),
			row('audio', m.slash_audio, m.slash_audio_hint, Music, 'audio sound music mp3 аудио звук музыка запись'),
			row('file', m.slash_file, m.slash_file_hint, Paperclip, 'file attachment upload document файл вложение документ'),
			row('pdf', m.slash_pdf, m.slash_pdf_hint, FileText, 'pdf document документ пдф'),
			row('bookmark', m.slash_bookmark, m.slash_bookmark_hint, Bookmark, 'bookmark web link url card закладка ссылка сайт карточка'),
			row(
				'embed',
				m.slash_embed,
				m.slash_embed_hint,
				Globe,
				'embed iframe youtube vimeo figma map maps rutube vk встроить вставить фрейм карта плеер ютуб'
			)
		]
	};
}

/** The *Pages* section (offidia's rows 20-21): *Sub-page* makes a new page under this one and opens it;
 * *Link to page* picks a standing page and puts a row to it here. */
function pagesSection(pages: (row: 'subpage' | 'link') => void): SlashSection {
	const row = (which: 'subpage' | 'link', label: () => string, hint: () => string, icon: LucideIcon, keywords: string): SlashRow => ({
		item: { label: label(), hint: hint(), icon, action: () => pages(which) },
		words: keywords.split(' ')
	});
	return {
		title: m.slash_section_pages(),
		rows: [
			row(
				'subpage',
				m.slash_subpage,
				m.slash_subpage_hint,
				FilePlus,
				'page subpage sub-page child new страница подстраница вложенная новая'
			),
			row('link', m.slash_page_link, m.slash_page_link_hint, FileSymlink, 'link page mention ссылка страница упоминание')
		]
	};
}

/** The *Database* section (offidia's database rows of its slash menu, D-056): *Table*, *Board*, *List*, *Calendar*, *Gallery*, *Timeline*, *Chart*, *Form* and *Feed*
 * make a new database under this page shown here as that view; *Linked view of a database* shows a standing one with views of its
 * own. Each row is found by the word *database* too, in English and Russian. */
function databaseSection(databases: (row: SlashDatabase) => void): SlashSection {
	const shared = 'database db база данных бд';
	const row = (which: SlashDatabase, label: () => string, hint: () => string, icon: LucideIcon, keywords: string): SlashRow => ({
		item: { label: label(), hint: hint(), icon, action: () => databases(which) },
		words: [...keywords.split(' '), ...shared.split(' ')]
	});
	return {
		title: m.slash_section_database(),
		rows: [
			row('table', () => kindLabel('table'), m.slash_db_table_hint, kindIcon('table'), 'table inline таблица'),
			row('board', () => kindLabel('board'), m.slash_db_board_hint, kindIcon('board'), 'board kanban доска канбан'),
			row('list', () => kindLabel('list'), m.slash_db_list_hint, kindIcon('list'), 'list список'),
			row('calendar', () => kindLabel('calendar'), m.slash_db_calendar_hint, kindIcon('calendar'), 'calendar month календарь месяц'),
			row('gallery', () => kindLabel('gallery'), m.slash_db_gallery_hint, kindIcon('gallery'), 'gallery cards pictures галерея карточки картинки'),
			row('timeline', () => kindLabel('timeline'), m.slash_db_timeline_hint, kindIcon('timeline'), 'timeline gantt plan roadmap хронология гант план'),
			row('chart', () => kindLabel('chart'), m.slash_db_chart_hint, kindIcon('chart'), 'chart graph bar pie donut диаграмма график столбцы круговая'),
			row('form', () => kindLabel('form'), m.slash_db_form_hint, kindIcon('form'), 'form survey questions answers форма опрос вопросы ответы'),
			row('feed', () => kindLabel('feed'), m.slash_db_feed_hint, kindIcon('feed'), 'feed posts blog лента посты блог'),
			row('linked', m.slash_db_linked, m.slash_db_linked_hint, DatabaseZap, 'linked view link связанное представление ссылка')
		]
	};
}

/** The *Actions* section (owner C6 b): Duplicate, Delete, then *Move to* after Delete when the editor can
 * move blocks (`moves`), then Turn into. */
function actionSection(act: (action: SlashAction) => void, moves: boolean): SlashSection {
	return {
		title: m.block_section_actions(),
		rows: [
			{ item: actionItem('duplicate', () => act('duplicate')), words: ACTION_WORDS.duplicate },
			{ item: actionItem('delete', () => act('delete')), words: ACTION_WORDS.delete },
			...(moves ? [{ item: actionItem('moveto', () => act('moveto')), words: ACTION_WORDS.moveto }] : []),
			{ item: { label: m.block_turn_into(), icon: Repeat, action: () => act('turn') }, words: ACTION_WORDS.turn }
		]
	};
}

/** offidia's `applyColorSlash` (ui-color.js:106-112): one undo step; the caret back where the `/` was. */
function paintSlash(color: string, state: SlashState): void {
	state.picked = true;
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

/** Blocks that take no caret: converted, and a paragraph after them takes the caret — an equation block's editor
 * opens instead (D-040), the paragraph waiting under it. */
const CARETLESS: ReadonlySet<SlashKind> = new Set(['divider', 'toc', 'breadcrumb', 'equation']);

/** offidia's `applySlash` (ui-slash.js:82-119) for the kinds Titus has: one undo step. A table is inserted, never
 * converted into (D-031): in an empty paragraph's place (the paragraph removed in the same step), else right after
 * the block; the caret then goes to its first cell (offidia's `focusBlock`). */
function applySlash(kind: SlashKind, state: SlashState): void {
	const { model, undo, nav, id, el } = state.assist;
	const view = model.block(id);
	if (view === undefined || !el.isConnected) return;
	const end = state.start + 1 + state.query.length;
	const text = el.textContent ?? '';
	const intact = text.slice(state.start, end) === '/' + state.query;
	if (!intact) return;
	if (kind === 'inlineEquation') {
		// the `/query` goes as one step, then an empty equation's editor opens where it stood (D-040)
		undo.structural({ caret: { id, offset: end } }, () => {
			rangeOf(el, state.start, end).deleteContents();
			model.setText(id, el.innerHTML);
		});
		nav.focus(id, state.start);
		openFresh(state.assist, state.start);
		return;
	}
	if (kind === 'date' || kind === 'remind') {
		// the `/query` goes and today's date and one space stand in its place, one step; then its popover opens (D-044);
		// *Reminder*: tomorrow's, with a reminder for the member signed in when one is known (D-045)
		const date = localDay(new Date(), kind === 'remind' ? 1 : 0);
		const me = kind === 'remind' ? (nav.ops?.me?.() ?? null) : null;
		const remind = me === null ? undefined : { before: '0', at: remindAt(date, '0'), for: [me] };
		undo.structural({ caret: { id, offset: end } }, () => {
			const cut = rangeOf(el, state.start, end);
			cut.deleteContents();
			const span = dateSpan({ date, remind });
			cut.insertNode(document.createTextNode(' '));
			cut.insertNode(span);
			model.setText(id, el.innerHTML);
		});
		nav.focus(id, state.start + dateText(date).length + 1);
		const chip = chipAt(el, state.start, DATE_SEL);
		if (chip !== null) openDateChip(state.assist, chip);
		return;
	}
	const count = columnCount(kind);
	if (count !== undefined) {
		// a row of `count` columns, an empty paragraph in each, after the block or in an empty one's place (D-049)
		let first = '';
		undo.structural({ caret: { id, offset: end } }, () => {
			rangeOf(el, state.start, end).deleteContents();
			model.setText(id, el.innerHTML);
			const empty = (el.textContent ?? '').trim() === '';
			const row = newName();
			const blocks = Array.from({ length: count }, () => ({ type: 'p' as const, indent: 0, col: `${row}/${newName()}` }));
			first = model.insert(afterSubtree(model, id), blocks)[0] ?? '';
			if (empty && first !== '' && model.subtreeEnd(id) === model.index(id) + 1) model.remove([id]);
		});
		if (first !== '') nav.focus(first, 0);
		return;
	}
	let focusId = '';
	let table = '';
	let equation = '';
	undo.structural({ caret: { id, offset: end } }, () => {
		rangeOf(el, state.start, end).deleteContents();
		model.setText(id, el.innerHTML);
		const empty = (el.textContent ?? '').trim() === '';
		if (kind === 'table') {
			table = model.insert({ after: id }, [{ type: 'table', indent: view.indent }])[0] ?? '';
			if (empty && table !== '') model.remove([id]);
			return;
		}
		let target = id;
		if (!empty) target = model.insert({ after: id }, [{ type: 'p', indent: view.indent }])[0] ?? '';
		if (target === '') return;
		if (CARETLESS.has(kind)) {
			convertTo(model, target, kind);
			focusId = model.insert({ after: target }, [{ type: 'p', indent: view.indent }])[0] ?? '';
			if (kind === 'equation') equation = target;
			return;
		}
		focusId = target;
		convertTo(model, target, kind);
	});
	if (table !== '') {
		const grid = model.block(table)?.table;
		const row = grid?.rows[0]?.id;
		const col = grid?.cols[0]?.id;
		if (row !== undefined && col !== undefined) nav.focus(cellKey(table, row, col), 0);
		return;
	}
	if (equation !== '') {
		void openTexBlock(equation);
		return;
	}
	if (focusId !== '') nav.focus(focusId, 'end');
}

/** offidia's `applySlash` (ui-slash.js:112-118) for the *Media* rows: cut `/query` and place the media block —
 * the empty one converted, else a fresh one after it — as one step, then the picker opens at once and the file
 * it brings uploads into that block. A closed picker leaves the empty block, which offers to add one (Notion
 * leaves it too). *Web bookmark* and *Embed* open the address field instead, and place nothing until it answers. */
function applyMedia(kind: SlashMedia, state: SlashState): void {
	state.picked = true;
	if (kind === 'bookmark' || kind === 'embed') {
		openLinkField(state.assist, state.start, state.query, kind);
		return;
	}
	const { model, undo, id, el } = state.assist;
	const view = model.block(id);
	if (view === undefined || !el.isConnected) return;
	const end = state.start + 1 + state.query.length;
	const intact = (el.textContent ?? '').slice(state.start, end) === '/' + state.query;
	if (!intact) return;
	let target = id;
	undo.structural({ caret: { id, offset: end } }, () => {
		rangeOf(el, state.start, end).deleteContents();
		model.setText(id, el.innerHTML);
		const empty = (el.textContent ?? '').trim() === '';
		if (empty) {
			model.convert(id, kind);
			return;
		}
		const inserted = model.insert({ after: id }, [{ type: kind, indent: view.indent }]);
		target = inserted[0] ?? '';
	});
	if (target === '') return;
	void pickInto({ model, undo }, kind, target);
}

/** The picker for a media row, and the upload its file starts in `fill` mode: the block stays empty and says
 * it is uploading until the asset lands. */
async function pickInto(ctx: UploadCtx, kind: MediaKind, target: string): Promise<void> {
	const file = await pickFile(ACCEPT[kind]);
	if (file === null) return;
	await uploads.start(ctx, target, kind, file, 'fill', uploadAsset);
}

/** The end of the menu's `/query` when it still stands where the menu opened, else null (`applySlash`'s check). */
function queryEnd(state: SlashState): number | null {
	const { model, id, el } = state.assist;
	if (model.block(id) === undefined || !el.isConnected) return null;
	const end = state.start + 1 + state.query.length;
	const intact = (el.textContent ?? '').slice(state.start, end) === '/' + state.query;
	return intact ? end : null;
}

/** A row of *Actions*: Duplicate and Delete cut `/query` and run their plan as one step; Move to cuts
 * `/query` as a step of its own and opens the picker over the block — unless a move of the block started
 * since the row was offered, then it says nothing and the text stands; Turn into opens its menu. */
function actSlash(action: SlashAction, state: SlashState): void {
	state.picked = true;
	if (action === 'turn') {
		openTurnMenu(state);
		return;
	}
	if (action === 'moveto') {
		const busy = !canMove(state);
		if (busy) return;
		const end = queryEnd(state);
		if (end === null) return;
		const { model, undo, nav, id, el } = state.assist;
		undo.structural({ caret: { id, offset: end } }, () => {
			rangeOf(el, state.start, end).deleteContents();
			model.setText(id, el.innerHTML);
		});
		nav.focus(id, state.start);
		openMoveTo({ model, undo, nav }, [id], { caret: { id, offset: state.start } });
		return;
	}
	const end = queryEnd(state);
	if (end === null) return;
	const { model, undo, nav, id, el } = state.assist;
	const ctx = { model, undo, nav };
	const plan = action === 'delete' ? planDelete(ctx, [id]) : planDuplicate(ctx, [id]);
	if (plan === null) return;
	runPlan(ctx, { caret: { id, offset: end } }, {
		run: () => {
			rangeOf(el, state.start, end).deleteContents();
			model.setText(id, el.innerHTML);
			plan.run();
		},
		then: plan.then
	});
}

/** The *Turn into* menu over the slash menu's block, at the caret. */
function openTurnMenu(state: SlashState): void {
	const { model, undo, nav, id, el } = state.assist;
	const turn: SlashState = { ...state, mode: 'turn', picked: false };
	const current = currentKind({ model, undo, nav }, [id]);
	const anchor = caretRect() ?? el.getBoundingClientRect();
	openMenu(anchor, turnRows(current, (kind) => turnSlash(kind, turn)).map((row) => row.item), {
		keyboard: true,
		cls: 'menu-slash',
		onClose: () => {
			if (slash === turn) slash = null;
			afterClose(turn);
		}
	});
	slash = turn;
}

/** A kind picked in the *Turn into* menu: cut `/query` and turn the block, one step; the caret where the `/` was. */
function turnSlash(kind: SlashKind, state: SlashState): void {
	state.picked = true;
	const end = queryEnd(state);
	if (end === null) return;
	const { model, undo, nav, id, el } = state.assist;
	undo.structural({ caret: { id, offset: end } }, () => {
		rangeOf(el, state.start, end).deleteContents();
		model.setText(id, el.innerHTML);
		convertTo(model, id, kind);
	});
	nav.focus(id, state.start);
}

/** offidia's `openSlash` close (ui-slash.js:48-54): a menu the `+` opened, closed without a pick, takes back
 * the `/` it wrote when the line still reads exactly `/`. Deferred: a picked row's action runs in a microtask
 * after the close, and must set `picked` first. */
function afterClose(state: SlashState): void {
	if (!state.fromPlus) return;
	setTimeout(() => {
		const { model, undo, nav, id, el } = state.assist;
		if (state.picked || !el.isConnected || el.textContent !== '/') return;
		undo.structural({ caret: { id, offset: 1 } }, () => model.setText(id, ''));
		nav.focus(id, 0);
	}, 0);
}