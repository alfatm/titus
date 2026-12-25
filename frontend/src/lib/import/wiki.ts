// Obsidian's syntax in an imported Markdown file (offidia's import-obsidian.js), turned into the Markdown the editor's
// reader knows before it reads it: `[[Note]]`, `[[Note|words]]` and `[[Note#heading]]` a link to the note found by path,
// then by name; `![[picture.png]]` the picture; `![[Note]]` a link to the note. What finds nothing stays as typed.

import { baseOf, extOf, relHref, stemOf } from './links';
import type { Tree, TreeNode } from './tree';
import { findFile, findPage } from './tree';

/** The inside of `[[target#fragment|alias]]`; in a table cell the bar is written `\|`. */
interface WikiTarget {
	path: string;
	frag: string;
	alias: string;
}

function targetOf(inner: string): WikiTarget {
	const bar = inner.search(/\\?\|/);
	const head = bar < 0 ? inner : inner.slice(0, bar);
	const alias = bar < 0 ? '' : inner.slice(bar).replace(/^\\?\|/, '').trim();
	const hash = head.indexOf('#');
	return {
		path: (hash < 0 ? head : head.slice(0, hash)).trim(),
		frag: hash < 0 ? '' : head.slice(hash + 1).replace(/^\^/, '').trim(),
		alias
	};
}

/** Text safe inside a Markdown link's words: the characters the reader would take for marks, escaped. */
export function mdEsc(s: string): string {
	return s.replace(/([\\[\]*_`~$])/g, '\\$1');
}

/** Whether a wiki target names a file rather than a note: an extension other than a note's. */
function namesFile(path: string): boolean {
	const ext = extOf(path);
	return ext !== '' && ext !== 'md' && ext !== 'canvas' && ext !== 'base';
}

/** A link from the note `node` to `to`, as `importPath` reads it back. */
function linkTo(node: TreeNode, to: string): string {
	const rel = relHref(node.dir, to);
	return rel.startsWith('..') ? rel : './' + rel;
}

/** A picture or file a line embeds: its path, and the words the text gave it, which become its caption. */
export interface Embed {
	path: string;
	words: string;
}

/** An embed's words worth keeping: none for a width alone (Obsidian's `300`, `300x200`), nor for the file's own name,
 * which exports write there: with or without its extension, or the number that tells it from its namesakes (Notion
 * names `image 1.png` as `image.png`). */
export function embedWords(words: string, path: string): string {
	const said = words
		.replace(/\|\s*\d+(x\d+)?\s*$/, '')
		.replace(/\\([^\p{L}\p{N}\s])/gu, '$1')
		.trim();
	const base = baseOf(path);
	const plain = (s: string): string => (extOf(s) === extOf(base) ? stemOf(s) : s).replace(/\s+\d+$/, '');
	return plain(said) === plain(base) || /^\d+(x\d+)?$/.test(said) ? '' : said;
}

/** The placeholder an embedded file leaves in a line until the line is laid out: its index among the line's embeds. */
export function embedMark(n: number): string {
	return '\u0002' + n + '\u0002';
}

export const EMBED_MARK = /\u0002(\d+)\u0002/g;

/**
 * One piece of a line outside code with its wiki links rewritten: a link to a note found by path, then by name, whose
 * words are its alias, else its name (` › ` and the heading when it names one); a link to a file found the same way; an
 * embedded file as an `embedMark` (found, or at its path from the note when not: the missing file is then said); an
 * embedded note as a link to it. A link to a heading of this note is its words; anything else that finds nothing
 * stays as typed.
 */
export function rewriteWiki(piece: string, tree: Tree, node: TreeNode, embeds: Embed[]): string {
	return piece.replace(/(!?)\[\[([^[\]\n]+?)\]\]/g, (m0, bang: string, inner: string) => {
		const t = targetOf(inner);
		const name = t.path.split('/').pop() ?? '';
		if (bang !== '' && namesFile(t.path)) {
			const path = findFile(tree, node.dir, t.path, true) ?? t.path;
			return embedMark(embeds.push({ path, words: embedWords(t.alias, path) }) - 1);
		}
		const label = t.alias || (t.path === '' ? t.frag : name.replace(/\.md$/i, '') + (t.frag === '' ? '' : ' › ' + t.frag));
		if (t.path === '') return mdEsc(label);
		if (namesFile(t.path)) {
			const file = findFile(tree, node.dir, t.path, true);
			return file === undefined ? m0 : `[${mdEsc(label)}](${linkTo(node, file)})`;
		}
		const page = findPage(tree, node.dir, t.path, true);
		return page === undefined ? m0 : `[${mdEsc(label)}](${linkTo(node, page.key)})`;
	});
}

/** Obsidian's tags in a piece of text outside code: `#name`, its name letters, digits, `_`, `-` and `/`, not digits
 * alone; a heading's `# ` is none. */
export function vaultTags(piece: string): string[] {
	const out: string[] = [];
	for (const hit of piece.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_\-/]+)/gu)) {
		const tag = hit[1] ?? '';
		if (!/^[\d/]+$/.test(tag)) out.push(tag);
	}
	return out;
}
