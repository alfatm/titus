// An HTML file of an import as a page (offidia's `importReadHtml`, import.js): Notion's HTML export, the app's own
// export, a saved web page. Its title, icon and tags come off the page's head; its body is read by the editor's own
// `htmlToBlocks`, which reads Notion's callouts, after the pictures it names by relative paths are given addresses that
// reader keeps (`pictureUrl`), and its relative links are written so that it does not take `note.html` for a web host.

import { htmlToBlocks } from '#lib/editor/paste-html';
import { ICON_MAX_BYTES } from '#lib/editor/model/page';
import { importPath, isRelative, pictureUrl } from './links';
import type { PageRead } from './markdown';
import type { Tree, TreeNode } from './tree';
import { findFile } from './tree';

/** An element's text, its white-space runs one space, trimmed. */
function textOf(el: Element | null): string {
	return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** Notion's page icon: the text of its header's icon, an emoji of at most four characters that fits an icon; a picture
 * icon is none. */
function iconOf(doc: Document): string | null {
	const t = textOf(doc.querySelector('.page-header-icon .icon'));
	if (t === '' || [...t].length > 4 || new TextEncoder().encode(t).length > ICON_MAX_BYTES) return null;
	return t;
}

/**
 * An HTML file as a page. The title is Notion's `.page-title`, else the document's `<title>`, else none; Notion's
 * `.page-body` is the content when there is one, else the whole body without its first `<h1>` when that repeats the
 * title. Notion's header icon is the page's icon; the export's line of tags (`p.tags`) its tags, and its cover goes.
 */
export function readHtml(text: string, tree: Tree, node: TreeNode): PageRead {
	const doc = new DOMParser().parseFromString(text, 'text/html');
	const title = textOf(doc.querySelector('.page-title')) || textOf(doc.querySelector('title'));
	const icon = iconOf(doc);
	let body = doc.querySelector('.page-body');
	if (body === null) {
		body = doc.body;
		const h1 = body.querySelector('h1');
		if (h1 !== null && title !== '' && textOf(h1) === title) h1.remove();
	}
	const tags: string[] = [];
	for (const line of Array.from(body.querySelectorAll(':scope > p.tags'))) {
		for (const span of Array.from(line.querySelectorAll('span'))) tags.push(textOf(span));
		line.remove();
	}
	for (const cover of Array.from(body.querySelectorAll(':scope > figure.cover'))) cover.remove();
	for (const img of Array.from(body.querySelectorAll('img[src]'))) {
		const src = (img.getAttribute('src') ?? '').trim();
		if (!isRelative(src)) continue;
		img.setAttribute('src', pictureUrl(findFile(tree, node.dir, src, false) ?? importPath(node.dir, src)));
	}
	for (const a of Array.from(body.querySelectorAll('a[href]'))) {
		const href = (a.getAttribute('href') ?? '').trim();
		if (isRelative(href) && !href.startsWith('.')) a.setAttribute('href', './' + href);
	}
	return { title: title === '' ? null : title, icon, tags, blocks: htmlToBlocks(body.innerHTML), props: [] };
}
