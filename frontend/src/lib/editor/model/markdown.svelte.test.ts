/**
 * The page as Markdown (client project): one page holding every block type against the exact export, the
 * inline HTML turned by offidia's rules, a paragraph's start guarded, and the download name cleaned.
 * Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { workspaceLinks } from './export-links';
import { blocksToMarkdown, exportName, inlineMarkdown, pageToMarkdown } from './markdown';
import { markdownToBlocks } from '../paste-markdown';
import type { BlockView, TableView } from './schema';
import type { MentionPage } from '../page-ops';

describe('the page as Markdown', () => {
	it('exports a page holding every block type, exactly', () => {
		// Catches: a heading marker off; the pad counted from a later block instead of the shallowest;
		// two list items parted by a blank line; a non-exportable `blob:` image or `data:` file still
		// emitting a line; the unknown sub-page named by its raw id; `1. ` written as the block's own
		// number; the checked and unchecked to-do boxes traded; the iconless callout's default missing;
		// the code fence without its language; the table of contents not nested by its headings' levels; the trail
		// left out of the page export, or a breadcrumb line written without one.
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
			{ id: 'tc', type: 'toc', pos: 'w', indent: 0 },
			{ id: 'bc', type: 'breadcrumb', pos: 'x', indent: 0 }
		];
		const titleOf = (id: string): string | null => (id === 'sub-1' ? 'Child page' : null);
		const trail: MentionPage[] = [
			{ id: 'root', title: 'Root', icon: null, path: '' },
			{ id: 'plan', title: 'Plan', icon: '📋', path: 'Root' }
		];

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
		const crumbs = '\n\n[Root](/p/root) / Plan';
		expect(pageToMarkdown('Plan', blocks, 'Untitled', titleOf, undefined, trail)).toBe('# Plan\n\n' + body + crumbs + '\n');
		// Without a trail the breadcrumb writes no line at all.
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

	it('a row of columns is written in page order, one column after another, Markdown having no columns', () => {
		// Catches: the columns interleaved line by line, or a column dropped from the Markdown.
		const blocks: BlockView[] = [
			{ id: 'a1', type: 'p', pos: 'a', indent: 0, html: 'left', col: 'r/a', colw: 2 },
			{ id: 'a2', type: 'p', pos: 'b', indent: 0, html: 'left 2', col: 'r/a' },
			{ id: 'b1', type: 'p', pos: 'c', indent: 0, html: 'right', col: 'r/b' }
		];
		expect(blocksToMarkdown(blocks, 'Untitled', () => null)).toBe('left\n\nleft 2\n\nright');
	});

	it('a breadcrumb writes its ancestors as links and the page as text, through the export’s links when given', () => {
		// Catches: the page itself written as a link; an ancestor's address left at `/p/` when the export hands in
		// `links`; a title written unescaped (`*` would turn into emphasis); an empty title left empty instead of the
		// placeholder; the order reversed.
		const crumb: BlockView[] = [{ id: 'bc', type: 'breadcrumb', pos: 'a', indent: 0 }];
		const trail: MentionPage[] = [
			{ id: 'a', title: 'A *b*', icon: null, path: '' },
			{ id: 'e', title: '', icon: null, path: 'A *b*' },
			{ id: 'me', title: 'Me', icon: null, path: 'A *b* / ' }
		];
		expect(blocksToMarkdown(crumb, 'Untitled', () => null, undefined, trail)).toBe(
			'[A \\*b\\*](/p/a) / [Untitled](/p/e) / Me'
		);
		const links = workspaceLinks('https://titus.example', 'Picture');
		expect(blocksToMarkdown(crumb, 'Untitled', () => null, links, trail)).toBe(
			'[A \\*b\\*](https://titus.example/p/a) / [Untitled](https://titus.example/p/e) / Me'
		);
		// A page alone, whose title reads as a heading: the line is guarded as a paragraph's is.
		const lone: MentionPage[] = [{ id: 'me', title: '# Me', icon: null, path: '' }];
		expect(blocksToMarkdown(crumb, 'Untitled', () => null, undefined, lone)).toBe('\\# Me');
	});

	it('a database shown in the page is written as a link to its page, for now', () => {
		// Catches: a database block written as the empty line a block of no known type gives, so the export loses it.
		const blocks: BlockView[] = [{ id: 'd', type: 'database', pos: 'a', indent: 0, page: 'db-1' }];
		expect(blocksToMarkdown(blocks, 'Untitled', (id) => (id === 'db-1' ? 'Tasks' : null))).toBe('[Tasks](/p/db-1)');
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

	it('an equation exports as `$TeX$`, its line breaks spaces, and as `$$TeX$$` where `$…$` would not read back', () => {
		// Mutation caught: the equation's tag or its TeX's markup written (`<span data-tex`, `\\^`); a line break kept
		// (the formula split over two lines); `$ x $` or `$x$5` written, which a reader takes for text.
		const eq = (tex: string): string => `<span data-tex="">${tex}</span>`;
		expect(inlineMarkdown(`a ${eq('x^2_i*')} b`)).toBe('a $x^2_i*$ b');
		expect(inlineMarkdown(eq('a<br>b'))).toBe('$a b$');
		expect(inlineMarkdown(eq(' x '))).toBe('$$ x $$');
		expect(inlineMarkdown(`${eq('x')}5`)).toBe('$$x$$5');
	});

	it('a `$` of the text takes a backslash only where a reader would pair it into a formula', () => {
		// Mutation caught: every `$` escaped (`from \$5`); none escaped (`$x$ and $y$` read back as two equations);
		// a `$` beside an equation left to pair with the equation's own.
		expect(inlineMarkdown('from $5 to $10')).toBe('from $5 to $10');
		expect(inlineMarkdown('$x$ and $y$')).toBe('\\$x$ and \\$y$');
		expect(inlineMarkdown('costs $a')).toBe('costs $a');
		expect(inlineMarkdown('$a <span data-tex="">b</span>')).toBe('$a $b$');
	});

	it('a paragraph starting with an open `$$` is guarded; one closing its own `$$` is not', () => {
		// Mutation caught: the `$$` guard dropped (the line opens a displayed formula that eats the lines after it); the
		// guard put before a whole inline `$$…$$`.
		const p = (html: string): BlockView => ({ id: 'p', type: 'p', pos: 'a', indent: 0, html });
		expect(blocksToMarkdown([p('$$ open')], 'Untitled', () => null)).toBe('\\$$ open');
		expect(blocksToMarkdown([p('<span data-tex="">x</span> y')], 'Untitled', () => null)).toBe('$x$ y');
	});

	it('guards a paragraph whose text starts as Markdown structure', () => {
		// Catches: `mdLineEsc` dropped for `p` — the line reads as a heading in the exported file.
		const block: BlockView = { id: 'p', type: 'p', pos: 'a', indent: 0, html: '# not a heading' };
		expect(pageToMarkdown('T', [block], 'Untitled', () => null)).toBe('# T\n\n\\# not a heading\n');
	});

	it('a list item whose text starts as a to-do box reads as that text, and one led by a link keeps the link', () => {
		// Catches: `mdEsc` no longer escaping `[` in a list item's text: with no guard on a list item's start, `- [ ] x`
		// would read as a to-do; the escape reaching a link's own brackets.
		const blocks: BlockView[] = [
			{ id: 'b', type: 'bullet', pos: 'a', indent: 0, html: '[ ] open' },
			{ id: 'n', type: 'number', pos: 'b', indent: 0, html: '[x] done' },
			{ id: 'l', type: 'bullet', pos: 'c', indent: 0, html: '<a href="https://x.y/">x</a> link' }
		];
		expect(blocksToMarkdown(blocks, 'Untitled', () => null)).toBe(
			'- \\[ \\] open\n1. \\[x\\] done\n- [x](https://x.y/) link'
		);
	});

	it('exportName makes a title a file name safe on every system', () => {
		// Catches: a forbidden character left standing (the name unwritable on some systems); the control class
		// dropped; dots kept at the ends (`..` a path step, `a.` unwritable on Windows); a device name unprefixed; the
		// cap at 100 instead of 80; a whitespace run kept; an empty name not falling to the placeholder.
		expect(exportName('a/b: c', 'Untitled')).toBe('a-b- c');
		expect(exportName('', 'Untitled')).toBe('Untitled');
		expect(exportName('   ', 'Untitled')).toBe('Untitled');
		expect(exportName('..', 'Untitled')).toBe('Untitled');
		expect(exportName('a.', 'Untitled')).toBe('a');
		expect(exportName(' .a b. ', 'Untitled')).toBe('a b');
		expect(exportName('con', 'Untitled')).toBe('_con');
		expect(exportName('Con.txt', 'Untitled')).toBe('_Con.txt');
		expect(exportName('LPT9', 'Untitled')).toBe('_LPT9');
		expect(exportName('console', 'Untitled')).toBe('console');
		expect(exportName('a  \t b', 'Untitled')).toBe('a b');
		expect(exportName('a\\b:c*d?e"f<g>h|i\u0001j', 'X')).toBe('a-b-c-d-e-f-g-h-i-j');
		expect(exportName('x'.repeat(120), 'X')).toBe('x'.repeat(80));
		expect(exportName('x'.repeat(79) + '📄📄', 'X')).toBe('x'.repeat(79) + '📄'); // never half an emoji
		expect(exportName('', 'a/b.')).toBe('a-b');
	});
});

describe('the page as Markdown, exported with the workspace’s links', () => {
	const ORIGIN = 'https://titus.example';
	const P = '0f8e4a2c-1b3d-4e5f-8a9b-0c1d2e3f4a5b';
	const ID = 'cd'.repeat(32);
	const links = workspaceLinks(ORIGIN, 'Picture');

	it('with links, pictures and sub-pages survive', () => {
		// Catches: `links` ignored for media (an `asset:` picture or file dropped as today, or written as `asset:`); an
		// uploaded picture written as `![…]` (broken outside the app); an `https` picture turned into a link; a nameless
		// picture's link reading nothing; a refused `src` still writing a line; the sub-page left at `/p/<id>`; a
		// mention in the text or in a cell left at `#p/`.
		const table: TableView = {
			cols: [{ id: 'c1' }],
			rows: [{ id: 'r1', cells: [{ col: 'c1', html: `<a href="#p/${P}" data-page="${P}">Cell</a>` }] }]
		};
		const blocks: BlockView[] = [
			{ id: 'p1', type: 'p', pos: 'a', indent: 0, html: `See <a href="#p/${P}/b/b1" data-page="${P}" data-block="b1">it</a>` },
			{ id: 'im1', type: 'image', pos: 'b', indent: 0, src: `asset:${ID}`, name: 'photo.png' },
			{ id: 'im2', type: 'image', pos: 'c', indent: 0, src: `asset:${ID}` },
			{ id: 'im3', type: 'image', pos: 'd', indent: 0, src: 'https://x.y/pic.png', name: 'pic' },
			{ id: 'im4', type: 'image', pos: 'e', indent: 0, src: 'javascript:x', name: 'refused' },
			{ id: 'fl1', type: 'file', pos: 'f', indent: 1, src: `asset:${ID}`, name: 'doc.pdf' },
			{ id: 'pg1', type: 'page', pos: 'g', indent: 0, page: P },
			{ id: 't', type: 'table', pos: 'h', indent: 0, html: '', table }
		];
		expect(blocksToMarkdown(blocks, 'Untitled', () => 'Child', links)).toBe(
			[
				`See [it](${ORIGIN}/p/${P}#b1)`,
				'',
				`[photo.png](${ORIGIN}/v1/assets/${ID})`,
				'',
				`[Picture](${ORIGIN}/v1/assets/${ID})`,
				'',
				'![pic](https://x.y/pic.png)',
				'',
				`  [doc.pdf](${ORIGIN}/v1/assets/${ID})`,
				'',
				`[Child](${ORIGIN}/p/${P})`,
				'',
				'|   |',
				'| --- |',
				`| [Cell](${ORIGIN}/p/${P}) |`
			].join('\n')
		);
	});
});

describe('what a picture, a file or a title says beside its address, as Markdown', () => {
	const links = workspaceLinks('https://titus.example', 'Picture');
	const picture: BlockView = {
		id: 'im', type: 'image', pos: 'a', indent: 0, src: 'https://x.y/p.png', name: 'p.png', html: 'A <b>caption</b>'
	};

	it('a caption follows its picture or file, and stands alone when there is no source', () => {
		// Catches: the caption dropped, in an export or on the clipboard; written into the picture's own line; lost with
		// a source nothing is written for; an empty caption leaving an empty paragraph.
		const body = '![p.png](https://x.y/p.png)\n\nA **caption**';
		expect(blocksToMarkdown([picture], 'Untitled', () => null, links)).toBe(body);
		expect(blocksToMarkdown([picture], 'Untitled', () => null)).toBe(body);
		expect(blocksToMarkdown([{ ...picture, src: 'javascript:x' }], 'Untitled', () => null, links)).toBe('A **caption**');
		expect(blocksToMarkdown([{ ...picture, html: '' }], 'Untitled', () => null, links)).toBe('![p.png](https://x.y/p.png)');
	});

	it('an equation writes its TeX between `$$` lines, and the media are written as a file is', () => {
		// Catches: an equation written as an empty paragraph or with its TeX escaped as Markdown; a video, an audio or a
		// PDF falling to a paragraph that loses its address.
		const equation: BlockView = { id: 'eq', type: 'equation', pos: 'a', indent: 0, text: 'x_1^2 *y*' };
		expect(blocksToMarkdown([equation], 'Untitled', () => null, links)).toBe('$$\nx_1^2 *y*\n$$');
		// Catches: an empty equation block written as two `$$` lines, which read back as no block at all.
		const empty: BlockView = { ...equation, id: 'e0', text: '' };
		expect(blocksToMarkdown([empty, { id: 'p', type: 'p', pos: 'b', indent: 0, html: 'a' }], 'Untitled', () => null, links)).toBe('a');
		for (const type of ['video', 'audio', 'pdf'] as const) {
			const card: BlockView = { id: type, type, pos: 'a', indent: 0, src: 'https://x.y/f', name: 'f', html: 'c' };
			expect(blocksToMarkdown([card], 'Untitled', () => null, links)).toBe('[f](https://x.y/f)\n\nc');
		}
	});

	it('a bookmark is its title linked and its description quoted, its picture where shown; an embed its address (D-043)', () => {
		// Catches: a bookmark's description lost or left breaking the line; its title written raw (a `]` ending the
		// link); an embed written as a file under a name it has none of; the picture of a lone file written at the
		// workspace's address.
		const bookmark: BlockView = { id: 'b', type: 'bookmark', pos: 'a', indent: 0, src: 'https://x.y/f', name: 'a]b', desc: 'One\ntwo', html: 'c' };
		expect(blocksToMarkdown([bookmark], 'Untitled', () => null, links)).toBe('[a\\]b](https://x.y/f)\n\n> One two\n\nc');
		const shown = { ...links, file: () => 'files/p.png', shows: () => true };
		expect(blocksToMarkdown([{ ...bookmark, desc: undefined, html: '', thumb: 'asset:' + 'a'.repeat(64) }], 'Untitled', () => null, shown)).toBe(
			'[a\\]b](https://x.y/f)\n\n![](files/p.png)'
		);
		const embed: BlockView = { id: 'e', type: 'embed', pos: 'a', indent: 0, src: 'https://x.y/f', html: '' };
		expect(blocksToMarkdown([embed], 'Untitled', () => null, links)).toBe('[https://x.y/f](https://x.y/f)');
		expect(blocksToMarkdown([{ ...embed, src: 'javascript:x' }], 'Untitled', () => null, links)).toBe('');
	});

	it('brackets and stars in a title or a file’s name are escaped', () => {
		// Catches: a title or a name written raw: its `]` ends the link's text, its stars turn into markup.
		const file: BlockView = { id: 'f', type: 'file', pos: 'a', indent: 0, src: 'https://x.y/f', name: 'a]b.pdf' };
		const page: BlockView = { id: 'pg', type: 'page', pos: 'b', indent: 0, page: 'P' };
		expect(pageToMarkdown('A *b*', [file, page], 'Untitled', () => '[draft] x]')).toBe(
			'# A \\*b\\*\n\n[a\\]b.pdf](https://x.y/f)\n\n[\\[draft\\] x\\]](/p/P)\n'
		);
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

describe('a date as Markdown (D-044)', () => {
	it('is its stored text out, and that text stays text when read back', () => {
		// Mutation caught: a date written in words or dropped from the Markdown; its text read back as anything else.
		const stored = '<span data-date="2026-12-26T15:00">2026-12-26 15:00</span>';
		expect(inlineMarkdown(`on ${stored}`)).toBe('on 2026-12-26 15:00');
		expect(markdownToBlocks('on 2026-12-26 15:00\nnext').map((b) => b.html)).toEqual(['on 2026-12-26 15:00', 'next']);
	});
});
