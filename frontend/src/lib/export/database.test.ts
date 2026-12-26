/**
 * A database and its rows as files (client project): the table of every row and every property, in Markdown and
 * HTML, the CSV beside it, and a row's properties under its title. Each test names in a comment the mutation it
 * catches.
 */
import { describe, expect, it } from 'vitest';

import { workspaceLinks } from '#lib/editor/model/export-links';
import * as m from '#lib/paraglide/messages.js';
import type { Database, Row } from '#lib/database/types';
import { SHOWN_ROWS_MAX, databaseCsv, databaseHtml, databaseMarkdown, exportFields, rowHtml, rowMarkdown, shownHtml, shownMarkdown, shownTable } from './database';
import { DATABASE, FIRST_VALUES, WORDS, row } from './test-database';

const ORIGIN = 'https://titus.test';
const LINKS = workspaceLinks(ORIGIN, 'Picture');
const TITLE = m.db_type_title();
const ROWS = [row('r1', 'First, "one"', FIRST_VALUES), row('r2', '')];

describe('a database written out', () => {
	it('takes the title first, then every property in its first view’s order, the hidden ones last', () => {
		// Catches: the properties in their own order, the hidden column left out or kept in its place, the title
		// placed where the view moved it.
		expect(exportFields(DATABASE).map((field) => field.id)).toEqual(['title', 'st', 'tags', 'amount', 'site', 'mail', 'by', 'note']);
	});

	it('leaves a button out, which holds nothing', () => {
		// Catches: a button's column written, empty in every row (D-071).
		const properties = DATABASE.properties.map((p) => (p.id === 'note' ? { ...p, type: 'button' as const } : p));
		expect(exportFields({ ...DATABASE, properties }).map((field) => field.id)).not.toContain('note');
		const table = shownTable({ ...DATABASE, properties }, ROWS, undefined, WORDS);
		expect(table?.fields.map((field) => field.id)).not.toContain('note');
	});

	it('as a Markdown table: every row in its order, a cell as the app shows it, a link a link', () => {
		// Catches: the view's filter or sort applied (the first row left out, the rows reversed); a deleted option
		// shown, or the value a number cannot read shown as text; a title not linking to its row; a `|` or a line
		// break left to break the row; an untitled row left blank.
		const table = databaseMarkdown(DATABASE, ROWS, WORDS, LINKS);
		expect(table.split('\n')).toEqual([
			`| ${TITLE} | Status | Tags | Amount | Site | Mail | Made by | Note |`,
			'| --- | --- | --- | --- | --- | --- | --- | --- |',
			`| [First, "one"](${ORIGIN}/p/r1) | Done | a, "b" |  | [example.com](https://example.com) | [a@b.c](mailto:a@b.c) | Ada | Line one<br>line two, "q" |`,
			`| [Untitled](${ORIGIN}/p/r2) |  |  |  |  |  | Ada |  |`
		]);
	});

	it('writes a row’s emoji before its title, and never the spelling of a named icon', () => {
		// Catches: `icon:rocket:red` written as text before the title.
		const table = databaseMarkdown(DATABASE, [{ ...row('r1', 'One'), icon: '🙂' }, { ...row('r2', 'Two'), icon: 'icon:rocket:red' }], WORDS, LINKS);
		expect(table).toContain(`| [🙂 One](${ORIGIN}/p/r1) |`);
		expect(table).toContain(`| [Two](${ORIGIN}/p/r2) |`);
	});

	it('as an HTML table: options as pills in their colours, links as links, text escaped', () => {
		// Catches: a pill without its colour, or a colour made up for an option with none; quotes and angle brackets
		// written raw; a URL leading to its text rather than through https.
		const html = databaseHtml(DATABASE, [row('r1', '<b>"x"</b>', FIRST_VALUES), row('r2', '', new Map([['st', { options: ['doing'] }]]))], WORDS, LINKS);
		expect(html).toContain(`<thead><tr><th>${TITLE}</th><th>Status</th>`);
		expect(html).toContain(`<td><a href="${ORIGIN}/p/r1">&lt;b&gt;&quot;x&quot;&lt;/b&gt;</a></td>`);
		expect(html).toContain('<td><span class="pill" data-color="green_bg">Done</span></td>');
		expect(html).toContain('<td><span class="pill" data-color="red_bg">a, &quot;b&quot;</span></td>');
		expect(html).toContain('<td><span class="pill">Doing</span></td>');
		expect(html).toContain('<td><a href="https://example.com">example.com</a></td>');
		expect(html).not.toContain('gone');
	});

	it('as a CSV: every row and every property in the same order, names with commas and quotes quoted', () => {
		// Catches: the CSV written from the view (its hidden column left out, its filter applied); the title's column
		// with no name; a comma or a quote left to split a cell.
		const csv = databaseCsv(DATABASE, ROWS, WORDS);
		expect(csv.split('\r\n')).toEqual([
			`﻿${TITLE},Status,Tags,Amount,Site,Mail,Made by,Note`,
			'"First, ""one""",Done,"a, ""b""",,example.com,a@b.c,Ada,"Line one\nline two, ""q"""',
			',,,,,,Ada,'
		]);
	});
});

describe('a row written out', () => {
	it('in Markdown: a line each for the properties that hold something, in the database’s own order', () => {
		// Catches: the view's order in place of the database's; an empty property written; a value the property cannot
		// read written; a line break left to split the line.
		expect(rowMarkdown(DATABASE, row('r1', 'First', FIRST_VALUES), WORDS, LINKS)).toBe(
			['Note: Line one line two, "q"', 'Status: Done', 'Tags: a, "b"', 'Site: example.com', 'Mail: a@b.c', 'Made by: Ada'].join('\n')
		);
	});

	it('in HTML: a two-column table, a value as the table’s cell shows it; nothing for a row holding nothing', () => {
		// Catches: the names and the values in one column; an option written as plain text; an empty table written for
		// a row of a database with no property.
		const html = rowHtml(DATABASE, row('r1', 'First', FIRST_VALUES), WORDS, LINKS);
		expect(html.startsWith('<table class="properties"><tbody><tr><th>Note</th><td>Line one\nline two, &quot;q&quot;</td></tr>')).toBe(true);
		expect(html).toContain('<tr><th>Status</th><td><span class="pill" data-color="green_bg">Done</span></td></tr>');
		expect(html).not.toContain('Amount');
		expect(rowHtml({ ...DATABASE, properties: [] }, row('r1', 'First', FIRST_VALUES), WORDS, LINKS)).toBe('');
	});
});

describe('a row’s files written out', () => {
	const ASSET = `asset:${'a'.repeat(64)}`;
	const FILES = { ...DATABASE, properties: [{ id: 'att', name: 'Files', type: 'files' as const, options: [] }] };
	const HELD = row('r1', 'First', new Map([['att', { files: [{ src: ASSET, name: 'a.png', type: 'image/png', size: 3 }, { src: 'https://e.test/x.pdf', name: 'x.pdf' }] }]]));

	it('as links: an upload to the workspace’s address, a link to its own, in Markdown and HTML', () => {
		// Catches: a file written as its bare name (no link), an upload linked by its `asset:` name, which opens
		// nowhere outside the app, or a link elsewhere sent through the workspace.
		const url = `${ORIGIN}/v1/assets/${'a'.repeat(64)}`;
		expect(rowMarkdown(FILES, HELD, WORDS, LINKS)).toBe(`Files: [a.png](${url}), [x.pdf](https://e.test/x.pdf)`);
		expect(rowHtml(FILES, HELD, WORDS, LINKS)).toContain(`<td><a href="${url}">a.png</a> <a href="https://e.test/x.pdf">x.pdf</a></td>`);
	});

	it('to the copy beside the page when the archive carries it', () => {
		// Catches: `links.file` passed over for a row's files, so a carried upload still leads to the workspace.
		const carried = { ...LINKS, file: (src: string) => (src === ASSET ? 'First/a.png' : LINKS.file(src)) };
		expect(rowHtml(FILES, HELD, WORDS, carried)).toContain('<a href="First/a.png">a.png</a>');
	});
});

describe('a database shown in a page (D-073)', () => {
	const doing = (id: string, title: string): Row => row(id, title, new Map([['st', { options: ['doing'] }]]));

	it('as its first view: its shown columns in order, its saved filter and sorts', () => {
		// Catches: every row written (the filter not applied); the rows in their own order (the sort not applied); a
		// hidden column written, or the columns in the properties' order.
		const table = shownTable(DATABASE, [row('r1', 'Done one', FIRST_VALUES), doing('r2', 'Bee'), doing('r3', 'Cee')], undefined, WORDS);
		expect(table?.fields.map((field) => field.id)).toEqual(['title', 'st', 'tags', 'amount', 'site', 'mail', 'by']);
		expect(table?.rows.map((one) => one.id)).toEqual(['r3', 'r2']);
		expect(table?.more).toBe(0);
		expect(shownMarkdown(table!, 'D', WORDS, LINKS).split('\n')).toEqual([
			`| ${TITLE} | Status | Tags | Amount | Site | Mail | Made by |`,
			'| --- | --- | --- | --- | --- | --- | --- |',
			`| [Cee](${ORIGIN}/p/r3) | Doing |  |  |  |  | Ada |`,
			`| [Bee](${ORIGIN}/p/r2) | Doing |  |  |  |  | Ada |`
		]);
	});

	it('reads the block’s own place, grouped as its CSV orders it, each row once', () => {
		// Catches: the database's own view read for a block with a place of its own; the groups' order lost; a row in
		// two groups written twice.
		const placed: Database = {
			...DATABASE,
			views: [
				...DATABASE.views,
				{ id: 'b1', name: '', kind: 'board', columns: [{ prop: 'title', hidden: false, wrap: false }, { prop: 'tags', hidden: false, wrap: false }], group: 'st', hideEmpty: false, filter: null, sorts: [], set: 's1' }
			]
		};
		const both = row('r4', 'Both', new Map([['st', { options: ['done'] }]]));
		const table = shownTable(placed, [doing('r2', 'Bee'), both, doing('r3', 'Cee')], 's1', WORDS);
		expect(table?.fields.map((field) => field.id)).toEqual(['title', 'tags']);
		expect(table?.rows.map((one) => one.id)).toEqual(['r4', 'r2', 'r3']);
		const tagged: Database = { ...placed, views: placed.views.map((v) => (v.id === 'b1' ? { ...v, group: 'tags' } : v)) };
		const twice = row('r5', 'Twice', new Map([['tags', { options: ['t1', 't2'] }]]));
		const multi: Database = { ...tagged, properties: tagged.properties.map((p) => (p.id === 'tags' ? { ...p, options: [...p.options, { id: 't2', name: 'two' }] } : p)) };
		expect(shownTable(multi, [twice], 's1', WORDS)?.rows.map((one) => one.id)).toEqual(['r5']);
	});

	it('stops at 1,000 rows and says how many more, leading to the database', () => {
		// Catches: every row written past the limit; the rest left unsaid, or its line not leading to the database.
		const many = Array.from({ length: SHOWN_ROWS_MAX + 2 }, (_, i) => doing(`r${i}`, `Row ${String(i).padStart(5, '0')}`));
		const table = shownTable(DATABASE, many, undefined, WORDS)!;
		expect(table.rows).toHaveLength(SHOWN_ROWS_MAX);
		expect(table.more).toBe(2);
		const more = m.export_db_more({ count: 2, n: '2' });
		expect(shownMarkdown(table, 'D', WORDS, LINKS).endsWith(`\n\n[${more}](${ORIGIN}/p/D)`)).toBe(true);
		expect(shownHtml(table, 'D', WORDS, LINKS).endsWith(`</table><p><a href="${ORIGIN}/p/D">${more}</a></p>`)).toBe(true);
	});

	it('writes no table for a form, and the place’s table for a place with no view standing', () => {
		// Catches: a form written as a table of its answers; a place whose views are gone writing nothing, where the
		// block itself shows a table of every property.
		const form: Database = { ...DATABASE, views: [...DATABASE.views, { id: 'f1', name: '', kind: 'form', columns: [], hideEmpty: false, filter: null, sorts: [], set: 's2' }] };
		expect(shownTable(form, [row('r1', 'One')], 's2', WORDS)).toBeNull();
		const gone = shownTable(DATABASE, [row('r1', 'One', FIRST_VALUES)], 'nothing', WORDS);
		expect(gone?.fields.map((field) => field.id)).toEqual(['title', 'note', 'st', 'tags', 'amount', 'site', 'mail', 'by']);
		expect(gone?.rows.map((one) => one.id)).toEqual(['r1']);
	});

	it('in HTML: the shared cells, options as pills, the title a link', () => {
		// Catches: a cell written apart from the database's own table (no pill, the title not leading to its row).
		const table = shownTable(DATABASE, [doing('r2', '<i>Bee</i>')], undefined, WORDS)!;
		const html = shownHtml(table, 'D', WORDS, LINKS);
		expect(html).toContain(`<td><a href="${ORIGIN}/p/r2">&lt;i&gt;Bee&lt;/i&gt;</a></td><td><span class="pill">Doing</span></td>`);
		expect(html.startsWith('<table class="database"><thead><tr>')).toBe(true);
	});
});

