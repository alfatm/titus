// Obsidian's syntax in an imported Markdown file (offidia's import-obsidian.js), turned into the Markdown the editor's
// reader knows before it reads it: `[[Note]]`, `[[Note|words]]` and `[[Note#heading]]` a link to the note found by path,
// then by name; `![[picture.png]]` the picture; `![[Note]]` a link to the note. What finds nothing stays as typed.

import { extOf, relHref } from './links';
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

/** What the rewrite of a line found that is no text: the pictures and files embedded, by path, in their order. */
export interface Embeds {
	paths: string[];
}

/** The placeholder an embedded file leaves in a line until the line is laid out: its index among `Embeds.paths`. */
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
export function rewriteWiki(piece: string, tree: Tree, node: TreeNode, embeds: Embeds): string {
	return piece.replace(/(!?)\[\[([^[\]\n]+?)\]\]/g, (m0, bang: string, inner: string) => {
		const t = targetOf(inner);
		const name = t.path.split('/').pop() ?? '';
		if (bang !== '' && namesFile(t.path)) {
			const path = findFile(tree, node.dir, t.path, true) ?? t.path;
			return embedMark(embeds.paths.push(path) - 1);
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

/** A line of a vault with its `%%comments%%` taken out, `open` telling whether a comment runs on from the line before;
 * the line and whether one runs on after it. A line that held nothing but a comment comes back null. */
export function dropComments(line: string, open: boolean): { line: string | null; open: boolean } {
	let out = '';
	let rest = line;
	let inside = open;
	while (rest !== '') {
		const at = rest.indexOf('%%');
		if (inside) {
			if (at < 0) break;
			inside = false;
			rest = rest.slice(at + 2);
			continue;
		}
		if (at < 0) {
			out += rest;
			break;
		}
		out += rest.slice(0, at);
		inside = true;
		rest = rest.slice(at + 2);
	}
	return { line: line.trim() !== '' && out.trim() === '' ? null : out, open: inside };
}
