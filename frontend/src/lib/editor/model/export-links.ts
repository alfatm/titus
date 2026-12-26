// Where an exported page's links lead (D-037). Stored, a page names another page by `#p/<id>` and a picture or a file
// by `asset:<id>` (D-025, D-034): neither opens outside the app, so an export writes the workspace's addresses in their
// place. An uploaded picture is a link, not a picture, in a file read outside the app: the session's cookie does not
// travel with an `<img>` there, and the picture would show broken.

import { mediaUrl } from '../media/src';
import { blockMentionRef } from './block-ref';

/** Where an exported page's links lead (D-037). The clipboard passes none: its HTML is read back by Titus's own
 * paste, which wants the stored `#p/` links and `asset:` names. */
export interface ExportLinks {
	/** The workspace's address, which a link written without one (`/p/<id>`) stands on. */
	origin: string;
	/** The address of page `pageId`, or of its block `blockId` when given. */
	page(pageId: string, blockId?: string): string;
	/** The address a picture's or file's stored `src` takes; null: nothing is written for it, as the editor shows
	 * nothing for it. */
	file(src: string): string | null;
	/** Whether a picture at `file(src)` shows where the export is read; else it is written as a link to it. */
	shows(src: string): boolean;
	/** What a link to a picture without a name reads. */
	picture: string;
	/** Whether the export carries the file at `src` beside the page (an archive with its files): a video or an audio
	 * is then written as its player too. Absent: it carries none. */
	carried?(src: string): boolean;
	/** The `id` each block of the page being written carries, by block id: only the blocks some link of the export
	 * leads to (`linkedBlocks`), so the file stays clean. A table of contents leads to each heading at its `#<id>`.
	 * Absent: no block carries one (the clipboard; Markdown, which has no anchors). */
	anchors?: ReadonlyMap<string, string>;
	/** A database shown in a page (block `type: 'database'`, D-056) written under its link as the table of the block's
	 * place `set`, in `format`, its rows' links through `links` (D-073); absent, or undefined for one: the link alone
	 * (the clipboard, a view nothing read the database for). */
	table?(database: string, set: string | undefined, format: 'md' | 'html', links: ExportLinks): string | undefined;
}

/** The ids the blocks of `linked` carry, by page and then by block: `name(pageId, blockId)` for each. */
export function anchorIds(
	linked: ReadonlyMap<string, ReadonlySet<string>>,
	name: (pageId: string, blockId: string) => string
): Map<string, Map<string, string>> {
	const out = new Map<string, Map<string, string>>();
	for (const [pageId, blocks] of linked) {
		out.set(pageId, new Map([...blocks].map((blockId) => [blockId, name(pageId, blockId)])));
	}
	return out;
}

/** `links` for page `pageId` written in a file of its own, whose blocks in `anchors` carry those ids: a link to one of
 * them leads to `#<id>` in the same file; any other link, a block not in `anchors` among them, where `links` says. */
export function anchoredLinks(links: ExportLinks, pageId: string, anchors: ReadonlyMap<string, string>): ExportLinks {
	return {
		...links,
		page: (to, blockId) => {
			const anchor = to === pageId && blockId !== undefined ? anchors.get(blockId) : undefined;
			return anchor === undefined ? links.page(to, blockId) : '#' + encodeURIComponent(anchor);
		},
		anchors
	};
}

/** The links of a file standing alone: a page at `<origin>/p/<id>`, a block at `<origin>/p/<id>#<block>` (the forms
 * *Copy link* and *Copy link to block* give), an uploaded file at `<origin>/v1/assets/<id>`, any other `src` as
 * `mediaUrl` answers it. A picture shows when it carries its own bytes (`data:`) or lives on another site; one that
 * lives in this workspace shows only when `shown`: the export is read inside the app (its print), where an uploaded
 * picture loads. */
export function workspaceLinks(origin: string, picture: string, shown = false): ExportLinks {
	return {
		origin,
		page: (pageId, blockId) => `${origin}/p/${pageId}` + (blockId === undefined ? '' : `#${blockId}`),
		file: (src) => {
			const url = mediaUrl(src);
			if (url === undefined) return null;
			return url.startsWith('/') ? origin + url : url;
		},
		shows: (src) => {
			const url = mediaUrl(src);
			if (url === undefined) return false;
			const ours = url.startsWith('/') || url.startsWith(origin + '/');
			return ours ? shown : true;
		},
		picture
	};
}

/** The page a page mention's href names — exactly `#p/<id>`, no further `/` — or null. */
function pageMentionId(href: string): string | null {
	const m = /^#p\/([^/]+)$/.exec(href);
	return m === null ? null : (m[1] ?? null);
}

/** Where the link `href` leads in the export: a page or a block of the workspace, however it is named (a mention, an
 * address with the origin or without), as `links.page` says; any other address without an origin on the workspace's;
 * null for a link that stands as it is. */
function linkTarget(href: string, links: ExportLinks): string | null {
	const ref = blockMentionRef(href);
	if (ref !== null) return links.page(ref.pageId, ref.blockId);
	const pageId = pageMentionId(href);
	if (pageId !== null) return links.page(pageId);
	if (!href.startsWith('/') && !href.startsWith(links.origin + '/')) return null;
	if (!URL.canParse(href, links.origin)) return null;
	const url = new URL(href, links.origin);
	const page = url.origin === links.origin && url.search === '' ? /^\/p\/([^/]+)$/.exec(url.pathname) : null;
	if (page === null) return url.href;
	const block = url.hash.slice(1);
	return links.page(page[1] ?? '', block === '' ? undefined : block);
}

/** `html` with each link to a page or a block of the workspace pointing where `links` says, a mention's `data-page` and
 * `data-block` dropped, and any other address without an origin given the workspace's; every other link as it stands.
 * Parsed in a `<template>`, inertly, only when it holds a link. */
export function relinkHtml(html: string, links: ExportLinks): string {
	if (!html.includes('<a ')) return html;
	const box = document.createElement('template');
	box.innerHTML = html;
	for (const a of Array.from(box.content.querySelectorAll('a[href]'))) {
		const target = linkTarget(a.getAttribute('href') ?? '', links);
		if (target === null) continue;
		a.setAttribute('href', target);
		a.removeAttribute('data-page');
		a.removeAttribute('data-block');
	}
	return box.innerHTML;
}
