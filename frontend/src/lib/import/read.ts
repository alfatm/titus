// Reading an import (D-051): the files handed over become the pages to make, parents first, with the files they show
// and what was left out and why. Everything happens in the member's browser and nothing is sent: the runner draws the
// ids, uploads the files, replaces the placeholders (`resolvePlan`) and makes the pages one at a time.

import { fromCsv } from '#lib/database/csv';
import type { LeftWhy } from '#lib/database/csv';
import type { ReadWords } from '#lib/database/types';
import type { NewBlock } from '#lib/editor/model/schema';
import { getLocale } from '#lib/paraglide/runtime.js';
import { parseCsv } from './csv';
import { decodeText } from './decode';
import { fitBlocks, fitTags, fitTitle, TITLE_MAX_CHARS } from './fit';
import { readHtml } from './html';
import { extOf, stemOf } from './links';
import { readMarkdown } from './markdown';
import type { PageRead } from './markdown';
import { relink } from './relink';
import type { Tree, TreeNode } from './tree';
import { buildTree, looseKey, treeOrder } from './tree';
import type { ImportDatabase, ImportFile, ImportPage, ImportPlan, ImportRow, ImportSkip, ImportSkipWhy } from './types';

export type { ImportDatabase, ImportFile, ImportPage, ImportPlan, ImportRow, ImportSkip, ImportSkipWhy } from './types';

/** The largest file a page is read from: past it the file is `too_large`, its page made empty. */
export const TEXT_MAX_BYTES = 64 * 2 ** 20;

/** The most rows a database holds outside the trash (D-052). */
export const DATABASE_ROWS_MAX = 10_000;

/** A page's file as text; null, with the file in `skipped`, when it is past `TEXT_MAX_BYTES` or cannot be read. */
async function textOf(node: TreeNode, skipped: ImportSkip[]): Promise<string | null> {
	const file = node.file;
	const path = node.path ?? node.key;
	if (file === null) return null;
	if (file.size > TEXT_MAX_BYTES) {
		skipped.push({ path, why: 'too_large' });
		return null;
	}
	try {
		return decodeText(await file.bytes());
	} catch {
		skipped.push({ path, why: 'unreadable' });
		return null;
	}
}

/**
 * Which page under a table each of its rows has, by the row's title (`titles`, the rows' cells of the title's column):
 * the page whose title is the cell, else whose title is the cell but for case and punctuation, else — Notion cuts a long
 * name short in the file's name — whose title of twelve or more such characters starts the cell; each page for one row
 * at most, a folder's for none. The keys found join the table's order.
 */
function rowPages(titles: readonly string[], tree: Tree, node: TreeNode, titleOf: (n: TreeNode) => string): Map<number, string> {
	const left = [...tree.nodes.values()].filter((n) => n.parent === node.key && n.kind !== 'folder');
	const found = new Map<number, string>();
	titles.forEach((cell, row) => {
		const loose = looseKey(cell);
		if (cell === '') return;
		let at = left.findIndex((n) => titleOf(n) === cell);
		if (at < 0) at = left.findIndex((n) => looseKey(titleOf(n)) === loose);
		if (at < 0) at = left.findIndex((n) => looseKey(titleOf(n)).length >= 12 && loose.startsWith(looseKey(titleOf(n))));
		const hit = at < 0 ? undefined : left.splice(at, 1)[0];
		if (hit === undefined) return;
		found.set(row, hit.key);
		node.order.push(hit.key);
	});
	return found;
}

/** What a cell that fits nowhere tells the member, one line a reason and column. */
const LEFT_WHY: Readonly<Record<LeftWhy, ImportSkipWhy>> = {
	unreadable: 'cells_unreadable',
	// a new database has no property of its own a column could name
	computed: 'cells_unreadable',
	too_many_properties: 'column_over',
	too_many_options: 'cells_options',
	name_cut: 'column_name_cut',
	cut: 'cells_cut',
	// a new database is never locked
	locked: 'cells_unreadable'
};

/** The words a table's cells are read with: an import names no member; dates are read in the member's language. */
function importWords(): ReadWords {
	return { member: () => '', memberNamed: () => undefined, rowNamed: () => undefined, row: () => undefined, now: new Date(), locale: getLocale(), untitled: '' };
}

/** A table of the import read as a database, before the pages under it that are no row's join it. */
interface TableRead {
	key: string;
	path: string;
	table: string[][];
	database: ImportDatabase;
	/** A row's page by the row's index among the file's rows. */
	pages: Map<number, string>;
}

/** A value as a property line writes it: its line breaks as spaces. */
function oneLine(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

/** The text of a cell's inline HTML. */
function cellText(html: string): string {
	return (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').trim();
}

/** Whether a page read beside the table `table`, under its name, is that table written out as a page, as an export of a
 * database writes one (D-037): one table of as many rows, under the same names, and nothing else. */
function repeats(read: PageRead, table: readonly string[][]): boolean {
	const [only] = read.blocks;
	if (read.blocks.length !== 1 || read.tags.length > 0 || only?.type !== 'table' || only.table === undefined) return false;
	const [head] = only.table.rows;
	const names = table[0] ?? [];
	if (head === undefined || only.table.rows.length !== table.length || head.cells.length !== names.length) return false;
	// a property with no name is written there under its type's word
	return names.every((name, i) => name.trim() === '' || name.trim() === cellText(head.cells[i]?.html ?? ''));
}

/** What `databasesOf` answers. */
interface Databases {
	databases: Map<string, ImportDatabase>;
	/** The cells of a row by its column's name, by the key of the row's page. */
	cells: Map<string, ReadonlyMap<string, string>>;
	/** The pages left out with their rows past the limit, and the pages under them. */
	out: Set<string>;
}

/**
 * The tables as databases (`fromCsv`, a new database's properties guessed): each row of the file with the page under
 * the table found for it (`rowPages`), titled by that page's own title when it has one, else by its cell; then each
 * page under the table that is no row's, a folder's too, as a row with no values. Past `DATABASE_ROWS_MAX` rows the
 * rest are left out, the pages with the pages under them; a title of a row with no page past `TITLE_MAX_CHARS` is cut.
 * What did not fit is in `skipped` at the table's path, one line a reason and column, never one a cell.
 */
function databasesOf(
	tables: Map<string, string[][]>,
	tree: Tree,
	reads: Map<string, PageRead>,
	titleOf: (n: TreeNode) => string,
	skipped: ImportSkip[]
): Databases {
	const words = importWords();
	const read: TableRead[] = [];
	for (const [key, table] of tables) {
		const node = tree.nodes.get(key);
		if (node === undefined || node.path === null || table.length === 0) continue;
		const csv = fromCsv(table, null, words);
		const titleName = csv.titleName ?? '';
		const pages = rowPages(
			csv.rows.map((r) => r.title),
			tree,
			node,
			titleOf
		);
		const head = table[0] ?? [];
		const lines = new Map<string, ImportSkip>();
		const line = (why: ImportSkipWhy, column: string): ImportSkip => {
			const known = lines.get(why + '\u0000' + column);
			if (known !== undefined) return known;
			const fresh: ImportSkip = { path: node.path ?? key, why, column, count: 0 };
			lines.set(why + '\u0000' + column, fresh);
			return fresh;
		};
		for (const left of csv.left) {
			const one = line(LEFT_WHY[left.why], (head[left.column] ?? '').trim());
			if (left.row > 0) one.count = (one.count ?? 0) + 1;
		}
		const rows: ImportRow[] = csv.rows.map((r, i) => {
			const page = pages.get(i) ?? null;
			const title = page === null ? r.title : (reads.get(page)?.title ?? r.title);
			const chars = Array.from(title);
			if (page !== null || chars.length <= TITLE_MAX_CHARS) return { page, title, values: r.values };
			// a row's page keeps a long title whole as its first paragraph; a row with none keeps what fits
			if (i < DATABASE_ROWS_MAX) {
				const one = line('cells_cut', titleName);
				one.count = (one.count ?? 0) + 1;
			}
			return { page, title: chars.slice(0, TITLE_MAX_CHARS).join(''), values: r.values };
		});
		skipped.push(...lines.values());
		read.push({ key, path: node.path, table, database: { titleName, properties: csv.properties, rows }, pages });
	}
	// the order sub-pages stand in, now that the rows' pages joined their tables' order
	const order = treeOrder(tree);
	const databases = new Map<string, ImportDatabase>();
	const cells = new Map<string, ReadonlyMap<string, string>>();
	const over = new Set<string>();
	for (const { key, path, table, database, pages } of read) {
		const rowOf = new Set(pages.values());
		for (const n of order) {
			if (n.parent === key && !rowOf.has(n.key)) database.rows.push({ page: n.key, title: titleOf(n), values: new Map() });
		}
		const head = table[0] ?? [];
		for (const [i, page] of pages) {
			const named = new Map<string, string>();
			head.forEach((name, col) => {
				if (!named.has(name.trim())) named.set(name.trim(), (table[i + 1]?.[col] ?? '').trim());
			});
			cells.set(page, named);
		}
		const past = database.rows.splice(DATABASE_ROWS_MAX);
		if (past.length > 0) skipped.push({ path, why: 'rows_over', count: past.length });
		for (const row of past) if (row.page !== null) over.add(row.page);
		databases.set(key, database);
	}
	const out = new Set<string>();
	for (const n of tree.nodes.values()) {
		for (let at: string | null = n.key; at !== null; at = tree.nodes.get(at)?.parent ?? null) {
			if (!over.has(at)) continue;
			out.add(n.key);
			break;
		}
	}
	return { databases, cells, out };
}

/**
 * The pages the files make (see `buildTree` for which, and under which), read in the member's browser: Markdown and
 * text by `readMarkdown`, HTML by `readHtml`, a CSV or TSV with at least its line of names as a database
 * (`databasesOf`), the page beside it that only repeats it (`repeats`) giving it its title and icon; a folder's page, the page of a file that could not be read and of an empty table stand empty. A row's
 * page keeps the property lines that repeat its row only where the row's cell says otherwise, and a page under a table
 * that is no row of it keeps them all. Then the links and files each page names inside the import are read (`relink`),
 * and each page held to what one made with its content takes (`fitTitle`, `fitTags`, `fitBlocks`). `on` is told after
 * each file read, `signal` stops the read between two files. A file no page is made of and none shows is `type` in
 * `skipped`; each path is named there once for each reason.
 */
export async function readImport(
	files: ImportFile[],
	on?: (done: number, total: number) => void,
	signal?: AbortSignal
): Promise<ImportPlan> {
	const skipped: ImportSkip[] = [];
	const tree = buildTree(files, skipped);
	const reads = new Map<string, PageRead>();
	const tables = new Map<string, string[][]>();
	// the tables first: a page under one sets apart the property lines that name its columns
	const reading = [...tree.nodes.values()]
		.filter((n) => n.kind !== 'folder')
		.sort((a, b) => Number(b.kind === 'csv') - Number(a.kind === 'csv'));
	let done = 0;
	on?.(done, reading.length);
	for (const node of reading) {
		signal?.throwIfAborted();
		const text = await textOf(node, skipped);
		if (text !== null && node.kind === 'csv') tables.set(node.key, parseCsv(text, extOf(node.path ?? '') === 'tsv'));
		else if (text !== null && node.kind === 'md') {
			const head = node.parent === null ? undefined : tables.get(node.parent)?.[0];
			reads.set(node.key, readMarkdown(text, tree, node, head === undefined ? null : new Set(head.map((x) => x.trim()))));
		} else if (text !== null && node.kind === 'html') reads.set(node.key, readHtml(text, tree, node));
		on?.(++done, reading.length);
	}
	signal?.throwIfAborted();
	// a table's own page beside it says nothing more than its title, as it was before a file's name took it, and its icon
	const repeated: string[] = [];
	for (const node of [...tree.nodes.values()]) {
		const key = node.path === null || node.path !== node.key ? null : stemOf(node.path);
		const table = key === null ? undefined : tables.get(key);
		const read = reads.get(node.key);
		if (key === null || table === undefined || read === undefined || !repeats(read, table)) continue;
		reads.set(key, { ...read, blocks: [], props: [] });
		reads.delete(node.key);
		tree.nodes.delete(node.key);
		repeated.push(node.key);
	}
	const titleOf = (n: TreeNode): string => reads.get(n.key)?.title ?? n.title;
	const { databases, cells, out } = databasesOf(tables, tree, reads, titleOf, skipped);
	const shown = new Map<string, ImportFile>();
	const blocksOf = new Map<string, NewBlock[]>();
	for (const [key, read] of reads) {
		const node = tree.nodes.get(key);
		if (node === undefined || out.has(key)) continue;
		const row = cells.get(key);
		const kept = read.props.filter((line) => row === undefined || oneLine(row.get(line.name) ?? '') !== oneLine(line.value)).flatMap((line) => line.blocks);
		blocksOf.set(key, relink([...kept, ...read.blocks], tree, node, shown, skipped));
	}
	const titles = new Map<string, string>();
	for (const database of databases.values()) for (const row of database.rows) if (row.page !== null) titles.set(row.page, row.title);
	const pages: ImportPage[] = [];
	for (const node of treeOrder(tree)) {
		if (out.has(node.key)) continue;
		const read = reads.get(node.key);
		const database = databases.get(node.key);
		const blocks = [...(blocksOf.get(node.key) ?? [])];
		// a database's title stays out of its blocks: a file's name passes the limit on no system kept in use
		const title = fitTitle(titles.get(node.key) ?? titleOf(node), database === undefined ? blocks : []);
		const tags = fitTags(read?.tags ?? [], node.path ?? node.key, skipped);
		const page: ImportPage = { key: node.key, parent: node.parent, title, icon: read?.icon ?? null, tags, blocks: fitBlocks(blocks) };
		if (database !== undefined) page.database = database;
		pages.push(page);
	}
	const used = new Set<string>([...shown.keys(), ...skipped.map((s) => s.path), ...repeated]);
	for (const node of tree.nodes.values()) if (node.path !== null) used.add(node.path);
	for (const path of tree.files.keys()) if (!used.has(path)) skipped.push({ path, why: 'type' });
	const said = new Set<string>();
	return {
		pages,
		files: shown,
		skipped: skipped.filter((s) => {
			const key = s.why + '\u0000' + s.path + '\u0000' + (s.column ?? '');
			if (said.has(key)) return false;
			said.add(key);
			return true;
		})
	};
}
