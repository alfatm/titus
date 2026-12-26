// A database and its rows in *Export…* (D-037): a database's page as one table of every row and every property, beside
// it in an archive the same as a CSV; a row's page with its properties under its title, as Notion writes them and an
// import reads them back (D-051). No view of the database is applied: no filter, no sort, no group, nothing hidden.
// A cell reads as the app shows it (`shown`): a value its property cannot read is empty, a deleted option is gone. A
// row's files (D-059) are links: an upload to where the export's links put it (beside the row's page when the archive
// carries it, else the workspace's address, as a file block's), a link elsewhere to its address.

import { toCsv } from '#lib/database/csv';
import { viewsOf } from '#lib/database/read';
import { fieldName } from '#lib/database/ui/labels';
import { TITLE, fieldOf } from '#lib/database/types';
import type { Database, Field, Row, View, Words } from '#lib/database/types';
import { shown, valueFor } from '#lib/database/values';
import type { ExportLinks } from '#lib/editor/model/export-links';
import { escHtml } from '#lib/editor/model/html';
import { mdEsc } from '#lib/editor/model/markdown';
import { iconText } from '#lib/ui/page-icon';

/** A database with no document to read: the title alone. */
export const NO_DATABASE: Database = { titleName: '', properties: [], views: [] };

/** The columns of a database's export: the title first, then every property in the columns' order of its own first view
 * (never a view of a block's, D-056), the ones it hides after the ones it shows. */
export function exportFields(database: Database): Field[] {
	const columns = (viewsOf(database).views[0]?.columns ?? []).filter((column) => column.prop !== TITLE);
	const ordered = [...columns.filter((column) => !column.hidden), ...columns.filter((column) => column.hidden)];
	const fields = ordered.map((column) => fieldOf(database, column.prop)).filter((field) => field !== undefined);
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

/** A database's rows as one Markdown table: the columns' names, then a line a row in the rows' order. */
export function databaseMarkdown(database: Database, rows: readonly Row[], words: Words, links: ExportLinks): string {
	const fields = exportFields(database);
	const line = (cells: readonly string[]): string => '| ' + cells.join(' | ') + ' |';
	const head = line(fields.map((field) => mdCell([{ text: fieldName(field) }])));
	const body = rows.map((row) => line(fields.map((field) => mdCell(pieces(field, row, words, links)))));
	return [head, line(fields.map(() => '---')), ...body].join('\n');
}

/** A database's rows as one HTML table: the columns' names in its head, a row a line in the rows' order. */
export function databaseHtml(database: Database, rows: readonly Row[], words: Words, links: ExportLinks): string {
	const fields = exportFields(database);
	const head = fields.map((field) => `<th>${escHtml(fieldName(field))}</th>`).join('');
	const body = rows
		.map((row) => `<tr>${fields.map((field) => `<td>${htmlCell(pieces(field, row, words, links))}</td>`).join('')}</tr>`)
		.join('');
	return `<table class="database"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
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
