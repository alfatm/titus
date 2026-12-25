// The pages an import's files make, before any is read (offidia's `importReadTree`, import.js): the folder `Name/` holds
// the sub-pages of `Name.md`, a folder with no file of its name is an empty page, the shell folder around everything is
// skipped, Notion's 32-hex suffix goes from names, and a link or a wiki link finds its page by path, then by name.

import { baseOf, cleanPath, dirOf, extOf, importPath, stemOf } from './links';
import type { ImportFile, ImportSkip } from './types';

/** What a page is read from. */
export type NodeKind = 'md' | 'html' | 'csv' | 'folder';

/** One page of the import, as the tree knows it and its reading fills it. */
export interface TreeNode {
	key: string;
	kind: NodeKind;
	/** The file it is read from; null for a folder. */
	path: string | null;
	file: ImportFile | null;
	/** The folder its file's relative links are read from. */
	dir: string;
	/** Its name, the title until its file gives one. */
	title: string;
	parent: string | null;
	/** The keys of the pages its text links to, in order: the order of its sub-pages. */
	order: string[];
}

/** The file kinds pages are made of, by extension. */
const KIND_OF: Readonly<Record<string, NodeKind>> = {
	md: 'md',
	markdown: 'md',
	txt: 'md',
	html: 'html',
	htm: 'html',
	csv: 'csv',
	tsv: 'csv'
};

/** The extensions a link to a page carries, or none. */
const PAGE_EXTS: ReadonlySet<string> = new Set(['', ...Object.keys(KIND_OF)]);

/** Which of two files for one page stands: a table over a text, a text over a page of HTML. */
const RANK: Readonly<Record<string, number>> = { csv: 3, md: 2, html: 1, folder: 0 };

/** Notion's 32 hexadecimal digits after a name. */
const NOTION_ID = /\s+[0-9a-f]{32}$/i;

/** The title a path's last segment gives: Notion's id cut off; empty stays empty, the reader names it. */
export function titleOfName(key: string): string {
	return baseOf(key).replace(NOTION_ID, '').trim();
}

/** A name as two of its spellings compare: NFC, lower case, letters and digits alone (offidia's `importKey`). */
export function looseKey(s: string): string {
	return s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** The import's pages and the files around them. */
export interface Tree {
	nodes: Map<string, TreeNode>;
	/** Every file kept, by its path. */
	files: Map<string, ImportFile>;
	/** A `.obsidian/` folder was among the files. */
	vault: boolean;
	/** The folder vault-relative and shell-relative paths start in. */
	root: string;
	/** A kept file's path by its lower case. */
	lower: Map<string, string>;
	/** Kept files' paths by their name in lower case. */
	byBase: Map<string, string[]>;
	/** Pages' keys by their name as `looseKey` writes it. */
	byName: Map<string, string[]>;
}

function push(map: Map<string, string[]>, key: string, value: string): void {
	const list = map.get(key);
	if (list === undefined) map.set(key, [value]);
	else list.push(value);
}

/** A path's folder chain, nearest first, stopping at the shell around everything. */
function folders(key: string, shell: string): string[] {
	const out: string[] = [];
	for (let d = dirOf(key); d !== '' && !shell.startsWith(d + '/'); d = dirOf(d)) out.push(d);
	return out;
}

/**
 * The tree of the files: each `md`/`markdown`/`txt`, `html`/`htm`, `csv`/`tsv` file a page keyed by its path without
 * the extension (`Name_all.csv` keyed as `Name`, Notion's whole table winning over its view); of two files for one key
 * the table has it, then the text, then the HTML, and the other is a page of its own, keyed by its whole path; it is
 * `duplicate` when it is Notion's, whose export writes one page in several forms; two files of one path, the second
 * `duplicate`.
 * Dot files and folders, `__MACOSX` and `Thumbs.db` go unsaid (a `.obsidian/` folder marks a vault). In a vault, the
 * note `Folder/Folder.md` with no `Folder.md` is the folder's page. The single folder around everything is no page;
 * every other folder with no file of its name is one, empty. Each page stands under the page of its folder.
 */
export function buildTree(input: readonly ImportFile[], skipped: ImportSkip[]): Tree {
	const files = new Map<string, ImportFile>();
	let vault = false;
	let vaultRoot: string | null = null;
	for (const file of input) {
		const path = cleanPath(file.path);
		const segs = path.split('/');
		const at = segs.indexOf('.obsidian');
		if (at >= 0) {
			vault = true;
			const root = segs.slice(0, at).join('/');
			if (vaultRoot === null || root.length < vaultRoot.length) vaultRoot = root;
		}
		if (path === '' || segs.includes('__MACOSX') || segs.some((s) => s.startsWith('.')) || /^thumbs\.db$/i.test(baseOf(path))) {
			continue;
		}
		if (files.has(path)) {
			skipped.push({ path, why: 'duplicate' });
			continue;
		}
		files.set(path, { path, size: file.size, bytes: () => file.bytes() });
	}
	const nodes = new Map<string, TreeNode>();
	for (const [path, file] of files) {
		const kind = KIND_OF[extOf(path)];
		if (kind === undefined) continue;
		let key = stemOf(path);
		const whole = kind === 'csv' && /_all$/i.test(key);
		if (whole) key = key.slice(0, -4);
		const page: TreeNode = { key, kind, path, file, dir: dirOf(path), title: titleOfName(key), parent: null, order: [] };
		const old = nodes.get(key);
		if (old !== undefined) {
			const oldWhole = old.path !== null && /_all\.[^./]+$/i.test(old.path);
			const wins = (RANK[kind] ?? 0) > (RANK[old.kind] ?? 0) || (kind === old.kind && whole && !oldWhole);
			const lost = wins ? old : page;
			// Notion writes one page in several forms, under its id; two files a person named alike are two pages
			const same = NOTION_ID.test(key) || (kind === old.kind && whole !== oldWhole);
			if (same) skipped.push({ path: lost.path ?? '', why: 'duplicate' });
			else nodes.set(lost.path ?? key, { ...lost, key: lost.path ?? key });
			if (!wins) continue;
		}
		nodes.set(key, page);
	}
	if (vault) {
		for (const [key, node] of [...nodes]) {
			const d = dirOf(key);
			if (d === '' || node.kind !== 'md' || baseOf(d) !== baseOf(key) || nodes.has(d)) continue;
			nodes.delete(key);
			nodes.set(d, { ...node, key: d, title: titleOfName(d) });
		}
	}
	// the single folder around everything, as deep as it goes
	let shell = '';
	for (;;) {
		const tops = new Set<string>();
		let deeper = false;
		for (const key of nodes.keys()) {
			const rest = key.slice(shell.length);
			const cut = rest.indexOf('/');
			tops.add(cut < 0 ? rest : rest.slice(0, cut));
			if (cut >= 0) deeper = true;
		}
		const only = tops.size === 1 ? [...tops][0] : undefined;
		if (only === undefined || !deeper || nodes.has(shell + only)) break;
		shell += only + '/';
	}
	for (const key of [...nodes.keys()]) {
		for (const d of folders(key, shell)) {
			if (!nodes.has(d)) nodes.set(d, { key: d, kind: 'folder', path: null, file: null, dir: dirOf(d), title: titleOfName(d), parent: null, order: [] });
		}
	}
	for (const node of nodes.values()) node.parent = folders(node.key, shell).find((d) => nodes.has(d)) ?? null;
	const lower = new Map<string, string>();
	const byBase = new Map<string, string[]>();
	for (const path of files.keys()) {
		lower.set(path.toLowerCase(), path);
		push(byBase, baseOf(path).toLowerCase(), path);
	}
	const byName = new Map<string, string[]>();
	for (const node of nodes.values()) if (node.kind !== 'folder') push(byName, looseKey(baseOf(node.key)), node.key);
	return { nodes, files, vault, root: vaultRoot ?? shell.replace(/\/$/, ''), lower, byBase, byName };
}

/** Of several paths, the one sharing the most leading folders with `dir`, then the shortest (as Obsidian picks). */
function nearest(paths: readonly string[], dir: string): string | undefined {
	const ds = dir === '' ? [] : dir.split('/');
	const score = (p: string): number => {
		const ps = p.split('/');
		let n = 0;
		while (n < ds.length && n < ps.length - 1 && ps[n] === ds[n]) n++;
		return n;
	};
	return [...paths].sort((a, b) => score(b) - score(a) || a.length - b.length)[0];
}

/** The file kept at `path`, its case ignored when no file has it exactly; undefined for none. */
function fileAt(tree: Tree, path: string): string | undefined {
	return tree.files.has(path) ? path : tree.lower.get(path.toLowerCase());
}

/** The file of the import that `rel`, written in the folder `dir`, names: by its path from `dir`, then from the root,
 * then — `byName` — by its name, the nearest of several; undefined for none. */
export function findFile(tree: Tree, dir: string, rel: string, byName: boolean): string | undefined {
	const hit = fileAt(tree, importPath(dir, rel)) ?? fileAt(tree, importPath(tree.root, rel));
	if (hit !== undefined || !byName) return hit;
	return nearest(tree.byBase.get(baseOf(importPath('', rel)).toLowerCase()) ?? [], dir);
}

/** The page of the import that `href`, written in the folder `dir`, names: by its path from `dir` (with or without a
 * page's extension, Notion's `_all` table too), then from the root, then — `byName` — by its name, the nearest of
 * several; undefined for none, and for an address naming a file of another kind. */
export function findPage(tree: Tree, dir: string, href: string, byName: boolean): TreeNode | undefined {
	const at = importPath(dir, href);
	if (!PAGE_EXTS.has(extOf(at))) return tree.nodes.get(at);
	const top = importPath(tree.root, href);
	for (const path of [at, top]) {
		const key = stemOf(path);
		const hit = tree.nodes.get(path) ?? tree.nodes.get(key) ?? tree.nodes.get(key.replace(/_all$/i, ''));
		if (hit !== undefined) return hit;
	}
	if (!byName) return undefined;
	const name = looseKey(baseOf(stemOf(at)));
	if (name === '') return undefined;
	const pick = nearest(tree.byName.get(name) ?? [], dir);
	return pick === undefined ? undefined : tree.nodes.get(pick);
}

/** The pages parents first, each one's sub-pages in the order its text links to them, then by title as numbers sort. */
export function treeOrder(tree: Tree): TreeNode[] {
	const kids = new Map<string | null, TreeNode[]>();
	for (const node of tree.nodes.values()) {
		const list = kids.get(node.parent) ?? [];
		list.push(node);
		kids.set(node.parent, list);
	}
	const out: TreeNode[] = [];
	const visit = (parent: TreeNode | null): void => {
		const order = parent?.order ?? [];
		const rank = (n: TreeNode): number => {
			const at = order.indexOf(n.key);
			return at < 0 ? Number.MAX_SAFE_INTEGER : at;
		};
		const list = (kids.get(parent?.key ?? null) ?? []).sort(
			(a, b) => rank(a) - rank(b) || collator.compare(a.title, b.title) || collator.compare(a.key, b.key)
		);
		for (const node of list) {
			out.push(node);
			visit(node);
		}
	};
	visit(null);
	return out;
}
