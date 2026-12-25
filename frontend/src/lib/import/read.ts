// Reading an import (D-051): the files handed over become the pages to make, parents first, with the files they show
// and what was left out and why. Everything happens in the member's browser and nothing is sent: the runner draws the
// ids, uploads the files, replaces the placeholders (`resolvePlan`) and makes the pages one at a time.

import type { NewBlock } from '#lib/editor/model/schema';
import { csvBlocks, parseCsv } from './csv';
import { decodeText } from './decode';
import { fitBlocks, fitTags, fitTitle } from './fit';
import { readHtml } from './html';
import { extOf } from './links';
import { readMarkdown } from './markdown';
import type { PageRead } from './markdown';
import { relink } from './relink';
import type { Tree, TreeNode } from './tree';
import { buildTree, looseKey, treeOrder } from './tree';
import type { ImportFile, ImportPage, ImportPlan, ImportSkip } from './types';

export type { ImportFile, ImportPage, ImportPlan, ImportSkip, ImportSkipWhy } from './types';

/** The largest file a page is read from: past it the file is `too_large`, its page made empty. */
export const TEXT_MAX_BYTES = 64 * 2 ** 20;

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
 * Which page under a table each of its rows has: the page whose title is the row's first cell, else whose title is the
 * cell but for case and punctuation, else — Notion cuts a long name short in the file's name — whose title of twelve or
 * more such characters starts the cell; each page for one row at most. The keys found join the table's order.
 */
function rowPages(table: readonly string[][], tree: Tree, node: TreeNode, titleOf: (n: TreeNode) => string): (row: number) => string | null {
	const left = [...tree.nodes.values()].filter((n) => n.parent === node.key && n.kind !== 'folder');
	const found = new Map<number, string>();
	for (let row = 1; row < table.length; row++) {
		const cell = (table[row]?.[0] ?? '').trim();
		const loose = looseKey(cell);
		if (cell === '') continue;
		let at = left.findIndex((n) => titleOf(n) === cell);
		if (at < 0) at = left.findIndex((n) => looseKey(titleOf(n)) === loose);
		if (at < 0) at = left.findIndex((n) => looseKey(titleOf(n)).length >= 12 && loose.startsWith(looseKey(titleOf(n))));
		const hit = at < 0 ? undefined : left.splice(at, 1)[0];
		if (hit === undefined) continue;
		found.set(row, hit.key);
		node.order.push(hit.key);
	}
	return (row) => found.get(row) ?? null;
}

/**
 * The pages the files make (see `buildTree` for which, and under which), read in the member's browser: Markdown and
 * text by `readMarkdown`, HTML by `readHtml`, a CSV or TSV as a page holding a simple table whose rows' first cells
 * mention the pages under it (`csvBlocks`); a folder's page and the page of a file that could not be read stand empty.
 * Then the links and files each page names inside the import are read (`relink`), and each page held to what one made
 * with its content takes (`fitTitle`, `fitTags`, `fitBlocks`). `on` is told after each file read, `signal` stops the
 * read between two files. A file no page is made of and none shows is `type` in `skipped`; each path is named there once
 * for each reason.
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
	// the tables first: a page under one drops the property lines that name its columns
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
	const shown = new Map<string, ImportFile>();
	const blocksOf = new Map<string, NewBlock[]>();
	for (const [key, read] of reads) {
		const node = tree.nodes.get(key);
		if (node !== undefined) blocksOf.set(key, relink(read.blocks, tree, node, shown, skipped));
	}
	const titleOf = (n: TreeNode): string => reads.get(n.key)?.title ?? n.title;
	for (const [key, table] of tables) {
		const node = tree.nodes.get(key);
		if (node === undefined || node.path === null || node.file === null) continue;
		const made = csvBlocks(table, node.path, rowPages(table, tree, node, titleOf));
		if (made.cut) shown.set(node.path, node.file);
		blocksOf.set(key, made.blocks);
	}
	const pages: ImportPage[] = treeOrder(tree).map((node) => {
		const read = reads.get(node.key);
		const blocks = [...(blocksOf.get(node.key) ?? [])];
		const title = fitTitle(titleOf(node), blocks);
		const tags = fitTags(read?.tags ?? [], node.path ?? node.key, skipped);
		return { key: node.key, parent: node.parent, title, icon: read?.icon ?? null, tags, blocks: fitBlocks(blocks) };
	});
	const used = new Set<string>([...shown.keys(), ...skipped.map((s) => s.path)]);
	for (const node of tree.nodes.values()) if (node.path !== null) used.add(node.path);
	for (const path of tree.files.keys()) if (!used.has(path)) skipped.push({ path, why: 'type' });
	const said = new Set<string>();
	return {
		pages,
		files: shown,
		skipped: skipped.filter((s) => {
			const key = s.why + '\u0000' + s.path;
			if (said.has(key)) return false;
			said.add(key);
			return true;
		})
	};
}
