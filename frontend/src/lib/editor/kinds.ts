// The block kinds the slash menu inserts and the block menu turns into: offidia's `SLASH_ITEMS` and
// `TOGGLE_TURNS` for the types Titus has. Shared by `slash.ts`, `block-actions.ts` and `block-menu.ts`;
// the table lives here, away from both menus, so their imports stay one-way.

import type { LucideIcon } from '@lucide/svelte';
import { Bell, Braces, CalendarDays, Columns2, Columns3, Columns4, Heading1, Heading2, Heading3, Lightbulb, List, ListOrdered, Minus, Network, Play, Quote, Radical, Route, Sigma, SquareCheck, Table, TableOfContents, Type } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import { lastCodeLang } from './code-lang';
import type { PageModel } from './model/page';
import type { BlockType, BlockView } from './model/schema';

/** What a block row makes: a block type, or a toggle heading (offidia's `th1`..`th3`). */
export type SlashKind =
	| 'p' | 'h1' | 'h2' | 'h3' | 'bullet' | 'number' | 'todo' | 'toggle' | 'quote' | 'callout' | 'code' | 'divider'
	| 'th1' | 'th2' | 'th3' | 'table' | 'toc' | 'breadcrumb' | 'equation' | 'mermaid' | 'inlineEquation' | 'date' | 'remind'
	| 'cols2' | 'cols3' | 'cols4' | 'cols5';

export interface SlashItem {
	kind: SlashKind;
	label: () => string;
	hint: () => string;
	icon: LucideIcon;
	/** Words the query also matches, English and Russian in every language (offidia's `kw`). */
	keywords: string;
}

/** *Basic blocks*: the first twelve rows of the table below, in its order. */
export const BASIC_ITEMS: readonly SlashItem[] = [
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
export const ADVANCED_ITEMS: readonly SlashItem[] = [
	{ kind: 'th1', label: () => m.slash_toggle_heading({ n: '1' }), hint: () => m.slash_toggle_heading_hint(), icon: Heading1, keywords: 'toggle heading h1 раскрывающийся заголовок свернуть' },
	{ kind: 'th2', label: () => m.slash_toggle_heading({ n: '2' }), hint: () => m.slash_toggle_heading_hint(), icon: Heading2, keywords: 'toggle heading h2 раскрывающийся заголовок свернуть' },
	{ kind: 'th3', label: () => m.slash_toggle_heading({ n: '3' }), hint: () => m.slash_toggle_heading_hint(), icon: Heading3, keywords: 'toggle heading h3 раскрывающийся заголовок свернуть' }
];

/** *Advanced blocks*' last row, after the toggle headings (offidia's slash row 25): a new table. It is in neither list
 * above, so the turn list and `kindOf` never offer it — a table is not turned into another type, nor another type into
 * a table (D-031). */
export const TABLE_ITEM: SlashItem = {
	kind: 'table',
	label: () => m.slash_table(),
	hint: () => m.slash_table_hint(),
	icon: Table,
	keywords: 'table grid таблица сетка'
};

/** *Advanced blocks*' row after the table (offidia's slash row 30): a table of contents. In no list above, so no turn
 * row makes one and `kindOf` answers undefined, as for a divider. */
export const TOC_ITEM: SlashItem = {
	kind: 'toc',
	label: () => m.slash_toc(),
	hint: () => m.slash_toc_hint(),
	icon: TableOfContents,
	keywords: 'toc table of contents outline contents headings оглавление содержание заголовки'
};

/** *Advanced blocks*' row after the table of contents (offidia's slash row 31): the page's path. In no list above. */
export const BREADCRUMB_ITEM: SlashItem = {
	kind: 'breadcrumb',
	label: () => m.slash_breadcrumb(),
	hint: () => m.slash_breadcrumb_hint(),
	icon: Route,
	keywords: 'breadcrumb path parents location навигация путь родитель хлебные крошки'
};

/** *Advanced blocks*' row after the breadcrumb (offidia's *Block equation*, D-040): an equation block, its editor
 * opening at once. The last row of the turn list too: a text turns into one and back, its plain text kept. */
export const EQUATION_BLOCK_ITEM: SlashItem = {
	kind: 'equation',
	label: () => m.slash_equation_block(),
	hint: () => m.slash_equation_block_hint(),
	icon: Sigma,
	keywords: 'math tex latex formula equation block display формула уравнение матем блок'
};

/** *Advanced blocks*' row after the block equation (D-048): an empty code block in Mermaid's language, the caret in it.
 * In no list above: the turn list makes a code block, whose language menu names Mermaid. */
export const MERMAID_ITEM: SlashItem = {
	kind: 'mermaid',
	label: () => m.slash_mermaid(),
	hint: () => m.slash_mermaid_hint(),
	icon: Network,
	keywords: 'mermaid diagram flowchart chart диаграмма схема блок-схема граф'
};

/** *Advanced blocks*' row after the Mermaid diagram (offidia's *Inline equation*, D-040): no block, but an equation
 * inside the text, its editor opening empty where the `/` was. In no list above. */
export const EQUATION_ITEM: SlashItem = {
	kind: 'inlineEquation',
	label: () => m.slash_equation(),
	hint: () => m.slash_equation_hint(),
	icon: Radical,
	keywords: 'math tex latex formula equation формула уравнение матем'
};

/** *Advanced blocks*' row after the inline equation (offidia's *Date*, D-044): no block, but today's date put in the
 * text where the `/` was, its popover open. In no list above. */
export const DATE_ITEM: SlashItem = {
	kind: 'date',
	label: () => m.slash_date(),
	hint: () => m.slash_date_hint(),
	icon: CalendarDays,
	keywords: 'date day today дата день сегодня число'
};

/** Tomorrow's date with a reminder for oneself, its popover open (D-045). */
export const REMIND_ITEM: SlashItem = {
	kind: 'remind',
	label: () => m.slash_remind(),
	hint: () => m.slash_remind_hint(),
	icon: Bell,
	keywords: 'remind reminder напоминание напомнить'
};

/** *Advanced blocks*' last rows (offidia's slash rows 26-29, D-049): a row of two to five columns, an empty paragraph in
 * each. The slash menu offers them to a block at the page's top at full width only. In no list above. */
export const COLUMN_ITEMS: readonly SlashItem[] = ([2, 3, 4, 5] as const).map((n) => ({
	kind: `cols${n}` as const,
	label: () => [m.slash_columns_2, m.slash_columns_3, m.slash_columns_4, m.slash_columns_5][n - 2](),
	hint: () => m.slash_columns_hint({ n: String(n) }),
	icon: n === 2 ? Columns2 : n === 3 ? Columns3 : Columns4,
	keywords: `columns column колонки колонка столбцы рядом ${n}`
}));

/** How many columns a slash row makes, or undefined for a row that makes no columns. */
export function columnCount(kind: SlashKind): number | undefined {
	return kind === 'cols2' ? 2 : kind === 'cols3' ? 3 : kind === 'cols4' ? 4 : kind === 'cols5' ? 5 : undefined;
}

export const HEADING_OF: Readonly<Record<'th1' | 'th2' | 'th3', BlockType>> = { th1: 'h1', th2: 'h2', th3: 'h3' };

/** offidia's turn list (ui-block-menu.js:7-9, ui-color.js:72): the basic kinds but the divider, then the toggle
 * headings, then the equation block (D-040). */
export const TURN_ITEMS: readonly SlashItem[] = [
	...BASIC_ITEMS.filter((item) => item.kind !== 'divider'),
	...ADVANCED_ITEMS,
	EQUATION_BLOCK_ITEM
];

/** The kind a block is, as the turn list names it: a heading carrying `toggle` is its toggle heading, an equation
 * block its row; a type no menu turns into (image, file, page) is undefined. */
export function kindOf(view: BlockView): SlashKind | undefined {
	const heading = view.type === 'h1' || view.type === 'h2' || view.type === 'h3';
	if (heading && view.toggle === true) return ('t' + view.type) as SlashKind;
	if (view.type === 'equation') return 'equation';
	const kinds: readonly string[] = BASIC_ITEMS.map((item) => item.kind);
	return kinds.includes(view.type) ? (view.type as SlashKind) : undefined;
}

/** Turn block `id` into `kind`, inside the caller's transaction: a toggle heading is its heading carrying `toggle`
 * and `open`; any other kind is `convert`, and a heading left carrying `toggle` loses it. */
export function convertTo(model: PageModel, id: string, kind: SlashKind): void {
	if (kind === 'th1' || kind === 'th2' || kind === 'th3') {
		model.convert(id, HEADING_OF[kind]);
		model.set(id, { toggle: true, open: true });
		return;
	}
	// no block: the slash menu opens an equation's editor in the text instead, or puts a date there
	if (kind === 'inlineEquation' || kind === 'date' || kind === 'remind') return;
	// a row of columns is made beside the block, never by turning it (`slash.ts`)
	if (kind === 'cols2' || kind === 'cols3' || kind === 'cols4' || kind === 'cols5') return;
	// a diagram is a code block in Mermaid's language, which no remembered language changes (D-048)
	if (kind === 'mermaid') {
		model.convert(id, 'code');
		model.set(id, { lang: 'mermaid' });
		return;
	}
	model.convert(id, kind);
	const view = model.block(id);
	const toggled = view !== undefined && view.toggle === true;
	if (toggled) model.set(id, { toggle: false, open: false });
	// A fresh code block takes the remembered language (offidia's `lastCodeLang`, edit-block-ops.js:19);
	// a block already carrying one keeps it.
	if (kind === 'code' && view !== undefined && view.lang === undefined) {
		const lang = lastCodeLang();
		if (lang !== '') model.set(id, { lang });
	}
}
