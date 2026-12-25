/**
 * The Markdown a pasted text carries (client project): one line per block, the line starts, the
 * indent ladder, inline marks through the escape-and-turn rules, and the round trip with the
 * exporter. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { blocksToMarkdown } from './model/markdown';
import { htmlToText } from './model/sanitize';
import type { BlockView, NewBlock } from './model/schema';
import { markdownToBlocks, mdLineBlock, mdSplits } from './paste-markdown';

/** The `(type, text, indent)` shape a parser test asserts. */
function shape(blocks: readonly NewBlock[]): Array<[string, string, number]> {
	return blocks.map((b) => [
		b.type,
		b.type === 'code' ? (b.text ?? '') : htmlToText(b.html ?? ''),
		b.indent ?? 0
	]);
}

/** A table block's cells as HTML, row by row. */
function grid(block: NewBlock | undefined): string[][] {
	return (block?.table?.rows ?? []).map((row) => row.cells.map((cell) => cell.html));
}

describe('pasted Markdown as blocks', () => {
	it('reads every line start: headings (h4 down to h3), lists, a checked todo after a bullet mark, a quote, a divider and a plain paragraph', () => {
		// Catches: the heading cap at 3 dropped (an h4 becomes a block type Titus has not); `1)` not
		// read as a number; the `[x]` after a bullet mark missing; `___` not a divider; a `•` bullet
		// not read; a structured line falling to a paragraph with its marks.
		const md = [
			'# One',
			'## Two',
			'### Three',
			'#### Four',
			'- bullet',
			'* star',
			'+ plus',
			'• dot',
			'1. number',
			'2) also',
			'[ ] open',
			'- [x] done',
			'> quoted',
			'---',
			'***',
			'___',
			'plain words'
		].join('\n');
		expect(shape(markdownToBlocks(md))).toEqual([
			['h1', 'One', 0],
			['h2', 'Two', 0],
			['h3', 'Three', 0],
			['h3', 'Four', 0],
			['bullet', 'bullet', 0],
			['bullet', 'star', 0],
			['bullet', 'plus', 0],
			['bullet', 'dot', 0],
			['number', 'number', 0],
			['number', 'also', 0],
			['todo', 'open', 0],
			['todo', 'done', 0],
			['quote', 'quoted', 0],
			['divider', '', 0],
			['divider', '', 0],
			['divider', '', 0],
			['p', 'plain words', 0]
		]);
		const todos = markdownToBlocks('[ ] open\n- [x] done');
		expect(todos.map((b) => b.checked === true)).toEqual([false, true]);
	});

	it('indents by two spaces or a tab to a level, offidia’s ladder: a shallower line pops back, and none jumps past one deeper', () => {
		// Catches: the depth read from raw spaces (4-space lists reading two levels); the ladder
		// dropped so a uniform indent starts at level 1; a shallower lead not popping the ladder.
		const md = '- a\n  - b\n    - c\n  - d\n- e\n\t- f';
		expect(shape(markdownToBlocks(md)).map((s) => s[2])).toEqual([0, 1, 2, 1, 0, 1]);
		// every line of a uniformly indented list stands at 0
		expect(shape(markdownToBlocks('  - x\n  - y')).map((s) => s[2])).toEqual([0, 0]);
	});

	it('reads a fence as one code block — the language word only when Titus knows it — keeping its lines and dropping the closer', () => {
		// Catches: the fence not closed (its closer pasted as text); an unknown language kept as a
		// `lang`; a Mermaid fence losing its word (the diagram pasted as plain code); the body lines losing their blank
		// lines; the opening indentation not stripped.
		const known = markdownToBlocks('```typescript\nconst a = 1\n```');
		expect(known).toEqual([{ type: 'code', indent: 0, text: 'const a = 1', lang: 'typescript' }]);
		const diagram = markdownToBlocks('```mermaid\nflowchart LR\n```');
		expect(diagram).toEqual([{ type: 'code', indent: 0, text: 'flowchart LR', lang: 'mermaid' }]);
		const unknown = markdownToBlocks('```ruby\nputs 1\n```');
		expect(unknown).toEqual([{ type: 'code', indent: 0, text: 'puts 1' }]);
		expect(markdownToBlocks('```\na\n\nb\n```\nafter')).toEqual([
			{ type: 'code', indent: 0, text: 'a\n\nb' },
			{ type: 'p', indent: 0, html: 'after' }
		]);
	});

	it('turns the inline marks and escapes everything else', () => {
		// Catches: text no longer escaped (`<b>` from the clipboard becoming live markup); `2*3`
		// emphasised; the code span read for marks; the `__`/`_` word guards dropped (snake_case
		// italicised); a link left as its markup.
		expect(markdownToBlocks('**b** and *i* and `c<d` and ~~s~~ and a __b__ c')[0]?.html).toBe(
			'<b>b</b> and <i>i</i> and <code>c&lt;d</code> and <s>s</s> and a <b>b</b> c'
		);
		expect(markdownToBlocks('2*3 x_y <script>')[0]?.html).toBe('2*3 x_y &lt;script&gt;');
		expect(markdownToBlocks('see [docs](https://x.y/a) now')[0]?.html).toBe(
			'see <a href="https://x.y/a">docs</a> now'
		);
		expect(markdownToBlocks('snake_case_name stays')[0]?.html).toBe('snake_case_name stays');
	});

	it('refuses a javascript: link, keeps the address as written', () => {
		// Catches: the `safeHref` gate dropped (the live `<a href="javascript:…">` stored).
		expect(markdownToBlocks('[bad](javascript:evil)')[0]?.html).toBe('[bad](javascript:evil)');
	});

	it('takes an image line whole only over an http(s) address; anything else is the text', () => {
		// Catches: a `javascript:` or schemeless src accepted as an image block; the alt text not
		// left as the paragraph’s text.
		expect(markdownToBlocks('![pic](https://x.y/p.png)')).toEqual([
			{ type: 'image', indent: 0, src: 'https://x.y/p.png' }
		]);
		expect(shape(markdownToBlocks('![pic](javascript:x)'))).toEqual([['p', 'pic', 0]]);
	});

	it('drops blank lines', () => {
		// Catches: a blank line becoming an empty block.
		expect(shape(markdownToBlocks('a\n\n\nb'))).toEqual([
			['p', 'a', 0],
			['p', 'b', 0]
		]);
	});

	it('reads `$…$` and `$$…$$` within a line as equations by pandoc\'s rule, and a price as text', () => {
		// Catches: `$5 to $10` taken for a formula (a blank just inside, a digit after the closer); an escaped `\$` or a
		// code span read for one; `$$…$$` left as text; the TeX's own characters read for marks (`*` turning italic).
		const html = (md: string): string => markdownToBlocks(md)[0]?.html ?? '';
		expect(html('a $x^2*y*$ b')).toBe('a <span data-tex="">x^2*y*</span> b');
		expect(html('from $5 to $10')).toBe('from $5 to $10');
		expect(html('$ x$ and $x $ and $x$5')).toBe('$ x$ and $x $ and $x$5');
		expect(html('\\$x$ and `$y$`')).toBe('$x$ and <code>$y$</code>');
		expect(html('$$e=mc^2$$')).toBe('<span data-tex="">e=mc^2</span>');
		expect(html('$a\\$b$')).toBe('<span data-tex="">a\\$b</span>');
	});

	it('a displayed formula over lines is one equation block, its line breaks kept', () => {
		// Catches: the `$$` lines left as text paragraphs, or read as a paragraph holding an equation; the inner line
		// break dropped; an unclosed `$$` eating the page.
		expect(markdownToBlocks('$$\na\nb\n$$\nafter')).toEqual([
			{ type: 'equation', indent: 0, text: 'a\nb' },
			{ type: 'p', indent: 0, html: 'after' }
		]);
		expect(shape(markdownToBlocks('$$\nx'))).toEqual([
			['p', '$$', 0],
			['p', 'x', 0]
		]);
	});

	it('LaTeX\'s `\\[…\\]` is an equation block, on one line or over several', () => {
		// Catches: `\[` read as an escaped bracket and the formula left as text; a closer inside the line taken for the
		// end (text after it eaten into the TeX); an unclosed `\[` eating the page.
		expect(markdownToBlocks('\\[x^2\\]')).toEqual([{ type: 'equation', indent: 0, text: 'x^2' }]);
		expect(markdownToBlocks('\\[\n\\sum_i a_i\n\\]')).toEqual([{ type: 'equation', indent: 0, text: '\\sum_i a_i' }]);
		expect(shape(markdownToBlocks('\\[a\\] b'))).toEqual([['p', '[a] b', 0]]);
		expect(shape(markdownToBlocks('\\[\nx'))).toEqual([
			['p', '[', 0],
			['p', 'x', 0]
		]);
	});

	it('an equation block comes back from the exporter as it went', () => {
		// Catches: the block's `$$` lines read back as a paragraph, or its TeX changed by the trip (a `\` or `*` lost
		// to the escapes, a line break dropped).
		const view: BlockView = { id: 'a', type: 'equation', pos: 'a', indent: 0, text: '\\frac{a}{b}*c\nd' };
		expect(markdownToBlocks(blocksToMarkdown([view], 'Untitled', () => null))).toEqual([
			{ type: 'equation', indent: 0, text: '\\frac{a}{b}*c\nd' }
		]);
	});

	it('an equation and a text `$` come back from the exporter as they went', () => {
		// Catches: a text `$` beside an equation read back into it; the equation's TeX changed by the trip (a `\` or `*`
		// lost to the escapes); a price turned into a formula.
		const html = 'from $5 to $10, <span data-tex="">\\frac{a}{b}*c</span> and $x';
		const view: BlockView = { id: 'a', type: 'p', pos: 'a', indent: 0, html };
		expect(markdownToBlocks(blocksToMarkdown([view], 'Untitled', () => null))[0]?.html).toBe(html);
	});

	it('reads a pipe table as one table block: the header row, inline marks, an escaped pipe and a break', () => {
		// Catches: `\|` splitting a cell; `<br>` escaped as text; the separator kept as a row; the header not marked.
		const blocks = markdownToBlocks('| A | **B** |\n| --- | :-: |\n| c\\|d | e<br>f |');
		expect(blocks.map((b) => b.type)).toEqual(['table']);
		const table = blocks[0]?.table;
		expect(table?.hrow).toBe(true);
		expect(table?.cols.length).toBe(2);
		expect(grid(blocks[0])).toEqual([
			['A', '<b>B</b>'],
			['c|d', 'e<br>f']
		]);
	});

	it('reads a table without edge pipes, an empty header as no header row, and a short row padded', () => {
		// Catches: a cell cut; the empty header kept as a row; a ragged row dropped.
		const bare = markdownToBlocks('a | b\n--- | ---\nc');
		expect(bare[0]?.table?.hrow).toBe(true);
		expect(grid(bare[0])).toEqual([
			['a', 'b'],
			['c', '']
		]);
		const empty = markdownToBlocks('|   |   |\n| --- | --- |\n| x | y |');
		expect(empty.map((b) => b.type)).toEqual(['table']);
		expect(empty[0]?.table?.hrow).toBeUndefined();
		expect(grid(empty[0])).toEqual([['x', 'y']]);
		const wide = markdownToBlocks('| a | b |\n| --- | --- |\n| x | y | z |');
		expect(wide[0]?.table?.cols.length).toBe(3);
		expect(grid(wide[0])).toEqual([
			['a', 'b', ''],
			['x', 'y', 'z']
		]);
	});

	it('lands a pipe line with no separator, and a table past 60 columns, as paragraphs as written', () => {
		// Catches: any `|` line made a table; a 60-column cut.
		expect(shape(markdownToBlocks('| a | b |\nx'))).toEqual([
			['p', '| a | b |', 0],
			['p', 'x', 0]
		]);
		const head = '| ' + Array.from({ length: 61 }, (_, k) => 'c' + k).join(' | ') + ' |';
		const sep = '| ' + Array.from({ length: 61 }, () => '---').join(' | ') + ' |';
		expect(shape(markdownToBlocks(head + '\n' + sep))).toEqual([
			['p', head, 0],
			['p', sep, 0]
		]);
	});

	it('makes no table of a separator whose cells differ in number from the header', () => {
		// Catches: the count check dropped (the short and the long separator still make a table); `!==` turned `<`
		// (only the short one refused).
		expect(shape(markdownToBlocks('| a | b |\n| --- |\n| x | y |')).map((s) => s[0])).toEqual(['p', 'p', 'p']);
		expect(shape(markdownToBlocks('| a | b |\n| --- | --- | --- |\n| x | y |')).map((s) => s[0])).toEqual(['p', 'p', 'p']);
		expect(markdownToBlocks('| a | b |\n| --- | --- |\n| x | y |').map((b) => b.type)).toEqual(['table']);
	});

	it('splits a cell at `\\\\|` and keeps a `<br>` inside a code span as text', () => {
		// Catches: every backslash before a pipe read as its escape (`\\|` kept in one cell); the even-run check on
		// the trailing pipe dropped (an empty cell made of it); a `<br>` in a code span split as a line break.
		const blocks = markdownToBlocks('| a | b | c | d |\n| --- | --- | --- | --- |\n| x \\\\| y | `p<br>q` | e \\| f |');
		expect(blocks.map((b) => b.type)).toEqual(['table']);
		expect(grid(blocks[0])).toEqual([
			['a', 'b', 'c', 'd'],
			['x \\', 'y', '<code>p&lt;br&gt;q</code>', 'e | f']
		]);
	});

	it('reads the Markdown of one line followed by a line break, as a code editor copies a line', () => {
		// Catches: a lone line with a break after it taken for plain text.
		expect(shape(markdownToBlocks('# x\n'))).toEqual([['h1', 'x', 0]]);
		expect(shape(markdownToBlocks('- y\r\n'))).toEqual([['bullet', 'y', 0]]);
	});

	it("reads back the Markdown the exporter writes: same types, same texts, same depths", () => {
		// Catches: the importer not undoing `mdEsc` (an escaped `\*` pasted as text); the pad read as
		// text; the fence, the divider, the todo box or the image line not matching what the exporter
		// wrote for them.
		const views: BlockView[] = [
			{ id: 'a', type: 'h1', pos: 'a', indent: 0, html: 'Heading <b>one</b>' },
			{ id: 'b', type: 'p', pos: 'b', indent: 0, html: 'Plain <i>line</i> 2*3' },
			{ id: 'c', type: 'bullet', pos: 'c', indent: 0, html: 'first' },
			{ id: 'd', type: 'bullet', pos: 'd', indent: 1, html: 'nested' },
			{ id: 'e', type: 'number', pos: 'e', indent: 0, html: 'one' },
			{ id: 'f', type: 'todo', pos: 'f', indent: 0, html: 'done', checked: true },
			{ id: 'g', type: 'quote', pos: 'g', indent: 0, html: 'quoted' },
			{ id: 'h', type: 'code', pos: 'h', indent: 0, lang: 'typescript', text: 'const a = 1' },
			{ id: 'i', type: 'divider', pos: 'i', indent: 0 },
			{ id: 'j', type: 'image', pos: 'j', indent: 0, src: 'https://x.y/pic.png' }
		];
		const md = blocksToMarkdown(views, 'Untitled', () => null);
		const back = markdownToBlocks(md);
		const textOf = (one: { type: string; html?: string; text?: string }): string =>
			one.type === 'code' ? (one.text ?? '') : htmlToText(one.html ?? '');
		expect(back.map((one, i) => [one.type, textOf(one), one.indent ?? 0])).toEqual(
			views.map((one) => [one.type, textOf(one), one.indent])
		);
		expect(back[5]?.checked).toBe(true);
		expect(back[7]?.lang).toBe('typescript');
		expect(back[9]?.src).toBe('https://x.y/pic.png');
	});

	it('names what splits and what one line is', () => {
		// Catches: a trailing newline not counting as a split (its spaces then lost to the browser);
		// a one-line block losing its inline marks.
		expect(mdSplits('one line')).toBe(false);
		expect(mdSplits('one line\n')).toBe(true);
		expect(mdLineBlock('**b**')).toEqual({ type: 'p', indent: 0, html: '<b>b</b>' });
	});
});
