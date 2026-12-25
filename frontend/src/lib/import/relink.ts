// What a read page's blocks name inside the import, turned into placeholders `resolvePlan` replaces: a relative link to
// an imported page a mention of it, a paragraph of nothing but a mention of a sub-page that page's block (offidia's
// `importApply`); a picture or file named by a relative path its block (`kindOfFile`), the file then among those the
// import uploads; a file not among the files `missing`, its name left as text.

import { kindOfFile } from '#lib/editor/media/files';
import type { NewBlock, TableData } from '#lib/editor/model/schema';
import { baseOf, escHtml, extOf, fileRef, importPath, isRelative, mentionHtml, pageRef, pictureOf, readRef } from './links';
import type { Tree, TreeNode } from './tree';
import { findFile, findPage } from './tree';
import type { ImportFile, ImportSkip } from './types';

/** The extensions a link to a page carries: a link without one, or with one of these, that finds no page is no file. */
const PAGE_EXTS: ReadonlySet<string> = new Set(['', 'md', 'markdown', 'txt', 'html', 'htm', 'csv', 'tsv']);

let inert: Document | null = null;

/** A detached `<div>` in the one inert document the rewrites happen in. */
function box(): HTMLDivElement {
	inert ??= document.implementation.createHTMLDocument('');
	return inert.createElement('div');
}

/** What relinking one page shares across its blocks. */
interface Relink {
	tree: Tree;
	node: TreeNode;
	shown: Map<string, ImportFile>;
	skipped: ImportSkip[];
	missing: Set<string>;
}

function missingFile(r: Relink, path: string): void {
	if (r.missing.has(path)) return;
	r.missing.add(path);
	r.skipped.push({ path, why: 'missing' });
}

/** The block showing the file at `path` of the import, at `indent`, named `name`. */
function fileBlock(r: Relink, path: string, indent: number, name: string): NewBlock {
	const file = r.tree.files.get(path);
	if (file !== undefined) r.shown.set(path, file);
	return { type: kindOfFile({ type: '', name: path }), indent, src: fileRef(path), name };
}

/** Inline HTML with its relative links read: a page's a mention (its key added to the page's order), a file's its words
 * with the file's path added to `files`, anything else its words (a file's path that names nothing `missing`). */
function relinkHtml(html: string, r: Relink, files: string[]): string {
	if (!html.includes('<a ')) return html;
	const d = box();
	d.innerHTML = html;
	let changed = false;
	for (const a of Array.from(d.querySelectorAll('a[href]'))) {
		const href = a.getAttribute('href') ?? '';
		if (!isRelative(href)) continue;
		changed = true;
		const page = findPage(r.tree, r.node.dir, href, false);
		if (page !== undefined) {
			r.node.order.push(page.key);
			const tmp = box();
			tmp.innerHTML = mentionHtml(page.key, a.innerHTML);
			a.replaceWith(...Array.from(tmp.childNodes));
			continue;
		}
		const file = findFile(r.tree, r.node.dir, href, false);
		if (file !== undefined) files.push(file);
		else if (!PAGE_EXTS.has(extOf(importPath(r.node.dir, href)))) missingFile(r, importPath(r.node.dir, href));
		a.replaceWith(...Array.from(a.childNodes));
	}
	return changed ? d.innerHTML : html;
}

function relinkTable(table: TableData, r: Relink, files: string[]): TableData {
	return {
		...table,
		rows: table.rows.map((row) => ({ ...row, cells: row.cells.map((cell) => ({ ...cell, html: relinkHtml(cell.html, r, files) })) }))
	};
}

/** The one relative link a paragraph holds and nothing else: its address and its words; null otherwise. */
function loneLink(html: string): { href: string; words: string } | null {
	const d = box();
	d.innerHTML = html;
	const only = d.childNodes.length === 1 ? d.firstChild : null;
	if (only === null || only.nodeName !== 'A') return null;
	const href = (only as Element).getAttribute('href') ?? '';
	return isRelative(href) ? { href, words: (only.textContent ?? '').trim() } : null;
}

/** The mention a paragraph holds and nothing else: the page's key; null otherwise. */
function loneMention(html: string): string | null {
	const d = box();
	d.innerHTML = html;
	const only = d.childNodes.length === 1 ? d.firstChild : null;
	if (only === null || only.nodeName !== 'A') return null;
	return readRef((only as Element).getAttribute('data-page') ?? '')?.name ?? null;
}

/**
 * The page's blocks with what they name inside the import read. A picture at a `pictureUrl` is the block its file's
 * kind makes (`kindOfFile`: a picture, a video, a sound, a PDF or a file), named by the file, its caption its own or the
 * words of its address; one not among the files a paragraph of its name and one of its caption, the path `missing`. A paragraph of nothing but a relative link to a file
 * is that file's block named by the link's words. Elsewhere a relative link to a page is a mention of it, and one to a
 * file its words with the file's block after the block that holds it. A paragraph of nothing but a mention of a page
 * standing under this one is that page's block. Each page linked is added, in order, to the node's `order`.
 */
export function relink(
	blocks: readonly NewBlock[],
	tree: Tree,
	node: TreeNode,
	shown: Map<string, ImportFile>,
	skipped: ImportSkip[]
): NewBlock[] {
	const r: Relink = { tree, node, shown, skipped, missing: new Set() };
	const out: NewBlock[] = [];
	for (const one of blocks) {
		const shows = pictureOf(one.src);
		if (shows !== null) {
			const picture = shows.path;
			const caption = (one.html ?? '') !== '' ? one.html : escHtml(shows.words);
			// the reader already found the file, or named the path it would stand at
			const path = tree.files.has(picture) ? picture : tree.lower.get(picture.toLowerCase());
			if (path === undefined) {
				missingFile(r, picture);
				out.push({ type: 'p', indent: one.indent, html: escHtml(baseOf(picture)) });
				if (caption !== '') out.push({ type: 'p', indent: one.indent, html: caption });
				continue;
			}
			const b = fileBlock(r, path, one.indent, baseOf(path));
			if (caption !== '') b.html = caption;
			out.push(b);
			continue;
		}
		if (one.type === 'p' && one.html !== undefined) {
			const lone = loneLink(one.html);
			const file = lone === null || findPage(tree, node.dir, lone.href, false) !== undefined ? undefined : findFile(tree, node.dir, lone.href, false);
			if (lone !== null && file !== undefined) {
				out.push(fileBlock(r, file, one.indent, lone.words || baseOf(file)));
				continue;
			}
		}
		const files: string[] = [];
		const b: NewBlock = { ...one };
		if (b.html !== undefined) b.html = relinkHtml(b.html, r, files);
		if (b.table !== undefined) b.table = relinkTable(b.table, r, files);
		const sub = b.type === 'p' && b.html !== undefined ? loneMention(b.html) : null;
		if (sub !== null && tree.nodes.get(sub)?.parent === node.key) out.push({ type: 'page', indent: b.indent, page: pageRef(sub) });
		else out.push(b);
		for (const path of files) out.push(fileBlock(r, path, b.indent, baseOf(path)));
	}
	return out;
}
