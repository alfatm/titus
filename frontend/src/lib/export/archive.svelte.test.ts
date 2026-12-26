/**
 * An export of a page with its sub-pages and files (client project), against fake deps: where each page and file
 * goes, the links between them, the limits, and the rule that one failure downloads nothing. Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import { RpcError } from '#lib/api/generated';
import type { Page, PagesUnder } from '#lib/api/generated';
import type { Database, Row } from '#lib/database/types';
import { workspaceLinks } from '#lib/editor/model/export-links';
import { pageToHtml } from '#lib/editor/model/html';
import { pageToMarkdown } from '#lib/editor/model/markdown';
import type { BlockView } from '#lib/editor/model/schema';
import * as m from '#lib/paraglide/messages.js';
import type { TreePage } from '#lib/shell/page-tree';
import type { Fetched, RunDeps } from './archive.svelte';
import { archiveLinks, fileName, placePages, relPath, runExport, takenBy, wantedFiles } from './archive.svelte';
import type { ReadPage } from './read-page.svelte';
import { DATABASE, FIRST_VALUES, MEMBERS, PROJECTS, PROJECT_ROWS, WORK, WORK_ROWS, row } from './test-database';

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

/** The pages as the server answers them, those of `databases` marked as databases, with the icons `icons` gives. */
function wire(pages: TreePage[], databases: readonly string[] = [], icons: Record<string, string> = {}): Page[] {
	return pages.map(
		(one) =>
			({
				id: one.id,
				parent_id: one.parentId,
				title: one.title,
				icon: icons[one.id] ?? null,
				database: databases.includes(one.id),
				position: `p-${one.id}`,
				created_by: { id: 'm1', name: 'Ada' },
				edited_by: { id: 'm2', name: 'Grace' },
				created_at: '2026-12-01T10:00:00.000Z',
				edited_at: '2026-12-02T10:00:00.000Z'
			}) as Page
	);
}

/** What `under` answers over `pages` for `id`: the page, the pages above it from the top, those under it depth first
 * in their order, the first 200 of them; a page not among them is `not_found`. */
function underOf(pages: TreePage[], id: string, db: Databases = {}): PagesUnder {
	const wired = wire(pages, db.databases, db.icons);
	const byId = new Map(wired.map((one) => [one.id, one]));
	const page = byId.get(id);
	if (page === undefined) throw new RpcError(404, [{ code: 'not_found' }]);
	const above: Page[] = [];
	for (let at = byId.get(page.parent_id ?? ''); at !== undefined; at = byId.get(at.parent_id ?? '')) above.unshift(at);
	const below: Page[] = [];
	const walk = (parent: string): void => {
		for (const one of wired.filter((candidate) => candidate.parent_id === parent)) {
			below.push(one);
			walk(one.id);
		}
	};
	walk(id);
	return { page, above, pages: below.slice(0, 200), total: below.length };
}

/** A database's side of the fakes: which pages are databases, the pages' icons, their rows (an Error: the read
 * fails), the members. */
interface Databases {
	databases?: string[];
	icons?: Record<string, string>;
	rows?: Record<string, Row[] | Error>;
	members?: { id: string; name: string }[];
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

/** Deps over `tree`, the pages `read` holds (an Error: that page fails), `fetch`, and the databases' side. */
function deps(
	tree: TreePage[],
	read: Record<string, ReadPage | Error>,
	fetch: RunDeps['fetch'] = assets({}).fetch,
	db: Databases = {}
): RunDeps & { reads: string[]; downloads: [Blob, string][]; rowReads: string[] } {
	const reads: string[] = [];
	const rowReads: string[] = [];
	const downloads: [Blob, string][] = [];
	return {
		reads,
		rowReads,
		downloads,
		under: async (id) => underOf(tree, id, db),
		rows: async (database) => {
			rowReads.push(database);
			const rows = db.rows?.[database] ?? [];
			if (rows instanceof Error) throw rows;
			return rows;
		},
		members: async () => db.members ?? [],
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

	it('a row’s uploaded files are wanted after its blocks, each once; a link elsewhere is not', () => {
		// Catches: a row's files left out of the archive (its page pointing at the workspace though files were asked
		// for); an upload a block already shows fetched twice; a link to another site taken for a file.
		const pages: ReadPage[] = [
			{
				id: 'R1',
				title: 'R1',
				blocks: [media('image', `asset:${A1}`)],
				values: new Map([['att', { files: [{ src: `asset:${A2}`, name: 'b.pdf' }, { src: `asset:${A1}`, name: 'a.png' }, { src: 'https://e.test/x.png', name: 'x.png' }] }]])
			}
		];
		expect(wantedFiles(pages)).toEqual([
			{ src: `asset:${A1}`, pageId: 'R1' },
			{ src: `asset:${A2}`, pageId: 'R1' }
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
		expect(await runExport(opts('R', true, false), tooMany)).toEqual({ kind: 'too-many', total: 201 });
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

	it('pages that cannot be read throw', async () => {
		// Catches: a failed read of the pages taken for a page that does not stand (told as `gone`, the page said to be
		// in the trash).
		const failure = new Error('under failed');
		const run = { ...deps([], {}), under: async () => Promise.reject(failure) };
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

describe('a database and its rows (D-052)', () => {
	// Tasks is a database holding the rows First and Second; Notes stands under First.
	const tree = [tp('D', 'Tasks'), tp('A', 'First', 'D'), tp('N', 'Notes', 'A'), tp('B', 'Second', 'D')];
	const pages: Record<string, ReadPage | Error> = {
		D: { id: 'D', title: 'Tasks', blocks: [], database: DATABASE },
		A: { id: 'A', title: 'First', blocks: [], values: FIRST_VALUES },
		N: { id: 'N', title: 'Notes', blocks: [] },
		B: { id: 'B', title: 'Second', blocks: [] }
	};
	const rows = { D: [row('A', 'First', FIRST_VALUES), row('B', 'Second')] };
	const db = { databases: ['D'], rows, members: MEMBERS };

	it('with its rows: its table and CSV, a folder for its rows, a page under a row in the row’s folder', async () => {
		// Catches: the rows left out (the walk stopping at the database, as the tree does); the CSV not written, or
		// its name not kept from a page's; a page under a row placed beside it; a title in the table linking to the
		// workspace while its row is in the archive; a row's properties left out of its page.
		const run = deps(tree, pages, assets({}).fetch, db);
		expect(await runExport(opts('D', true, false), run)).toEqual({ kind: 'done', name: 'Tasks.zip' });
		const archive = await run.downloads[0]![0].text();
		for (const path of ['Tasks.md', 'Tasks.csv', 'Tasks/First.md', 'Tasks/First/Notes.md', 'Tasks/Second.md']) {
			expect(archive).toContain(path);
		}
		expect(archive).toContain('| [First](Tasks/First.md) | Done | a, "b" |');
		expect(archive).toContain('| [Second](Tasks/Second.md) |');
		expect(archive).toContain('"a, ""b"""');
		expect(archive).toContain('# First\n\nNote: Line one line two, "q"\nStatus: Done\n');
		expect(run.rowReads).toEqual(['D']);
		expect(run.reads.sort()).toEqual(['A', 'B', 'D', 'N']);
	});

	it('alone, with nothing to fetch, is an archive of its page and its CSV, its rows linked in the workspace', async () => {
		// Catches: a database alone downloaded as one file without its CSV; its rows' titles linking into an archive
		// that does not hold them.
		const run = deps(tree, pages, assets({}).fetch, db);
		expect(await runExport(opts('D', false, false), run)).toEqual({ kind: 'done', name: 'Tasks.zip' });
		const archive = await run.downloads[0]![0].text();
		expect(archive).toContain('Tasks.csv');
		expect(archive).toContain(`| [First](${ORIGIN}/p/A) | Done |`);
		expect(archive).not.toContain('Tasks/First.md');
	});

	it('a row on its own reads its database for its properties, and fails naming it when that cannot be read', async () => {
		// Catches: a row exported with no properties (its database not read); the database read once a row rather
		// than once; a database that cannot be read leaving the row's page without its properties, unsaid.
		const run = deps(tree, pages, assets({}).fetch, db);
		expect(await runExport(opts('A', false, false), run)).toEqual({ kind: 'done', name: 'First.md' });
		expect(await run.downloads[0]![0].text()).toBe(
			'# First\n\nNote: Line one line two, "q"\nStatus: Done\nTags: a, "b"\nSite: example.com\nMail: a@b.c\nMade by: Ada\n'
		);
		expect(run.reads.sort()).toEqual(['A', 'D']);
		expect(run.rowReads).toEqual([]);

		const broken = deps(tree, { ...pages, D: new Error('version/get failed') }, assets({}).fetch, db);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await runExport(opts('A', true, false), broken)).toEqual({ kind: 'failed', pages: ['Tasks'], files: [], uploading: [] });
		warn.mockRestore();
		expect(broken.downloads).toEqual([]);
	});

	it('rows that cannot be read name the database, and nothing downloads', async () => {
		// Catches: a database written with an empty table when its rows could not be read; the failure named as
		// another page, or not at all.
		const run = deps(tree, pages, assets({}).fetch, { ...db, rows: { D: new Error('rows failed') } });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await runExport(opts('D', true, false), run)).toEqual({ kind: 'failed', pages: ['Tasks'], files: [], uploading: [] });
		warn.mockRestore();
		expect(run.downloads).toEqual([]);
	});

	it('in HTML: its icon above its title, its table in place of blocks; a row’s properties before its text', async () => {
		// Catches: the icon left out, or written where an import does not read it; the database's blocks written beside
		// its table; a row's properties written after its text.
		const body: BlockView = { id: 'b', type: 'p', pos: 'a', indent: 0, html: 'Body' };
		const read = { ...pages, D: { ...(pages.D as ReadPage), blocks: [body] }, A: { ...(pages.A as ReadPage), blocks: [body] } };
		const iconed = { D: [{ ...row('A', 'First', FIRST_VALUES), icon: '🙂' }, row('B', 'Second')] };
		const run = deps(tree, read, assets({}).fetch, { ...db, rows: iconed, icons: { D: '📋' } });
		await runExport({ ...opts('D', true, false), format: 'html' }, run);
		const archive = await run.downloads[0]![0].text();
		expect(archive).toContain('<div class="page-header-icon"><span class="icon">📋</span></div><h1>Tasks</h1><table class="database">');
		expect(archive).toContain('</table></body></html>'); // the database's own block is not written
		expect(archive).toContain('<td><a href="Tasks/First.html">🙂 First</a></td>');
		expect(archive).toContain('<h1>First</h1><table class="properties">');
		expect(archive).toMatch(/<h1>First<\/h1><table class="properties">[^]*?<\/table><p>Body<\/p>/);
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

describe('a database shown in a page (D-073)', () => {
	// Plan is a page showing the database Tasks (its sub-page) in a block; Tasks holds the rows First and Second.
	const tree = [tp('P', 'Plan'), tp('D', 'Tasks', 'P'), tp('A', 'First', 'D'), tp('B', 'Second', 'D')];
	const shows: BlockView = { id: 'blk-db', type: 'database', pos: 'a', indent: 0, page: 'D' };
	const doing = new Map([['st', { options: ['doing'] }]]);
	const pages: Record<string, ReadPage | Error> = {
		P: { id: 'P', title: 'Plan', blocks: [shows] },
		D: { id: 'D', title: 'Tasks', blocks: [], database: DATABASE },
		A: { id: 'A', title: 'First', blocks: [], values: doing },
		B: { id: 'B', title: 'Second', blocks: [] }
	};
	const rows = { D: [row('A', 'First', doing), row('B', 'Second', FIRST_VALUES)] };
	const db = { databases: ['D'], rows, members: MEMBERS };

	it('in an archive holding the database: its link, its first view’s table with rows linked inside, read once', async () => {
		// Catches: the database read twice (once as a page of the export, once for the block); its table left out of the
		// page; a row the archive holds linked to the workspace; the view's filter not applied (Second shown).
		const run = deps(tree, pages, assets({}).fetch, db);
		expect(await runExport(opts('P', true, false), run)).toEqual({ kind: 'done', name: 'Plan.zip' });
		const archive = await run.downloads[0]![0].text();
		expect(archive).toContain('# Plan\n\n[Tasks](Plan/Tasks.md)\n\n| Title | Status |');
		expect(archive).toContain('| [First](Plan/Tasks/First.md) | Doing |');
		expect(archive).not.toMatch(/\| \[Second\]\(Plan\/Tasks\/Second\.md\) \| Done/);
		expect(run.reads.filter((id) => id === 'D')).toHaveLength(1);
		expect(run.rowReads).toEqual(['D']);
	});

	it('without it: the database read apart, its rows linked to the workspace, no CSV beside the page', async () => {
		// Catches: a database the export does not hold left as a link alone; its rows linked into an archive that does
		// not hold them; a CSV written for a database that is not in the export.
		const run = deps(tree, pages, assets({}).fetch, db);
		expect(await runExport(opts('P', false, false), run)).toEqual({ kind: 'done', name: 'Plan.md' });
		const text = await run.downloads[0]![0].text();
		expect(text).toContain(`[Tasks](${ORIGIN}/p/D)\n\n| Title | Status |`);
		expect(text).toContain(`| [First](${ORIGIN}/p/A) | Doing |`);
		expect(run.reads.sort()).toEqual(['D', 'P']);
		expect(run.rowReads).toEqual(['D']);
	});

	it('in HTML: the table after the link', async () => {
		// Catches: the HTML export writing the link alone.
		const run = deps(tree, pages, assets({}).fetch, db);
		await runExport({ ...opts('P', false, false), format: 'html' }, run);
		const html = await run.downloads[0]![0].text();
		expect(html).toContain(`<p><a href="${ORIGIN}/p/D">Tasks</a></p><table class="database"><thead><tr><th>Title</th><th>Status</th>`);
		expect(html).toContain(`<td><a href="${ORIGIN}/p/A">First</a></td><td><span class="pill">Doing</span></td>`);
	});

	it('one that cannot be read is named among what could not be read, and nothing downloads', async () => {
		// Catches: a page written with the link alone, unsaid, while its database could not be read; the failure named
		// as another page.
		const run = deps(tree, pages, assets({}).fetch, { ...db, rows: { D: new Error('rows failed') } });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await runExport(opts('P', false, false), run)).toEqual({ kind: 'failed', pages: ['Tasks'], files: [], uploading: [] });
		warn.mockRestore();
		expect(run.downloads).toEqual([]);
	});

	it('one deleted for good leaves its link, and the page still downloads', async () => {
		// Catches: a page no longer exportable once a database it shows is deleted for good.
		const gone = new RpcError(404, [{ code: 'not_found' }]);
		const run = deps(tree, pages, assets({}).fetch, { ...db, rows: { D: gone } });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await runExport(opts('P', false, false), run)).toEqual({ kind: 'done', name: 'Plan.md' });
		warn.mockRestore();
		const text = await run.downloads[0]![0].text();
		expect(text).toContain(`[Tasks](${ORIGIN}/p/D)`);
		expect(text).not.toContain('| Title |');
	});
});


describe('worked-out values in an export (D-057, D-061)', () => {
	// Projects is a database holding Alpha and Beta, its Tasks naming rows of Work, a database outside the export.
	const tree = [tp('PR', 'Projects'), tp('p1', 'Alpha', 'PR'), tp('p2', 'Beta', 'PR')];
	const pages: Record<string, ReadPage | Error> = {
		PR: { id: 'PR', title: 'Projects', blocks: [], database: PROJECTS },
		p1: { id: 'p1', title: 'Alpha', blocks: [], values: PROJECT_ROWS[0]!.values },
		p2: { id: 'p2', title: 'Beta', blocks: [], values: PROJECT_ROWS[1]!.values },
		WK: { id: 'WK', title: 'Work', blocks: [], database: WORK }
	};
	const db = { databases: ['PR'], rows: { PR: PROJECT_ROWS, WK: WORK_ROWS } as Record<string, Row[] | Error>, members: MEMBERS };

	it('reads a related database once and writes the table, the CSV and a row’s properties worked out', async () => {
		// Catches: a formula, a rollup or a relation's titles written empty (nothing worked out, the related database
		// not read); the related database read once per row or per place it is written; the CSV left as stored.
		const run = deps(tree, pages, assets({}).fetch, db);
		expect(await runExport(opts('PR', true, false), run)).toEqual({ kind: 'done', name: 'Projects.zip' });
		const archive = await run.downloads[0]![0].text();
		expect(archive).toContain('| [Alpha](Projects/Alpha.md) | Draw, Build | 5 | 10 |  |');
		expect(archive).toContain('Alpha,"Draw, Build",5,10,');
		expect(archive).toContain('# Alpha\n\nTasks: Draw, Build\nTotal: 5\nDouble: 10\n');
		expect(run.rowReads.sort()).toEqual(['PR', 'WK']);
		expect(run.reads.filter((id) => id === 'WK')).toHaveLength(1);
	});

	it('a related database that cannot be read is named, and nothing downloads', async () => {
		// Catches: the export written with the worked-out cells empty, unsaid, while a database they read failed.
		const run = deps(tree, pages, assets({}).fetch, { ...db, rows: { ...db.rows, WK: new Error('rows failed') } });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await runExport(opts('PR', true, false), run)).toEqual({ kind: 'failed', pages: ['Work'], files: [], uploading: [] });
		warn.mockRestore();
		expect(run.downloads).toEqual([]);
	});

	it('one deleted for good reads as nothing related, and the export goes on', async () => {
		// Catches: a database deleted for good failing every export of a database that once named it.
		const gone = new RpcError(404, [{ code: 'not_found' }]);
		const run = deps(tree, { ...pages, WK: gone }, assets({}).fetch, { ...db, rows: { ...db.rows, WK: gone } });
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await runExport(opts('PR', true, false), run)).toEqual({ kind: 'done', name: 'Projects.zip' });
		warn.mockRestore();
		expect(await run.downloads[0]![0].text()).toContain('| [Alpha](Projects/Alpha.md) |  |  |  |  |');
	});

	it('a database shown in a page passes its rows by a formula', async () => {
		// Catches: the shown table filtered over the rows as stored, where the formula is no number, so Beta shows.
		const plan: ReadPage = { id: 'P', title: 'Plan', blocks: [{ id: 'blk', type: 'database', pos: 'a', indent: 0, page: 'PR' }] };
		const run = deps([tp('P', 'Plan'), ...tree], { ...pages, P: plan }, assets({}).fetch, db);
		expect(await runExport(opts('P', false, false), run)).toEqual({ kind: 'done', name: 'Plan.md' });
		const text = await run.downloads[0]![0].text();
		expect(text).toContain(`| [Alpha](${ORIGIN}/p/p1) | Draw, Build | 5 | 10 |  |`);
		expect(text).not.toContain('Beta');
	});

	it('reads a database further away when a rollup reads one there, a step at a time', async () => {
		// Catches: only the databases a relation names read, so a rollup over a rollup of Work, which reads Sizes, is
		// written empty.
		const far: Database = {
			...PROJECTS,
			properties: [...PROJECTS.properties, { id: 'far', name: 'Far', type: 'rollup', options: [], relation: 'rel', of: 'xs', rollup: 'sum' }],
			views: [{ ...PROJECTS.views[0]!, columns: [{ prop: 'title', hidden: false, wrap: false }, { prop: 'far', hidden: false, wrap: false }] }]
		};
		const work: Database = {
			...WORK,
			properties: [
				...WORK.properties,
				{ id: 'x', name: 'Size', type: 'relation', options: [], target: 'SZ' },
				{ id: 'xs', name: 'Points', type: 'rollup', options: [], relation: 'x', of: 'n', rollup: 'sum' }
			]
		};
		const sizes: Database = { titleName: '', properties: [{ id: 'n', name: 'N', type: 'number', options: [] }], views: [] };
		const sized = WORK_ROWS.map((one) => ({ ...one, values: new Map([...one.values, ['x', { rows: ['s1'] }]]) }));
		const read = { ...pages, PR: { id: 'PR', title: 'Projects', blocks: [], database: far }, WK: { id: 'WK', title: 'Work', blocks: [], database: work }, SZ: { id: 'SZ', title: 'Sizes', blocks: [], database: sizes } };
		const rows = { PR: PROJECT_ROWS, WK: sized, SZ: [row('s1', 'Big', new Map([['n', { number: 4 }]]))] };
		const run = deps(tree, read, assets({}).fetch, { ...db, rows });
		expect(await runExport(opts('PR', false, false), run)).toEqual({ kind: 'done', name: 'Projects.zip' });
		const archive = await run.downloads[0]![0].text();
		expect(archive).toContain(`| [Alpha](${ORIGIN}/p/p1) | 8 |`);
		expect(archive).toContain(`| [Beta](${ORIGIN}/p/p2) | 4 |`);
		expect(run.rowReads.sort()).toEqual(['PR', 'SZ', 'WK']);
	});
});
