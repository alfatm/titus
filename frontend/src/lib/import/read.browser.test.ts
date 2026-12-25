/**
 * Reading an import in real Chromium, which the editor's readers need (`DOMParser`) and which holds the streams and
 * encodings a member's browser has: a Notion "Markdown & CSV" export in a zip (one entry deflated), a Notion HTML
 * export, an Obsidian vault, a plain folder, the app's own exports read back, and a CSV past the table's limits. Each
 * test names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { archiveLinks, placePages } from '#lib/export/archive.svelte';
import type { Fetched } from '#lib/export/archive.svelte';
import { crc32, zipStored } from '#lib/export/zip';
import { pageToHtml } from '#lib/editor/model/html';
import { pageToMarkdown } from '#lib/editor/model/markdown';
import type { BlockView } from '#lib/editor/model/schema';
import { pasteTooLarge } from '#lib/editor/paste-blocks';
import { fileRef, mentionHtml, pageRef } from './links';
import { readImport } from './read';
import type { ImportFile, ImportPlan } from './types';
import { unzip } from './zip';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Files as a folder hands them over. */
function folder(entries: Record<string, string | Uint8Array>): ImportFile[] {
	return Object.entries(entries).map(([path, data]) => {
		const bytes = typeof data === 'string' ? utf8(data) : data;
		return { path, size: bytes.length, bytes: () => Promise.resolve(bytes) };
	});
}

/** The pages as key, parent and title, in the plan's order. */
const shape = (plan: ImportPlan): Array<[string, string | null, string]> => plan.pages.map((p) => [p.key, p.parent, p.title]);
const pageOf = (plan: ImportPlan, key: string) => plan.pages.find((p) => p.key === key);

/** A zip with one entry deflated, as Notion writes most of its entries: `zipStored` for the rest, then this entry's
 * records rewritten into a second archive by hand. */
async function zipWithDeflated(stored: Record<string, string>, deflated: { path: string; data: Uint8Array }): Promise<Blob> {
	const packed = new Uint8Array(
		await new Response(new Blob([deflated.data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()
	);
	const base = new Uint8Array(await (await zipStored(Object.entries(stored).map(([path, data]) => ({ path, data })), new Date(2026, 0, 1))).arrayBuffer());
	const view = new DataView(base.buffer);
	const end = base.length - 22;
	const count = view.getUint16(end + 10, true);
	const cdSize = view.getUint32(end + 12, true);
	const cdOffset = view.getUint32(end + 16, true);
	const name = utf8(deflated.path);
	const local = new DataView(new ArrayBuffer(30));
	local.setUint32(0, 0x04034b50, true);
	local.setUint16(4, 20, true);
	local.setUint16(6, 0x0800, true);
	local.setUint16(8, 8, true);
	local.setUint32(14, crc32(deflated.data), true);
	local.setUint32(18, packed.length, true);
	local.setUint32(22, deflated.data.length, true);
	local.setUint16(26, name.length, true);
	const head = new DataView(new ArrayBuffer(46));
	head.setUint32(0, 0x02014b50, true);
	head.setUint16(6, 20, true);
	head.setUint16(8, 0x0800, true);
	head.setUint16(10, 8, true);
	head.setUint32(16, crc32(deflated.data), true);
	head.setUint32(20, packed.length, true);
	head.setUint32(24, deflated.data.length, true);
	head.setUint16(28, name.length, true);
	head.setUint32(42, cdOffset, true);
	const newEnd = new DataView(new ArrayBuffer(22));
	newEnd.setUint32(0, 0x06054b50, true);
	newEnd.setUint16(8, count + 1, true);
	newEnd.setUint16(10, count + 1, true);
	newEnd.setUint32(12, cdSize + 46 + name.length, true);
	newEnd.setUint32(16, cdOffset + 30 + name.length + packed.length, true);
	return new Blob([
		base.slice(0, cdOffset),
		local.buffer,
		name as Uint8Array<ArrayBuffer>,
		packed as Uint8Array<ArrayBuffer>,
		base.slice(cdOffset, end),
		head.buffer,
		name as Uint8Array<ArrayBuffer>,
		newEnd.buffer
	]);
}

const H1 = '0123456789abcdef0123456789abcdef';
const H2 = '11111111111111111111111111111111';
const H3 = '22222222222222222222222222222222';
const H4 = '33333333333333333333333333333333';

describe('readImport', () => {
	it("reads Notion's Markdown & CSV export from its zip", async () => {
		// catches: the shell folder kept as a page; Notion's ids left in titles; sub-pages ordered by name, not by the links;
		// `Name.csv` winning over `Name_all.csv`; a row's page not linked from its row; property lines left in its text;
		// the deflated picture not among the files
		const home = `Export-x/Home ${H1}`;
		const zip = await zipWithDeflated(
			{
				[`${home}.md`]: `# Home\n\nIntro text.\n\n[Tasks](Home%20${H1}/Tasks%20${H2}.csv)\n\n[Sub](Home%20${H1}/Sub%20${H3}.md)\n\n![](Home%20${H1}/pic.png)\n`,
				[`${home}/Sub ${H3}.md`]: '# Sub\n\nBody of sub.\n',
				[`${home}/Tasks ${H2}.csv`]: 'Name,Status\nRow one,Done\n',
				[`${home}/Tasks ${H2}_all.csv`]: 'Name,Status\nRow one,Done\nRow two,Open\n',
				[`${home}/Tasks ${H2}/Row one ${H4}.md`]: '# Row one\n\nStatus: Done\n\nRow body.\n'
			},
			{ path: `${home}/pic.png`, data: new Uint8Array(200).fill(7) }
		);
		const plan = await readImport(await unzip(zip));
		const tasks = `${home}/Tasks ${H2}`;
		const row = `${tasks}/Row one ${H4}`;
		const sub = `${home}/Sub ${H3}`;
		expect(shape(plan)).toEqual([
			[home, null, 'Home'],
			[tasks, home, 'Tasks'],
			[row, tasks, 'Row one'],
			[sub, home, 'Sub']
		]);
		expect(pageOf(plan, home)?.blocks).toEqual([
			{ type: 'p', indent: 0, html: 'Intro text.' },
			{ type: 'page', indent: 0, page: pageRef(tasks) },
			{ type: 'page', indent: 0, page: pageRef(sub) },
			{ type: 'image', indent: 0, src: fileRef(`${home}/pic.png`), name: 'pic.png' }
		]);
		expect(pageOf(plan, tasks)?.blocks).toEqual([
			{
				type: 'table',
				indent: 0,
				table: {
					hrow: true,
					cols: [{}, {}],
					rows: [
						{ cells: [{ html: 'Name' }, { html: 'Status' }] },
						{ cells: [{ html: mentionHtml(row, 'Row one') }, { html: 'Done' }] },
						{ cells: [{ html: 'Row two' }, { html: 'Open' }] }
					]
				}
			}
		]);
		expect(pageOf(plan, row)?.blocks).toEqual([{ type: 'p', indent: 0, html: 'Row body.' }]);
		expect([...plan.files.keys()]).toEqual([`${home}/pic.png`]);
		expect(await plan.files.get(`${home}/pic.png`)?.bytes()).toEqual(new Uint8Array(200).fill(7));
		expect(plan.skipped).toEqual([{ path: `${tasks}.csv`, why: 'duplicate' }]);
	});

	it("reads Notion's HTML export: title, icon, callout, links and pictures", async () => {
		// catches: the document's `<title>` taken over `.page-title`; the header icon lost; Notion's header read as content;
		// a relative link to a page left as an address (`https://child.html`) instead of a mention; a relative picture dropped
		const home = `Home ${H1}`;
		const plan = await readImport(
			folder({
				[`${home}.html`]:
					`<html><head><title>Home</title></head><body><article class="page sans"><header>` +
					`<div class="page-header-icon undefined"><span class="icon">🏠</span></div><h1 class="page-title">Home page</h1>` +
					`<table class="properties"><tr><th>Owner</th><td>Ann</td></tr></table></header><div class="page-body">` +
					`<p>Hello <a href="Home%20${H1}/Child%20${H2}.html">Child</a> there.</p>` +
					`<figure class="callout"><div><span class="icon">💡</span></div><div>Remember this</div></figure>` +
					`<figure class="image"><a href="Home%20${H1}/photo.jpg"><img src="Home%20${H1}/photo.jpg"/></a></figure>` +
					`</div></article></body></html>`,
				[`${home}/Child ${H2}.html`]: `<h1 class="page-title">Child</h1><div class="page-body"><p>Child text</p></div>`,
				[`${home}/photo.jpg`]: new Uint8Array([1, 2, 3])
			})
		);
		const child = `${home}/Child ${H2}`;
		expect(shape(plan)).toEqual([
			[home, null, 'Home page'],
			[child, home, 'Child']
		]);
		const page = pageOf(plan, home);
		expect(page?.icon).toBe('🏠');
		expect(page?.blocks).toEqual([
			{ type: 'p', indent: 0, html: `Hello ${mentionHtml(child, 'Child')} there.` },
			{ type: 'callout', indent: 0, html: 'Remember this', icon: '💡' },
			{ type: 'image', indent: 0, src: fileRef(`${home}/photo.jpg`), name: 'photo.jpg' }
		]);
		expect(pageOf(plan, child)?.blocks).toEqual([{ type: 'p', indent: 0, html: 'Child text' }]);
		expect(plan.skipped).toEqual([]);
	});

	it('reads an Obsidian vault: wiki links by name, embeds, #tags', async () => {
		// catches: `[[B]]` resolved by path only (B stands in another folder); an alias's words lost; a link to nothing
		// changed instead of staying as typed; `#tags` and front matter's tags not the page's; `![[pic.png]]` not found by
		// name; an attachment no note uses dropped unsaid
		const plan = await readImport(
			folder({
				'Vault/.obsidian/app.json': '{}',
				'Vault/Notes/A.md':
					'---\ntags: [project, "two words"]\n---\n# A\n\nLink to [[B]] and [[B|the bee]] and [[Missing]].\nTagged #idea here.\n\n![[pic.png]]\n',
				'Vault/Other/B.md': 'Body B #idea\n',
				'Vault/attachments/pic.png': new Uint8Array([9]),
				'Vault/attachments/unused.pdf': new Uint8Array([9])
			})
		);
		expect(shape(plan)).toEqual([
			['Vault/Notes', null, 'Notes'],
			['Vault/Notes/A', 'Vault/Notes', 'A'],
			['Vault/Other', null, 'Other'],
			['Vault/Other/B', 'Vault/Other', 'B']
		]);
		const a = pageOf(plan, 'Vault/Notes/A');
		expect(a?.tags).toEqual(['project', 'two words', 'idea']);
		expect(a?.blocks).toEqual([
			{
				type: 'p',
				indent: 0,
				html: `Link to ${mentionHtml('Vault/Other/B', 'B')} and ${mentionHtml('Vault/Other/B', 'the bee')} and [[Missing]].`
			},
			{ type: 'p', indent: 0, html: 'Tagged #idea here.' },
			{ type: 'image', indent: 0, src: fileRef('Vault/attachments/pic.png'), name: 'pic.png' }
		]);
		expect(pageOf(plan, 'Vault/Other/B')?.tags).toEqual(['idea']);
		expect(pageOf(plan, 'Vault/Notes')?.blocks).toEqual([]);
		expect(plan.skipped).toEqual([{ path: 'Vault/attachments/unused.pdf', why: 'type' }]);
	});

	it('reads a plain folder: front matter, encodings, a folder without its file, number order, what is missing', async () => {
		// catches: names sorted as text ("10" before "2"); front matter's title ignored; windows-1251 or UTF-16 read as
		// UTF-8; a folder without a file of its name not a page; a missing picture dropped unsaid or its name lost; a file
		// of no known kind left out unsaid
		const cp1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]); // «Привет»
		const utf16 = new Uint8Array([0xff, 0xfe, ...Array.from('# Юникод\n\nтекст').flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])]);
		const plan = await readImport(
			folder({
				'Folder/10 ten.md': '---\ntitle: Ten from front matter\ntags: a, b\n---\nText ten ![missing](gone.png)\n',
				'Folder/2 two.txt': cp1251,
				'Folder/sub/deep.md': 'Deep',
				'Folder/utf16.md': utf16,
				'Folder/notes.docx': new Uint8Array([1])
			})
		);
		expect(shape(plan)).toEqual([
			['Folder/2 two', null, '2 two'],
			['Folder/10 ten', null, 'Ten from front matter'],
			['Folder/sub', null, 'sub'],
			['Folder/sub/deep', 'Folder/sub', 'deep'],
			['Folder/utf16', null, 'Юникод']
		]);
		expect(pageOf(plan, 'Folder/10 ten')?.tags).toEqual(['a', 'b']);
		expect(pageOf(plan, 'Folder/10 ten')?.blocks).toEqual([
			{ type: 'p', indent: 0, html: 'Text ten' },
			{ type: 'p', indent: 0, html: 'gone.png' },
			{ type: 'p', indent: 0, html: 'missing' }
		]);
		expect(pageOf(plan, 'Folder/2 two')?.blocks).toEqual([{ type: 'p', indent: 0, html: 'Привет' }]);
		expect(pageOf(plan, 'Folder/utf16')?.blocks).toEqual([{ type: 'p', indent: 0, html: 'текст' }]);
		expect(plan.skipped).toEqual([
			{ path: 'Folder/gone.png', why: 'missing' },
			{ path: 'Folder/notes.docx', why: 'type' }
		]);
	});

	it('keeps what a page has no field for: front matter, comments, a picture’s words, files named alike', async () => {
		// catches: front matter's other keys dropped, or its tags kept twice; an unclosed `%%` taking the rest of the note;
		// a picture's words lost, or its width, its name and Notion's `image.png` for `image 1.png` taken for a caption; of
		// `report.md` and `report.csv` one page made and the other's text left out
		const plan = await readImport(
			folder({
				'Vault/.obsidian/app.json': '{}',
				'Vault/A.md':
					'---\ntitle: Another title\ntags:\n  - one\naliases:\n  - Alpha\ncreated: 2024-01-02\n---\n# A\n\n100%% sure\n\n![A red fox](my_pic.png)\n\n![[my_pic.png|300]]\n\n![my\\_pic.png](my_pic.png)\n\n![image.png](image%201.png)\n',
				'Vault/my_pic.png': new Uint8Array([9]),
				'Vault/image 1.png': new Uint8Array([9]),
				'Vault/report.md': 'In words',
				'Vault/report.csv': 'a,b\n1,2\n'
			})
		);
		const picture = (path: string) => ({ type: 'image', indent: 0, src: fileRef(`Vault/${path}`), name: path });
		const a = pageOf(plan, 'Vault/A');
		expect(a?.title).toBe('A');
		expect(a?.tags).toEqual(['one']);
		expect(a?.blocks).toEqual([
			{ type: 'p', indent: 0, html: '100%% sure' },
			{ ...picture('my_pic.png'), html: 'A red fox' },
			picture('my_pic.png'),
			picture('my_pic.png'),
			picture('image 1.png'),
			{ type: 'code', indent: 0, text: 'title: Another title\naliases:\n  - Alpha\ncreated: 2024-01-02', lang: 'yaml' }
		]);
		expect(shape(plan).slice(1)).toEqual([
			['Vault/report', null, 'report'],
			['Vault/report.md', null, 'report']
		]);
		expect(pageOf(plan, 'Vault/report')?.blocks[0]?.type).toBe('table');
		expect(pageOf(plan, 'Vault/report.md')?.blocks).toEqual([{ type: 'p', indent: 0, html: 'In words' }]);
		expect(plan.skipped).toEqual([]);
	});

	it("reads the app's own Markdown and HTML exports back", async () => {
		// catches: the export's relative links (`Root/Child.md`) read as web hosts or left as addresses; its sub-page line
		// not a page block; its picture not among the files; the HTML export's tag line read as text
		const tree = [
			{ id: 'r', parentId: null, title: 'Root' },
			{ id: 'c', parentId: 'r', title: 'Child' }
		];
		const asset = 'asset:' + 'a'.repeat(64);
		const blocks: BlockView[] = [
			{ id: 'b1', pos: 'a0', type: 'p', indent: 0, html: 'See <a href="#p/c" data-page="c">Child</a>.' },
			{ id: 'b2', pos: 'a1', type: 'page', indent: 0, page: 'c' },
			{ id: 'b3', pos: 'a2', type: 'image', indent: 0, src: asset, name: 'pic.png' }
		];
		const childBlocks: BlockView[] = [{ id: 'b4', pos: 'a0', type: 'p', indent: 0, html: 'Child text' }];
		const titleOf = (id: string) => tree.find((p) => p.id === id)?.title ?? null;
		for (const ext of ['md', 'html'] as const) {
			const placed = placePages(tree, 'r', true, ext, 'Untitled');
			const [root, child] = placed;
			const fetched: Fetched[] = [{ src: asset, pageId: 'r', path: 'Root/pic.png', data: new Blob([new Uint8Array([5])]) }];
			const write = (title: string, list: BlockView[], me: typeof root) => {
				const links = archiveLinks('https://titus.test', me!, placed, fetched, 'picture');
				return ext === 'md'
					? pageToMarkdown(title, list, 'Untitled', titleOf, links)
					: pageToHtml(title, list, 'Untitled', titleOf, 'en', links, [], {}, title === 'Root' ? ['alpha'] : []);
			};
			const plan = await readImport(
				folder({
					[root!.path]: write('Root', blocks, root),
					[child!.path]: write('Child', childBlocks, child),
					'Root/pic.png': new Uint8Array([5])
				})
			);
			expect(shape(plan)).toEqual([
				['Root', null, 'Root'],
				['Root/Child', 'Root', 'Child']
			]);
			const page = pageOf(plan, 'Root');
			expect(page?.blocks).toEqual([
				{ type: 'p', indent: 0, html: `See ${mentionHtml('Root/Child', 'Child')}.` },
				{ type: 'page', indent: 0, page: pageRef('Root/Child') },
				{ type: 'image', indent: 0, src: fileRef('Root/pic.png'), name: 'pic.png' }
			]);
			expect(page?.tags).toEqual(ext === 'html' ? ['alpha'] : []);
			expect(pageOf(plan, 'Root/Child')?.blocks).toEqual([{ type: 'p', indent: 0, html: 'Child text' }]);
			expect([...plan.files.keys()]).toEqual(['Root/pic.png']);
			expect(plan.skipped).toEqual([]);
		}
	});

	it('keeps a CSV past the table limits: the rows that fit, a line saying so, the CSV as a file', async () => {
		// catches: rows past 1 000, columns past 60 or rows past one update's size dropped unsaid (or sent, and refused);
		// the CSV itself not carried as a file block; the line's figures counting the header, or not in the member's words
		const long = ['a;b', ...Array.from({ length: 1100 }, (_, i) => `${i};x`)].join('\n');
		const wide = Array.from({ length: 3 }, () => Array.from({ length: 61 }, (_, i) => `c${i}`).join('\t')).join('\n');
		const heavy = ['text', ...Array.from({ length: 20 }, (_, i) => `${i}${'z'.repeat(100_000)}`)].join('\n');
		const plan = await readImport(folder({ 'long.csv': long, 'wide.tsv': wide, 'heavy.csv': heavy }));
		const blocksOf = (key: string) => pageOf(plan, key)?.blocks ?? [];
		expect(blocksOf('long').map((b) => b.type)).toEqual(['table', 'p', 'file']);
		expect(blocksOf('long')[0]?.table?.rows.length).toBe(1000);
		expect(blocksOf('long')[1]?.html).toBe('<i>The first 999 of 1100 rows; the whole table is the file below.</i>');
		expect(blocksOf('long')[2]).toEqual({ type: 'file', indent: 0, src: fileRef('long.csv'), name: 'long.csv' });
		expect(blocksOf('wide')[0]?.table?.cols.length).toBe(60);
		expect(blocksOf('wide')[1]?.html).toBe('<i>The first 2 of 2 rows and 60 of 61 columns; the whole table is the file below.</i>');
		const held = blocksOf('heavy')[0]?.table?.rows.length ?? 0;
		// the most rows that fit: one row more would pass one update
		const rowsOf = (n: number) =>
			Array.from({ length: n }, (_, i) => ({ cells: [{ html: i === 0 ? 'text' : `${i - 1}${'z'.repeat(100_000)}` }] }));
		expect(held).toBeGreaterThan(1);
		expect(held).toBeLessThan(21);
		expect(blocksOf('heavy')[0]?.table?.rows).toEqual(rowsOf(held));
		expect(pasteTooLarge([{ type: 'table', indent: 0, table: { hrow: true, cols: [{}], rows: rowsOf(held) } }])).toBe(false);
		expect(pasteTooLarge([{ type: 'table', indent: 0, table: { hrow: true, cols: [{}], rows: rowsOf(held + 1) } }])).toBe(true);
		expect(blocksOf('heavy')[1]?.html).toBe(`<i>The first ${held - 1} of 20 rows; the whole table is the file below.</i>`);
		expect([...plan.files.keys()].sort()).toEqual(['heavy.csv', 'long.csv', 'wide.tsv']);
	});

	it('cuts a title past 500 characters, keeping it whole as the first paragraph; names tags past 50', async () => {
		// catches: a long title sent whole (the server refuses the page) or cut with its rest lost; the 51st tag dropped unsaid
		const long = 'T'.repeat(501);
		const tags = Array.from({ length: 51 }, (_, i) => `t${i}`).join(', ');
		const plan = await readImport(folder({ 'n.md': `---\ntags: [${tags}]\n---\n# ${long}\n\nBody` }));
		const page = pageOf(plan, 'n');
		expect(page?.title).toBe('T'.repeat(500));
		expect(page?.blocks).toEqual([
			{ type: 'p', indent: 0, html: long },
			{ type: 'p', indent: 0, html: 'Body' }
		]);
		expect(page?.tags.length).toBe(50);
		expect(plan.skipped).toEqual([{ path: 'n.md#t50', why: 'too_large' }]);
	});

	it('cuts a single block past one update into several, dropping nothing', async () => {
		// catches: a block past `PASTE_MAX_BYTES` sent whole (the page cannot be made) or cut with part of its text lost
		const line = 'word '.repeat(300_000).trim();
		const plan = await readImport(folder({ 'big.md': line }));
		const blocks = pageOf(plan, 'big')?.blocks ?? [];
		expect(blocks.length).toBeGreaterThan(1);
		expect(blocks.map((b) => b.html).join('')).toBe(line);
	});

	it('tells progress after each file, says an unreadable one, and stops when aborted', async () => {
		// catches: progress not reaching its total; a file whose bytes fail stopping the whole read; the signal ignored
		const seen: Array<[number, number]> = [];
		const files = folder({ 'a.md': 'A', 'b.md': 'B' });
		files.push({ path: 'c.md', size: 1, bytes: () => Promise.reject(new Error('encrypted')) });
		const plan = await readImport(files, (done, total) => seen.push([done, total]));
		expect(seen).toEqual([
			[0, 3],
			[1, 3],
			[2, 3],
			[3, 3]
		]);
		expect(plan.skipped).toEqual([{ path: 'c.md', why: 'unreadable' }]);
		expect(pageOf(plan, 'c')?.blocks).toEqual([]);
		const stop = new AbortController();
		stop.abort();
		await expect(readImport(files, undefined, stop.signal)).rejects.toThrow();
	});
});
