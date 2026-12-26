/**
 * Reading an import in real Chromium, which the editor's readers need (`DOMParser`) and which holds the streams and
 * encodings a member's browser has: a Notion "Markdown & CSV" export in a zip (one entry deflated), a Notion HTML
 * export, an Obsidian vault, a plain folder, the app's own exports read back, and CSVs as databases. Each
 * test names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { archiveLinks, placePages } from '#lib/export/archive.svelte';
import type { Fetched } from '#lib/export/archive.svelte';
import { crc32, zipStored } from '#lib/export/zip';
import { pageToHtml } from '#lib/editor/model/html';
import { pageToMarkdown } from '#lib/editor/model/markdown';
import type { BlockView } from '#lib/editor/model/schema';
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
		// the view `Name.csv` taken over the whole `Name_all.csv`; the table not a database, or a row not finding its page; a link to the CSV not
		// leading to the database; property lines that repeat the row left in its text;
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
		const table = pageOf(plan, tasks);
		expect(table?.blocks).toEqual([]);
		expect(table?.database?.titleName).toBe('Name');
		expect(table?.database?.properties.map((p) => [p.name, p.type])).toEqual([['Status', 'text']]);
		const status = table?.database?.properties[0]?.id ?? '';
		expect(table?.database?.rows).toEqual([
			{ page: row, title: 'Row one', values: new Map([[status, { text: 'Done' }]]) },
			{ page: null, title: 'Row two', values: new Map([[status, { text: 'Open' }]]) }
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
		expect(pageOf(plan, 'Vault/report')?.database?.rows.map((r) => r.title)).toEqual(['1']);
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

	it('makes one database of a CSV and the page beside it that repeats it, and two pages when that page says more', async () => {
		// Mutation caught: any page beside a table taken for its copy (its text lost), or the copy made a second page.
		const csv = 'Name,Kind\nPen,tool\nCup,ware\n';
		const table = '| Name | Kind |\n| --- | --- |\n| Pen | tool |\n| Cup | ware |\n';
		const copy = await readImport(folder({ 'Things.csv': csv, 'Things.md': `# Things & co\n\n${table}` }));
		expect(copy.pages.map((page) => [page.key, page.title, page.database?.rows.length])).toEqual([['Things', 'Things & co', 2]]);
		expect(copy.skipped).toEqual([]);
		for (const more of [`# Things\n\n${table}\nA word of its own.\n`, `# Things\n\n${table}| Jug | ware |\n`]) {
			const both = await readImport(folder({ 'Things.csv': csv, 'Things.md': more }));
			expect(both.pages.map((page) => page.key).sort()).toEqual(['Things', 'Things.md']);
		}
	});

	it('reads a table as a database: types guessed, the titles from the column named so, a header alone, an empty file', async () => {
		// catches: a column's type not guessed (every value a text); the first column taken for the titles when another is
		// named so; a header alone read as no database; an empty file read as a database with no properties
		const plan = await readImport(
			folder({
				'Things.csv': 'Status,Name,Count,Done,When,Tags\nopen,Pen,1,yes,2026-12-25,"a, b"\nshut,Cup,2,no,2026-12-26,"b, c"\nopen,Ink,3,yes,2026-12-27,c\n',
				'Head.csv': 'Name,Note\n',
				'Empty.csv': ''
			})
		);
		const things = pageOf(plan, 'Things')?.database;
		expect(things?.titleName).toBe('Name');
		expect(things?.properties.map((p) => [p.name, p.type])).toEqual([
			['Status', 'select'],
			['Count', 'number'],
			['Done', 'checkbox'],
			['When', 'date'],
			['Tags', 'multi_select']
		]);
		const [status, count, done, when, tags] = things?.properties ?? [];
		const option = (name: string) => [...(status?.options ?? []), ...(tags?.options ?? [])].find((o) => o.name === name)?.id;
		expect(things?.rows.map((r) => [r.page, r.title])).toEqual([
			[null, 'Pen'],
			[null, 'Cup'],
			[null, 'Ink']
		]);
		expect(things?.rows[0]?.values).toEqual(
			new Map([
				[status?.id, { options: [option('open')] }],
				[count?.id, { number: 1 }],
				[done?.id, { check: true }],
				[when?.id, { date: '2026-12-25' }],
				[tags?.id, { options: [option('a'), option('b')] }]
			])
		);
		expect(pageOf(plan, 'Things')?.blocks).toEqual([]);
		expect(pageOf(plan, 'Head')?.database).toMatchObject({ titleName: 'Name', rows: [] });
		expect(pageOf(plan, 'Head')?.database?.properties.map((p) => p.name)).toEqual(['Note']);
		expect(pageOf(plan, 'Empty')).toEqual({ key: 'Empty', parent: null, title: 'Empty', icon: null, tags: [], blocks: [] });
		expect(plan.skipped).toEqual([]);
	});

	it("finds each row's page by the title's column, then puts the pages under the table that are no row's after them", async () => {
		// catches: a name cut short in the file's name not matched; the page's own title not kept, or the cell's lost to the
		// file's name; a page or a folder under the table that matches no row left out of the rows, or given a row's values;
		// a property line dropped though its row says otherwise, or from a page that is no row's
		const plan = await readImport(
			folder({
				'Tasks.csv': 'Status,Name\nDone,Write the yearly plan for the whole team\nOpen,Short\nOpen,No page\n',
				'Tasks/Write the yearly plan.md': 'Plan body.\n',
				'Tasks/Short.md': '# short!\n\nStatus: Doing\n\nShort body.\n',
				'Tasks/Loose.md': '# Loose\n\nStatus: Open\n\nLoose body.\n',
				'Tasks/Folder/inner.md': 'Inner'
			})
		);
		const tasks = pageOf(plan, 'Tasks')?.database;
		const status = tasks?.properties[0]?.id ?? '';
		expect(tasks?.rows.map((r) => [r.page, r.title, r.values.has(status)])).toEqual([
			['Tasks/Write the yearly plan', 'Write the yearly plan for the whole team', true],
			['Tasks/Short', 'short!', true],
			[null, 'No page', true],
			['Tasks/Folder', 'Folder', false],
			['Tasks/Loose', 'Loose', false]
		]);
		expect(shape(plan)).toEqual([
			['Tasks', null, 'Tasks'],
			['Tasks/Write the yearly plan', 'Tasks', 'Write the yearly plan for the whole team'],
			['Tasks/Short', 'Tasks', 'short!'],
			['Tasks/Folder', 'Tasks', 'Folder'],
			['Tasks/Folder/inner', 'Tasks/Folder', 'inner'],
			['Tasks/Loose', 'Tasks', 'Loose']
		]);
		expect(pageOf(plan, 'Tasks/Short')?.blocks).toEqual([
			{ type: 'p', indent: 0, html: 'Status: Doing' },
			{ type: 'p', indent: 0, html: 'Short body.' }
		]);
		expect(pageOf(plan, 'Tasks/Loose')?.blocks).toEqual([
			{ type: 'p', indent: 0, html: 'Status: Open' },
			{ type: 'p', indent: 0, html: 'Loose body.' }
		]);
	});

	it('makes what fits within the limits of a database and names the rest, one line a reason and column', async () => {
		// catches: rows past 10 000 sent (refused), or cut without the pages under the table counted, or their pages left
		// in the plan; a column past 100 properties, cells naming options past 500, a text or a title past its limit, or a
		// name past 200 characters dropped unsaid, or named once a cell; a long text or title not cut to what fits
		const many = Array.from({ length: 600 }, (_, i) => `n${i},"x${i}, x${i}"`);
		const wideHead = ['Name', ...Array.from({ length: 101 }, (_, i) => `c${i + 1}`)].join(',');
		const wideRow = ['w', ...Array.from({ length: 101 }, () => '1')].join(',');
		const long = 'L'.repeat(201);
		const plan = await readImport(
			folder({
				'Big.csv': ['Name', ...Array.from({ length: 9999 }, (_, i) => `r${i}`)].join('\n'),
				'Big/Extra one.md': 'One',
				'Big/Extra two.md': 'Two',
				'Big/Extra two/deep.md': 'Deep',
				'Wide.csv': `${wideHead}\n${wideRow}\n${wideRow}\n`,
				'Many.csv': ['Name,Tags', ...many].join('\n'),
				'Long.csv': `Name,Note,${long}\n${'T'.repeat(501)},${'n'.repeat(20_001)},x\n`
			})
		);
		const big = pageOf(plan, 'Big')?.database;
		expect(big?.rows.length).toBe(10_000);
		expect(big?.rows.at(-1)).toMatchObject({ page: 'Big/Extra one', title: 'Extra one' });
		expect(shape(plan).filter(([key]) => key.startsWith('Big/'))).toEqual([['Big/Extra one', 'Big', 'Extra one']]);
		expect(pageOf(plan, 'Wide')?.database?.properties.length).toBe(100);
		const tagsOf = pageOf(plan, 'Many')?.database?.properties[0];
		expect(tagsOf?.options.length).toBe(500);
		const longDb = pageOf(plan, 'Long')?.database;
		expect(longDb?.rows[0]?.title).toBe('T'.repeat(500));
		expect(longDb?.rows[0]?.values.get(longDb.properties[0]?.id ?? '')).toEqual({ text: 'n'.repeat(20_000) });
		expect(plan.skipped).toHaveLength(6);
		expect(plan.skipped).toEqual(
			expect.arrayContaining([
				{ path: 'Big.csv', why: 'rows_over', count: 1 },
				{ path: 'Wide.csv', why: 'column_over', column: 'c101', count: 2 },
				{ path: 'Many.csv', why: 'cells_options', column: 'Tags', count: 100 },
				{ path: 'Long.csv', why: 'column_name_cut', column: long, count: 0 },
				{ path: 'Long.csv', why: 'cells_cut', column: 'Note', count: 1 },
				{ path: 'Long.csv', why: 'cells_cut', column: 'Name', count: 1 }
			])
		);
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
