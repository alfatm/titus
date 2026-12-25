/**
 * An export of a page with its sub-pages and files (client project), against fake deps: where each page and file
 * goes, the links between them, the limits, and the rule that one failure downloads nothing. Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import type { Page } from '#lib/api/generated';
import { workspaceLinks } from '#lib/editor/model/export-links';
import { pageToHtml } from '#lib/editor/model/html';
import { pageToMarkdown } from '#lib/editor/model/markdown';
import type { BlockView } from '#lib/editor/model/schema';
import * as m from '#lib/paraglide/messages.js';
import type { TreePage } from '#lib/shell/page-tree';
import type { Fetched, RunDeps } from './archive.svelte';
import { archiveLinks, fileName, placePages, relPath, runExport, takenBy, wantedFiles } from './archive.svelte';
import type { ReadPage } from './read-page.svelte';

const UNTITLED = 'Untitled';
const ORIGIN = location.origin;
const A1 = 'a1'.repeat(32);
const A2 = 'b2'.repeat(32);
const A3 = 'c3'.repeat(32);
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const tp = (id: string, title: string, parentId: string | null = null): TreePage => ({ id, title, parentId });

let blockCount = 0;
function media(type: 'image' | 'file' | 'video' | 'audio' | 'pdf', src: string, name = ''): BlockView {
	blockCount += 1;
	return { id: `blk-${blockCount}`, type, pos: `a${blockCount}`, indent: 0, src, name };
}

/** The tree as the server answers it. */
function wire(pages: TreePage[]): Page[] {
	return pages.map((one) => ({ id: one.id, parent_id: one.parentId, title: one.title }) as Page);
}

/** How a fake asset answers: its status, its bytes (`x` by default) or a `body` of its own, and the
 * `Content-Length` it announces, if any. */
interface Answer {
	status: number;
	blob?: Blob;
	body?: ReadableStream<Uint8Array>;
	length?: number;
}

/** A fake fetch answering each asset as `answers` says, and the asset ids it was asked for. */
function assets(answers: Record<string, Answer>): { fetch: RunDeps['fetch']; asked: string[] } {
	const asked: string[] = [];
	const fetch: RunDeps['fetch'] = async (url) => {
		const id = url.slice(`${ORIGIN}/v1/assets/`.length);
		asked.push(id);
		const answer = answers[id] ?? { status: 404 };
		if (answer.status !== 200) return new Response(null, { status: answer.status });
		const blob = answer.blob ?? new Blob(['x']);
		const headers = new Headers();
		if (blob.type !== '') headers.set('content-type', blob.type);
		if (answer.length !== undefined) headers.set('content-length', String(answer.length));
		return new Response(answer.body ?? blob, { status: 200, headers });
	};
	return { fetch, asked };
}

/** A body that sends `bytes` (none when absent) and then never ends, reading nothing ahead of its reader; `cancelled`
 * once its read is called off, `pulled` once anything asked for its bytes. */
function hanging(bytes?: Uint8Array): { body: ReadableStream<Uint8Array>; cancelled: () => boolean; pulled: () => boolean } {
	let cancelled = false;
	let pulled = false;
	let sent = false;
	const body = new ReadableStream<Uint8Array>(
		{
			pull: (controller) => {
				pulled = true;
				if (sent || bytes === undefined) return new Promise<void>(() => {});
				sent = true;
				controller.enqueue(bytes);
				return undefined;
			},
			cancel: () => {
				cancelled = true;
			}
		},
		{ highWaterMark: 0 }
	);
	return { body, cancelled: () => cancelled, pulled: () => pulled };
}

/** Deps over `tree`, the pages `read` holds (an Error: that page fails), and `fetch`. */
function deps(
	tree: TreePage[],
	read: Record<string, ReadPage | Error>,
	fetch: RunDeps['fetch'] = assets({}).fetch
): RunDeps & { reads: string[]; downloads: [Blob, string][] } {
	const reads: string[] = [];
	const downloads: [Blob, string][] = [];
	return {
		reads,
		downloads,
		tree: async () => wire(tree),
		readPage: async (id) => {
			reads.push(id);
			const page = read[id] ?? { id, title: '', blocks: [] };
			if (page instanceof Error) throw page;
			return page;
		},
		fetch,
		uploading: () => undefined,
		download: (blob, name) => downloads.push([blob, name])
	};
}

const opts = (pageId: string, subpages: boolean, files: boolean) => ({
	pageId,
	format: 'md' as const,
	subpages,
	files,
	signal: new AbortController().signal,
	progress: () => {}
});

describe('where the pages go', () => {
	it('pages placed in folders', () => {
		// Catches: a case-sensitive clash test; a folder not under its parent; `..` kept as a name; pages outside the
		// root's subtree taken in; sub-pages taken in without the box.
		const tree = [tp('A', 'A'), tp('B', 'B', 'A'), tp('C', 'C', 'A'), tp('D', 'D', 'B'), tp('Z', 'Z')];
		expect(placePages(tree, 'A', true, 'md', UNTITLED)).toEqual([
			{ id: 'A', path: 'A.md', folder: 'A/' },
			{ id: 'B', path: 'A/B.md', folder: 'A/B/' },
			{ id: 'D', path: 'A/B/D.md', folder: 'A/B/D/' },
			{ id: 'C', path: 'A/C.md', folder: 'A/C/' }
		]);
		expect(placePages(tree, 'B', true, 'html', UNTITLED).map((one) => one.path)).toEqual(['B.html', 'B/D.html']);
		expect(placePages(tree, 'A', false, 'md', UNTITLED).map((one) => one.path)).toEqual(['A.md']);
		const twins = [tp('R', 'R'), tp('x', 'x', 'R'), tp('X', 'X', 'R'), tp('dots', '..', 'R')];
		expect(placePages(twins, 'R', true, 'md', UNTITLED).map((one) => one.path)).toEqual([
			'R.md',
			'R/x.md',
			'R/X (2).md',
			`R/${UNTITLED}.md`
		]);
		expect(placePages(tree, 'gone', true, 'md', UNTITLED)).toEqual([]);
	});

	it('names that are one file on Windows and macOS are numbered', () => {
		// Catches: names compared without Unicode normalisation (`й` written two ways kept apart) or by lower case alone
		// (`ß` and `ss`, one name on macOS); a page's file
		// name not checked against another page's folder (`B.md` the folder of a page titled so, and the file of `B`).
		const tree = [
			tp('R', 'R'),
			tp('1', 'A', 'R'),
			tp('2', 'a', 'R'),
			tp('3', 'й', 'R'),
			tp('4', 'й', 'R'),
			tp('5', 'B', 'R'),
			tp('6', 'B.md', 'R'),
			tp('7', 'Maße', 'R'),
			tp('8', 'Masse', 'R')
		];
		expect(placePages(tree, 'R', true, 'md', UNTITLED).map((one) => one.path)).toEqual([
			'R.md',
			'R/A.md',
			'R/a (2).md',
			'R/й.md',
			'R/й (2).md',
			'R/B.md',
			'R/B.md (2).md',
			'R/Maße.md',
			'R/Masse (2).md'
		]);
	});

	it('a name stays within 255 bytes, its number and extension whole', () => {
		// Catches: the 80 characters taken for the limit (320 bytes of emoji); the number or the extension cut in
		// place of the name; a cut inside a character's two halves.
		const long = '😀'.repeat(80);
		const tree = [tp('R', 'R'), tp('1', long, 'R'), tp('2', long, 'R')];
		const [, first, second] = placePages(tree, 'R', true, 'md', UNTITLED).map((one) => one.path.slice(2));
		const bytes = (s: string | undefined) => new TextEncoder().encode(s ?? '').length;
		expect(first).toBe('😀'.repeat(63) + '.md');
		expect(bytes(first)).toBe(255);
		expect(second).toBe('😀'.repeat(62) + ' (2).md');
		expect(bytes(second)).toBe(255);
	});

	it('relative paths', () => {
		// Catches: `..` counted with the file's own segment; a segment left unencoded (a space or `#` breaking the
		// link); letters past ASCII encoded.
		expect(relPath('A/B/D.md', 'A/C.md')).toBe('../C.md');
		expect(relPath('A.md', 'A/B/D.md')).toBe('A/B/D.md');
		expect(relPath('A/B.md', 'A/B/photo.png')).toBe('B/photo.png');
		expect(relPath('A.md', 'A/My page #1 (x).md')).toBe('A/My%20page%20%231%20%28x%29.md');
		expect(relPath('Папка/a.md', 'Папка/Сад.md')).toBe('Сад.md');
	});

	it('a title holding a lone surrogate is one name in the link and in the archive', async () => {
		// Catches: the link writing `_` where the archive's UTF-8 writes U+FFFD, so the link misses its file.
		const [, child] = placePages([tp('A', 'A'), tp('B', 'x\uD800y', 'A')], 'A', true, 'md', UNTITLED);
		expect(child!.path).toBe('A/x-y.md');
		expect(relPath('A.md', child!.path)).toBe('A/x-y.md');
		const run = deps([tp('A', 'A'), tp('B', 'x\uD800y', 'A')], {
			A: { id: 'A', title: 'A', blocks: [{ id: 'p', type: 'page', pos: 'a', indent: 0, page: 'B' }] }
		});
		await runExport(opts('A', true, false), run);
		const archive = new Uint8Array(await run.downloads[0]![0].arrayBuffer());
		const text = new TextDecoder().decode(archive);
		expect(text).toContain('A/x-y.md');
		expect(text).toContain('](A/x-y.md)');
	});
});

describe('the links of a page in the archive', () => {
	it('links in the archive', () => {
		// Catches: outside pages written relative to nowhere; a block link inside the export left at the workspace;
		// a file held by another page's folder linked from this one; a held picture written as a link.
		const placed = placePages([tp('A', 'A'), tp('B', 'B', 'A')], 'A', true, 'md', UNTITLED);
		const [a, b] = placed;
		const fetched: Fetched[] = [{ src: `asset:${A1}`, pageId: 'A', path: 'A/photo.png', data: new Blob(['x']) }];
		const fromA = archiveLinks(ORIGIN, a!, placed, fetched, 'Picture');
		expect(fromA.page('B')).toBe('A/B.md');
		expect(fromA.page('B', 'blk')).toBe('A/B.md');
		expect(fromA.page('Z')).toBe(`${ORIGIN}/p/Z`);
		expect(fromA.page('Z', 'blk')).toBe(`${ORIGIN}/p/Z#blk`);
		expect(fromA.file(`asset:${A1}`)).toBe('A/photo.png');
		expect(fromA.shows(`asset:${A1}`)).toBe(true);
		expect(fromA.file(`asset:${A2}`)).toBe(`${ORIGIN}/v1/assets/${A2}`);
		expect(fromA.shows(`asset:${A2}`)).toBe(false);
		expect(fromA.picture).toBe('Picture');
		const fromB = archiveLinks(ORIGIN, b!, placed, fetched, 'Picture');
		expect(fromB.page('A')).toBe('../A.md');
		expect(fromB.file(`asset:${A1}`)).toBe(`${ORIGIN}/v1/assets/${A1}`);
		expect(fromB.shows('https://example.com/x.png')).toBe(true);
	});

	it('wanted files', () => {
		// Catches: `http` pictures fetched; a refused `src` fetched; an asset fetched twice for one page, or once for
		// two pages (each page's folder holds its own copy); a `data:` picture left out.
		const pages: ReadPage[] = [
			{
				id: 'P1',
				title: 'P1',
				blocks: [
					media('image', `asset:${A1}`, 'a.png'),
					media('file', `asset:${A1}`, 'again.png'),
					media('image', 'https://example.com/x.png'),
					media('image', 'javascript:x'),
					media('image', PNG),
					media('file', 'data:application/pdf;base64,AAAA')
				]
			},
			{ id: 'P2', title: 'P2', blocks: [media('image', `asset:${A1}`)] }
		];
		expect(wantedFiles(pages)).toEqual([
			{ src: `asset:${A1}`, pageId: 'P1' },
			{ src: PNG, pageId: 'P1' },
			{ src: `asset:${A1}`, pageId: 'P2' }
		]);
	});

	it('an uploaded cover is wanted first, once; a preset or a linked one is not', () => {
		// Catches: the cover left out of the archive (the HTML pointing at a file it does not hold); the cover fetched
		// twice when a picture block shows the same file; a linked or preset cover taken for a file.
		const pages: ReadPage[] = [
			{ id: 'P1', title: 'P1', blocks: [media('image', `asset:${A2}`), media('image', `asset:${A1}`)], look: { cover: `asset:${A1}` } },
			{ id: 'P2', title: 'P2', blocks: [], look: { cover: 'https://pics.test/a.jpg' } },
			{ id: 'P3', title: 'P3', blocks: [], look: { cover: 'preset:mint' } }
		];
		expect(wantedFiles(pages)).toEqual([
			{ src: `asset:${A1}`, pageId: 'P1' },
			{ src: `asset:${A2}`, pageId: 'P1' }
		]);
	});

	it('file names', () => {
		// Catches: the extension dropped or numbered over on a clash; a nameless file named without its type's
		// extension; a file named like a page's folder beside it.
		const placed = placePages([tp('A', 'A'), tp('B', 'B', 'A')], 'A', true, 'md', UNTITLED);
		const taken = takenBy(placed);
		expect(fileName(`asset:${A1}`, 'photo.png', 'image/png', 'A/', taken)).toBe('photo.png');
		expect(fileName(`asset:${A2}`, 'Photo.png', 'image/png', 'A/', taken)).toBe('Photo (2).png');
		expect(fileName(`asset:${A3}`, '', 'image/jpeg', 'A/', taken)).toBe(`file-${A3.slice(0, 8)}.jpg`);
		expect(fileName(`asset:${A3}`, '', 'application/x-thing', 'A/', taken)).toBe(`file-${A3.slice(0, 8)}.bin`);
		expect(fileName(`asset:${A1}`, 'b', '', 'A/', taken)).toBe('b (2)');
		// A name without an extension takes its type's; an unknown type adds nothing.
		expect(fileName(`asset:${A2}`, 'report', 'application/pdf', 'A/', taken)).toBe('report.pdf');
		expect(fileName(`asset:${A2}`, 'notes', 'application/x-thing', 'A/', taken)).toBe('notes');
		expect(fileName(`asset:${A1}`, 'B.md', '', 'A/', taken)).toBe('B (2).md');
	});
});

describe('the run', () => {
	const tree = [tp('R', 'Root'), tp('S', 'Second', 'R'), tp('T', 'Third', 'R')];

	it('one failure stops everything', async () => {
		// Catches: stopping at the first failure (the third page or the later files never tried); downloading the
		// rest; an asset answering anything but 200 (204 here) taken for its bytes.
		const { fetch, asked } = assets({ [A1]: { status: 404 }, [A2]: { status: 204 }, [A3]: { status: 200 } });
		const run = deps(
			tree,
			{
				R: { id: 'R', title: 'Root', blocks: [media('image', `asset:${A1}`, 'photo.png')] },
				S: new Error('version/get failed'),
				T: { id: 'T', title: 'Third', blocks: [media('image', `asset:${A2}`), media('file', `asset:${A3}`, 'ok.pdf')] }
			},
			fetch
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const outcome = await runExport(opts('R', true, true), run);
		warn.mockRestore();
		expect(outcome).toEqual({
			kind: 'failed',
			pages: ['Second'],
			files: [
				{ name: 'photo.png', page: 'Root' },
				{ name: `file-${A2.slice(0, 8)}`, page: 'Third' }
			],
			uploading: []
		});
		expect(run.reads.sort()).toEqual(['R', 'S', 'T']);
		expect(asked.sort()).toEqual([A1, A2, A3]);
		expect(run.downloads).toEqual([]);
	});

	it('a file still uploading is waited for; one whose upload failed is a file not read', async () => {
		// Catches: a block holding nothing yet skipped in silence, with the files' box or without it; an empty picture
		// block nobody uploads to taken for a failure; a file still uploading told as one not read, or the reverse.
		const waiting = media('image', '', 'x');
		const lost = media('file', '', 'y');
		const page = { id: 'T', title: 'Third', blocks: [waiting, lost, media('image', '')] };
		const run = {
			...deps(tree, { T: page }),
			uploading: (id: string) =>
				id === waiting.id
					? { name: 'cat.png', running: true }
					: id === lost.id
						? { name: 'notes.pdf', running: false }
						: undefined
		};
		for (const files of [true, false]) {
			const outcome = await runExport(opts('T', false, files), run);
			expect(outcome).toEqual({
				kind: 'failed',
				pages: [],
				files: [{ name: 'notes.pdf', page: 'Third' }],
				uploading: [{ name: 'cat.png', page: 'Third' }]
			});
		}
		expect(run.downloads).toEqual([]);
	});

	it('a cover still uploading is waited for as a file; one whose upload failed is no file missing', async () => {
		// Catches: the cover's upload not asked after (an export written with the cover it had); a failed cover upload,
		// which left the page's cover as it was, told as a file not read.
		const page = { id: 'T', title: 'Third', blocks: [] };
		const answers: Record<string, { name: string; running: boolean }> = { 'cover:T': { name: 'sea.png', running: true } };
		const run = { ...deps(tree, { T: page }), uploading: (id: string) => answers[id] };
		expect(await runExport(opts('T', false, true), run)).toEqual({
			kind: 'failed',
			pages: [],
			files: [],
			uploading: [{ name: 'sea.png', page: 'Third' }]
		});
		answers['cover:T'] = { name: 'sea.png', running: false };
		expect((await runExport(opts('T', false, true), run)).kind).toBe('done');
	});

	it('a link to a block of an exported page lands at that block in HTML, at its page in Markdown', async () => {
		// Catches: block links left at the page's file in HTML; every block given an id (only linked ones carry one);
		// the table of contents written as plain text in HTML; an anchor written into Markdown, which has none; a link
		// to a block its page no longer holds sent to an id nobody carries.
		const RID = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const SID = '1f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const pages = [tp(RID, 'Root'), tp(SID, 'Second', RID)];
		const chip = (page: string, block: string) => `<a href="#p/${page}/b/${block}">to ${block}</a>`;
		const read = {
			[RID]: {
				id: RID,
				title: 'Root',
				blocks: [
					{ id: 'toc', type: 'toc', pos: 'a', indent: 0 },
					{ id: 'h', type: 'h1', pos: 'b', indent: 0, html: 'Head' },
					{ id: 'm', type: 'p', pos: 'c', indent: 0, html: `${chip(SID, 's1')} ${chip(SID, 'gone')}` }
				]
			} as ReadPage,
			[SID]: {
				id: SID,
				title: 'Second',
				blocks: [
					{ id: 's1', type: 'p', pos: 'a', indent: 0, html: 'target' },
					{ id: 's2', type: 'p', pos: 'b', indent: 0, html: `plain ${chip(SID, 's1')}` }
				]
			} as ReadPage
		};
		const run = deps(pages, read);
		await runExport({ ...opts(RID, true, false), format: 'html' }, run);
		const archive = await run.downloads[0]![0].text();
		expect(archive).toContain(
			'<p><a href="#h">Head</a></p><h1 id="h">Head</h1>' +
				`<p><a href="Root/Second.html#s1">to s1</a> <a href="Root/Second.html">to gone</a></p>`
		);
		expect(archive).toContain('<p id="s1">target</p><p>plain <a href="#s1">to s1</a></p>');
		await runExport(opts(RID, true, false), run);
		const markdown = await run.downloads[1]![0].text();
		expect(markdown).toContain('[to s1](Root/Second.md) [to gone](Root/Second.md)');
		expect(markdown).toContain('plain [to s1](Second.md)');
		// One page alone, as one HTML file: its own blocks still carry their ids.
		await runExport({ ...opts(SID, false, false), format: 'html' }, run);
		expect(await run.downloads[2]![0].text()).toContain('<p id="s1">target</p><p>plain <a href="#s1">to s1</a></p>');
	});

	it('the limits', async () => {
		// Catches: counting the pages after reading them; `>=` for `>` on either limit; the files' bytes counted
		// only when all have arrived (a download past the limit).
		const many = [tp('R', 'Root'), ...Array.from({ length: 200 }, (_, i) => tp(`c${i}`, `c${i}`, 'R'))];
		const tooMany = deps(many, {});
		expect(await runExport(opts('R', true, false), tooMany)).toEqual({ kind: 'too-many' });
		expect(tooMany.reads).toEqual([]);
		const most = deps(many.slice(0, 200), {});
		expect(await runExport(opts('R', true, false), most)).toEqual({ kind: 'done', name: 'Root.zip' });
		expect(most.reads).toHaveLength(200);

		const page = (blocks: BlockView[]) => ({ R: { id: 'R', title: 'Root', blocks } });
		const three = [media('image', `asset:${A1}`), media('image', `asset:${A2}`), media('image', `asset:${A3}`)];
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		// Exactly 1 GiB is let through: the third file's 404 is what stops it.
		const atLimit = assets({ [A1]: { status: 200, length: 2 ** 29 }, [A2]: { status: 200, length: 2 ** 29 } });
		const exact = deps([tp('R', 'Root')], page(three), atLimit.fetch);
		expect((await runExport(opts('R', false, true), exact)).kind).toBe('failed');
		const pastLimit = assets({
			[A1]: { status: 200, length: 2 ** 29 },
			[A2]: { status: 200, length: 2 ** 29 + 1 },
			[A3]: { status: 200 }
		});
		const past = deps([tp('R', 'Root')], page(three), pastLimit.fetch);
		expect(await runExport(opts('R', false, true), past)).toEqual({ kind: 'too-large' });
		expect(past.downloads).toEqual([]);
		warn.mockRestore();
	});

	it('the limit stops a file while it is read, and an announced size before its body', async () => {
		// Catches: a file counted only once whole (a body that never ends would hold the export for ever, and the
		// reads under way would carry on past the limit); `Content-Length` ignored, the body read before the refusal.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const page = (blocks: BlockView[]) => ({ R: { id: 'R', title: 'Root', blocks } });
		// One announces all but 4 bytes of the limit and never ends; the other sends 8 bytes, announcing nothing.
		const big = hanging();
		const small = hanging(new Uint8Array(8));
		const streams = assets({
			[A1]: { status: 200, length: 2 ** 30 - 4, body: big.body },
			[A2]: { status: 200, body: small.body }
		});
		const pair = [media('file', `asset:${A1}`, 'a.bin'), media('file', `asset:${A2}`, 'b.bin')];
		const run = deps([tp('R', 'Root')], page(pair), streams.fetch);
		expect(await runExport(opts('R', false, true), run)).toEqual({ kind: 'too-large' });
		expect(big.cancelled() || small.cancelled()).toBe(true); // the read still under way called off
		expect(run.downloads).toEqual([]);
		// Announced past the limit: refused before a byte of the body is asked for.
		const huge = hanging(new Uint8Array(1));
		const announced = assets({ [A3]: { status: 200, length: 2 ** 30 + 1, body: huge.body } });
		const one = deps([tp('R', 'Root')], page([media('file', `asset:${A3}`, 'c.bin')]), announced.fetch);
		expect(await runExport(opts('R', false, true), one)).toEqual({ kind: 'too-large' });
		expect(huge.pulled()).toBe(false);
		warn.mockRestore();
	});

	it('the root gone', async () => {
		// Catches: sub-pages exported without their root, or an empty export, for a page no longer in the tree.
		const run = deps([tp('S', 'Second')], {});
		expect(await runExport(opts('R', true, true), run)).toEqual({ kind: 'gone' });
		expect(run.reads).toEqual([]);
		expect(run.downloads).toEqual([]);
	});

	it('a tree that cannot be read throws', async () => {
		// Catches: a failed tree read taken for an empty tree (told as `gone`, the page said to be in the trash).
		const failure = new Error('tree failed');
		const run = { ...deps([], {}), tree: async () => Promise.reject(failure) };
		await expect(runExport(opts('R', true, true), run)).rejects.toBe(failure);
	});

	it('a breadcrumb writes the path of the page it is in', async () => {
		// Catches: the path left out of an export; the root's written on every page; a parent in the archive linked at
		// the workspace; the page named by the tree and not by its own document.
		const crumb: BlockView = { id: 'bc', type: 'breadcrumb', pos: 'a', indent: 0 };
		const run = deps(tree, {
			R: { id: 'R', title: 'Root', blocks: [crumb] },
			T: { id: 'T', title: 'Third now', blocks: [crumb] }
		});
		await runExport(opts('T', false, false), run);
		expect(await run.downloads[0]![0].text()).toBe(`# Third now\n\n[Root](${ORIGIN}/p/R) / Third now\n`);
		await runExport(opts('R', true, false), run);
		const archive = await run.downloads[1]![0].text(); // stored, so the pages' text stands in it as written
		expect(archive).toContain('# Root\n\nRoot\n');
		expect(archive).toContain('# Third now\n\n[Root](../Root.md) / Third now\n');
	});

	it('one page, nothing to fetch, is one file', async () => {
		// Catches: always zipping; a `data:` picture dropped from the text with *Include pictures and files* off;
		// the one file linking into an archive that is not there.
		const blocks = [media('image', 'https://example.com/x.png', 'x'), media('image', PNG, 'dot')];
		const page: ReadPage = { id: 'R', title: 'Root', blocks };
		const run = deps(tree, { R: page });
		expect(await runExport(opts('R', false, false), run)).toEqual({ kind: 'done', name: 'Root.md' });
		expect(run.downloads).toHaveLength(1);
		const [blob, name] = run.downloads[0]!;
		expect(name).toBe('Root.md');
		const links = workspaceLinks(ORIGIN, m.export_picture());
		const titleOf = (id: string) => tree.find((one) => one.id === id)?.title ?? null;
		expect(await blob.text()).toBe(pageToMarkdown('Root', blocks, m.editor_ph_title(), titleOf, links));
		expect(await blob.text()).toContain(`![dot](${PNG})`);
	});

	it('an HTML export waits for the formulas to load and writes their MathML', async () => {
		// Catches: the export not awaiting the library (an equation written as its bare source in a fresh tab, where
		// nothing has loaded it yet); a cell's equation left out of the wait.
		const cell = { cols: [{ id: 'c' }], rows: [{ id: 'r', cells: [{ col: 'c', html: '<span data-tex="">y_1</span>' }] }] };
		const blocks: BlockView[] = [
			{ id: 'p', type: 'p', pos: 'a', indent: 0, html: 'see <span data-tex="">x^2</span>' },
			{ id: 't', type: 'table', pos: 'b', indent: 0, html: '', table: cell }
		];
		const run = deps(tree, { R: { id: 'R', title: 'Root', blocks } });
		await runExport({ ...opts('R', false, false), format: 'html' }, run);
		const text = await run.downloads[0]![0].text();
		expect(text).toContain('<annotation encoding="application/x-tex">x^2</annotation>');
		expect(text).toContain('<annotation encoding="application/x-tex">y_1</annotation>');
		expect(text).not.toContain('data-tex');
	});

	it('an HTML export writes an equation block as its displayed MathML', async () => {
		// Catches: an equation block exported as its bare TeX, or as an inline formula.
		const blocks: BlockView[] = [{ id: 'e', type: 'equation', pos: 'a', indent: 0, text: 'z_2' }];
		const run = deps(tree, { R: { id: 'R', title: 'Root', blocks } });
		await runExport({ ...opts('R', false, false), format: 'html' }, run);
		const text = await run.downloads[0]![0].text();
		expect(text).toContain('<annotation encoding="application/x-tex">z_2</annotation>');
		expect(text).toMatch(/<math[^>]*display="block"/);
	});

	it('an HTML export draws its Mermaid diagrams first and writes each as a picture; Markdown keeps the fence', async () => {
		// Catches: the export not drawing the diagrams before it writes (a diagram written as its bare code in a fresh tab);
		// Markdown given the picture instead of the fence.
		const code = 'flowchart LR\n  A --> B';
		const blocks: BlockView[] = [{ id: 'd', type: 'code', pos: 'a', indent: 0, lang: 'mermaid', text: code }];
		const run = deps(tree, { R: { id: 'R', title: 'Root', blocks } });
		await runExport({ ...opts('R', false, false), format: 'html' }, run);
		const text = await run.downloads[0]![0].text();
		expect(text).toMatch(/<p class="diagram"><img src="data:image\/svg\+xml;/);
		expect(text).not.toContain('<pre>');
		await runExport(opts('R', false, false), run);
		expect(await run.downloads[1]![0].text()).toContain('```mermaid\n' + code + '\n```');
	});

	it('the diagrams are counted on the progress line as they are drawn, and a cancel stops between two', async () => {
		// Catches: the drawing left out of the progress (the line stuck on the last page read); the same code counted
		// twice; a cancel that waits for every diagram to be drawn, or still downloads.
		const codes = ['flowchart LR\n  P --> Q', 'flowchart LR\n  P --> Q', 'flowchart LR\n  R --> S', 'flowchart LR\n  T --> U'];
		const blocks: BlockView[] = codes.map((text, i) => ({ id: `d${i}`, type: 'code', pos: `a${i}`, indent: 0, lang: 'mermaid', text }));
		const run = deps(tree, { R: { id: 'R', title: 'Root', blocks } });
		const heard: string[] = [];
		const progress = (done: number, total: number, step: string): void => void heard.push(`${step} ${done}/${total}`);
		await runExport({ ...opts('R', false, false), format: 'html', progress }, run);
		expect(heard).toEqual(['read 0/1', 'read 1/1', 'draw 0/3', 'draw 1/3', 'draw 2/3', 'draw 3/3']);

		const stop = new AbortController();
		heard.length = 0;
		const stopAtOne = (done: number, total: number, step: string): void => {
			heard.push(`${step} ${done}/${total}`);
			if (step === 'draw' && done === 1) stop.abort(new Error('cancelled'));
		};
		const outcome = runExport({ ...opts('R', false, false), format: 'html', signal: stop.signal, progress: stopAtOne }, run);
		await expect(outcome).rejects.toThrow('cancelled');
		expect(heard.at(-1)).toBe('draw 1/3');
		expect(run.downloads.length).toBe(1);
	});

	it('an uploaded cover the archive holds is drawn from there; one not read is named as the cover', async () => {
		// Catches: the HTML pointing at the workspace's address (no session outside the app) when the archive holds the
		// cover; a failed cover named by its hash, which the member cannot tell from any other file. (The zip itself
		// needs `Blob.stream`, which this project's DOM lacks: its writing is the pictures' path.)
		const page: ReadPage = { id: 'R', title: 'Root', blocks: [], look: { cover: `asset:${A1}`, coverPos: 30 } };
		const placed = placePages([tp('R', 'Root')], 'R', false, 'html', UNTITLED);
		const fetched: Fetched[] = [{ src: `asset:${A1}`, pageId: 'R', path: 'Root/Cover.png', data: new Blob(['x']) }];
		const links = archiveLinks(ORIGIN, placed[0]!, placed, fetched, 'Picture');
		expect(pageToHtml('Root', [], UNTITLED, () => null, 'en', links, [], page.look)).toContain(
			'<body><figure class="cover"><img src="Root/Cover.png" alt="" style="object-position:center 30%"></figure><h1>Root</h1>'
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const lost = deps([tp('R', 'Root')], { R: page }, assets({ [A1]: { status: 404 } }).fetch);
		const outcome = await runExport({ ...opts('R', false, true), format: 'html' }, lost);
		warn.mockRestore();
		expect(outcome).toEqual({ kind: 'failed', pages: [], files: [{ name: m.export_cover(), page: 'Root' }], uploading: [] });
	});

	it('an HTML file wears its page\'s font and small text', async () => {
		// Catches: the look read and then dropped on the way to the HTML (the file in the default font).
		const page: ReadPage = { id: 'R', title: 'Root', blocks: [], look: { font: 'serif', smallText: true } };
		const run = deps(tree, { R: page });
		await runExport({ ...opts('R', false, false), format: 'html' }, run);
		expect(await run.downloads[0]![0].text()).toContain('<body data-font="serif" data-small><h1>Root</h1>');
	});
});

describe('the players in the archive (D-041)', () => {
	it('packs a video\'s, an audio\'s and a PDF\'s file, and tells the page which files it carries', () => {
		// Catches: the players left out of the packed types (the archive would link their files at the workspace); a
		// web address packed; `carried` answering for a file another page's folder holds.
		const pages: ReadPage[] = [
			{
				id: 'P1',
				title: 'P1',
				blocks: [
					media('video', `asset:${A1}`, 'talk.mp4'),
					media('audio', `asset:${A2}`, 'song.mp3'),
					media('pdf', `asset:${A3}`, 'doc.pdf'),
					media('video', 'https://example.com/v.mp4')
				]
			}
		];
		expect(wantedFiles(pages)).toEqual([
			{ src: `asset:${A1}`, pageId: 'P1' },
			{ src: `asset:${A2}`, pageId: 'P1' },
			{ src: `asset:${A3}`, pageId: 'P1' }
		]);
		const placed = placePages([tp('A', 'A'), tp('B', 'B', 'A')], 'A', true, 'html', UNTITLED);
		const [a, b] = placed;
		const fetched: Fetched[] = [{ src: `asset:${A1}`, pageId: 'A', path: 'A/talk.mp4', data: new Blob(['x']) }];
		expect(archiveLinks(ORIGIN, a!, placed, fetched, 'Picture').carried?.(`asset:${A1}`)).toBe(true);
		expect(archiveLinks(ORIGIN, a!, placed, fetched, 'Picture').carried?.(`asset:${A2}`)).toBe(false);
		expect(archiveLinks(ORIGIN, b!, placed, fetched, 'Picture').carried?.(`asset:${A1}`)).toBe(false);
	});
});

describe('a bookmark in the archive (D-043)', () => {
	it("packs a bookmark's uploaded picture and icon, never its address, and nothing of an embed", () => {
		// Catches: the bookmark left out (its card exported with pictures at the workspace's address); its web address
		// fetched as a file; an icon that is no upload (a peer's `data:`) packed though the card never shows it.
		const bookmark = (fields: Partial<BlockView>): BlockView => ({ id: 'b', type: 'bookmark', pos: 'a', indent: 0, src: 'https://x.y/', ...fields });
		const pages: ReadPage[] = [
			{
				id: 'P1',
				title: 'P1',
				blocks: [
					bookmark({ thumb: `asset:${A1}`, icon: `asset:${A2}` }),
					bookmark({ id: 'c', icon: 'data:image/png;base64,AA' }),
					{ id: 'e', type: 'embed', pos: 'b', indent: 0, src: 'https://x.y/' }
				]
			}
		];
		expect(wantedFiles(pages)).toEqual([
			{ src: `asset:${A1}`, pageId: 'P1' },
			{ src: `asset:${A2}`, pageId: 'P1' }
		]);
	});
});
