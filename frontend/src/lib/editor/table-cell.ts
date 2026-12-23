// One table cell's editable (D-031): the cell's `Y.Text` read and written through `TextSync` exactly as a block's
// text is, its input running the same menus and typing assists as a block's through `afterInput` (`text-input.ts`),
// one observer per table re-reading the cells a change from elsewhere touched, and the `+` bars.

import { dropZwsp } from './assist';
import { caretOffset } from './caret';
import { closeEmojiIn } from './emoji-menu';
import { closeMentionIn } from './mention';
import type { PageModel } from './model/page';
import type { PageUndo, Restore } from './model/undo';
import type { EditorNav } from './nav';
import { cellKeydown } from './table-keys';
import { afterInput } from './text-input';
import type { TextTarget } from './text-sync';
import { TextSync } from './text-sync';

/** The `data-edit` key of a cell's editable, and its undo run key in `PageUndo.typingCell`: block ids are UUIDs and
 * row and column ids base62, so the colons cannot clash. */
export function cellKey(id: string, row: string, col: string): string {
	return `${id}:${row}:${col}`;
}

/** What the cells of one table share: the page, the table's id, and the cells mounted now. */
export interface CellHost {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
	/** The table block's id. */
	id: string;
	readonly: boolean;
	/** Each mounted cell's editable and its typing path: a cell adds itself on mount and leaves on destroy. */
	cells: Map<HTMLElement, TextSync>;
}

/** The text of cell (`row`, `col`) of table `id`: shown as `{ kind: 'rich', html: model.cell(...) }`, undefined when
 * `model.cell` is; the caret `{ caret: { id, offset, cell: [row, col] } }`; a keystroke through
 * `undo.typingCell(id, row, col, next, before)`; a format input as `model.makeCell(id, row, col)` first — outside the
 * step, so the making stays `CROSSING` and no undo takes the cell away — then
 * `undo.structural(before, () => model.setCell(id, row, col, next))`. */
export function cellTarget(model: PageModel, undo: PageUndo, id: string, row: string, col: string): TextTarget {
	return {
		shown: () => {
			const html = model.cell(id, row, col);
			return html === undefined ? undefined : { kind: 'rich', html };
		},
		caretAt: (offset) => ({ caret: { id, offset, cell: [row, col] } }),
		write: (next, before, format) => {
			if (!format) {
				undo.typingCell(id, row, col, next, before);
				return;
			}
			const exists = model.makeCell(id, row, col);
			if (exists) undo.structural(before, () => model.setCell(id, row, col, next));
		}
	};
}

/**
 * The Svelte action of a cell editable. Makes `new TextSync(cellTarget(...), { readonly: host.readonly, pages: () =>
 * host.nav.ops?.pages() })` and `fill`s the node. Read-only: nothing more. Otherwise it registers in `host.cells` and
 * listens on the node as `Block.svelte` does on its `.txt`: `beforeinput` → `sync.beforeInput(node, event)`;
 * `input` → `dropZwsp()` unless `event.isComposing`, `sync.write(node, event.inputType ?? '')`, then `afterInput`
 * (`text-input.ts`) as a `cell` — the emoji and mention menus, inline Markdown, auto-replace, then `sync.verify`;
 * `compositionend` → `sync.write(node, '')` then `sync.verify(node)`; `keydown` → `cellKeydown` (`table-keys.ts`). With
 * `host.nav.ops` it repaints the chips on a fresh tree answer (`ops.watchPages(() => sync.paint(node))`). `destroy`
 * undoes all of it and closes a menu listening in this cell (`closeEmojiIn`, `closeMentionIn` with its key).
 */
export function tableCell(node: HTMLElement, params: { host: CellHost; row: string; col: string }): { destroy(): void } {
	const { host, row, col } = params;
	const sync = new TextSync(cellTarget(host.model, host.undo, host.id, row, col), {
		readonly: host.readonly,
		pages: () => host.nav.ops?.pages()
	});
	sync.fill(node);
	if (host.readonly) return { destroy: () => {} };
	host.cells.set(node, sync);
	const onBeforeInput = (event: Event): void => sync.beforeInput(node, event as InputEvent);
	const onInput = (event: Event): void => {
		const input = event as InputEvent;
		// The inline markdown's U+200B holder goes out before the read, as in a block (mid-composition the DOM is
		// the IME's).
		if (!input.isComposing) dropZwsp();
		sync.write(node, input.inputType ?? '');
		afterInput(
			{ model: host.model, undo: host.undo, nav: host.nav, id: host.id, el: node, cell: [row, col] },
			sync,
			input,
			'cell'
		);
	};
	const onCompositionEnd = (): void => {
		sync.write(node, '');
		sync.verify(node);
	};
	const onKeydown = (event: KeyboardEvent): void => {
		cellKeydown({ model: host.model, undo: host.undo, nav: host.nav, id: host.id, row, col, el: node }, event);
	};
	node.addEventListener('beforeinput', onBeforeInput);
	node.addEventListener('input', onInput);
	node.addEventListener('compositionend', onCompositionEnd);
	node.addEventListener('keydown', onKeydown);
	const ops = host.nav.ops;
	const stopPages = ops === null ? undefined : ops.watchPages(() => sync.paint(node));
	return {
		destroy: () => {
			host.cells.delete(node);
			node.removeEventListener('beforeinput', onBeforeInput);
			node.removeEventListener('input', onInput);
			node.removeEventListener('compositionend', onCompositionEnd);
			node.removeEventListener('keydown', onKeydown);
			stopPages?.();
			const key = cellKey(host.id, row, col);
			closeEmojiIn(key);
			closeMentionIn(key);
		}
	};
}

/** After any change to the table: each mounted cell runs `sync.verify(node)` — it re-reads its text, the caret kept
 * after the same character, only when its DOM shows other than what is stored. A cell whose own write is running
 * (`sync.selfEdit`) is skipped whatever the origin: its first keystroke into a crossing cell runs a `CROSSING` making
 * before its `LOCAL` write, and a re-read between the two would drop the keystroke from the DOM and the caret to 0.
 * A cell it re-read closes the emoji or mention menu listening in it (`closeEmojiIn`, `closeMentionIn` with the
 * cell's `data-edit` key): the offset the menu holds may no longer point at its trigger. A change to another cell
 * of the table leaves that menu open. */
export function syncCells(host: CellHost): void {
	for (const [node, sync] of host.cells) {
		if (sync.selfEdit) continue;
		const rewrote = sync.verify(node);
		if (!rewrote) continue;
		const key = node.dataset.edit ?? '';
		closeEmojiIn(key);
		closeMentionIn(key);
	}
}

/** The caret as a `Restore` when the focused element is a cell editable of table `id` (`data-table` equal to `id`):
 * `{ caret: { id, offset: caretOffset(el), cell: [el.dataset.row, el.dataset.col] } }`; else null. */
export function cellCaret(id: string): Restore {
	const el = document.activeElement;
	if (!(el instanceof HTMLElement) || el.dataset.table !== id) return null;
	const row = el.dataset.row;
	const col = el.dataset.col;
	if (row === undefined || col === undefined) return null;
	return { caret: { id, offset: caretOffset(el), cell: [row, col] } };
}

/** A `+` bar's click: one `undo.structural(cellCaret(host.id), …)` step running `model.editTable` — `col`:
 * `addCol({})`; `row`: `addRow({})`; `both`: `addCol({})` then `addRow({})` (the new row gets the new column's cell),
 * both or nothing — no row when the column answered `''`, and the new column removed again in the same step when the
 * row answered `''` (a limit). Then the caret at 0 in the new row's first live column (`row`, `both`) or the first
 * live row's new column (`col`), through `host.nav.focus(cellKey(...), 0)`; nothing when an add answered `''`. */
export function addFromBar(host: CellHost, kind: 'row' | 'col' | 'both'): void {
	const { model, undo, nav, id } = host;
	let row = '';
	let col = '';
	undo.structural(cellCaret(id), () => {
		model.editTable(id, (table) => {
			if (kind !== 'row') col = table.addCol({});
			if (kind === 'col' || (kind === 'both' && col === '')) return;
			row = table.addRow({});
			if (kind === 'both' && row === '') table.removeCol(col);
		});
	});
	if ((kind !== 'row' && col === '') || (kind !== 'col' && row === '')) return;
	const grid = model.block(id)?.table;
	if (grid === undefined) return;
	const focusRow = kind === 'col' ? grid.rows[0]?.id : row;
	const focusCol = kind === 'col' ? col : grid.cols[0]?.id;
	if (focusRow === undefined || focusCol === undefined) return;
	nav.focus(cellKey(id, focusRow, focusCol), 0);
}
