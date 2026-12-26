// Cells on the clipboard, both ways, and a paste read whole before anything is written: the table's range and a row's
// value on its page paste through here. A copy writes tab-separated text, a cell holding a tab or a line break quoted
// as spreadsheets quote it, and an HTML table; a paste reads an HTML table, else tab-separated text, else the text as
// one value. Every cell is read as its type reads it (`parseValue`) before one is written: the options named are made
// first, what cannot be read is named in one message, the rest written.

import * as m from '#lib/paraglide/messages.js';
import type { DatabaseEdit } from '../edit';
import type { PickRule } from '../sub-items';
import { isComputed } from '../types';
import type { Field, Option, Property, ReadWords, Value } from '../types';
import { parseValue, rowsNamed, sameValue } from '../values';
import { nextOptionColor, typedCell } from './cell-ask';
import { fieldName, typeLabel } from './labels';

/** Cells as text: rows of cells, a row possibly shorter than another. */
export type Grid = string[][];

// ---- Writing ---------------------------------------------------------------------------------------------------------

/** A cell as a spreadsheet writes it in tab-separated text: quoted, its quotes doubled, when it holds a tab or a line
 * break or begins with a quote. */
function tsvCell(text: string): string {
	return /[\t\r\n]/.test(text) || text.startsWith('"') ? `"${text.replace(/"/g, '""')}"` : text;
}

/** `grid` as tab-separated text. */
export function writeTsv(grid: Grid): string {
	return grid.map((cells) => cells.map(tsvCell).join('\t')).join('\n');
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** `grid` as an HTML table, a line break a `<br>`. */
export function writeHtml(grid: Grid): string {
	const cell = (text: string): string => `<td>${escapeHtml(text).replace(/\r\n|\r|\n/g, '<br>')}</td>`;
	return `<table>${grid.map((cells) => `<tr>${cells.map(cell).join('')}</tr>`).join('')}</table>`;
}

// ---- Reading ---------------------------------------------------------------------------------------------------------

/** Tab-separated text as cells: a cell that begins with a quote is quoted (tabs, line breaks and `""` inside); one line
 * break at the end is no row. */
export function readTsv(text: string): Grid {
	const rows: Grid = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	const body = text.replace(/\r\n?$|\n$/, '');
	for (let i = 0; i < body.length; i++) {
		const c = body.charAt(i);
		if (quoted) {
			if (c !== '"') cell += c;
			else if (body.charAt(i + 1) === '"') {
				cell += '"';
				i++;
			} else quoted = false;
		} else if (c === '"' && cell === '') quoted = true;
		else if (c === '\t') {
			row.push(cell);
			cell = '';
		} else if (c === '\n' || c === '\r') {
			if (c === '\r' && body.charAt(i + 1) === '\n') i++;
			row.push(cell);
			rows.push(row);
			row = [];
			cell = '';
		} else cell += c;
	}
	row.push(cell);
	rows.push(row);
	return rows;
}

/** The text of a table's cell as it reads: runs of blanks one space, `<br>` and blocks line breaks. */
function cellText(el: Element): string {
	const out: string[] = [];
	const walk = (node: Node): void => {
		for (const child of node.childNodes) {
			if (child.nodeType === 3) out.push((child.textContent ?? '').replace(/\s+/g, ' '));
			else if (child instanceof Element) {
				if (child.tagName === 'BR') out.push('\n');
				else if (child.tagName === 'STYLE' || child.tagName === 'SCRIPT') continue;
				else {
					const block = /^(P|DIV|LI|H[1-6])$/.test(child.tagName);
					if (block && out.length > 0) out.push('\n');
					walk(child);
				}
			}
		}
	};
	walk(el);
	return out
		.join('')
		.split('\n')
		.map((line) => line.trim())
		.join('\n')
		.trim();
}

/** The first table of `html` as cells; null when it holds none. */
export function readHtmlTable(html: string): Grid | null {
	if (!/<table/i.test(html)) return null;
	const table = new DOMParser().parseFromString(html, 'text/html').querySelector('table');
	if (table === null) return null;
	const rows = Array.from(table.rows, (tr) => Array.from(tr.cells, cellText));
	return rows.length === 0 ? null : rows;
}

/** What a paste holds: the clipboard's HTML table, else its text as tab-separated cells when it holds a tab, else that
 * text as one cell, its line breaks kept. */
export function clipGrid(html: string, text: string): Grid {
	const table = html === '' ? null : readHtmlTable(html);
	if (table !== null) return table;
	return text.includes('\t') ? readTsv(text) : [[text]];
}

// ---- A paste read whole ----------------------------------------------------------------------------------------------

/** A cell to paste into: a row standing (its id) or one to make (its index among those made), the field, the text, and
 * what the cell holds now. */
export interface PasteCell {
	row: string | number;
	field: Field;
	text: string;
	now: Value | undefined;
}

/** Why a cell was not pasted. */
export type PasteWhy = 'computed' | 'unreadable' | 'locked' | 'option' | 'missing' | 'loop' | 'cycle';

export interface PasteRefusal {
	field: Field;
	why: PasteWhy;
	text: string;
}

/** A cell read: its value, and the names of options it names that are still to be made. */
interface ReadCell {
	row: string | number;
	field: Field;
	value: Value | null;
	fresh: string[];
	now: Value | undefined;
}

/** A paste read: what can be written, the options to make by field, what cannot be. */
export interface PasteRead {
	cells: ReadCell[];
	/** By field id: the field and the names to make, the first spelling of each, case aside. */
	fresh: Map<string, { field: Field; names: string[] }>;
	refused: PasteRefusal[];
}

/** Read every cell of a paste as its type reads it; nothing is written. A computed column and text the type cannot read
 * are refused, and so is a cell naming a new option where none can be made (`locked`). */
export function readPaste(cells: readonly PasteCell[], words: ReadWords, locked: boolean): PasteRead {
	const out: PasteRead = { cells: [], fresh: new Map(), refused: [] };
	for (const c of cells) {
		const { field, text } = c;
		if (isComputed(field)) {
			out.refused.push({ field, why: 'computed', text });
			continue;
		}
		if (field.type === 'title') {
			const typed = typedCell(field, text, words);
			if ('wrong' in typed) out.refused.push({ field, why: 'unreadable', text });
			else out.cells.push({ row: c.row, field, value: typed.value, fresh: [], now: c.now });
			continue;
		}
		const parsed = parseValue(field as Property, text, words);
		// a related row is found by its title, never made: the titles no row bears are named (D-055)
		const missing = parsed === 'unreadable' && field.type === 'relation' ? rowsNamed(field, text, words).missing : [];
		if (missing.length > 0) {
			out.refused.push({ field, why: 'missing', text: missing.join(', ') });
			continue;
		}
		if (parsed === 'unreadable') {
			out.refused.push({ field, why: 'unreadable', text });
			continue;
		}
		if (parsed.newOptions.length > 0 && locked) {
			out.refused.push({ field, why: 'locked', text });
			continue;
		}
		if (parsed.newOptions.length > 0) {
			const entry = out.fresh.get(field.id) ?? { field, names: [] };
			for (const name of parsed.newOptions) {
				const lower = name.toLocaleLowerCase();
				if (!entry.names.some((n) => n.toLocaleLowerCase() === lower)) entry.names.push(name);
			}
			out.fresh.set(field.id, entry);
		}
		out.cells.push({ row: c.row, field, value: parsed.value, fresh: parsed.newOptions, now: c.now });
	}
	return out;
}

/** `read` with each relation cell kept to the rule `rule` answers for its field and row (D-064): a cell naming a row
 * never offered there (the row itself, or what stands under it, as its parent) is refused as `loop`, one that would close
 * a loop of dependencies (D-065) as `cycle`; a value of one row at most keeps its first. A row to make has no rule. */
export function keepRules(read: PasteRead, rule: (field: Field, row: string) => PickRule | undefined): PasteRead {
	const cells: ReadCell[] = [];
	const refused = [...read.refused];
	for (const c of read.cells) {
		const kept = typeof c.row === 'string' && c.value !== null && 'rows' in c.value ? rule(c.field, c.row) : undefined;
		const rows = c.value !== null && 'rows' in c.value ? c.value.rows : [];
		if (kept === undefined) cells.push(c);
		else if (rows.some((id) => kept.never.has(id))) refused.push({ field: c.field, why: kept.cycle === true ? 'cycle' : 'loop', text: '' });
		else cells.push(kept.one && rows.length > 1 ? { ...c, value: { rows: rows.slice(0, 1) } } : c);
	}
	return { ...read, cells, refused };
}

/** A paste to write: the cells of rows standing (a cell that changes nothing left out), the values of the rows to make,
 * what was refused, and how many cells were pasted. */
export interface PasteWrite {
	sets: Array<{ row: string; field: Field; value: Value | null }>;
	/** By the index of a row to make: its title and values. */
	made: Map<number, { title: string; values: Map<string, Value> }>;
	refused: PasteRefusal[];
	pasted: number;
}

/** Make the options `read` names (through `edit`; none when it is null), then the values that name them. A name no
 * option could be made for refuses its cells. */
export function writePaste(read: PasteRead, edit: DatabaseEdit | null): PasteWrite {
	const ids = new Map<string, Map<string, string | null>>();
	for (const [prop, { field, names }] of read.fresh) {
		const made: Option[] = [];
		const byName = new Map<string, string | null>();
		for (const name of names) {
			const id = edit?.addOption(prop, name, nextOptionColor({ ...field, options: [...field.options, ...made] })) ?? null;
			if (id !== null) made.push({ id, name });
			byName.set(name.toLocaleLowerCase(), id);
		}
		ids.set(prop, byName);
	}
	const out: PasteWrite = { sets: [], made: new Map(), refused: [...read.refused], pasted: 0 };
	for (const c of read.cells) {
		let value = c.value;
		if (c.fresh.length > 0) {
			const byName = ids.get(c.field.id);
			const fresh = c.fresh.map((name) => byName?.get(name.toLocaleLowerCase()) ?? null);
			if (fresh.some((id) => id === null)) {
				out.refused.push({ field: c.field, why: 'option', text: c.fresh.join(', ') });
				continue;
			}
			const all = [...(value !== null && 'options' in value ? value.options : []), ...(fresh as string[])];
			value = { options: c.field.type === 'multi_select' ? all : all.slice(0, 1) };
		}
		out.pasted++;
		if (typeof c.row === 'number') {
			const row = out.made.get(c.row) ?? { title: '', values: new Map<string, Value>() };
			if (c.field.type === 'title') row.title = value !== null && 'text' in value ? value.text : '';
			else if (value !== null) row.values.set(c.field.id, value);
			out.made.set(c.row, row);
			continue;
		}
		if (sameValue(value ?? undefined, c.now)) continue;
		out.sets.push({ row: c.row, field: c.field, value });
	}
	return out;
}

const shortText = (text: string): string => (text.length > 40 ? `${text.slice(0, 40)}…` : text);

/** Why one cell was refused, in words: the message of a paste of one cell. */
export function refusedOne(refusal: PasteRefusal): string {
	const { field, why, text } = refusal;
	switch (why) {
		case 'computed':
			return m.db_paste_computed({ name: fieldName(field) });
		case 'locked':
			return m.db_paste_locked();
		case 'missing':
			return m.db_paste_missing({ names: shortText(text) });
		case 'loop':
			return m.db_sub_refused();
		case 'cycle':
			return m.db_dep_loop();
		default:
			return m.db_paste_bad({ text: shortText(text), type: typeLabel(field.type) });
	}
}

/** The reasons, at most three named and `…` after them, one a field and kind of refusal, the first text as its example. */
function reasons(refused: readonly PasteRefusal[], columns: number): string {
	const seen = new Set<string>();
	const said: string[] = [];
	for (const r of refused) {
		const key = `${r.field.id}:${r.why}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const name = fieldName(r.field);
		if (r.why === 'computed') said.push(m.db_paste_why_computed({ name }));
		else if (r.why === 'locked') said.push(m.db_paste_why_locked({ name }));
		else if (r.why === 'missing') said.push(m.db_paste_why_missing({ name, names: shortText(r.text) }));
		else if (r.why === 'loop') said.push(m.db_paste_why_loop({ name }));
		else if (r.why === 'cycle') said.push(m.db_paste_why_cycle({ name }));
		else said.push(m.db_paste_why_bad({ name, type: typeLabel(r.field.type).toLocaleLowerCase(), text: shortText(r.text) }));
	}
	if (columns > 0) said.push(m.db_paste_why_columns({ n: columns }));
	const shown = said.slice(0, 3).join('; ');
	return said.length > 3 ? `${shown}…` : shown;
}

/** What a paste of many cells says when some were not pasted: how many were, how many not and why, in one message;
 * null when every cell was. `left`: the cells and the columns past the table's last column, left out. */
export function pasteSaid(pasted: number, refused: readonly PasteRefusal[], left: { cells: number; columns: number }): string | null {
	const bad = refused.length + left.cells;
	if (bad === 0) return null;
	return m.db_paste_some({ n: pasted, bad, why: reasons(refused, left.columns) });
}
