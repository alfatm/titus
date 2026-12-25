// The keys of a table cell, offidia's `tblKeydown` (`block-table.js:326-358`), and where a caret entering a table
// lands. Moves of the caret record no step; a key that adds a row is one `structural` step anchored at the caret as
// the key arrived (`cellCaret`). The inline-format chords (Ctrl/⌘+E, Shift+S, Shift+X, Shift+H) toggle in the cell,
// Ctrl/⌘+Shift+E and Enter over a selected equation open an equation's editor, and Ctrl/⌘+K opens the bar's address
// field, as in a text block, each stored in the cell; Ctrl/⌘+Shift+M opens the table's comments, or with words
// selected a comment on them, Escape bringing the caret back to the cell; Ctrl/⌘+D and Ctrl/⌘+Enter do nothing. An
// open keyboard menu (the emoji or mention menu) takes its keys before the cell's own, as in a text block. A Backspace
// right after an auto-replace in the cell takes it back, and any other key ends that chance. Shift+arrow at the
// text's edge starts a range of cells (`table-range.svelte.ts`).

import { menuKeydown } from '#lib/ui/menu-state.svelte';
import { caretRect, focusAtX, onEdgeLine, targetEditable } from './arrows';
import { forgetAutoReplace, toggleInline, undoAutoReplace } from './assist';
import { openChip, selectedChip, texCommand } from './math-chip';
import { DATE_SEL, openDateChip } from './date-chip';
import type { AssistCtx } from './assist';
import { caretOffset, setCaret } from './caret';
import { selectedText } from './comment-range';
import { isCommentKey } from './comments';
import { startLink } from './format-bar.svelte';
import type { PageModel } from './model/page';
import type { PageUndo } from './model/undo';
import type { EditorNav } from './nav';
import { cellCaret, cellKey } from './table-cell';
import { rangeFromCell } from './table-range.svelte';

/** What a cell's keys need: the page, the table, the cell, and its editable. */
export interface CellCtx {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
	/** The table block's id. */
	id: string;
	row: string;
	col: string;
	el: HTMLElement;
}

/** Adds a row at the table's end as one step anchored at the caret, then puts the caret at 0 in its column `col`
 * (the first live column when undefined). Nothing more when the add answered `''` (a limit). */
function addRowAndFocus(ctx: CellCtx, col: string | undefined): void {
	const { model, undo, nav, id } = ctx;
	let row = '';
	undo.structural(cellCaret(id), () => {
		model.editTable(id, (t) => {
			row = t.addRow({});
		});
	});
	if (row === '') return;
	const target = col ?? model.block(id)?.table?.cols[0]?.id;
	if (target === undefined) return;
	nav.focus(cellKey(id, row, target), 0);
}

/** A keydown in a cell's editable; true when handled (and `preventDefault`ed). */
export function cellKeydown(ctx: CellCtx, event: KeyboardEvent): boolean {
	// offidia `edit-keys.js:26`: the composition's keys, Safari's late commit Enter among them, are the IME's.
	if (event.isComposing || event.keyCode === 229) return false;
	// offidia `edit-keys.js:31`, as `blockKeydown`: an open keyboard menu (the emoji or mention menu) takes ↑↓,
	// Enter, Tab and Escape first.
	const menuKey = menuKeydown(event);
	if (menuKey) return true;
	const { model, nav, id, el } = ctx;
	const grid = model.block(id)?.table;
	if (grid === undefined) return false;
	const r = grid.rows.findIndex((row) => row.id === ctx.row);
	const c = grid.cols.findIndex((col) => col.id === ctx.col);
	if (r < 0 || c < 0) return false;
	const width = grid.cols.length;
	const at = r * width + c;
	const cellAt = (i: number): HTMLElement | undefined => {
		const row = grid.rows[Math.floor(i / width)];
		const col = grid.cols[i % width];
		return row === undefined || col === undefined ? undefined : nav.el(cellKey(id, row.id, col.id));
	};
	const mod = event.ctrlKey || event.metaKey;
	const actx: AssistCtx = { model, undo: ctx.undo, nav, id, el, cell: [ctx.row, ctx.col] };
	if (mod && !event.altKey) {
		// offidia `block-table.js:329-336`, as `keys.ts`' inline branch runs them in a text block: the inline-format
		// chords toggle in this cell, Ctrl/⌘+K asks for a link address in the bar's field; Ctrl/⌘+D (a block's
		// duplicate) and Ctrl/⌘+Enter are prevented and do nothing.
		const k = event.key.toLowerCase();
		if (k === 'e' && !event.shiftKey) {
			event.preventDefault();
			toggleInline(actx, 'code');
			return true;
		}
		if (k === 'e' && event.shiftKey) {
			event.preventDefault();
			texCommand(actx); // an equation, as in a text block (D-040)
			return true;
		}
		if (event.shiftKey && (k === 's' || k === 'x')) {
			event.preventDefault();
			toggleInline(actx, 's');
			return true;
		}
		if (event.shiftKey && k === 'h') {
			event.preventDefault();
			toggleInline(actx, 'mark');
			return true;
		}
		if (k === 'k' && !event.shiftKey) {
			event.preventDefault();
			startLink({ model, undo: ctx.undo, nav, blocks: el.closest<HTMLElement>('.blocks') });
			return true;
		}
		// A comment on the words selected in this cell, else the table's comments (D-035); where none can be written the
		// key is the browser's.
		if (isCommentKey(event)) {
			const comments = nav.comments;
			if (comments?.writable() !== true) return false;
			event.preventDefault();
			const picked = selectedText({ model, undo: ctx.undo, nav });
			if (picked !== null) comments.openText(picked);
			else comments.open(id, cellCaret(id));
			return true;
		}
		if ((k === 'd' && !event.shiftKey) || event.key === 'Enter') {
			event.preventDefault();
			return true;
		}
		return false;
	}
	if (mod || event.altKey) return false;
	// offidia `undoAutoText` (edit-autoreplace-emoji.js:42-49), as in a text block: a Backspace right after an
	// auto-replace in this very cell takes it back; any other key ends its chance.
	if (event.key !== 'Backspace') {
		forgetAutoReplace();
	} else {
		const undone = undoAutoReplace(actx);
		if (undone) {
			event.preventDefault();
			return true;
		}
	}
	switch (event.key) {
		case 'Tab': {
			event.preventDefault();
			const next = at + (event.shiftKey ? -1 : 1);
			if (next < 0) return true;
			if (next >= grid.rows.length * width) {
				addRowAndFocus(ctx, undefined);
				return true;
			}
			const row = grid.rows[Math.floor(next / width)];
			const col = grid.cols[next % width];
			nav.focus(cellKey(id, row.id, col.id), 'end');
			return true;
		}
		case 'Enter': {
			if (event.shiftKey) return false; // the browser's line break in the cell
			event.preventDefault();
			// a selected equation opens its editor (D-040), a selected date its popover (D-044), the caret staying in the cell
			const chip = selectedChip(el);
			if (chip !== null) {
				openChip(actx, chip);
				return true;
			}
			const date = selectedChip(el, DATE_SEL);
			if (date !== null) {
				openDateChip(actx, date);
				return true;
			}
			const below = grid.rows[r + 1];
			if (below === undefined) addRowAndFocus(ctx, ctx.col);
			else nav.focus(cellKey(id, below.id, ctx.col), 'end');
			return true;
		}
		case 'ArrowUp':
		case 'ArrowDown': {
			if (event.shiftKey) {
				const ranged = rangeFromCell(ctx, event);
				return ranged;
			}
			const up = event.key === 'ArrowUp';
			const dir = up ? -1 : 1;
			if (!onEdgeLine(el, dir)) return false;
			const x = caretRect()?.left ?? null;
			const row = grid.rows[r + dir];
			const target = row === undefined ? targetEditable(nav, id, dir, x, true) : nav.el(cellKey(id, row.id, ctx.col));
			if (target === undefined) return false;
			event.preventDefault();
			focusAtX(target, x, up);
			return true;
		}
		case 'ArrowLeft':
		case 'ArrowRight': {
			if (event.shiftKey) {
				const ranged = rangeFromCell(ctx, event);
				return ranged;
			}
			const sel = document.getSelection();
			if (sel === null || !sel.isCollapsed) return false;
			const left = event.key === 'ArrowLeft';
			const edge = left ? 0 : (el.textContent ?? '').length;
			if (caretOffset(el) !== edge) return false;
			const dir = left ? -1 : 1;
			const next = at + dir;
			const inside = next >= 0 && next < grid.rows.length * width;
			const target = inside ? cellAt(next) : targetEditable(nav, id, dir, null);
			if (target === undefined) return false;
			event.preventDefault();
			setCaret(target, left ? (target.textContent ?? '').length : 0);
			return true;
		}
		case 'Escape':
			// D-031: Escape in a cell selects the table block, as Escape in a text block selects that block.
			event.preventDefault();
			nav.selection?.select([id]);
			return true;
		default:
			return false;
	}
}

/** The cell editable a caret entering the table `id` lands in, under `scope` (`.blk[data-id="<id>"] .tbl`): coming
 * from above (`dir` 1) the first row, from below (`dir` -1) the last row; there the cell whose box spans `x`
 * horizontally, else the row's first cell (`dir` 1) or last cell (`dir` -1). Undefined when no such table or row is
 * rendered. */
export function tableEntry(scope: HTMLElement, id: string, dir: -1 | 1, x: number | null): HTMLElement | undefined {
	const table = scope.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"] .tbl`);
	if (table === null) return undefined;
	const rows = table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr');
	const row = dir === 1 ? rows[0] : rows[rows.length - 1];
	if (row === undefined) return undefined;
	const cells = Array.from(row.cells);
	if (cells.length === 0) return undefined;
	const under =
		x === null
			? undefined
			: cells.find((cell) => {
					const box = cell.getBoundingClientRect();
					return x >= box.left && x < box.right;
				});
	const cell = under ?? (dir === 1 ? cells[0] : cells[cells.length - 1]);
	return cell.querySelector<HTMLElement>('[data-edit]') ?? undefined;
}
