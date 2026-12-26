// A database and its rows in *Export…* (D-037): a database's page as one table of every row and every property, beside
// it in an archive the same as a CSV; a row's page with its properties under its title, as Notion writes them and an
// import reads them back (D-051). No view of the database is applied: no filter, no sort, no group, nothing hidden.
// A cell reads as the app shows it (`shown`): a value its property cannot read is empty, a deleted option is gone. A
// row's files (D-059) are links: an upload to where the export's links put it (beside the row's page when the archive
// carries it, else the workspace's address, as a file block's), a link elsewhere to its address.
// A database shown in another page (D-056) goes out as the table of the block's first view (D-073): its shown columns
// in its order, its saved filter and sorts, its groups as its CSV orders them, each row once, cells written as the
// database's own table writes them.
// Every one of these reads each other side, rollup and formula worked out as the app works them out (`ExportWorld`), over
// the related databases the export read; a fault is an empty cell.

import { groupedOnce, toCsv } from '#lib/database/csv';
import { applyFilter } from '#lib/database/filter';
import { groupRows, leavesOf } from '#lib/database/group';
import { viewsOf } from '#lib/database/read';
import type { MirrorFault } from '#lib/database/related';
import { reachedBy } from '#lib/database/rollup';
import { applySorts } from '#lib/database/sort';
import { fieldName } from '#lib/database/ui/labels';
import { TITLE, fieldOf, holdsNothing } from '#lib/database/types';
import type { Database, Field, ReadWords, RelatedShow, Row, View, Words } from '#lib/database/types';
import { shown, valueFor } from '#lib/database/values';
import { DatabaseWork } from '#lib/database/worked';
import type { Worked } from '#lib/database/worked';
import type { ExportLinks } from '#lib/editor/model/export-links';
import { escHtml } from '#lib/editor/model/html';
import { mdEsc } from '#lib/editor/model/markdown';
import * as m from '#lib/paraglide/messages.js';
import { iconText } from '#lib/ui/page-icon';

/** A database with no document to read: the title alone. */
export const NO_DATABASE: Database = { titleName: '', properties: [], views: [] };

/** A database another one reads through a relation or a rollup, as the export read it: its document and its rows, or
 * `gone`, deleted for good, which reads as nothing related. */
export type RelatedRead = { database: Database; rows: readonly Row[] } | 'gone';

/** The databases the database `id` reads through its relations and the rollups over them (D-061), as far as
 * `databaseOf` knows the databases a rollup passes through: read these, and ask again. */
export function relatedReads(id: string, database: Database, databaseOf: (target: string) => Database | undefined): Set<string> {
	const out = new Set(reachedBy(id, database, databaseOf));
	for (const p of database.properties) if (p.type === 'relation' && p.target !== undefined) out.add(p.target);
	return out;
}

/** The world an export's databases are worked out in (`worked.ts`): the related databases `related` gives as read once
 * for the whole export, the words of the export's moment. */
export class ExportWorld {
	readonly #related: (target: string) => RelatedRead | undefined;
	readonly #words: ReadWords;
	readonly #rowsOf = new Map<string, ReadonlyMap<string, Row>>();
	readonly #works = new Map<string, DatabaseWork<ReadWords>>();

	constructor(related: (target: string) => RelatedRead | undefined, words: ReadWords) {
		this.#related = related;
		this.#words = words;
	}

	/** The database `id` and `rows` as its readers see them: each other side, rollup and formula among the values,
	 * each under its result's type. One that faults holds nothing, so it writes an empty cell. */
	work(id: string, database: Database, rows: readonly Row[]): Worked<ReadWords> {
		let work = this.#works.get(id);
		if (work === undefined) {
			work = new DatabaseWork<ReadWords>();
			this.#works.set(id, work);
		}
		return work.work({ id, database, rows, source: this.#source, row: this.#row, words: this.#wordsIn });
	}

	readonly #source = (target: string): { database: Database; rows: readonly Row[] } | undefined => {
		const read = this.#related(target);
		return read === undefined || read === 'gone' ? undefined : read;
	};

	readonly #row = (target: string, id: string): { title: string; icon: string | null } | null | undefined => {
		const read = this.#related(target);
		if (read === undefined) return undefined;
		if (read === 'gone') return null;
		let byId = this.#rowsOf.get(target);
		if (byId === undefined) {
			byId = new Map(read.rows.map((one) => [one.id, one]));
			this.#rowsOf.set(target, byId);
		}
		const one = byId.get(id);
		return one === undefined ? null : { title: one.title, icon: one.icon };
	};

	readonly #wordsIn = (faults: ReadonlyMap<string, MirrorFault>): ReadWords => ({
		...this.#words,
		row: this.#row,
		related: (field: Field): RelatedShow => {
			if (field.mirror !== undefined && faults.get(field.id) === 'gone') return 'unlinked';
			const read = this.#related(field.target ?? '');
			return read === undefined ? 'reading' : read === 'gone' ? 'gone' : 'ready';
		}
	});
}

/** The property `id` as an export's column: none for one that is gone, or a button, which holds nothing (D-071). */
function writtenField(database: Database, id: string): Field[] {
	const field = fieldOf(database, id);
	return field === undefined || holdsNothing(field) ? [] : [field];
}

/** The columns of a database's export: the title first, then every property in the columns' order of its own first view
 * (never a view of a block's, D-056), the ones it hides after the ones it shows. */
export function exportFields(database: Database): Field[] {
	const columns = (viewsOf(database).views[0]?.columns ?? []).filter((column) => column.prop !== TITLE);
	const ordered = [...columns.filter((column) => !column.hidden), ...columns.filter((column) => column.hidden)];
	const fields = ordered.flatMap((column) => writtenField(database, column.prop));
	const title: Field = { id: TITLE, name: database.titleName, type: 'title', options: [] };
	return [title, ...fields];
}

/** One piece of a cell: text, a link, or an option's pill in its colour. */
interface Piece {
	text: string;
	href?: string;
	pill?: { color?: string };
}

/** Where a URL value leads, as the app's cell leads: as it stands for http, https and mailto, else under https. */
function urlHref(url: string): string {
	return /^(https?:|mailto:)/i.test(url) ? url : `https://${url}`;
}

/** A cell as the app's cell shows it: the title, its emoji before it, leading to the row's page; options as pills; a
 * URL, an e-mail and a phone as links; anything else as `shown` writes it. None for an empty cell. */
function pieces(field: Field, row: Row, words: Words, links: ExportLinks): Piece[] {
	if (field.type === 'title') {
		const title = row.title === '' ? words.untitled : row.title;
		const icon = iconText(row.icon);
		return [{ text: icon === '' ? title : `${icon} ${title}`, href: links.page(row.id) }];
	}
	const text = shown(field, row, words);
	if (text === '') return [];
	const value = valueFor(field, row.values.get(field.id));
	if (value !== undefined && 'options' in value) {
		const byId = new Map(field.options.map((option) => [option.id, option]));
		return value.options.map((id) => {
			const option = byId.get(id);
			return { text: option?.name ?? '', pill: { color: option?.color } };
		});
	}
	if (value !== undefined && 'files' in value) {
		return value.files.map((file) => ({ text: file.name, href: links.file(file.src) ?? undefined }));
	}
	if (field.type === 'url') return [{ text, href: urlHref(text) }];
	if (field.type === 'email') return [{ text, href: `mailto:${text}` }];
	if (field.type === 'phone') return [{ text, href: `tel:${text.replace(/[^\d+]/g, '')}` }];
	return [{ text }];
}

/** An address as a Markdown link holds it: a space, a parenthesis and an angle bracket percent-encoded. */
function mdHref(href: string): string {
	return href.replace(/[ ()<>]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase());
}

/** Pieces in Markdown: each escaped, a link a link, after commas. */
function mdPieces(cell: readonly Piece[]): string {
	return cell.map((piece) => (piece.href === undefined ? mdEsc(piece.text) : `[${mdEsc(piece.text)}](${mdHref(piece.href)})`)).join(', ');
}

/** A cell of a Markdown table: each piece escaped, a link a link, the pieces after commas; a `|` escaped and a line
 * break a `<br>`, so the row stays one line. */
function mdCell(cell: readonly Piece[]): string {
	return mdPieces(cell).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

/** A cell of an HTML table: a link a link, an option a pill in its colour as the export colours blocks. */
function htmlCell(cell: readonly Piece[]): string {
	return cell
		.map((piece) => {
			const text = escHtml(piece.text);
			if (piece.href !== undefined) return `<a href="${escHtml(piece.href)}">${text}</a>`;
			if (piece.pill === undefined) return text;
			const color = piece.pill.color === undefined ? '' : ` data-color="${escHtml(piece.pill.color)}_bg"`;
			return `<span class="pill"${color}>${text === '' ? ' ' : text}</span>`;
		})
		.join(' ');
}

/** Rows as one Markdown table of `fields`: the columns' names, then a line a row in the rows' order. */
function mdTable(fields: readonly Field[], rows: readonly Row[], words: Words, links: ExportLinks): string {
	const line = (cells: readonly string[]): string => '| ' + cells.join(' | ') + ' |';
	const head = line(fields.map((field) => mdCell([{ text: fieldName(field) }])));
	const body = rows.map((row) => line(fields.map((field) => mdCell(pieces(field, row, words, links)))));
	return [head, line(fields.map(() => '---')), ...body].join('\n');
}

/** Rows as one HTML table of `fields`: the columns' names in its head, a row a line in the rows' order. */
function htmlTable(fields: readonly Field[], rows: readonly Row[], words: Words, links: ExportLinks): string {
	const head = fields.map((field) => `<th>${escHtml(fieldName(field))}</th>`).join('');
	const body = rows
		.map((row) => `<tr>${fields.map((field) => `<td>${htmlCell(pieces(field, row, words, links))}</td>`).join('')}</tr>`)
		.join('');
	return `<table class="database"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

/** A database's rows as one Markdown table: every property in the export's order, a line a row in the rows' order. */
export function databaseMarkdown(database: Database, rows: readonly Row[], words: Words, links: ExportLinks): string {
	return mdTable(exportFields(database), rows, words, links);
}

/** A database's rows as one HTML table: every property in the export's order, a line a row in the rows' order. */
export function databaseHtml(database: Database, rows: readonly Row[], words: Words, links: ExportLinks): string {
	return htmlTable(exportFields(database), rows, words, links);
}

/** The most rows a database shown in a page writes into an export (D-073). */
export const SHOWN_ROWS_MAX = 1000;

/** A database shown in a page as its export writes it: the columns, the rows written, and how many more there were. */
export interface ShownTable {
	fields: Field[];
	rows: Row[];
	more: number;
}

/** The first view of place `set` of `database` (D-056) as a table over `rows`, in their own order: its shown columns in
 * its order, its saved filter and sorts (nobody's own, D-054), its groups as its CSV orders them, each row once, at
 * most `SHOWN_ROWS_MAX` of them; null for a form, which shows no rows. A view of any other kind reads as a table. */
export function shownTable(database: Database, rows: readonly Row[], set: string | undefined, words: Words): ShownTable | null {
	const view = viewsOf(database, set).views[0];
	if (view === undefined || view.kind === 'form') return null;
	const fields = view.columns.filter((column) => !column.hidden).flatMap((column) => writtenField(database, column.prop));
	const passed = applyFilter(rows, view.filter, database, words);
	const sorted = applySorts(passed, view.sorts, database, words);
	// as the view groups them: a calendar and a chart lay rows by their own settings, and group nothing here
	const grouped = view.kind !== 'calendar' && view.kind !== 'chart' && (view.kind === 'board' || view.group !== undefined);
	const list = grouped ? groupedOnce(leavesOf(groupRows(sorted, view, database, words))) : sorted;
	return { fields, rows: list.slice(0, SHOWN_ROWS_MAX), more: Math.max(0, list.length - SHOWN_ROWS_MAX) };
}

/** What follows a table cut at its limit: *N more rows*, leading to the database's page; empty for none. */
function moreWords(table: ShownTable, words: Words): string {
	return table.more === 0 ? '' : m.export_db_more({ count: table.more, n: table.more.toLocaleString(words.locale) });
}

/** A database shown in a page as a Markdown table, *N more rows* after it as a link to `database`'s page. */
export function shownMarkdown(table: ShownTable, database: string, words: Words, links: ExportLinks): string {
	const more = moreWords(table, words);
	const tail = more === '' ? '' : `\n\n[${mdEsc(more)}](${mdHref(links.page(database))})`;
	return mdTable(table.fields, table.rows, words, links) + tail;
}

/** A database shown in a page as an HTML table, *N more rows* after it as a link to `database`'s page. */
export function shownHtml(table: ShownTable, database: string, words: Words, links: ExportLinks): string {
	const more = moreWords(table, words);
	const tail = more === '' ? '' : `<p><a href="${escHtml(links.page(database))}">${escHtml(more)}</a></p>`;
	return htmlTable(table.fields, table.rows, words, links) + tail;
}

/** A database's rows as a CSV: every property in the export's order, the title's column under its word when it has
 * no name of its own. */
export function databaseCsv(database: Database, rows: readonly Row[], words: Words): string {
	const fields = exportFields(database);
	const view: View = {
		id: '',
		name: '',
		kind: 'table',
		columns: fields.map((field) => ({ prop: field.id, hidden: false, wrap: false })),
		hideEmpty: false,
		filter: null,
		sorts: []
	};
	const [title] = fields;
	const titleName = title === undefined ? database.titleName : fieldName(title);
	return toCsv(rows, view, { ...database, titleName }, words);
}

/** The properties of a row that hold something, in the database's own order, with the text each shows. */
function held(database: Database, row: Row, words: Words): Array<{ field: Field; text: string }> {
	return database.properties
		.map((field) => ({ field, text: shown(field, row, words) }))
		.filter((one) => one.text !== '');
}

/** A row's properties in Markdown, as Notion writes them: a line each, `Name: value`, a value's line breaks as spaces
 * so it stays one line, a row's files as links after commas; empty for none. */
export function rowMarkdown(database: Database, row: Row, words: Words, links: ExportLinks): string {
	return held(database, row, words)
		.map(({ field, text }) => {
			const said = field.type === 'files' ? mdPieces(pieces(field, row, words, links)) : text.replace(/\s*\r?\n\s*/g, ' ');
			return `${fieldName(field)}: ${said}`;
		})
		.join('\n');
}

/** A row's properties in HTML: a two-column table, a property a line, its value as a cell of the database's table
 * shows it; empty for none. */
export function rowHtml(database: Database, row: Row, words: Words, links: ExportLinks): string {
	const lines = held(database, row, words).map(
		({ field }) => `<tr><th>${escHtml(fieldName(field))}</th><td>${htmlCell(pieces(field, row, words, links))}</td></tr>`
	);
	return lines.length === 0 ? '' : `<table class="properties"><tbody>${lines.join('')}</tbody></table>`;
}
