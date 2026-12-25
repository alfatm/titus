// Where an exported page's links lead (D-037). Stored, a page names another page by `#p/<id>` and a picture or a file
// by `asset:<id>` (D-025, D-034): neither opens outside the app, so an export writes the workspace's addresses in their
// place. An uploaded picture is a link, not a picture, in a file read outside the app: the session's cookie does not
// travel with an `<img>` there, and the picture would show broken.

import { mediaUrl } from '../media/src';
import { blockMentionRef } from './block-ref';

/** Where an exported page's links lead (D-037). The clipboard passes none: its HTML is read back by Titus's own
 * paste, which wants the stored `#p/` links and `asset:` names. */
export interface ExportLinks {
	/** The address of page `pageId`, or of its block `blockId` when given. */
	page(pageId: string, blockId?: string): string;
	/** The address a picture's or file's stored `src` takes; null: nothing is written for it, as the editor shows
	 * nothing for it. */
	file(src: string): string | null;
	/** Whether a picture at `file(src)` shows where the export is read; else it is written as a link to it. */
	shows(src: string): boolean;
	/** What a link to a picture without a name reads. */
	picture: string;
}

/** The links of a file standing alone: a page at `<origin>/p/<id>`, a block at `<origin>/p/<id>#<block>` (the forms
 * *Copy link* and *Copy link to block* give), an uploaded file at `<origin>/v1/assets/<id>`, any other `src` as
 * `mediaUrl` answers it. A picture shows when it carries its own bytes (`data:`) or lives on another site; one that
 * lives in this workspace shows only when `shown`: the export is read inside the app (its print), where an uploaded
 * picture loads. */
export function workspaceLinks(origin: string, picture: string, shown = false): ExportLinks {
	return {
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

/** `html` with each page mention (`#p/<id>`) and block mention (`#p/<page>/b/<block>`) pointing where `links` says,
 * its `data-page` and `data-block` dropped; every other link as it stands. Parsed in a `<template>`, inertly, only
 * when it holds `#p/`. */
export function relinkHtml(html: string, links: ExportLinks): string {
	if (!html.includes('#p/')) return html;
	const box = document.createElement('template');
	box.innerHTML = html;
	for (const a of Array.from(box.content.querySelectorAll('a[href^="#p/"]'))) {
		const href = a.getAttribute('href') ?? '';
		const ref = blockMentionRef(href);
		const pageId = ref === null ? pageMentionId(href) : null;
		let target: string | null = null;
		if (ref !== null) target = links.page(ref.pageId, ref.blockId);
		else if (pageId !== null) target = links.page(pageId);
		if (target === null) continue;
		a.setAttribute('href', target);
		a.removeAttribute('data-page');
		a.removeAttribute('data-block');
	}
	return box.innerHTML;
}
