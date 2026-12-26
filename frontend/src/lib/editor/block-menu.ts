// offidia's block menu (ui-block-menu.js:2-30) over the actions of `block-actions.ts`, for the gutter's
// `⋮⋮` (G3B); its rows carry the words the Ctrl+/ filter (G3C) and the slash menu (G3D) rank them by.
// *Comment* stands where comments can be written (D-035); the per-type rows come with their lanes.

import { ArrowDown, ArrowUp, ArrowUpRight, Copy, CornerUpRight, FileText, Link, MessageSquare, Palette, Sigma, Trash2 } from '@lucide/svelte';
import * as m from '#lib/paraglide/messages.js';
import { copyText } from '#lib/ui/clipboard';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { copyBlockLink, oneRun, planDelete, planDuplicate, planMove, planMoveRange, planPaint, planTurn, runPlan } from './block-actions';
import type { ActionCtx, Plan } from './block-actions';
import { codeRows } from './code-tools';
import { colorEntries } from './color';
import { kindOf, TURN_ITEMS } from './kinds';
import { openHref } from './link';
import { openTexBlock } from './math-chip';
import type { SlashKind } from './kinds';
import { mediaRows, mediaTitle } from './media/menu-rows';
import { openMoveTo } from './move-to';
import type { Restore } from './model/undo';
import { optionEntries } from './table-menu';
import { turnIntoPage } from './turn-page';

/** A row with the words a filter finds it by, in English and Russian whatever the interface language. */
export interface ActionRow {
	item: MenuItemData;
	words: readonly string[];
}

/** The actions with a row of their own. */
export type ActionName = 'delete' | 'duplicate' | 'up' | 'down' | 'comment' | 'link' | 'moveto' | 'topage';

/** The words each action is typed as (Notion's command names among them), and those every turn row adds. */
export const ACTION_WORDS: Readonly<Record<ActionName | 'turn', readonly string[]>> = {
	delete: ['delete', 'remove', 'удалить', 'убрать'],
	duplicate: ['duplicate', 'copy', 'дублировать', 'копия', 'дубликат'],
	up: ['move up', 'up', 'вверх', 'переместить вверх'],
	down: ['move down', 'down', 'вниз', 'переместить вниз'],
	comment: ['comment', 'comments', 'комментарий', 'комментировать', 'обсудить'],
	link: ['link', 'copy link', 'ссылка', 'копировать ссылку'],
	moveto: ['move to', 'moveto', 'move', 'переместить', 'перенести'],
	topage: ['page', 'turn into page', 'subpage', 'страница', 'в страницу'],
	turn: ['turn', 'turn into', 'convert', 'преобразовать', 'превратить']
};

/** The look of action `name`'s row (label, icon, hint, red for Delete), running `action`: shared by the block
 * menu, Ctrl+/ (G3C) and the slash menu's *Actions* (G3D), which run the action their own way. */
export function actionItem(name: ActionName, action: () => void): MenuItemData {
	switch (name) {
		case 'delete':
			return { label: m.block_delete(), icon: Trash2, hint: 'Delete', danger: true, action };
		case 'duplicate':
			return { label: m.block_duplicate(), icon: Copy, hint: 'Ctrl+D', action };
		case 'up':
			return { label: m.block_move_up(), icon: ArrowUp, hint: 'Ctrl+Shift+↑', action };
		case 'down':
			return { label: m.block_move_down(), icon: ArrowDown, hint: 'Ctrl+Shift+↓', action };
		case 'comment':
			return { label: m.block_comment(), icon: MessageSquare, hint: 'Ctrl+Shift+M', action };
		case 'link':
			return { label: m.block_copy_link(), icon: Link, action };
		case 'moveto':
			return { label: m.block_move_to(), icon: CornerUpRight, hint: m.block_move_to_hint(), action };
		case 'topage':
			return {
				label: m.block_turn_into_page(),
				icon: FileText,
				hint: m.block_turn_into_page_hint(),
				action
			};
	}
}

/** A plan that changes nothing records nothing. */
function run(ctx: ActionCtx, before: Restore, plan: Plan | null): void {
	if (plan !== null) runPlan(ctx, before, plan);
}

/** The action rows over `ids` (offidia ui-block-menu.js:12-19): each runs its plan as one step restoring `before`.
 * Move up / down move one block with the caret following when `before` holds it in that block, and several by
 * `planMoveRange`, as Ctrl+Shift+↑↓ does; a selection that is not one run of the page moves nothing, and its two
 * rows stand disabled. *Comment* opens `ids[0]`'s comments, closed by a key back to `before`. */
export function actionRows(
	ctx: ActionCtx,
	ids: readonly string[],
	pageId: string,
	before: Restore
): Readonly<Record<ActionName, ActionRow>> {
	const at = before !== null && 'caret' in before && before.caret.id === ids[0] ? before.caret.offset : null;
	const row = (name: ActionName, action: () => void): ActionRow => ({
		item: actionItem(name, action),
		words: ACTION_WORDS[name]
	});
	const many = ids.length > 1;
	const move = (name: 'up' | 'down', dir: 1 | -1): ActionRow => {
		if (!many) return row(name, () => run(ctx, before, planMove(ctx, ids[0], dir, at)));
		const moved = row(name, () => run(ctx, before, planMoveRange(ctx, ids, dir)));
		return oneRun(ctx.model, ids) ? moved : { ...moved, item: { ...moved.item, disabled: true } };
	};
	return {
		delete: row('delete', () => run(ctx, before, planDelete(ctx, ids))),
		duplicate: row('duplicate', () => run(ctx, before, planDuplicate(ctx, ids))),
		up: move('up', -1),
		down: move('down', 1),
		comment: row('comment', () => ctx.nav.comments?.open(ids[0], before)),
		link: row('link', () => copyBlockLink(pageId, ids[0])),
		moveto: row('moveto', () => openMoveTo(ctx, ids, before)),
		topage: row('topage', () => void turnIntoPage(ctx, ids[0], before))
	};
}

/** Whether the editor offers *Comment*: it shows comments and one can be written now (D-035). */
export function commentable(ctx: ActionCtx): boolean {
	return ctx.nav.comments?.writable() === true;
}

/** The kind the turn list marks for `ids`: a single live block's `kindOf`, else undefined. */
export function currentKind(ctx: ActionCtx, ids: readonly string[]): SlashKind | undefined {
	const view = ids.length === 1 ? ctx.model.block(ids[0]) : undefined;
	return view === undefined ? undefined : kindOf(view);
}

/** The *Turn into* rows (ui-block-menu.js:7-9): the fifteen kinds of `TURN_ITEMS`, `current` checked, each
 * running `apply(kind)`; each row's words are its kind's keywords, the kind and `ACTION_WORDS.turn`. */
export function turnRows(current: SlashKind | undefined, apply: (kind: SlashKind) => void): ActionRow[] {
	return TURN_ITEMS.map((item) => ({
		item: {
			label: item.label(),
			icon: item.icon,
			checked: current === item.kind,
			action: () => apply(item.kind)
		},
		words: [...item.keywords.split(' '), item.kind, ...ACTION_WORDS.turn]
	}));
}

/** The block menu over `ids`: Delete, Duplicate, Move up, Move down, Color (the colour submenu), Comment (where
 * comments can be written, D-035), Copy link to block, Move to and Turn into page (when the editor can reach other
 * pages), the picture or file rows over a single one of them in a section of their own (M13), the code rows the same
 * way (their section stands where the media one does — a block is one type, so the two never meet), over a single
 * equation block *Edit equation* (offidia's registered extra), opening its editor as a click on it does, then *Turn
 * into* and its rows. Over a single table the *Turn into* section and its rows give way to *Table options*
 * (`optionEntries`): a table is turned into nothing (D-031). Over a single database block (D-056) they give way to its
 * database's rows, *Open as page* and *Copy link to database*, and *Turn into page* stands out: a database block is
 * turned into nothing either. */
export function blockMenuEntries(ctx: ActionCtx, ids: readonly string[], pageId: string, before: Restore): MenuEntry[] {
	const rows = actionRows(ctx, ids, pageId, before);
	const ops = ctx.nav.ops;
	const one = ids.length === 1 ? ctx.model.block(ids[0]) : undefined;
	const table = one?.type === 'table';
	const database = one?.type === 'database' ? (one.page ?? null) : undefined;
	const turn = turnRows(currentKind(ctx, ids), (kind) => run(ctx, before, planTurn(ctx, ids, kind)));
	const tail: MenuEntry[] = table
		? optionEntries(ctx, ids[0], before)
		: database !== undefined
			? databaseEntries(database)
			: [{ section: m.block_turn_into() }, ...turn.map((row) => row.item)];
	const media = ids.length === 1 ? mediaRows(ctx, ids[0], before) : [];
	const mediaSection = media.length === 0 ? undefined : mediaTitle(ctx, ids[0]);
	const code = ids.length === 1 ? codeRows(ctx, ids[0], before) : [];
	const equation: MenuEntry[] =
		ids.length === 1 && ctx.model.block(ids[0])?.type === 'equation'
			? [{ label: m.equation_block_edit(), icon: Sigma, action: () => void openTexBlock(ids[0]) }]
			: [];
	return [
		rows.delete.item,
		rows.duplicate.item,
		rows.up.item,
		rows.down.item,
		{
			label: m.color_section(),
			icon: Palette,
			hint: m.block_color_hint(),
			submenu: colorEntries((color) => run(ctx, before, planPaint(ctx, ids, color)))
		},
		...(commentable(ctx) ? [rows.comment.item] : []),
		rows.link.item,
		...(ops === null ? [] : [rows.moveto.item, ...(database === undefined ? [rows.topage.item] : [])]),
		...(mediaSection === undefined ? [] : [{ section: mediaSection }, ...media.map((row) => row.item)]),
		...(code.length === 0 ? [] : [{ section: m.code_section() }, ...code.map((row) => row.item)]),
		...equation,
		...tail
	];
}

/** A database block's own rows, under its section: *Open as page* opens the database's page here, *Copy link to
 * database* copies its address; none for a block that names no database. */
function databaseEntries(page: string | null): MenuEntry[] {
	if (page === null) return [];
	return [
		{ section: m.slash_section_database() },
		{ label: m.block_db_open(), icon: ArrowUpRight, action: () => openHref('#p/' + page) },
		{
			label: m.block_db_copy_link(),
			icon: Link,
			action: () => void copyText(`${location.origin}/p/${page}`, m.toast_link_copied())
		}
	];
}
