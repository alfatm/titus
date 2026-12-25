// One table cell's editable (D-031): the cell's `Y.Text` read and written through `TextSync` exactly as a block's
// text is, its input running the same menus and typing assists as a block's through `afterInput` (`text-input.ts`),
// one observer per table re-reading the cells a change from elsewhere touched, a cell's paste (a grid written from it,
// the rest as one line at its caret), and the `+` bars.

import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';
import { dropZwsp } from './assist';
import { pasteBlockMention } from './block-mention';
import { caretOffset } from './caret';
import { closeEmojiIn } from './emoji-menu';
import { markedPaste } from './mark-clip';
import { texSpanHtml } from './math-chip';
import { insertFiles } from './media/insert';
import { pastedFiles } from './media/paste';
import { closeMentionIn } from './mention';
import type { MarkFilter } from './model/comment-marks';
import { escHtml } from './model/html';
import type { PageModel } from './model/page';
import { htmlToText, sanitizeInline } from './model/sanitize';
import type { NewBlock } from './model/schema';
import type { PageUndo, Restore } from './model/undo';
import type { EditorNav } from './nav';
import { lookupOf } from './page-ops';
import { clipTooLarge, PASTE_MAX_BYTES, refusePaste } from './paste-blocks';
import { readPaste } from './paste-html';
import { clipGrid, putGrid } from './table-clip';
import { cellKeydown } from './table-keys';
import { sinkOf } from './table-range.svelte';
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

/** Whether the input now running is a cell's one-line paste (`cellPaste`): written as a step of its own. */
let pasting = false;

/** The text of cell (`row`, `col`) of table `id`: shown as `{ kind: 'rich', html: model.cell(...) }`, undefined when
 * `model.cell` is; the caret `{ caret: { id, offset, cell: [row, col] } }`; a keystroke through
 * `undo.typingCell(id, row, col, next, before)`; a format input, or a one-line paste (`pasting`), as
 * `model.makeCell(id, row, col)` first — outside the step, so the making stays `CROSSING` and no undo takes the cell
 * away — then `undo.structural(before, () => model.setCell(id, row, col, next))`, so one Ctrl+Z takes it back alone. */
export function cellTarget(model: PageModel, undo: PageUndo, id: string, row: string, col: string): TextTarget {
	return {
		shown: () => {
			const html = model.cell(id, row, col);
			return html === undefined ? undefined : { kind: 'rich', html };
		},
		caretAt: (offset) => ({ caret: { id, offset, cell: [row, col] } }),
		write: (next, before, format) => {
			if (!format && !pasting) {
				undo.typingCell(id, row, col, next, before);
				return;
			}
			const exists = model.makeCell(id, row, col);
			if (exists) undo.structural(before, () => model.setCell(id, row, col, next));
		},
		delta: () => model.textDelta(id, [row, col])
	};
}

/** A pasted block's inline HTML: a table's non-empty cells joined by a space, a code block's text escaped, an
 * equation block's TeX an equation inside the text (D-040), else its `html`; a colour the whole block carried wraps it
 * back as a coloured span. */
function blockInline(b: NewBlock): string {
	let html: string;
	if (b.type === 'table') {
		html = (b.table?.rows ?? [])
			.flatMap((row) => row.cells.map((cell) => cell.html))
			.filter((cell) => htmlToText(cell).trim() !== '')
			.join(' ');
	} else if (b.type === 'code') {
		html = escHtml(b.text ?? '');
	} else if (b.type === 'equation') {
		const tex = (b.text ?? '').trim();
		html = tex === '' ? '' : texSpanHtml(tex);
	} else {
		html = b.html ?? '';
	}
	return b.color === undefined || html === '' ? html : `<span data-color="${escHtml(b.color)}">${html}</span>`;
}

/** What a paste into a cell types at its caret, one line of inline HTML: the clipboard read by `paste-html.ts`'s
 * `readPaste` (its HTML walk keeps the inline marks, drops scripts, reads a code editor's HTML as its text), each
 * block's inline HTML joined to the next by one space and every line break one space, sanitised; else its plain text
 * with each line break and the blanks around it one space, escaped. `''` for nothing. A comment's mark goes unless
 * `keep` lets it stay (`readPaste`); HTML holding one, which `readPaste` answers as plain text (a copy from a page:
 * `white-space: pre-wrap`), is typed sanitised, its marks through `keep` (`markedPaste`). */
function pastedInline(dt: DataTransfer, keep: MarkFilter | undefined): string {
	const read = readPaste(dt, keep);
	if (read === null) return '';
	if ('blocks' in read) {
		const joined = read.blocks
			.map(blockInline)
			.filter((html) => html !== '')
			.join(' ');
		return sanitizeInline(oneLine(joined));
	}
	// HTML holding a comment's mark is never left as plain text: its marks go through `keep` (D-035)
	const html = dt.getData('text/html');
	if (html.includes('data-comment')) return markedPaste(oneLine(html), keep);
	return escHtml(read.text.replace(/\r\n?/g, '\n').replace(/\s*\n\s*/g, ' '));
}

/** `html` on one line: every line break one space. */
function oneLine(html: string): string {
	return html.replace(/<br\s*\/?>/gi, ' ').replace(/\s*(?:\r\n?|\n)\s*/g, ' ');
}

/** A paste into cell (`row`, `col`) of `host`'s table (offidia's `tblPasteIntoCell`, import-html-blocks.js:336-351),
 * in order: past one edit's bytes → refused; a grid of two cells or more (`clipGrid`, not loose) → written from this
 * cell (`putGrid`), the range then over it, a refusal toasted; files with no text → blocks right after the table, at
 * its indent; a block's address of this workspace → its chip (`pasteBlockMention`, one step); anything else →
 * `pastedInline` typed at the caret by `insertHTML`, the cell's own input path writing it as a step of its own, which
 * joins neither the typing before it nor the typing after. Every case but a cell no longer live is prevented. */
function cellPaste(node: HTMLElement, host: CellHost, row: string, col: string, event: ClipboardEvent): void {
	const dt = event.clipboardData;
	const view = host.model.block(host.id);
	const r = view?.table?.rows.findIndex((one) => one.id === row) ?? -1;
	const c = view?.table?.cols.findIndex((one) => one.id === col) ?? -1;
	if (dt === null || view === undefined || r < 0 || c < 0) return;
	if (clipTooLarge(dt)) {
		refusePaste(event);
		return;
	}
	const before: Restore = { caret: { id: host.id, offset: caretOffset(node), cell: [row, col] } };
	// which marks may stay is asked once, before the page changes (D-035)
	const keep = host.nav.comments?.pasteMarks();
	const grid = clipGrid(dt, false, keep);
	if (grid !== null && grid.reduce((n, line) => n + line.length, 0) >= 2) {
		event.preventDefault();
		const put = putGrid(host, sinkOf(node), [r, c], grid, null, before);
		if (!put) toast(m.toast_paste_too_large());
		return;
	}
	const files = pastedFiles(dt);
	if (files.length > 0 && dt.getData('text/plain') === '') {
		event.preventDefault();
		void insertFiles({ model: host.model, undo: host.undo }, files, { at: { after: host.id }, indent: view.indent }, before);
		return;
	}
	// a block's address becomes its chip, as in a block's text (D-031, D-034)
	const chip = pasteBlockMention(
		{ model: host.model, undo: host.undo, nav: host.nav, id: host.id, el: node, cell: [row, col] },
		event
	);
	if (chip) return;
	event.preventDefault();
	const html = pastedInline(dt, keep);
	// the plain-text check above does not see the marks and links kept here, nor a clipboard holding only HTML
	const bytes = new TextEncoder().encode(html).length;
	if (bytes > PASTE_MAX_BYTES) {
		refusePaste(event);
		return;
	}
	if (html === '') return;
	// the browser's `input` runs inside the command, so the flag is up exactly while the cell writes the paste
	pasting = true;
	try {
		document.execCommand('insertHTML', false, html);
	} finally {
		pasting = false;
	}
}

/**
 * The Svelte action of a cell editable. Makes `new TextSync(cellTarget(...), { readonly: host.readonly, pages: () =>
 * host.nav.ops?.pages(), blocks: … host.nav.ops?.block, people: … host.nav.ops?.people })` and `fill`s the node. Read-only: the fill marks the characters changed since `params.before`
 * (the cell's text in the version before, the history's preview), and nothing more. Otherwise `before` is ignored;
 * it registers in `host.cells` and listens on the node as `Block.svelte` does on its `.txt`: `beforeinput` → `sync.beforeInput(node, event)`;
 * `input` → `dropZwsp()` unless `event.isComposing`, `sync.write(node, event.inputType ?? '')`, then `afterInput`
 * (`text-input.ts`) as a `cell` — the emoji and mention menus, inline Markdown, auto-replace, then `sync.verify`;
 * `compositionstart` → `sync.compositionStart()`; `compositionend` → `sync.compositionEnd(node)`, and `focusout` →
 * `sync.blur(node)` for a composition the browser ended without one; `keydown` → `cellKeydown` (`table-keys.ts`);
 * `paste` → `cellPaste`: a grid of two cells or more writes from this cell, files go after the table, anything else
 * goes in at the caret as one line of inline HTML. With `host.nav.ops` it repaints the chips on a fresh tree answer
 * (`ops.watchPages(() => sync.paint(node))`) and on a fresh block answer (`ops.watchBlocks`), and with `host.nav.comments`
 * when the lit marks change (`watchTexts`), read-only or not. `destroy` undoes all of it and closes a menu listening in this cell
 * (`closeEmojiIn`, `closeMentionIn` with its key).
 */
export function tableCell(
	node: HTMLElement,
	params: { host: CellHost; row: string; col: string; before?: string }
): { destroy(): void } {
	const { host, row, col } = params;
	const sync = new TextSync(cellTarget(host.model, host.undo, host.id, row, col), {
		readonly: host.readonly,
		pages: () => host.nav.ops?.pages(),
		page: lookupOf(host.nav.ops),
		blocks: (p, b) => host.nav.ops?.block?.(p, b),
		people: () => host.nav.ops?.people?.(),
		openTexts: () => host.nav.comments?.openTexts()
	});
	sync.fill(node, host.readonly ? params.before : undefined);
	// A thread resolved or reopened lights its words or puts them out, and a fresh answer changes what the chips show,
	// in a read-only page too (the trash).
	const ops = host.nav.ops;
	const stopPages = ops?.watchPages(() => sync.paint(node));
	const stopBlocks = ops?.watchBlocks?.(() => sync.paint(node));
	const stopTexts = host.nav.comments?.watchTexts(() => sync.paint(node));
	const stopPaint = (): void => {
		stopPages?.();
		stopBlocks?.();
		stopTexts?.();
	};
	if (host.readonly) return { destroy: stopPaint };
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
	const onCompositionStart = (): void => sync.compositionStart();
	const onCompositionEnd = (): void => sync.compositionEnd(node);
	const onFocusOut = (): void => sync.blur(node);
	const onKeydown = (event: KeyboardEvent): void => {
		cellKeydown({ model: host.model, undo: host.undo, nav: host.nav, id: host.id, row, col, el: node }, event);
	};
	const onPaste = (event: ClipboardEvent): void => cellPaste(node, host, row, col, event);
	node.addEventListener('beforeinput', onBeforeInput);
	node.addEventListener('input', onInput);
	node.addEventListener('compositionstart', onCompositionStart);
	node.addEventListener('compositionend', onCompositionEnd);
	node.addEventListener('focusout', onFocusOut);
	node.addEventListener('keydown', onKeydown);
	node.addEventListener('paste', onPaste);
	return {
		destroy: () => {
			host.cells.delete(node);
			node.removeEventListener('beforeinput', onBeforeInput);
			node.removeEventListener('input', onInput);
			node.removeEventListener('compositionstart', onCompositionStart);
			node.removeEventListener('compositionend', onCompositionEnd);
			node.removeEventListener('focusout', onFocusOut);
			node.removeEventListener('keydown', onKeydown);
			node.removeEventListener('paste', onPaste);
			stopPaint();
			const key = cellKey(host.id, row, col);
			closeEmojiIn(key);
			closeMentionIn(key);
		}
	};
}

/** After any change to the table: each mounted cell runs `sync.verify(node)` — it re-reads its text, the caret kept
 * after the same character, only when its DOM shows other than what is stored; a cell with a composition open holds
 * a change to its own text back until the composition ends, and is otherwise left alone. A cell whose own write is running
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
 * each adding what it can: at the column limit the corner adds the row alone, at the row limit the column alone, so
 * the step's Ctrl+Z takes back exactly what was seen added; at both limits nothing is written and no step recorded.
 * Then the caret at 0 in the new row's first live column when a row was added, else in the first live row's new
 * column, through `host.nav.focus(cellKey(...), 0)`; nothing when nothing was added. */
export function addFromBar(host: CellHost, kind: 'row' | 'col' | 'both'): void {
	const { model, undo, nav, id } = host;
	let row = '';
	let col = '';
	undo.structural(cellCaret(id), () => {
		model.editTable(id, (table) => {
			if (kind !== 'row') col = table.addCol({});
			if (kind !== 'col') row = table.addRow({});
		});
	});
	if (row === '' && col === '') return;
	const grid = model.block(id)?.table;
	if (grid === undefined) return;
	const focusRow = row !== '' ? row : grid.rows[0]?.id;
	const focusCol = row !== '' ? grid.cols[0]?.id : col;
	if (focusRow === undefined || focusCol === undefined) return;
	nav.focus(cellKey(id, focusRow, focusCol), 0);
}
