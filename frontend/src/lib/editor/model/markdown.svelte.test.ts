/**
 * The page as Markdown (client project): one page holding every block type against the exact export, the
 * inline HTML turned by offidia's rules, a paragraph's start guarded, and the download name cleaned.
 * Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { blocksToMarkdown, inlineMarkdown, markdownFileName, pageToMarkdown } from './markdown';
import type { BlockView, TableView } from './schema';

describe('the page as Markdown', () => {
	it('exports a page holding every block type, exactly', () => {
		// Catches: a heading marker off; the pad counted from a later block instead of the shallowest;
		// two list items parted by a blank line; a non-exportable `blob:` image or `data:` file still
		// emitting a line; the unknown sub-page named by its raw id; `1. ` written as the block's own
		// number; the checked and unchecked to-do boxes traded; the iconless callout's default missing;
		// the code fence without its language; the table of contents not nested by its headings' levels.
		const blocks: BlockView[] = [
			{ id: 'h1', type: 'h1', pos: 'a', indent: 0, html: 'Heading <b>one</b>' },
			{ id: 'h2', type: 'h2', pos: 'b', indent: 0, html: 'Heading two' },
			{ id: 'h3', type: 'h3', pos: 'c', indent: 0, html: 'Heading three' },
			{ id: 'p1', type: 'p', pos: 'd', indent: 0, html: 'A plain <i>line</i>' },
			{ id: 'b1', type: 'bullet', pos: 'e', indent: 0, html: 'first' },
			{ id: 'b2', type: 'bullet', pos: 'f', indent: 1, html: 'nested' },
			{ id: 'b3', type: 'toggle', pos: 'g', indent: 0, html: 'a toggle' },
			{ id: 'n1', type: 'number', pos: 'h', indent: 0, html: 'one' },
			{ id: 't1', type: 'todo', pos: 'i', indent: 0, html: 'done', checked: true },
			{ id: 't2', type: 'todo', pos: 'j', indent: 0, html: 'open' },
			{ id: 'q1', type: 'quote', pos: 'k', indent: 0, html: 'quoted' },
			{ id: 'c1', type: 'callout', pos: 'l', indent: 0, html: 'with icon', icon: '⭐' },
			{ id: 'c2', type: 'callout', pos: 'm', indent: 0, html: 'no icon' },
			{ id: 'cd', type: 'code', pos: 'n', indent: 0, lang: 'ts', text: 'const a = 1' },
			{ id: 'dv', type: 'divider', pos: 'o', indent: 0 },
			{ id: 'im1', type: 'image', pos: 'p', indent: 0, src: 'https://x.y/pic.png', name: 'pic' },
			{ id: 'im2', type: 'image', pos: 'q', indent: 0, src: 'blob:abc', name: 'dropped' },
			{ id: 'fl1', type: 'file', pos: 'r', indent: 0, src: '/files/doc.pdf', name: 'doc.pdf' },
			{ id: 'fl2', type: 'file', pos: 's', indent: 0, src: 'data:x', name: 'dropped' },
			{ id: 'pg1', type: 'page', pos: 't', indent: 0, page: 'sub-1' },
			{ id: 'pg2', type: 'page', pos: 'u', indent: 0, page: 'gone' },
			{ id: 'p2', type: 'p', pos: 'v', indent: 2, html: 'deep' },
			{ id: 'tc', type: 'toc', pos: 'w', indent: 0 }
		];
		const titleOf = (id: string): string | null => (id === 'sub-1' ? 'Child page' : null);

		const body = [
			'# Heading **one**',
			'',
			'## Heading two',
			'',
			'### Heading three',
			'',
			'A plain *line*',
			'',
			'- first',
			'  - nested',
			'- a toggle',
			'1. one',
			'- [x] done',
			'- [ ] open',
			'',
			'> quoted',
			'',
			'> ⭐ with icon',
			'',
			'> 💡 no icon',
			'',
			'```ts',
			'const a = 1',
			'```',
			'',
			'---',
			'',
			'![pic](https://x.y/pic.png)',
			'',
			'[doc.pdf](/files/doc.pdf)',
			'',
			'[Child page](/p/sub-1)',
			'',
			'[Untitled](/p/gone)',
			'',
			'    deep',
			'',
			'- Heading one',
			'  - Heading two',
			'    - Heading three'
		].join('\n');
		expect(pageToMarkdown('Plan', blocks, 'Untitled', titleOf)).toBe('# Plan\n\n' + body + '\n');

		// An empty page: the title's placeholder, and nothing between the head and the final newline.
		expect(pageToMarkdown('', [], 'Untitled', () => null)).toBe('# Untitled\n\n\n');
	});

	it('a table of contents lists the headings of the blocks exported, and none leaves no line', () => {
		// Catches: the toc reading the whole page instead of the exported blocks (a copy of a selection would list
		// headings it does not hold); an empty list line or a stray blank line for a toc with no heading; the
		// heading's text written unescaped (`*` would turn into emphasis).
		const toc: BlockView = { id: 'tc', type: 'toc', pos: 'b', indent: 0 };
		const selection: BlockView[] = [{ id: 'h', type: 'h2', pos: 'a', indent: 0, html: 'Only 2*3' }, toc];
		expect(blocksToMarkdown(selection, 'Untitled', () => null)).toBe('## Only 2\\*3\n\n- Only 2\\*3');
		expect(pageToMarkdown('T', [toc], 'Untitled', () => null)).toBe('# T\n\n\n');
		const alone: BlockView[] = [{ id: 'p', type: 'p', pos: 'a', indent: 0, html: 'x' }, toc];
		expect(blocksToMarkdown(alone, 'Untitled', () => null)).toBe('x');
	});

	it("turns inline HTML by offidia's rules", () => {
		// Catches: text no longer escaped (`2*3` reaches the file raw); the code's text escaped too;
		// `u` kept as a tag; the hard break without its two spaces; the link written the other way round.
		const html =
			'a <b>b</b> <i>i</i> <s>s</s> <code>c*d</code> <a href="https://x.y">l</a> 2*3 <u>u</u><br>e';
		expect(inlineMarkdown(html)).toBe('a **b** *i* ~~s~~ `c*d` [l](https://x.y) 2\\*3 u  \ne');
	});

	it('writes a block chip as its stored link', () => {
		// Catches: an export path dropping the chip, or writing its label without the block's address.
		const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
		const html = `See <a href="#p/${P}/b/b1" data-page="${P}" data-block="b1">The block</a> here`;
		const block: BlockView = { id: 'p', type: 'p', pos: 'a', indent: 0, html };
		expect(blocksToMarkdown([block], 'Untitled', () => null)).toBe(`See [The block](#p/${P}/b/b1) here`);
	});

	it("a person's chip exports as `@Name`", () => {
		// Catches: the chip's tag or the member's id written into the Markdown; its text dropped.
		const P = '33333333-3333-4333-8333-333333333333';
		const html = `Ask <span data-person="${P}">@Ann Lee</span> now`;
		const block: BlockView = { id: 'p', type: 'p', pos: 'a', indent: 0, html };
		const md = blocksToMarkdown([block], 'Untitled', () => null);
		expect(md).toBe('Ask @Ann Lee now');
		expect(md).not.toContain(P);
	});

	it('guards a paragraph whose text starts as Markdown structure', () => {
		// Catches: `mdLineEsc` dropped for `p` — the line reads as a heading in the exported file.
		const block: BlockView = { id: 'p', type: 'p', pos: 'a', indent: 0, html: '# not a heading' };
		expect(pageToMarkdown('T', [block], 'Untitled', () => null)).toBe('# T\n\n\\# not a heading\n');
	});

	it('cleans the download name', () => {
		// Catches: a forbidden character left standing (the name unwritable on some systems); the trim or
		// the control class dropped; the 100-character cap dropped; an empty name not falling to the
		// placeholder.
		expect(markdownFileName('a/b: c', 'Untitled')).toBe('a-b- c');
		expect(markdownFileName('', 'Untitled')).toBe('Untitled');
		expect(markdownFileName('   ', 'Untitled')).toBe('Untitled');
		expect(markdownFileName('a\\b:c*d?e"f<g>h|i\u0001j', 'X')).toBe('a-b-c-d-e-f-g-h-i-j');
		expect(markdownFileName('x'.repeat(120), 'X')).toBe('x'.repeat(100));
	});
});

describe('a table as Markdown', () => {
	/** A table block holding `table`, built by hand. */
	const tableBlock = (table: TableView): BlockView => ({ id: 't', type: 'table', pos: 'a', indent: 0, html: '', table });

	it('writes a table as a GFM pipe table: the header row first, a pipe escaped, a line break as <br>', () => {
		// Catches: `|` not escaped (the row splits into three cells); the break written as a newline (the
		// row ends mid-cell); the header row written twice, once as the header and once as a body row.
		const table: TableView = {
			hrow: true,
			hcol: true,
			cols: [{ id: 'c1' }, { id: 'c2' }],
			rows: [
				{ id: 'r1', cells: [{ col: 'c1', html: 'a' }, { col: 'c2', html: '<b>b</b>' }] },
				{ id: 'r2', cells: [{ col: 'c1', html: 'c|d' }, { col: 'c2', html: 'e<br>f' }] }
			]
		};
		expect(blocksToMarkdown([tableBlock(table)], 'Untitled', () => null)).toBe(
			'| a | **b** |\n| --- | --- |\n| c\\|d | e<br>f |'
		);
	});

	it('without a header row an empty header line comes first, and an empty grid writes nothing', () => {
		// Catches: the first body row promoted to the header (`| a | b |` first); an empty grid writing a
		// bare `|` line or a blank one between the paragraphs.
		const table: TableView = {
			cols: [{ id: 'c1' }, { id: 'c2' }],
			rows: [{ id: 'r1', cells: [{ col: 'c1', html: 'a' }, { col: 'c2', html: 'b' }] }]
		};
		expect(blocksToMarkdown([tableBlock(table)], 'Untitled', () => null)).toBe('|   |   |\n| --- | --- |\n| a | b |');
		const blocks: BlockView[] = [
			{ id: 'x', type: 'p', pos: 'a', indent: 0, html: 'x' },
			{ id: 't', type: 'table', pos: 'b', indent: 0, html: '', table: { cols: [], rows: [{ id: 'r1', cells: [] }] } },
			{ id: 'y', type: 'p', pos: 'c', indent: 0, html: 'y' }
		];
		expect(blocksToMarkdown(blocks, 'Untitled', () => null)).toBe('x\n\ny');
	});
});
