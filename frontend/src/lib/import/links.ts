// Paths inside an import, and the placeholders an imported page's blocks carry until the runner knows the ids and the
// uploaded files: a link to an imported page and a picture or file of the import name the page's key or the file's
// path, and `resolvePlan` writes the id or the asset in their place. Pure: no DOM, no network.

import type { NewBlock, TableData } from '#lib/editor/model/schema';
import type { ImportPage } from './types';

/** A private-use character around a placeholder: no exported text carries one, and no percent-encoding writes one. */
const MARK = '';
const REF = new RegExp(`${MARK}([pf])([^${MARK}]*)${MARK}`);

/** The placeholder standing for the imported page `key`, where its id goes: a mention's `href` and `data-page`, a page
 * block's `page`. */
export function pageRef(key: string): string {
	return MARK + 'p' + encodeURIComponent(key) + MARK;
}

/** The placeholder standing for the file of the import at `path`, where its uploaded address goes: a block's `src`. */
export function fileRef(path: string): string {
	return MARK + 'f' + encodeURIComponent(path) + MARK;
}

/** What a placeholder names: a page's key or a file's path; null for any other string. */
export function readRef(value: string | undefined): { kind: 'page' | 'file'; name: string } | null {
	const hit = REF.exec(value ?? '');
	if (hit === null || hit[0] !== value) return null;
	return { kind: hit[1] === 'p' ? 'page' : 'file', name: decodeURIComponent(hit[2] ?? '') };
}

/** `& < > "` of text inside HTML. */
export function escHtml(s: string): string {
	return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

/** A mention of the imported page `key` around `inner` (inline HTML), as the editor writes a page mention. */
export function mentionHtml(key: string, inner: string): string {
	const ref = pageRef(key);
	return `<a href="#p/${ref}" data-page="${ref}">${inner}</a>`;
}

/** A mention `mentionHtml` wrote: its key, then its inner HTML. */
const MENTION = new RegExp(`<a href="#p/(${MARK}p[^${MARK}]*${MARK})" data-page="\\1">([\\s\\S]*?)</a>`, 'g');

/** `html` with each mention of an imported page naming its id, or standing as its text when `idOf` has none. */
function resolveHtml(html: string, idOf: (key: string) => string | undefined): string {
	if (!html.includes(MARK)) return html;
	return html.replace(MENTION, (_m0, ref: string, inner: string) => {
		const id = idOf(readRef(ref)?.name ?? '');
		return id === undefined ? inner : `<a href="#p/${id}" data-page="${id}">${inner}</a>`;
	});
}

function resolveTable(table: TableData, idOf: (key: string) => string | undefined): TableData {
	return {
		...table,
		cols: table.cols.map((col) => ({ ...col })),
		rows: table.rows.map((row) => ({ ...row, cells: row.cells.map((cell) => ({ ...cell, html: resolveHtml(cell.html, idOf) })) }))
	};
}

/**
 * The page with its placeholders replaced, a new value: a mention of an imported page names `idOf(key)`, or stands as
 * its text when that answers nothing; a page block opens `idOf(key)`, or goes when it answers nothing; a block showing a
 * file of the import shows `assetOf(path)`, or, when that answers nothing, becomes a paragraph of the file's name, its
 * caption a paragraph after it. Every other field and block as it was.
 */
export function resolvePlan(
	page: ImportPage,
	idOf: (key: string) => string | undefined,
	assetOf: (path: string) => string | undefined
): ImportPage {
	const blocks: NewBlock[] = [];
	for (const one of page.blocks) {
		const b: NewBlock = { ...one };
		if (b.html !== undefined) b.html = resolveHtml(b.html, idOf);
		if (b.table !== undefined) b.table = resolveTable(b.table, idOf);
		const pageTo = readRef(b.page);
		if (pageTo !== null) {
			const id = idOf(pageTo.name);
			if (id === undefined) continue;
			b.page = id;
		}
		const fileAt = readRef(b.src);
		if (fileAt !== null) {
			const src = assetOf(fileAt.name);
			if (src === undefined) {
				blocks.push({ type: 'p', indent: b.indent, html: escHtml(b.name ?? baseOf(fileAt.name)) });
				if ((b.html ?? '') !== '') blocks.push({ type: 'p', indent: b.indent, html: b.html });
				continue;
			}
			b.src = src;
		}
		blocks.push(b);
	}
	return { ...page, tags: [...page.tags], blocks };
}

/** The address a picture of the import carries through the editor's Markdown and HTML readers, which keep a picture
 * only at a web address: a host no network answers (`.invalid`), the path percent-encoded, `!'()*` too, so that a
 * Markdown image's address never ends early. */
const PICTURE = 'https://import.invalid/';

/** A piece of an address percent-encoded, `!'()*` too, which would end a bare Markdown address early. */
function encodePart(s: string): string {
	return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/** The address of the file at `path`, and the words the text gave it (`''`: none), which become its caption. */
export function pictureUrl(path: string, words = ''): string {
	return PICTURE + encodePart(path) + (words === '' ? '' : '?' + encodePart(words));
}

/** The path a `pictureUrl` carries, and its words; null for any other address. */
export function pictureOf(src: string | undefined): { path: string; words: string } | null {
	if (src === undefined || !src.startsWith(PICTURE)) return null;
	const [path = '', words = ''] = src.slice(PICTURE.length).split('?');
	try {
		return { path: decodeURIComponent(path), words: decodeURIComponent(words) };
	} catch {
		return null;
	}
}

/** A path as one name: `\` read as `/`, empty, `.` and `..` segments gone (an archive's `..` names nothing inside
 * it), the Unicode NFC form (macOS writes names decomposed). */
export function cleanPath(path: string): string {
	return path
		.replace(/\\/g, '/')
		.split('/')
		.filter((s) => s !== '' && s !== '.' && s !== '..')
		.join('/')
		.normalize('NFC');
}

/** The folder of a path, `''` at the top. */
export function dirOf(path: string): string {
	const at = path.lastIndexOf('/');
	return at < 0 ? '' : path.slice(0, at);
}

/** The last segment of a path. */
export function baseOf(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1);
}

/** The path without its last extension: `a/b.md` → `a/b`. */
export function stemOf(path: string): string {
	return path.replace(/\.[^./]+$/, '');
}

/** The last extension, lower case, without its dot; `''` for none. */
export function extOf(path: string): string {
	return /\.([^./]+)$/.exec(baseOf(path))?.[1]?.toLowerCase() ?? '';
}

/** Whether an address leads inside the import: no scheme, no fragment alone, not from the root or another host. */
export function isRelative(href: string): boolean {
	const v = href.trim();
	return v !== '' && !/^([a-z][\w+.-]*:|#|\/)/i.test(v);
}

/** The path inside the import that `href`, written in a file of the folder `dir`, names: its query and fragment cut,
 * percent-decoding undone, `..` climbing out of `dir`, NFC (offidia's `importPath`). */
export function importPath(dir: string, href: string): string {
	let u = href.trim().replace(/[?#].*$/, '');
	try {
		u = decodeURIComponent(u);
	} catch {
		// a lone `%` stays as written
	}
	const parts = dir === '' ? [] : dir.split('/');
	for (const seg of u.replace(/\\/g, '/').split('/')) {
		if (seg === '' || seg === '.') continue;
		if (seg === '..') parts.pop();
		else parts.push(seg);
	}
	return parts.join('/').normalize('NFC');
}

/** The relative address of `to` from a file in the folder `fromDir`, each segment percent-encoded (`!'()*` too, so a
 * bare Markdown address holds it): what `importPath` reads back as `to`. */
export function relHref(fromDir: string, to: string): string {
	const here = fromDir === '' ? [] : fromDir.split('/');
	const there = to.split('/');
	let same = 0;
	while (same < here.length && same < there.length - 1 && here[same] === there[same]) same++;
	return [...here.slice(same).map(() => '..'), ...there.slice(same).map(encodePart)].join('/');
}
