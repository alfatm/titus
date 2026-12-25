// A Markdown or text file of an import as a page (offidia's `importReadMd`, import.js): its title, its tags and its
// blocks, read by the editor's own `markdownToBlocks`. Before that reader sees the text, the pictures and files the text
// names by relative paths are put on lines of their own at addresses it keeps (`pictureUrl`), Obsidian's wiki links
// become links (`wiki.ts`), and a relative link is written so that the reader does not take `note.md` for a web host.

import { markdownToBlocks } from '#lib/editor/paste-markdown';
import type { NewBlock } from '#lib/editor/model/schema';
import { htmlToText } from '#lib/editor/model/sanitize';
import { baseOf, importPath, isRelative, pictureUrl } from './links';
import type { Tree, TreeNode } from './tree';
import { findFile, looseKey } from './tree';
import { EMBED_MARK, embedMark, embedWords, mdEsc, rewriteWiki, vaultTags } from './wiki';
import type { Embed } from './wiki';

/** A `Property: value` line under the title of a page standing under a table: the column it names, its value's text,
 * and the blocks it reads as, left out of the page's own. */
export interface PropLine {
	name: string;
	value: string;
	blocks: NewBlock[];
}

/** What reading one file gives a page. */
export interface PageRead {
	/** Null: the file named none, the name of the file stands. */
	title: string | null;
	icon: string | null;
	tags: string[];
	blocks: NewBlock[];
	/** The lines that repeat the table's row (see `readMarkdown`), out of `blocks`: the caller puts back those it does
	 * not find in the row. */
	props: PropLine[];
}

/** The front matter at the very start: `---` lines around YAML holding at least one `key:` line. */
function frontMatter(text: string): { body: string; yaml: string } {
	const m = /^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text);
	if (m === null || !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .-]*[ \t]*:(?:[ \t]|$)/mu.test(m[1] ?? '')) return { body: text, yaml: '' };
	return { body: text.slice(m[0].length), yaml: m[1] ?? '' };
}

function unquote(s: string): string {
	return s.trim().replace(/^(["'])(.*)\1$/, '$2').trim();
}

/** A front matter's `title`, unquoted; `''` for none. */
function yamlTitle(yaml: string): string {
	return unquote(/^title[ \t]*:[ \t]*(.+)$/m.exec(yaml)?.[1] ?? '');
}

/** A front matter's `tags` (or `tag`): `[a, b]`, `a, b` or `a b` on its line, or `- a` lines under it. */
function yamlTags(yaml: string): string[] {
	const m = /^(?:tags|tag)[ \t]*:[ \t]*(.*)$/m.exec(yaml);
	if (m === null) return [];
	const own = (m[1] ?? '').trim();
	let list: string[];
	if (own.startsWith('[')) list = own.replace(/^\[|\]$/g, '').split(',');
	else if (own !== '') list = own.split(/[,\s]+/);
	else {
		list = [];
		for (const line of yaml.slice(m.index + m[0].length).split('\n').slice(1)) {
			const item = /^\s*-\s+(.*)$/.exec(line);
			if (item === null) break;
			list.push(item[1] ?? '');
		}
	}
	return list.map(unquote).filter((x) => x !== '');
}

/** What a front matter says that the page has no field for: its lines without `tags`, `tag` and, when it is `titled`
 * by it, `title`, each with the lines under it. */
function yamlRest(yaml: string, titled: boolean): string {
	const out: string[] = [];
	let taken = false;
	for (const line of yaml.split('\n')) {
		if (/^[^\s#-]/.test(line)) taken = /^tags?[ \t]*:/.test(line) || (titled && /^title[ \t]*:/.test(line));
		if (!taken) out.push(line);
	}
	return out.join('\n').trim();
}

/** The leading markers of a list item or a quote, which a line holding nothing else keeps no text with. */
const MARKERS = /^\s*(?:(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?|>\s?)*/;

/** A Markdown image: its words and its address, bare or in angle brackets, with an optional title. */
const IMAGE = /!\[([^\]]*)\]\(\s*(?:<([^<>]*)>|([^\s()]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

/** A link's address, bare or in angle brackets, right after its words. */
const LINK_TARGET = /\]\(\s*(<[^<>]*>|[^\s()<]+)/g;

/** The state the line walk keeps from line to line. */
interface Walk {
	tree: Tree;
	node: TreeNode;
	vault: boolean;
	tags: string[];
	/** Files a table's cell names, which no cell can show: they follow the page's blocks. */
	trailing: Embed[];
}

/**
 * A line outside code as the reader should see it: Obsidian's syntax rewritten (in a vault, `#tags` gathered as
 * well), each picture or file named by a relative path on a line of its own at the line's indent, after what is left of
 * the line (a line of nothing but markers goes); in a table row, which a picture cannot stand in, the file's name in its
 * place and the file after the page's blocks. A relative link that would read as a web host is written from `./`.
 */
function rewriteLine(line: string, walk: Walk): string[] {
	const embeds: Embed[] = [];
	const pieces = line.split(/(`+[^`]*`+)/);
	const rewritten = pieces
		.map((piece, i) => {
			if (i % 2 === 1) return piece; // a code span
			let s = rewriteWiki(piece, walk.tree, walk.node, embeds);
			if (walk.vault) walk.tags.push(...vaultTags(s));
			s = s.replace(IMAGE, (m0, alt: string, angle: string | undefined, bare: string | undefined) => {
				const url = (angle ?? bare ?? '').trim();
				if (!isRelative(url)) return m0;
				const path = findFile(walk.tree, walk.node.dir, url, false) ?? importPath(walk.node.dir, url);
				return embedMark(embeds.push({ path, words: embedWords(alt, path) }) - 1);
			});
			return s.replace(LINK_TARGET, (m0, target: string) => {
				const angle = target.startsWith('<');
				// the reader escapes `<` before it reads links: an address in angle brackets is written bare, its blanks
				// and brackets percent-encoded
				const bare = (angle ? target.slice(1, -1) : target).replace(/[ ()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
				if (!isRelative(bare) || (!angle && bare.startsWith('.'))) return m0;
				return '](' + (bare.startsWith('.') ? bare : './' + bare);
			});
		})
		.join('');
	if (embeds.length === 0) return [rewritten];
	if (rewritten.trimStart().startsWith('|')) {
		return [
			rewritten.replace(EMBED_MARK, (_m0, n: string) => {
				const embed = embeds[Number(n)] ?? { path: '', words: '' };
				walk.trailing.push(embed);
				return mdEsc(baseOf(embed.path));
			})
		];
	}
	const ws = /^[ \t]*/.exec(line)?.[0] ?? '';
	const rest = rewritten.replace(EMBED_MARK, '');
	const out = rest.replace(MARKERS, '').trim() === '' ? [] : [rest];
	for (const { path, words } of embeds) out.push(ws + `![](${pictureUrl(path, words)})`);
	return out;
}

/** The text with every line outside a fenced code block rewritten (`rewriteLine`), a vault's block ids taken off. Its
 * `%%comments%%` stay as typed: hidden in Obsidian, they are still the member's words. */
function rewrite(text: string, walk: Walk): string {
	const out: string[] = [];
	let fence: string | null = null;
	for (const raw of text.split('\n')) {
		const f = /^\s*(`{3,}|~{3,})/.exec(raw);
		if (fence !== null) {
			out.push(raw);
			const mark = f?.[1] ?? '';
			if (mark.charAt(0) === fence.charAt(0) && mark.length >= fence.length && /^\s*[`~]+\s*$/.test(raw)) fence = null;
			continue;
		}
		if (f !== null) {
			fence = f[1] ?? '';
			out.push(raw);
			continue;
		}
		let line: string | null = raw;
		if (walk.vault) {
			line = raw.replace(/\s\^[A-Za-z0-9-]+\s*$/, ''); // a block's id at the line's end
			if (/^\s*\^[A-Za-z0-9-]+\s*$/.test(line)) line = null;
		}
		if (line !== null) out.push(...rewriteLine(line, walk));
	}
	return out.join('\n');
}

/** The plain text of a heading line's words, as the reader renders them. */
function headingText(line: string): string {
	const first = markdownToBlocks(line)[0];
	return htmlToText(first?.html ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * A Markdown or text file as a page. The title is the first line's `# ` heading, taken off the text (in a vault only
 * when it is the note's name: Obsidian's title is the file's name), else front matter's `title`, else none. The tags
 * are front matter's `tags`, and in a vault (`tree.vault`) the `#tags` of the text too. Under a title of a page that
 * stands under a table (`heads`: the table's header names), Notion's `Property: value` lines go to `props` when every
 * one of them names a column. The blocks are `markdownToBlocks`', the files a table's cells name after them, and last
 * what else the front matter says (`yamlRest`), as a code block: the page has no field for it.
 */
export function readMarkdown(text: string, tree: Tree, node: TreeNode, heads: ReadonlySet<string> | null): PageRead {
	const fm = frontMatter(text);
	const walk: Walk = { tree, node, vault: tree.vault, tags: yamlTags(fm.yaml), trailing: [] };
	const lines = fm.body.split('\n');
	let i = 0;
	while (i < lines.length && (lines[i] ?? '').trim() === '') i++;
	let title: string | null = null;
	const props: PropLine[] = [];
	const fromYaml = yamlTitle(fm.yaml);
	const head = /^#\s+(.+?)(?:\s+#+)?\s*$/.exec(lines[i] ?? '');
	const named = head === null ? '' : headingText(lines[i] ?? '');
	if (head !== null && named !== '' && (!tree.vault || looseKey(named) === looseKey(node.title))) {
		title = named;
		lines.splice(0, i + 1);
		if (heads !== null) {
			let j = 0;
			while (j < lines.length && (lines[j] ?? '').trim() === '') j++;
			let k = j;
			while (k < lines.length && (lines[k] ?? '').trim() !== '') {
				const prop = /^([^:]{1,80}):(\s|$)/.exec(lines[k] ?? '');
				if (prop === null || !heads.has((prop[1] ?? '').trim())) break;
				k++;
			}
			const all = k < lines.length ? (lines[k] ?? '').trim() === '' : true;
			if (k > j && all) {
				for (const line of lines.slice(j, k)) {
					const at = line.indexOf(':');
					props.push({ name: line.slice(0, at).trim(), value: line.slice(at + 1).trim(), blocks: markdownToBlocks(rewrite(line, walk)) });
				}
				lines.splice(0, k);
			}
		}
	} else if (fromYaml !== '') {
		title = fromYaml;
	}
	const titled = title === fromYaml;
	const blocks = markdownToBlocks(rewrite(lines.join('\n'), walk));
	for (const { path, words } of walk.trailing) blocks.push({ type: 'image', indent: 0, src: pictureUrl(path, words) });
	const kept = yamlRest(fm.yaml, titled);
	if (kept !== '') blocks.push({ type: 'code', indent: 0, text: kept, lang: 'yaml' });
	return { title, icon: null, tags: walk.tags, blocks, props };
}
