// The PDF of *Export…* (D-037): the pages as one document, each on a sheet of its own, handed to the browser's print
// dialog from a hidden frame, where *Save as PDF* writes the file. The frame is written into rather than given a
// `srcdoc`: the app sends no Content-Security-Policy that would tell the two apart, and a frame written into keeps the
// window it was made with, so nothing navigates between making the frame and printing it.

import type { ExportLinks } from '#lib/editor/model/export-links';
import { anchorIds } from '#lib/editor/model/export-links';
import type { PageExtra } from '#lib/editor/model/html';
import { blocksToHtml, coverHtml, escHtml, EXPORT_STYLE, iconHtml, linkedBlocks, lookAttrs, tagsHtml } from '#lib/editor/model/html';
import type { PageTitleOf } from '#lib/editor/model/markdown';
import type { MentionPage } from '#lib/editor/page-ops';
import type { ReadPage } from './read-page.svelte';

/** The pages as one document to print (D-037): `<title>` the first page's, then each page an `<article id="x-<id>">`
 * wearing its font and small text (D-039), holding its cover, its `<h1>`, its tags (D-047) and its blocks, its breadcrumb at the path `pathOf` gives it, `EXPORT_STYLE`;
 * what `extraOf` gives a page beside its blocks (a database's icon and table, a row's properties), written with the
 * links of the set. A link to a page
 * of the set leads to that page's `#x-<id>`; to a block of one, however it names it, to the block's
 * `#x-<page>-<block>`, which only blocks some link leads to carry (`linkedBlocks`, a table of contents' headings among
 * them), else to its page's; any other leads where `links` says. */
export function printDocument(
	pages: readonly ReadPage[],
	untitled: string,
	titleOf: PageTitleOf,
	pathOf: (page: ReadPage) => readonly MentionPage[],
	lang: string,
	links: ExportLinks,
	extraOf: (page: ReadPage, links: ExportLinks) => PageExtra = () => ({})
): string {
	const ids = new Set(pages.map((page) => page.id));
	// The page's id in each: one document holds every page, and a block id is unique within its page only.
	const anchors = anchorIds(linkedBlocks(pages, links), (pageId, blockId) => `x-${pageId}-${blockId}`);
	const inSet = (page: ReadPage): ExportLinks => ({
		origin: links.origin,
		page: (pageId, blockId) => {
			if (!ids.has(pageId)) return links.page(pageId, blockId);
			const anchor = blockId === undefined ? undefined : anchors.get(pageId)?.get(blockId);
			return '#' + encodeURIComponent(anchor ?? `x-${pageId}`);
		},
		file: (src) => links.file(src),
		shows: (src) => links.shows(src),
		picture: links.picture,
		anchors: anchors.get(page.id) ?? new Map(),
		table: links.table
	});
	const shown = (title: string): string => escHtml(title === '' ? untitled : title);
	const articles = pages.map((page) => {
		const set = inSet(page);
		const extra = extraOf(page, set);
		return (
			`<article id="x-${escHtml(page.id)}"${lookAttrs(page.look ?? {})}>${coverHtml(page.look ?? {}, links)}` +
			`${iconHtml(extra.icon)}<h1>${shown(page.title)}</h1>${tagsHtml(page.tags ?? [])}${extra.lead ?? ''}` +
			`${blocksToHtml(page.blocks, untitled, titleOf, set, pathOf(page))}</article>`
		);
	});
	return (
		`<!doctype html><html lang="${escHtml(lang)}"><head><meta charset="utf-8">` +
		`<title>${shown(pages[0]?.title ?? '')}</title><style>${EXPORT_STYLE}</style></head>` +
		`<body>${articles.join('')}</body></html>`
	);
}

/** Uploaded pictures that did not load: the print stops, and names them. */
export class PrintFailed extends Error {
	constructor(readonly addresses: readonly string[]) {
		super(`export: ${addresses.length} picture(s) of the workspace did not load`);
		this.name = 'PrintFailed';
	}
}

export interface PrintOptions {
	/** What stands for a picture that did not load, and is no upload, when the picture has no name. */
	picture: string;
	/** Aborted before the print dialog opens: nothing is printed and the frame goes. */
	signal?: AbortSignal;
}

/** Ends the print that stands, if one does: its frame removed, the tab's title taken back. */
let standing: (() => void) | null = null;

/** End the print that stands, if one does: an export run calls it first, so a frame a browser never said
 * `afterprint` for goes at the latest then. */
export function endPrint(): void {
	standing?.();
}

/** The pictures of `images` that did not load, once each has loaded or failed; rejects with the abort's reason as soon
 * as `signal` aborts. */
async function failedOf(images: readonly HTMLImageElement[], signal?: AbortSignal): Promise<HTMLImageElement[]> {
	const loads = Promise.all(images.map((image) => image.decode().then(() => null, () => image)));
	signal?.throwIfAborted();
	let onAbort = (): void => {};
	const aborted = new Promise<never>((_, reject) => {
		onAbort = () => reject(signal?.reason);
	});
	signal?.addEventListener('abort', onAbort, { once: true });
	try {
		const settled = await Promise.race([loads, aborted]);
		return settled.filter((one): one is HTMLImageElement => one !== null);
	} finally {
		signal?.removeEventListener('abort', onAbort);
	}
}

/** Whether a picture is an uploaded file of the workspace, which a member's session reads and which stands as long as
 * its block does: its address is `/v1/assets/<id>` on the app's own origin. Any other address of that origin was typed,
 * and may be gone for good. */
function uploaded(image: HTMLImageElement): boolean {
	return image.src.startsWith(location.origin + '/v1/assets/');
}

/** Print `html` in a hidden frame (D-037). Every picture is loaded or failed first: an uploaded one that did not load
 * rejects with `PrintFailed`, naming each such address, and nothing is printed; any other that did not load, which may
 * be gone for good, is replaced by a link to it reading its name, or `picture`, and a `data:` one by that name alone. The tab's title is
 * `title` while the print dialog stands (the default name of *Save as PDF*). On the frame's `afterprint`, at the next
 * focus of the window once `print` has returned (a browser that never says `afterprint`: the dialog took the focus and
 * gives it back), or at the next export (`endPrint`), the frame is removed and the title taken back, unless the tab has been given another since (a peer
 * renamed the open page): that newer one stands. `signal` aborted while the pictures load rejects with its reason,
 * nothing printed and no frame left. */
export async function printHtml(html: string, title: string, opts: PrintOptions): Promise<void> {
	standing?.();
	opts.signal?.throwIfAborted();
	const frame = document.createElement('iframe');
	frame.setAttribute('aria-hidden', 'true');
	frame.tabIndex = -1;
	frame.dataset.exportPrint = '';
	frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
	document.body.append(frame);
	const win = frame.contentWindow;
	const doc = frame.contentDocument;
	if (win === null || doc === null) {
		frame.remove();
		throw new Error('export: the print frame has no document');
	}
	doc.open();
	doc.write(html);
	doc.close();

	let failed: HTMLImageElement[];
	try {
		failed = await failedOf(Array.from(doc.images), opts.signal);
		opts.signal?.throwIfAborted();
	} catch (error) {
		frame.remove();
		throw error;
	}
	const stops: string[] = [];
	for (const image of failed) {
		const src = image.getAttribute('src') ?? '';
		if (uploaded(image)) {
			stops.push(src);
			continue;
		}
		const name = image.alt === '' ? opts.picture : image.alt;
		// A `data:` address carries the picture itself: a link to it would lead to the same broken bytes.
		if (/^data:/i.test(src)) {
			image.replaceWith(doc.createTextNode(name));
			continue;
		}
		const link = doc.createElement('a');
		link.href = src;
		link.textContent = name;
		image.replaceWith(link);
	}
	if (stops.length > 0) {
		frame.remove();
		throw new PrintFailed(stops);
	}

	const before = document.title;
	document.title = title;
	const end = (): void => {
		if (standing !== end) return;
		standing = null;
		win.removeEventListener('afterprint', end);
		window.removeEventListener('focus', end);
		frame.remove();
		// Asked now: a title written meanwhile is newer than the one from before, and stays.
		if (document.title === title) document.title = before;
	};
	standing = end;
	win.addEventListener('afterprint', end, { once: true });
	try {
		win.print();
	} catch (error) {
		end();
		throw error;
	}
	// Heard only from here: a focus while the dialog stands is no end of it.
	if (standing === end) window.addEventListener('focus', end, { once: true });
}
