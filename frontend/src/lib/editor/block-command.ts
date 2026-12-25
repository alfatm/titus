// offidia's block command (ui-block-command.js) over the caret's block until there is a block selection;
// its rows are the block menu's actions (G3A), ranked by the slash menu's rule (D-017) under the filter
// input (G3C's `menu-filter.ts`). *Turn into*, *Actions*, *Text color*, *Background color* — offidia's
// order; *Actions* holds *Comment* where comments can be written (D-035). The picture and file rows (M13)
// and the code rows ride in after *Actions* over a single one of them.

import * as m from '#lib/paraglide/messages.js';
import { openFilterMenu } from '#lib/ui/menu-filter';
import { planPaint, planTurn, restoreAt, runPlan } from './block-actions';
import type { ActionCtx, Plan } from './block-actions';
import { actionRows, commentable, currentKind, turnRows } from './block-menu';
import type { ActionRow } from './block-menu';
import type { BlockSelection } from './block-select.svelte';
import { codeRows } from './code-tools';
import { colorSection } from './color';
import type { KeyCtx } from './keys';
import { mediaRows, mediaTitle } from './media/menu-rows';
import { COLOR_NAMES } from './model/schema';
import type { Restore } from './model/undo';
import { slashMenu } from './slash';
import type { SlashSection } from './slash';

/** The command's sections over `ids` (ui-block-command.js:21-36): *Turn into*, *Actions*, the picture or file
 * rows over a single one of them (M13), the code rows the same way, *Text color*, *Background color*; every
 * row runs its plan as one step restoring `before` (a plan that changes nothing records nothing, as in
 * `block-menu.ts`). */
export function blockCommandSections(
	ctx: ActionCtx,
	ids: readonly string[],
	pageId: string,
	before: Restore
): SlashSection[] {
	const run = (plan: Plan | null): void => {
		if (plan !== null) runPlan(ctx, before, plan);
	};
	const rows = actionRows(ctx, ids, pageId, before);
	const ops = ctx.nav.ops;
	const colors = colorSection((color) => run(planPaint(ctx, ids, color))).rows;
	const media = ids.length === 1 ? mediaRows(ctx, ids[0], before) : [];
	const mediaSection = media.length === 0 ? undefined : mediaTitle(ctx, ids[0]);
	const code = ids.length === 1 ? codeRows(ctx, ids[0], before) : [];
	// offidia's place for the page row (ui-block-menu.js:203): the last of *Turn into*, under its short
	// label. The slash menu's *Turn into* does not offer it: it turns the line the menu is typed in.
	const toPage: ActionRow[] =
		ops === null
			? []
			: [{ item: { ...rows.topage.item, label: m.block_turn_page_short(), hint: undefined }, words: rows.topage.words }];
	return [
		{
			title: m.block_turn_into(),
			rows: [
				...turnRows(currentKind(ctx, ids), (kind) => run(planTurn(ctx, ids, kind))),
				...toPage
			]
		},
		{
			title: m.block_section_actions(),
			rows: [
				rows.delete,
				rows.duplicate,
				rows.up,
				rows.down,
				...(commentable(ctx) ? [rows.comment] : []),
				rows.link,
				...(ops === null ? [] : [rows.moveto])
			]
		},
		...(mediaSection === undefined ? [] : [{ title: mediaSection, rows: media }]),
		...(code.length === 0 ? [] : [{ title: m.code_section(), rows: code }]),
		{ title: m.color_hint_text(), rows: colors.slice(0, COLOR_NAMES.length + 1) },
		{ title: m.color_hint_background(), rows: colors.slice(COLOR_NAMES.length + 1) }
	];
}

/** Ctrl+/ or Cmd+/, on any layout. */
export function isCommandKey(event: KeyboardEvent): boolean {
	return (event.ctrlKey || event.metaKey) && !event.altKey && (event.code === 'Slash' || event.key === '/');
}

/** Ctrl+/ in block `ctx.id`'s editable: the command over that block. */
export function openBlockCommand(ctx: KeyCtx): void {
	const { model, undo, nav, id, el } = ctx;
	const row = el.closest<HTMLElement>('.blk');
	if (row === null || model.block(id) === undefined) return;
	const actx: ActionCtx = { model, undo, nav };
	const before = restoreAt(actx, id);
	const sections = blockCommandSections(actx, [id], nav.pageId, before);
	row.setAttribute('data-picked', '');
	openFilterMenu({
		under: row.getBoundingClientRect(),
		placeholder: m.block_command_placeholder(),
		label: m.block_command_label(),
		entries: (query) => slashMenu(query, sections),
		closeKey: isCommandKey,
		onClose: () => {
			row.removeAttribute('data-picked');
			// The caret goes back where it was (ui-block-command.js:44-49); a picked row's action then
			// runs and puts it where its plan says.
			if (before !== null && 'caret' in before) nav.focus(before.caret.id, before.caret.offset);
		}
	});
}

/** Ctrl+/ while a block selection stands: the command over `sel.heads()`, placed under the row the focus
 * stands on (`row`, the selection's focus row); the selection is kept at the undo point, and on close the
 * sink takes the focus back while the selection still stands. A picked row's action then runs in a
 * microtask and puts the caret where its plan says. */
export function openSelectionCommand(ctx: ActionCtx, sel: BlockSelection, row: HTMLElement | null): void {
	const before: Restore = { selection: [...sel.ids] };
	const sections = blockCommandSections(ctx, sel.heads(), ctx.nav.pageId, before);
	openFilterMenu({
		under: row?.getBoundingClientRect() ?? new DOMRect(),
		placeholder: m.block_command_placeholder(),
		label: m.block_command_label(),
		entries: (query) => slashMenu(query, sections),
		closeKey: isCommandKey,
		onClose: () => {
			if (sel.active) sel.select(sel.ids);
		}
	});
}
