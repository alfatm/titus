// *Export…* of a page with its sub-pages and files (D-037): every page and file read first, and one archive written
// only when all of them were; a failure downloads nothing and names what could not be read. Names and folders are
// offidia's (`place`, `relPath`), compared as Windows and macOS compare them, and cut to what their file systems hold.

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { Page, PagesUnder } from '#lib/api/generated';
import { rowOf } from '#lib/database/rows-api';
import type { Database, FileRef, ReadWords, Row } from '#lib/database/types';
import { wordsOf } from '#lib/database/ui/labels';
import type { Worked } from '#lib/database/worked';
import { crumbsOf, trailOf } from '#lib/editor/breadcrumb';
import type { ExportLinks } from '#lib/editor/model/export-links';
import { anchoredLinks, anchorIds, workspaceLinks } from '#lib/editor/model/export-links';
import type { PageExtra } from '#lib/editor/model/html';
import { linkedBlocks, pageToHtml } from '#lib/editor/model/html';
import { exportName, pageToMarkdown } from '#lib/editor/model/markdown';
import { typeExt, unnamedStem } from '#lib/editor/media/files';
import { assetIdOf, mediaUrl } from '#lib/editor/media/src';
import type { MentionPage } from '#lib/editor/page-ops';
import { coverKey, uploads } from '#lib/editor/media/uploads.svelte';
import { loadTex } from '#lib/editor/tex';
import { isMermaid, prepareDiagrams } from '#lib/editor/mermaid';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import type { TreePage } from '#lib/shell/page-tree';
import { subtreeIds, treeRows } from '#lib/shell/page-tree';
import { iconText } from '#lib/ui/page-icon';
import { ExportWorld, NO_DATABASE, databaseCsv, databaseHtml, databaseMarkdown, relatedReads, rowHtml, rowMarkdown, shownHtml, shownMarkdown, shownTable } from './database';
import type { RelatedRead } from './database';
import { download } from './download';
import type { ExportFormat } from './export-dialog.svelte';
import { PrintFailed, endPrint, printDocument, printHtml } from './print';
import type { ReadPage } from './read-page.svelte';
import { readPage } from './read-page.svelte';
import type { ZipEntry } from './zip';
import { zipStored } from './zip';

/** D-030's bound: each page not open is one replay of its history on the server. */
const MAX_PAGES = 200;
/** The files an archive held in the browser may weigh, in all. */
const MAX_FILE_BYTES = 2 ** 30;
/** The calls under way at once, pages and files alike. */
const AT_ONCE = 4;
/** What a file's name may weigh on Windows, macOS and Linux alike: 255 bytes of UTF-8, the extension included. */
const NAME_BYTES = 255;

const encoder = new TextEncoder();

/** A name as Windows and macOS compare two: `A.md` and `a.md`, the two ways to write `й`, and on macOS `ß` and `ss`,
 * are one file. */
function fold(name: string): string {
	return name.normalize('NFC').toLowerCase().toUpperCase();
}

/** `base` cut between characters so that `base + tail` holds in 255 bytes; the spaces and dots a cut leaves at its
 * end trimmed, which Windows would drop. */
function fit(base: string, tail: string): string {
	const room = NAME_BYTES - encoder.encode(tail).length;
	if (encoder.encode(base).length <= room) return base;
	let out = '';
	let used = 0;
	for (const char of base) {
		const size = encoder.encode(char).length;
		if (used + size > room) break;
		out += char;
		used += size;
	}
	return out.replace(/[ .]+$/, '');
}

/**
 * The first of `base`, `base (2)`, `base (3)` … free in `folder`, taken: its name with each of `exts` (`''`: none),
 * and for a page its name alone too, the folder its sub-pages and files go in. Each try names a different entry, so
 * one of the first `taken.size + 1` is free.
 */
function claim(taken: Set<string>, folder: string, base: string, exts: readonly string[], folderToo: boolean): string {
	const dots = exts.map((ext) => (ext === '' ? '' : '.' + ext));
	const longest = dots.reduce((a, b) => (encoder.encode(b).length > encoder.encode(a).length ? b : a), '');
	for (let n = 1; n <= taken.size + 1; n++) {
		const number = n === 1 ? '' : ` (${n})`;
		const stem = fit(base, number + longest) + number;
		const names = dots.map((dot) => stem + dot);
		const keys = (folderToo ? [stem, ...names] : names).map((key) => fold(folder + key));
		if (keys.some((key) => taken.has(key))) continue;
		for (const key of keys) taken.add(key);
		return stem;
	}
	throw new Error(`export: no free name for ${JSON.stringify(folder + base)}`);
}

/** The pages of an export, root first, in the tree's order (`treeRows` with every row unfolded), and where each goes
 * (offidia's `place`): the root at the top as `<name>.<ext>`, a page's sub-pages and files in the folder `<name>/`
 * beside its file; a name taken in its folder, compared case-folded, becomes `<name> (2)`, `(3)` … in that order. */
export interface Placed {
	id: string;
	/** `A/B.md` */
	path: string;
	/** `A/B/`: where its sub-pages and files go. */
	folder: string;
	/** `A/B.csv`, beside a database's file: its rows as a CSV (D-037). */
	csv?: string;
}

/** Where each page of the export goes; empty when the root is not among `pages`. A page of `databases` takes the name
 * of its CSV too. */
export function placePages(
	pages: readonly TreePage[],
	rootId: string,
	subpages: boolean,
	ext: 'md' | 'html',
	untitled: string,
	databases: ReadonlySet<string> = new Set()
): Placed[] {
	const list = [...pages];
	const rows = treeRows(list, new Set(list.map((page) => page.id)));
	const root = rows.find((row) => row.page.id === rootId);
	if (root === undefined) return [];
	const held = subpages ? subtreeIds(list, rootId) : new Set([rootId]);
	const taken = new Set<string>();
	const folderOf = new Map<string, string>();
	const placed: Placed[] = [];
	for (const { page } of rows) {
		if (!held.has(page.id)) continue;
		// Depth first, so a parent is placed before its children; the root's parent is outside the export.
		const dir = page.id === rootId ? '' : (folderOf.get(page.parentId ?? '') ?? '');
		const database = databases.has(page.id);
		const stem = claim(taken, dir, exportName(page.title, untitled), database ? [ext, 'csv'] : [ext], true);
		folderOf.set(page.id, dir + stem + '/');
		const one: Placed = { id: page.id, path: dir + stem + '.' + ext, folder: dir + stem + '/' };
		if (database) one.csv = dir + stem + '.csv';
		placed.push(one);
	}
	return placed;
}

/** A path's segment as a link writes it: letters, digits and `._~-` as they are, every other character
 * percent-encoded, `!'()*` too, which would end a Markdown link. A segment never holds a lone surrogate, which no
 * address can carry: `exportName` makes every name. */
function encodeSegment(segment: string): string {
	return segment.replace(/[^\p{L}\p{N}._~-]/gu, (char) =>
		encodeURIComponent(char).replace(/[!'()*]/g, (x) => '%' + x.charCodeAt(0).toString(16).toUpperCase())
	);
}

/** offidia's `relPath`: the address of `to` from the file at `from`, `..` for each folder left, each segment
 * percent-encoded but letters, digits and `._~-`. */
export function relPath(from: string, to: string): string {
	const here = from.split('/').slice(0, -1);
	const there = to.split('/');
	let same = 0;
	while (same < here.length && same < there.length - 1 && here[same] === there[same]) same++;
	return [...here.slice(same).map(() => '..'), ...there.slice(same).map(encodeSegment)].join('/');
}

/** A file the pages point at: an uploaded one (`asset:<id>`) or a `data:` picture, and the page it is in. */
export interface Wanted {
	src: string;
	pageId: string;
}

/** Whether the archive carries the file at `src`: an uploaded file, or a picture carrying its own bytes. */
function carried(src: string): boolean {
	if (assetIdOf(src) !== undefined) return true;
	return mediaUrl(src)?.startsWith('data:') ?? false;
}

/** The block types whose file the archive packs: a picture, a file, and the three players (D-041). */
const PACKED: ReadonlySet<string> = new Set(['image', 'file', 'video', 'audio', 'pdf']);

/** The uploads a row's page names among its values (D-059), in the values' order, whatever its property is now. */
function rowFiles(page: ReadPage): FileRef[] {
	return [...(page.values?.values() ?? [])].flatMap((value) => ('files' in value ? value.files.filter((file) => assetIdOf(file.src) !== undefined) : []));
}

/** The files the pages point at, each once per page: an uploaded cover (D-039) first, then in block order, a
 * bookmark's uploaded picture and icon among them (D-043), then a row's uploaded files (D-059); `http(s)` and refused
 * `src`s are not wanted. */
export function wantedFiles(pages: readonly ReadPage[]): Wanted[] {
	const wanted: Wanted[] = [];
	for (const page of pages) {
		const seen = new Set<string>();
		const cover = page.look?.cover ?? '';
		if (assetIdOf(cover) !== undefined) {
			seen.add(cover);
			wanted.push({ src: cover, pageId: page.id });
		}
		for (const block of page.blocks) {
			// a bookmark's picture and icon are uploads too, shown only as such (D-043); its address is no file
			const bookmark = block.type === 'bookmark';
			const srcs = bookmark ? [block.thumb, block.icon] : PACKED.has(block.type) ? [block.src] : [];
			for (const one of srcs) {
				const src = one ?? '';
				const packed = bookmark ? assetIdOf(src) !== undefined : carried(src);
				if (seen.has(src) || !packed) continue;
				seen.add(src);
				wanted.push({ src, pageId: page.id });
			}
		}
		for (const file of rowFiles(page)) {
			if (seen.has(file.src)) continue;
			seen.add(file.src);
			wanted.push({ src: file.src, pageId: page.id });
		}
	}
	return wanted;
}

/** A file read: where it goes in the archive, and its bytes. */
export interface Fetched extends Wanted {
	path: string;
	data: Blob;
}

/** A block name's own extension: up to ten letters and digits after its last dot. */
const NAME_EXT = /^(.+)\.([A-Za-z0-9]{1,10})$/;

/** The file's name in its page's folder: the block's `name` through `exportName`, its extension kept, when it has
 * one, and given the extension of its type (`typeExt`: the pictures, pdf, and the video and audio types) when it has none — an
 * unknown type adds nothing; a nameless file is `file-<first 8 hex of the id>` with the extension of its type, else
 * bin; a clash with a page's folder or another file numbered as `placePages` does. `taken` holds every name given in
 * the archive so far (`takenBy`), and gains this one. */
export function fileName(src: string, name: string, type: string, folder: string, taken: Set<string>): string {
	const named = NAME_EXT.exec(name);
	const stem = exportName(named === null ? name : (named[1] ?? ''), '');
	if (stem !== '') {
		const ext = named === null ? (typeExt(type) ?? '') : (named[2] ?? '');
		const base = claim(taken, folder, stem, [ext], false);
		return ext === '' ? base : base + '.' + ext;
	}
	const ext = typeExt(type) ?? 'bin';
	return claim(taken, folder, unnamedStem(src), [ext], false) + '.' + ext;
}

/** Every name the placed pages took: each page's file, its folder and a database's CSV, folded as `placePages`
 * compares them. */
export function takenBy(placed: readonly Placed[]): Set<string> {
	const taken = new Set<string>();
	for (const one of placed) {
		taken.add(fold(one.path));
		taken.add(fold(one.folder.slice(0, -1)));
		if (one.csv !== undefined) taken.add(fold(one.csv));
	}
	return taken;
}

/** The links of one page inside the archive: a page of the export by `relPath` from `me`; a block of one at its
 * `#<id>` in its page's file when `anchors` gives it one (by page, then block), else at that file's top; any other
 * page or block, and a file not in `fetched`, as `workspaceLinks(origin, picture)`. A picture the archive holds shows;
 * any other shows as `workspaceLinks` says; `carried` names the files the archive holds. `me`'s own blocks of `anchors` carry their ids. */
export function archiveLinks(
	origin: string,
	me: Placed,
	placed: readonly Placed[],
	fetched: readonly Fetched[],
	picture: string,
	anchors: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map()
): ExportLinks {
	const workspace = workspaceLinks(origin, picture);
	const pathOf = new Map(placed.map((one) => [one.id, one.path]));
	const mine = new Map(fetched.filter((one) => one.pageId === me.id).map((one) => [one.src, one.path]));
	const links: ExportLinks = {
		origin,
		page: (pageId, blockId) => {
			const to = pathOf.get(pageId);
			if (to === undefined) return workspace.page(pageId, blockId);
			const anchor = blockId === undefined ? undefined : anchors.get(pageId)?.get(blockId);
			return relPath(me.path, to) + (anchor === undefined ? '' : '#' + encodeURIComponent(anchor));
		},
		file: (src) => {
			const to = mine.get(src);
			return to === undefined ? workspace.file(src) : relPath(me.path, to);
		},
		shows: (src) => mine.has(src) || workspace.shows(src),
		carried: (src) => mine.has(src),
		picture
	};
	return anchoredLinks(links, me.id, anchors.get(me.id) ?? new Map());
}

/** What a run's progress counts: the pages and files read, then the diagrams drawn. */
export type ExportStep = 'read' | 'draw';

export type ExportOutcome =
	| { kind: 'done'; name: string }
	| { kind: 'printed' }
	/** `total`: the pages the export would take. */
	| { kind: 'too-many'; total: number }
	| { kind: 'too-large' }
	| { kind: 'gone' }
	| {
			kind: 'failed';
			pages: string[];
			files: { name: string; page: string }[];
			/** Files this tab still uploads: the export waits for them. */
			uploading: { name: string; page: string }[];
	  };

/** What a run reads and writes through; tests hand in fakes. */
export interface RunDeps {
	/** The page, the pages above it and the pages under it, rows included, as the server holds them now (`under`);
	 * throws when they cannot be read, `not_found` for a page that does not stand. */
	under(id: string, signal: AbortSignal): Promise<PagesUnder>;
	readPage(id: string, signal: AbortSignal): Promise<ReadPage>;
	/** A database's rows as the server holds them now, in their own order. */
	rows(database: string, signal: AbortSignal): Promise<Row[]>;
	/** Every member: the names a person's value is written with. */
	members(signal: AbortSignal): Promise<{ id: string; name: string }[]>;
	fetch(url: string, init: RequestInit): Promise<Response>;
	/** The file this tab still uploads (`running`), or failed to upload, for block `blockId`; undefined for none. */
	uploading(blockId: string): { name: string; running: boolean } | undefined;
	download(blob: Blob, name: string): void;
}

const DEPS: RunDeps = {
	under: (id, signal) => api.pagesservice.under.call({ id }, { signal }),
	readPage: (id, signal) => readPage(id, signal),
	rows: async (database, signal) => (await api.databasesservice.rows.call({ database_id: database }, { signal })).map(rowOf),
	members: (signal) => api.membersservice.list.call({ signal }),
	// Looked up at the call, so the page's own `fetch` is the one used.
	fetch: (url, init) => fetch(url, init),
	uploading: (blockId) => {
		const phase = uploads.of(blockId);
		return phase === undefined ? undefined : { name: phase.name, running: phase.phase === 'uploading' };
	},
	download
};

/** Whether a page read for the export holds an equation: an equation block, or one in a block's text or a table's
 * cell. */
function holdsTex(page: ReadPage): boolean {
	return page.blocks.some(
		(block) =>
			(block.type === 'equation' && (block.text ?? '').trim() !== '') ||
			(block.html ?? '').includes('data-tex') ||
			(block.table?.rows ?? []).some((row) => row.cells.some((cell) => cell.html.includes('data-tex')))
	);
}

/** The code of each Mermaid diagram of `page` that has any. */
function diagramCodes(page: ReadPage): string[] {
	return page.blocks.filter((block) => isMermaid(block) && (block.text ?? '').trim() !== '').map((block) => block.text ?? '');
}

/** `work` over every item, `AT_ONCE` at a time; `work` never throws. */
async function eachLimited<T>(items: readonly T[], work: (item: T, index: number) => Promise<void>): Promise<void> {
	let next = 0;
	const worker = async (): Promise<void> => {
		while (next < items.length) {
			const index = next;
			next += 1;
			await work(items[index] as T, index);
		}
	};
	await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, worker));
}

/** A `data:` address's bytes and type (offidia's `dataUrlBytes`), null when it does not decode. */
function dataBlob(src: string): Blob | null {
	const head = /^data:([^;,]*)[^,]*?(;base64)?,/i.exec(src);
	if (head === null) return null;
	const body = src.slice(head[0].length);
	const type = (head[1] ?? '').toLowerCase();
	try {
		if (head[2] === undefined) return new Blob([encoder.encode(decodeURIComponent(body))], { type });
		const raw = atob(body);
		const bytes = new Uint8Array(raw.length);
		for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
		return new Blob([bytes], { type });
	} catch {
		return null;
	}
}

/** Thrown by the read that took the archive's files past their limit. */
class TooLarge extends Error {}

/** What the archive's files may still take, shared by the reads under way: each counts its bytes as they arrive, and
 * the first to pass the limit stops every read (`stop`) and marks the export `over`. */
class FileBudget {
	over = false;
	private left: number;
	private readonly stop: () => void;

	constructor(limit: number, stop: () => void) {
		this.left = limit;
		this.stop = stop;
	}

	/** Count `n` more bytes; past the limit every read is stopped and this throws `TooLarge`. */
	take(n: number): void {
		this.left -= n;
		if (this.left >= 0) return;
		this.over = true;
		this.stop();
		throw new TooLarge('export: the files pass the limit');
	}

	/** Give back the `n` bytes a read counted and will not keep. */
	give(n: number): void {
		this.left += n;
	}
}

/** `response`'s body, counted against `budget` while it is read: its `Content-Length`, when it gives one, before a byte
 * is read, then every byte past it as it arrives. `signal` cancels the read; a read that fails gives its count back. */
async function countedBody(response: Response, budget: FileBudget, signal: AbortSignal): Promise<Blob> {
	signal.throwIfAborted();
	const type = response.headers.get('content-type') ?? '';
	const length = Number(response.headers.get('content-length') ?? '');
	const promised = Number.isSafeInteger(length) && length > 0 ? length : 0;
	const body = response.body;
	if (body === null) return new Blob([], { type });
	const reader = body.getReader();
	const cancel = (): void => {
		reader.cancel(signal.reason).catch(() => {});
	};
	signal.addEventListener('abort', cancel, { once: true });
	const chunks: BlobPart[] = [];
	let counted = 0;
	let arrived = 0;
	try {
		budget.take(promised);
		counted = promised;
		for (let part = await reader.read(); !part.done; part = await reader.read()) {
			chunks.push(part.value);
			arrived += part.value.byteLength;
			if (arrived > counted) {
				budget.take(arrived - counted);
				counted = arrived;
			}
		}
		signal.throwIfAborted();
	} catch (error) {
		cancel();
		if (!budget.over) budget.give(counted);
		throw error;
	} finally {
		signal.removeEventListener('abort', cancel);
	}
	return new Blob(chunks, { type });
}

/** The bytes of the file at `src`, counted against `budget`: an uploaded one by `GET` with the session, a `data:`
 * picture decoded. Anything but a 200, a redirect (a sign-in page) included, is a file not read, never one holding
 * the error's text. */
async function fileBytes(
	src: string,
	origin: string,
	deps: RunDeps,
	signal: AbortSignal,
	budget: FileBudget
): Promise<Blob> {
	const id = assetIdOf(src);
	if (id === undefined) {
		const blob = dataBlob(src);
		if (blob === null) throw new Error('export: a data: address that does not decode');
		budget.take(blob.size);
		return blob;
	}
	const response = await deps.fetch(`${origin}/v1/assets/${id}`, {
		credentials: 'same-origin',
		redirect: 'error',
		signal
	});
	if (response.status !== 200) throw new Error(`export: the asset ${id} answered ${response.status}`);
	return countedBody(response, budget, signal);
}

/** The pictures of the print that did not load, each once per page, named as a file not read: a cover as `cover`, a
 * block's by its name, else `file-<first 8 hex>`, with the page it is in. `addresses` are where `links` sent them. */
function unloaded(
	pages: readonly ReadPage[],
	links: ExportLinks,
	addresses: readonly string[],
	shownTitle: (id: string) => string,
	cover: string
): { name: string; page: string }[] {
	const missing = new Set(addresses);
	const out: { name: string; page: string }[] = [];
	for (const page of pages) {
		const seen = new Set<string>();
		const own = page.look?.cover ?? '';
		if (own !== '' && missing.has(links.file(own) ?? '')) {
			seen.add(own);
			out.push({ name: cover, page: shownTitle(page.id) });
		}
		for (const block of page.blocks) {
			const src = block.src ?? '';
			if (block.type !== 'image' || seen.has(src) || !missing.has(links.file(src) ?? '')) continue;
			seen.add(src);
			const name = block.name ?? '';
			out.push({ name: name === '' ? unnamedStem(src) : name, page: shownTitle(page.id) });
		}
	}
	return out;
}

/** A page of the server's answer as the tree's helpers take it. */
function treePage(page: Page): TreePage {
	return { id: page.id, parentId: page.parent_id ?? null, title: page.title };
}

/** A row's page read for the export as a database's table reads a row: its title as read, its values from its own
 * document, who made and edited it and when from the server's answer `page`, its `number` from its database's rows
 * when those are read for the export (D-058). */
function rowOfPage(read: ReadPage, page: Page | undefined, number: number | null): Row {
	const icon = page?.icon ?? '';
	return {
		id: read.id,
		title: read.title,
		icon: icon === '' ? null : icon,
		position: page?.position ?? '',
		createdBy: page?.created_by.id ?? '',
		createdAt: page?.created_at ?? '',
		editedBy: page?.edited_by.id ?? '',
		editedAt: page?.edited_at ?? '',
		number,
		values: read.values ?? new Map()
	};
}

/** The whole run (D-037): the page and the pages under it read fresh (`under`, a database's rows and the pages under
 * them included); a page that does not stand → `gone`; with sub-pages, more than 200 pages → `too-many` with their
 * number, before any read; every page read (`readPage`, four at a time); each database's rows read (`rows`), and the
 * document of a row's database that the export does not hold (`readPage`), then each database those read through a
 * relation or a rollup (`relatedReads`), document and rows, a round a step further, each counted as a page, a failure
 * naming the database, one of these deleted for good reading as nothing related; with files, every wanted file fetched
 * (`GET` of its `/v1/assets/<id>` with the session, four at a time) or decoded from its `data:` address, more than
 * 1 GiB in all, counted as the bytes arrive (a `Content-Length` before them) → `too-large` at once, the reads under
 * way stopped; any page or file not read → `failed` naming all of them, nothing downloaded:
 * a file this tab failed to upload is one not read, files asked for or not, and one it still uploads is named apart,
 * to be waited for: its block holds nothing yet, as a cover still uploading; else one file (one page, nothing fetched,
 * no database) or `zipStored` of every page, CSV and file, downloaded. A database's page is its icon, its title and
 * its table, its CSV beside it; a row's page carries its properties under its title; each worked out (`ExportWorld`).
 * A database shown in a page is its link and its first view's table (D-073): its document and rows read once, from
 * the export's own reads when the database is in it, else apart, each counted on the progress line, a failure naming
 * it. A PDF fetches no file:
 * the pages go to `printHtml` as one `printDocument`, its pictures loaded there with the session, and an uploaded
 * picture that did not load is a file not read, named with its page. In HTML a block some link leads to carries its id
 * (`linkedBlocks`), and the link lands at it. `progress` hears each page and file read, then each diagram drawn;
 * `signal` aborts every call and the print's wait for its pictures. Throws when the pages or the members cannot
 * be read, when the archive is past what a zip holds, and when aborted. */
export async function runExport(
	opts: {
		pageId: string;
		format: ExportFormat;
		subpages: boolean;
		files: boolean;
		signal: AbortSignal;
		progress(done: number, total: number, step: ExportStep): void;
	},
	deps: Partial<RunDeps> = {}
): Promise<ExportOutcome> {
	endPrint(); // a print's frame a browser never said `afterprint` for goes now at the latest
	const run: RunDeps = { ...DEPS, ...deps };
	const { signal, format } = opts;
	const untitled = m.editor_ph_title();
	const picture = m.export_picture();
	const origin = location.origin;

	let found: PagesUnder;
	try {
		found = await run.under(opts.pageId, signal);
	} catch (error) {
		if (error instanceof RpcError && error.is('not_found')) return { kind: 'gone' };
		throw error;
	}
	if (opts.subpages && found.total + 1 > MAX_PAGES) return { kind: 'too-many', total: found.total + 1 };
	const wire = [...found.above, found.page, ...found.pages];
	const byId = new Map(wire.map((one) => [one.id, one]));
	const pages: TreePage[] = wire.map(treePage);
	// The root stands at the top of what is placed: the pages above it are outside the export.
	const held: TreePage[] = [{ ...treePage(found.page), parentId: null }, ...(opts.subpages ? found.pages.map(treePage) : [])];
	const databases = new Set(wire.filter((one) => one.database).map((one) => one.id));
	const placed = placePages(held, found.page.id, opts.subpages, format === 'md' ? 'md' : 'html', untitled, databases);
	const titles = new Map(pages.map((one) => [one.id, one.title]));
	const titleOf = (id: string): string | null => titles.get(id) ?? null;
	/** The titles of the databases read apart, outside the tree, to name one whose rows could not be read. */
	const apartTitles = new Map<string, string>();
	const shownTitle = (id: string): string => {
		const title = titles.get(id) ?? apartTitles.get(id) ?? '';
		return title === '' ? untitled : title;
	};

	let done = 0;
	let total = placed.length;
	opts.progress(done, total, 'read');
	const read: (ReadPage | null)[] = placed.map(() => null);
	await eachLimited(placed, async (one, index) => {
		try {
			const page = await run.readPage(one.id, signal);
			// A database's page shows no blocks (D-052): its table stands in their place.
			read[index] = databases.has(one.id) ? { ...page, blocks: [] } : page;
		} catch (error) {
			if (!signal.aborted) console.warn('could not read a page to export', one.id, error);
		}
		done += 1;
		opts.progress(done, total, 'read');
	});
	signal.throwIfAborted();
	const readPages = read.filter((one): one is ReadPage => one !== null);

	// Each database of the export with its rows, and for a row of the export the document of its database, read once
	// for all its rows: from the export's own read when the database is in it, else read apart.
	const databaseOf = (id: string): string | null => {
		const parent = byId.get(id)?.parent_id ?? null;
		return parent !== null && databases.has(parent) ? parent : null;
	};
	const placedIds = new Set(placed.map((one) => one.id));
	const tables = placed.filter((one) => databases.has(one.id)).map((one) => one.id);
	const rowIds = placed.map((one) => one.id).filter((id) => databaseOf(id) !== null);
	const apart = [...new Set(rowIds.flatMap((id) => databaseOf(id) ?? []))].filter((id) => !placedIds.has(id));
	// The databases the pages show (D-056): each with its document and its rows, those the export reads already not again.
	const shown = [...new Set(readPages.flatMap((page) => page.blocks.flatMap((block) => (block.type === 'database' && (block.page ?? '') !== '' ? [block.page ?? ''] : []))))];
	const shownRows = shown.filter((id) => !tables.includes(id));
	const shownSchemas = shown.filter((id) => !placedIds.has(id) && !apart.includes(id));
	const schemaOf = new Map<string, Database>();
	for (const page of readPages) if (databases.has(page.id)) schemaOf.set(page.id, page.database ?? NO_DATABASE);
	const rowsOf = new Map<string, Row[]>();
	const unread = new Set<string>();
	/** The databases deleted for good that a page shows or a database reads: nothing to write, nothing related. */
	const deleted = new Set<string>();
	/** Reads `ask`'s rows or document, counted on the progress line; a failure names it among what could not be read,
	 * but a database deleted for good, when `goneOk`, is `deleted`. */
	const readAsk = async (ask: { id: string; rows: boolean }, goneOk: boolean): Promise<void> => {
		try {
			if (ask.rows) {
				rowsOf.set(ask.id, await run.rows(ask.id, signal));
			} else {
				const page = await run.readPage(ask.id, signal);
				schemaOf.set(ask.id, page.database ?? NO_DATABASE);
				apartTitles.set(ask.id, page.title);
			}
		} catch (error) {
			if (!signal.aborted) console.warn('could not read a database to export', ask.id, error);
			const gone = error instanceof RpcError && error.is('not_found') && goneOk;
			(gone ? deleted : unread).add(ask.id);
		}
		done += 1;
		opts.progress(done, total, 'read');
	};
	const asks = [
		...[...tables, ...shownRows].map((id) => ({ id, rows: true })),
		...[...apart, ...shownSchemas].map((id) => ({ id, rows: false }))
	];
	if (asks.length > 0) {
		total += asks.length;
		opts.progress(done, total, 'read');
	}
	// a database deleted for good and only shown in a page leaves its link, which leads nowhere in the page too
	await eachLimited(asks, (ask) => readAsk(ask, !tables.includes(ask.id) && !apart.includes(ask.id)));
	signal.throwIfAborted();
	// The databases those read through their relations and the rollups over them (D-061), each read once, document and
	// rows, as far as a rollup reads: a round for each step further, since a database read names the ones past it.
	const written = [...new Set([...tables, ...apart, ...shown])];
	const asked = new Set([...unread, ...deleted]);
	const relatedAsks = (): { id: string; rows: boolean }[] => {
		const wanted = new Set(written.flatMap((id) => {
			const database = schemaOf.get(id);
			return database === undefined ? [] : [...relatedReads(id, database, (target) => schemaOf.get(target))];
		}));
		const out = [...wanted].filter((id) => !asked.has(id)).flatMap((id) => [
			...(schemaOf.has(id) ? [] : [{ id, rows: false }]),
			...(rowsOf.has(id) ? [] : [{ id, rows: true }])
		]);
		for (const ask of out) asked.add(ask.id);
		return out;
	};
	let round = relatedAsks();
	while (round.length > 0) {
		total += round.length;
		opts.progress(done, total, 'read');
		await eachLimited(round, (ask) => readAsk(ask, true));
		signal.throwIfAborted();
		round = relatedAsks();
	}

	const fetched: Fetched[] = [];
	const failedFiles: { name: string; page: string }[] = [];
	const uploading: { name: string; page: string }[] = [];
	for (const page of readPages) {
		for (const block of page.blocks) {
			if ((block.src ?? '') !== '') continue;
			const upload = run.uploading(block.id);
			if (upload === undefined) continue;
			const named = { name: upload.name === '' ? picture : upload.name, page: shownTitle(page.id) };
			(upload.running ? uploading : failedFiles).push(named);
		}
		// A cover still uploading is waited for as a file is; one that failed left the page's cover as it was.
		const cover = run.uploading(coverKey(page.id));
		if (cover?.running === true) {
			uploading.push({ name: cover.name === '' ? m.export_cover() : cover.name, page: shownTitle(page.id) });
		}
	}
	if (opts.files && format !== 'pdf') {
		const wanted = wantedFiles(readPages);
		total += wanted.length;
		opts.progress(done, total, 'read');
		const blobs: (Blob | null)[] = wanted.map(() => null);
		// Aborted with the run, and by the limit, which stops the reads still under way.
		const stop = new AbortController();
		const either = stop.signal;
		signal.addEventListener('abort', () => stop.abort(signal.reason), { once: true });
		const budget = new FileBudget(MAX_FILE_BYTES, () => stop.abort());
		await eachLimited(wanted, async (one, index) => {
			if (budget.over) return;
			try {
				blobs[index] = await fileBytes(one.src, origin, run, either, budget);
			} catch (error) {
				if (!either.aborted) console.warn('could not read a file to export', one.src.slice(0, 80), error);
			}
			done += 1;
			opts.progress(done, total, 'read');
		});
		signal.throwIfAborted();
		if (budget.over) return { kind: 'too-large' };
		const folderOf = new Map(placed.map((one) => [one.id, one.folder]));
		const taken = takenBy(placed);
		wanted.forEach((one, index) => {
			const page = readPages.find((candidate) => candidate.id === one.pageId);
			const named = page?.blocks.find((block) => block.src === one.src)?.name ?? (page === undefined ? undefined : rowFiles(page).find((file) => file.src === one.src)?.name) ?? '';
			// A cover no block of its page names goes by the cover's word.
			const name = named === '' && page?.look?.cover === one.src ? m.export_cover() : named;
			const blob = blobs[index] ?? null;
			if (blob === null) {
				failedFiles.push({ name: name === '' ? unnamedStem(one.src) : name, page: shownTitle(one.pageId) });
				return;
			}
			const folder = folderOf.get(one.pageId) ?? '';
			fetched.push({ ...one, path: folder + fileName(one.src, name, blob.type, folder, taken), data: blob });
		});
	}

	const failedIds = new Set([...placed.filter((_, index) => read[index] === null).map((one) => one.id), ...unread]);
	const failedPages = [...failedIds].map(shownTitle);
	if (failedPages.length > 0 || failedFiles.length > 0 || uploading.length > 0) {
		return { kind: 'failed', pages: failedPages, files: failedFiles, uploading };
	}

	/** The page's path in the tree read at the press, as its breadcrumb writes it. */
	const pathOf = (page: ReadPage): MentionPage[] => crumbsOf(trailOf(pages, page.id), page.id, page.title, null);
	const [root] = placed;
	const [rootPage] = readPages;
	if (root === undefined || rootPage === undefined) return { kind: 'gone' };
	const members = tables.length > 0 || rowIds.length > 0 || shown.length > 0 ? await run.members(signal) : [];
	const words = wordsOf(members, new Date(), getLocale());
	/** Each database the export writes worked out (D-057, D-061) over the related databases read above, at the export's
	 * moment; a related database deleted for good reads as nothing related. */
	const world = new ExportWorld((target): RelatedRead | undefined => {
		if (deleted.has(target)) return 'gone';
		const database = schemaOf.get(target);
		const rows = rowsOf.get(target);
		return database === undefined || rows === undefined ? undefined : { database, rows };
	}, words);
	const tablesWorked = new Map<string, Worked<ReadWords>>();
	/** The database `id` and all its rows as the export writes them, worked out once. */
	const tableOf = (id: string): Worked<ReadWords> => {
		const kept = tablesWorked.get(id);
		if (kept !== undefined) return kept;
		const worked = world.work(id, schemaOf.get(id) ?? NO_DATABASE, rowsOf.get(id) ?? []);
		tablesWorked.set(id, worked);
		return worked;
	};
	/** `links` writing a database shown in a page as its first view's table under its link (D-073). */
	const withTables = (links: ExportLinks): ExportLinks => ({
		...links,
		table: (id, set, form, within) => {
			if (!schemaOf.has(id) || !rowsOf.has(id)) return undefined;
			const worked = tableOf(id);
			const table = shownTable(worked.database, worked.rows, set, worked.words);
			if (table === null) return undefined;
			return form === 'md' ? shownMarkdown(table, id, worked.words, within) : shownHtml(table, id, worked.words, within);
		}
	});
	/** What a page of the export holds beside its blocks, in Markdown or HTML: a database's table, a row's properties
	 * read from its own document and from its database's; nothing for any other page. */
	const leadOf = (page: ReadPage, links: ExportLinks, md: boolean): string => {
		if (databases.has(page.id)) {
			const { database, rows, words: seen } = tableOf(page.id);
			return md ? databaseMarkdown(database, rows, seen, links) : databaseHtml(database, rows, seen, links);
		}
		const parent = databaseOf(page.id);
		const database = parent === null ? undefined : schemaOf.get(parent);
		if (parent === null || database === undefined) return '';
		const number = rowsOf.get(parent)?.find((one) => one.id === page.id)?.number ?? null;
		const worked = world.work(parent, database, [rowOfPage(page, byId.get(page.id), number)]);
		const [row] = worked.rows;
		if (row === undefined) return '';
		return md ? rowMarkdown(worked.database, row, worked.words, links) : rowHtml(worked.database, row, worked.words, links);
	};
	/** A page's HTML beside its blocks: a database's icon above its title, then its lead. */
	const extraOf = (page: ReadPage, links: ExportLinks): PageExtra => {
		const icon = databases.has(page.id) ? iconText(byId.get(page.id)?.icon) : '';
		return icon === '' ? { lead: leadOf(page, links, false) } : { icon, lead: leadOf(page, links, false) };
	};
	// An equation is written as its MathML, so the library comes first; a load that fails writes the sources, and the
	// export goes on (D-040).
	if (format !== 'md' && readPages.some(holdsTex)) await loadTex().catch(() => undefined);
	// A Mermaid diagram is written as its picture, so each is drawn first, counted on the progress line and stopped by
	// the signal between two; one that does not draw writes its code (D-048).
	if (format !== 'md') {
		const codes = [...new Set(readPages.flatMap(diagramCodes))];
		if (codes.length > 0) opts.progress(0, codes.length, 'draw');
		await prepareDiagrams(codes, { signal, drawn: (drawn) => opts.progress(drawn, codes.length, 'draw') });
	}
	if (format === 'pdf') {
		// Read inside the app, where an uploaded picture loads with the session.
		const links = withTables(workspaceLinks(origin, picture, true));
		const html = printDocument(readPages, untitled, titleOf, pathOf, getLocale(), links, extraOf);
		try {
			await printHtml(html, rootPage.title === '' ? untitled : rootPage.title, { picture, signal });
		} catch (error) {
			if (!(error instanceof PrintFailed)) throw error;
			const files = unloaded(readPages, links, error.addresses, shownTitle, m.export_cover());
			return { kind: 'failed', pages: [], files, uploading: [] };
		}
		return { kind: 'printed' };
	}
	const write = (page: ReadPage, links: ExportLinks): string =>
		format === 'md'
			? pageToMarkdown(page.title, page.blocks, untitled, titleOf, links, pathOf(page), leadOf(page, links, true))
			: pageToHtml(page.title, page.blocks, untitled, titleOf, getLocale(), links, pathOf(page), page.look, page.tags, extraOf(page, links));
	// Markdown has no anchors: a link to a block lands at its page's top there.
	const anchors =
		format === 'html'
			? anchorIds(linkedBlocks(readPages, workspaceLinks(origin, picture)), (_, blockId) => blockId)
			: new Map<string, Map<string, string>>();
	// A database is an archive even alone: its CSV goes beside its page.
	if (placed.length === 1 && fetched.length === 0 && root.csv === undefined) {
		const type = format === 'md' ? 'text/markdown;charset=utf-8' : 'text/html;charset=utf-8';
		const links = withTables(anchoredLinks(workspaceLinks(origin, picture), root.id, anchors.get(root.id) ?? new Map()));
		run.download(new Blob([write(rootPage, links)], { type }), root.path);
		return { kind: 'done', name: root.path };
	}
	const entries: ZipEntry[] = [];
	placed.forEach((one, index) => {
		const page = read[index] ?? null;
		if (page === null) throw new Error(`export: the page ${one.id} was not read`);
		entries.push({ path: one.path, data: write(page, withTables(archiveLinks(origin, one, placed, fetched, picture, anchors))) });
		if (one.csv === undefined) return;
		const worked = tableOf(one.id);
		const csv = databaseCsv(worked.database, worked.rows, worked.words);
		entries.push({ path: one.csv, data: csv });
	});
	for (const one of fetched) entries.push({ path: one.path, data: one.data });
	const zip = await zipStored(entries, new Date());
	signal.throwIfAborted();
	const stem = root.folder.slice(0, -1);
	const name = fit(stem, '.zip') + '.zip';
	run.download(zip, name);
	return { kind: 'done', name };
}
