/**
 * The paste of HTML from other apps in real Chromium: `htmlToBlocks` and `readPaste` as pure reads over
 * a DOMParser, and the paste rule of `Block.svelte` driven with a `text/html` clipboard — a heading and
 * a list becoming blocks in one undo step, a lone bold word going inline, a code editor's HTML read as
 * its plain text. `DOMParser`, a `ClipboardEvent` and a `DataTransfer` exist only in a browser, which
 * is why this file runs in the `browser` project. Each test names the mutation it would catch.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import '../../app.css';
import { caretState, focusAt, setup, shape, type Editor } from './editor-test-utils';
import { htmlToBlocks, readPaste } from './paste-html';
import type { NewBlock } from './model/schema';

/** A clipboard holding HTML, as a web page, Google Docs, Word or Notion writes it. */
function htmlDt(html: string, plain = ''): DataTransfer {
	const dt = new DataTransfer();
	dt.setData('text/html', html);
	if (plain !== '') dt.setData('text/plain', plain);
	return dt;
}

/** A clipboard event dispatched on `el`, coming back so the test can read whether it was prevented. */
function fire(el: HTMLElement, dt: DataTransfer): ClipboardEvent {
	const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
	el.dispatchEvent(event);
	return event;
}

/** The live block whose text is `html`, for reaching the ids a paste gave out. */
function idOf(ed: Editor, html: string): string {
	const b = ed.model.blocks().find((one) => (one.html ?? one.text ?? '') === html);
	if (b === undefined) throw new Error(`no block ${html}`);
	return b.id;
}

/** Parsed blocks as `(type, text, indent)` triples, the way `shape` reads the page. */
function flat(blocks: readonly NewBlock[]): Array<[string, string, number]> {
	return blocks.map((b): [string, string, number] => [b.type, b.html ?? b.text ?? '', b.indent ?? 0]);
}

/** A table block's cells as HTML, row by row. */
function cellsOf(block: NewBlock | undefined): string[][] {
	return (block?.table?.rows ?? []).map((row) => row.cells.map((cell) => cell.html));
}

/** A table with a header row in `thead`, a cell spanning two columns and a cell on Notion's orange ground. */
const COLSPAN_TABLE =
	'<table><thead><tr><th>A</th><th>B</th><th>C</th></tr></thead><tbody><tr><td colspan="2"><b>x</b></td>' +
	'<td style="background:#fbecdd">y</td></tr></tbody></table>';

describe('a date pasted from another page (D-044)', () => {
	it("reads offidia's <time data-date> and a <time datetime> of a day or a day and a time as a date, any other <time> as its text", () => {
		// Mutation caught: a `<time>` read as its text alone (the date lost); offidia's reminder kept (it names nobody); a
		// moment with a zone or seconds read as a wall clock's date.
		const day = (d: string): string => `<span data-date="${d}">${d.replace('T', ' ')}</span>`;
		expect(flat(htmlToBlocks('<p>on <time data-date="2026-12-25T09:30" data-remind="1h">25 дек</time></p>'))).toEqual([
			['p', `on ${day('2026-12-25T09:30')}`, 0]
		]);
		expect(flat(htmlToBlocks('<p><time datetime="2026-12-26">Saturday</time> and <time datetime="2026-12-26T15:00">then</time></p>'))).toEqual([
			['p', `${day('2026-12-26')} and ${day('2026-12-26T15:00')}`, 0]
		]);
		expect(flat(htmlToBlocks('<p><time datetime="2026-12-26T15:00:00Z">at three</time> <time>soon</time></p>'))).toEqual([
			['p', 'at three soon', 0]
		]);
	});
});

describe('reading another app’s HTML into blocks', () => {
	it('turns h1–h6 into h1–h3: a heading keeps its level down to three and its inline text', async () => {
		// Mutation caught: the level clamp dropped (`<h4>`+ pasting as h4, a type Titus has not) or a
		// heading read as a paragraph.
		expect(
			flat(htmlToBlocks('<h1>One</h1><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>'))
		).toEqual([
			['h1', 'One', 0],
			['h3', 'Three', 0],
			['h3', 'Four', 0],
			['h3', 'Five', 0],
			['h3', 'Six', 0]
		]);
	});

	it('nests a ul inside a ul one indent deep, items and marks of the outer list intact', async () => {
		// Mutation caught: the nested list read at the same depth (a flat list), or the item’s own text
		// dropped in favour of the list inside it.
		expect(flat(htmlToBlocks('<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>'))).toEqual([
			['bullet', 'a', 0],
			['bullet', 'b', 1],
			['bullet', 'c', 0]
		]);
		expect(flat(htmlToBlocks('<ol><li>one</li><li>two</li></ol>'))).toEqual([
			['number', 'one', 0],
			['number', 'two', 0]
		]);
	});

	it('makes a checked checkbox list item a checked todo, an unchecked one an unchecked todo', async () => {
		// Mutation caught: the checkbox never found (a to-do pasting as a bullet, its tick lost); the
		// checked state read as false.
		const done = htmlToBlocks('<ul><li><input type="checkbox" checked>done</li><li><input type="checkbox">more</li></ul>');
		expect(flat(done)).toEqual([
			['todo', 'done', 0],
			['todo', 'more', 0]
		]);
		expect((done[0] as NewBlock).checked).toBe(true);
		expect((done[1] as NewBlock).checked).toBeUndefined();
	});

	it('reads a blockquote as a quote and an aside as a callout, a leading emoji become the icon', async () => {
		// Mutation caught: the quote read as a plain paragraph; the callout’s leading emoji left in the
		// text instead of the `icon` field.
		expect(flat(htmlToBlocks('<blockquote>quoted</blockquote>'))).toEqual([['quote', 'quoted', 0]]);
		const callout = htmlToBlocks('<aside>💡 mind this</aside>');
		expect(flat(callout)).toEqual([['callout', 'mind this', 0]]);
		expect((callout[0] as NewBlock).icon).toBe('💡');
	});

	it('maps a pre and a language- class onto a code block’s text and a known language, an unknown one onto none', async () => {
		// Mutation caught: the alias table dropped (`language-ts` pasting without `typescript`); an
		// unknown language stored as a `lang` Titus has not; the code’s text read as inline HTML.
		const blocks = htmlToBlocks(
			'<pre><code class="language-ts">let a = 1</code></pre><pre><code class="language-klingon">qap</code></pre>'
		);
		expect(flat(blocks)).toEqual([
			['code', 'let a = 1', 0],
			['code', 'qap', 0]
		]);
		expect((blocks[0] as NewBlock).lang).toBe('typescript');
		expect((blocks[1] as NewBlock).lang).toBeUndefined();
	});

	it('turns an hr into a divider and an https img into an image, a data: img into nothing at all', async () => {
		// Mutation caught: the divider never made; a `data:` image pasted with an unreadable `src`
		// instead of dropped whole.
		expect(
			flat(htmlToBlocks('<hr><img src="https://example.com/a.png"><img src="data:image/png;base64,AAAA">'))
		).toEqual([['divider', '', 0], ['image', '', 0]]);
	});

	it('lets no script run and no handler survive the parse', async () => {
		// Mutation caught: the HTML parsed into the live page (the script ran, the `onclick` stayed);
		// `SKIP_TAGS` dropped so a `<script>`’s text landed in a block.
		const blocks = htmlToBlocks(
			'<script>window.__cp3_evil = 1</script><p onclick="window.__cp3_evil = 2">safe</p>'
		);
		expect(flat(blocks)).toEqual([['p', 'safe', 0]]);
		expect((window as unknown as Record<string, unknown>).__cp3_evil).toBeUndefined();
		expect(JSON.stringify(blocks)).not.toContain('onclick');
	});

	it('refuses a javascript: link to its text, and keeps a web link through safeHref', async () => {
		// Mutation caught: `safeHref` skipped (the `javascript:` address standing in an `<a href>`).
		expect(flat(htmlToBlocks('<p>see <a href="javascript:alert(1)">click</a> here</p>'))).toEqual([
			['p', 'see click here', 0]
		]);
		expect(flat(htmlToBlocks('<p><a href="https://example.com">x</a></p>'))).toEqual([
			['p', '<a href="https://example.com">x</a>', 0]
		]);
	});

	it('does not let a Google Docs bold wrapper bold everything it stands over', async () => {
		// Mutation caught: the `font-weight` read dropped, so `<b style="font-weight: normal">` — the
		// shell Google Docs puts around a copy — bolded its whole content.
		expect(flat(htmlToBlocks('<p><b style="font-weight: normal">plain</b> text</p>'))).toEqual([
			['p', 'plain text', 0]
		]);
		expect(
			flat(htmlToBlocks('<b id="docs-internal-guid-1" style="font-weight: normal"><p>deep</p></b>'))
		).toEqual([['p', 'deep', 0]]);
	});

	it('lifts a colour span over a whole paragraph and a coloured block onto the block’s colour', async () => {
		// Mutation caught: the palette lookup dropped (a Notion-red paragraph pasting uncoloured); the
		// background colour read as a text one.
		const fg = htmlToBlocks('<span style="color: rgb(212, 76, 71)">all red</span>');
		expect(flat(fg)).toEqual([['p', 'all red', 0]]);
		expect((fg[0] as NewBlock).color).toBe('red');
		const bg = htmlToBlocks('<p style="background-color:#fdebec">on red ground</p>');
		expect((bg[0] as NewBlock).color).toBe('red_bg');
		// black text is no palette colour: it drops rather than naming a near one
		expect(htmlToBlocks('<span style="color:#000000">ink</span>')[0]?.color).toBeUndefined();
	});

	it('reads a DataTransfer the offidia way: HTML first, then plain text, then nothing', async () => {
		// Mutation caught: the plain text winning over the HTML (a rich clipboard pasting as Markdown);
		// an empty clipboard answering text rather than null.
		const rich = htmlDt('<h2>H</h2>', 'H');
		const r = readPaste(rich);
		expect(r !== null && 'blocks' in r ? flat(r.blocks) : null).toEqual([['h2', 'H', 0]]);
		expect(readPaste(htmlDt('', 'just text'))).toEqual({ text: 'just text' });
		const dt = new DataTransfer();
		expect(readPaste(dt)).toBeNull();
	});

	it('reads a table with thead, a colspan and a coloured cell as one table block', async () => {
		// Mutation caught: colspan collapsing the row; the cell colour dropped; `thead` not making the
		// header row.
		const blocks = htmlToBlocks(COLSPAN_TABLE);
		expect(blocks.map((b) => b.type)).toEqual(['table']);
		const table = (blocks[0] as NewBlock).table;
		expect(table?.hrow).toBe(true);
		expect(table?.hcol).toBeUndefined();
		expect(table?.cols.length).toBe(3);
		expect(cellsOf(blocks[0])).toEqual([
			['A', 'B', 'C'],
			['<b>x</b>', '', 'y']
		]);
		expect(table?.rows[1]?.cells[2]?.color).toBe('orange_bg');
		expect((blocks[0] as NewBlock).color).toBeUndefined();
	});

	it('marks a header column when every row starts with a th, and drops a table with no text', async () => {
		// Mutation caught: `hcol` on a one-row or mixed table; an empty table emitted; inner rows read as
		// outer rows.
		const side = htmlToBlocks('<table><tr><th>k</th><td>v</td></tr><tr><th>l</th><td>w</td></tr></table>');
		expect(side[0]?.table?.hcol).toBe(true);
		expect(side[0]?.table?.hrow).toBeUndefined();
		const one = htmlToBlocks('<table><tr><th>k</th><td>v</td></tr></table>');
		expect(one[0]?.table?.hcol).toBeUndefined();
		const mixed = htmlToBlocks('<table><tr><th>k</th><td>v</td></tr><tr><td>l</td><td>w</td></tr></table>');
		expect(mixed[0]?.table?.hcol).toBeUndefined();
		expect(htmlToBlocks('<table><tr><td> </td></tr></table>')).toEqual([]);
		const nested = htmlToBlocks(
			'<table><tr><td><table><tr><td>inner</td></tr><tr><td>two</td></tr></table></td></tr></table>'
		);
		expect(nested.map((b) => b.type)).toEqual(['table']);
		expect(cellsOf(nested[0])).toEqual([['inner<br>two']]);
	});

	it('keeps a table past 60 columns as tab-joined paragraphs', async () => {
		// Mutation caught: a silent cut to 60; a refused table dropped.
		const cells = Array.from({ length: 61 }, (_, k) => 'c' + k);
		const blocks = htmlToBlocks('<table><tr>' + cells.map((c) => `<td>${c}</td>`).join('') + '</tr></table>');
		expect(flat(blocks)).toEqual([['p', cells.join('\t'), 0]]);
	});

	it('keeps a figure caption: its one picture’s caption, a paragraph below several or below a dropped picture', async () => {
		// Mutation caught: the figcaption dropped (the caption's text lost); the caption given to every picture of
		// several; the caption of a `data:` picture lost with it.
		const one = htmlToBlocks('<figure><img src="https://x.y/a.png"><figcaption>A <b>cap</b></figcaption></figure>');
		expect(one).toEqual([{ type: 'image', indent: 0, src: 'https://x.y/a.png', html: 'A <b>cap</b>' }]);
		const two = htmlToBlocks(
			'<figure><img src="https://x.y/a.png"><img src="https://x.y/b.png"><figcaption>both</figcaption></figure>'
		);
		expect(flat(two)).toEqual([['image', '', 0], ['image', '', 0], ['p', 'both', 0]]);
		const dropped = htmlToBlocks('<figure><img src="data:image/png;base64,AAAA"><figcaption>kept</figcaption></figure>');
		expect(flat(dropped)).toEqual([['p', 'kept', 0]]);
	});

	it('reads Notion’s and offidia’s exported boxes: callouts with icon and children, columns, a code caption, kids', async () => {
		// Mutation caught: a `.callout` read as plain paragraphs (no callout, the icon a line of text); the `.icon`
		// kept in the text; offidia's `.kids` box joined into the callout's text instead of standing as its child; a
		// column's blocks lost; a code caption dropped; a `.kids` box after a block not one level deeper.
		const notion = htmlToBlocks(
			'<figure class="block-color-gray_background callout"><div style="font-size:1.5em"><span class="icon">🔥</span></div>' +
				'<div style="width:100%">Hot</div></figure>'
		);
		expect(flat(notion)).toEqual([['callout', 'Hot', 0]]);
		expect(notion[0]?.icon).toBe('🔥');
		expect(notion[0]?.color).toBe('gray_bg');
		const mine = htmlToBlocks(
			'<div class="callout"><div class="icon">📌</div><div><p>Note</p><div class="kids"><p>kid</p></div></div></div>'
		);
		expect(flat(mine)).toEqual([['callout', 'Note', 0], ['p', 'kid', 1]]);
		expect(mine[0]?.icon).toBe('📌');
		expect(
			flat(htmlToBlocks('<div class="column-list"><div class="column"><p>left</p></div><div class="column"><h2>right</h2></div></div>'))
		).toEqual([['p', 'left', 0], ['h2', 'right', 0]]);
		expect(flat(htmlToBlocks('<pre><code>x = 1</code></pre><p class="code-cap"><small>the cap</small></p>'))).toEqual([
			['code', 'x = 1', 0],
			['p', 'the cap', 0]
		]);
		expect(flat(htmlToBlocks('<p>parent</p><div class="kids"><p>child</p></div>'))).toEqual([
			['p', 'parent', 0],
			['p', 'child', 1]
		]);
	});

	it('reads a column-list back as a row of columns with their shares, Notion’s widths and Titus’s grow alike', async () => {
		// Mutation caught: the columns read as plain paragraphs (the row lost on the way back); every column under one
		// name (one column, no row); a share not read from `flex` or from Notion's percent; a child given a column; a
		// row inside a column kept as columns of its own; a column-list inside a list item read as a row.
		const cols = (blocks: readonly NewBlock[]): Array<[string, string | undefined, number | undefined]> =>
			blocks.map((one) => [one.html ?? '', one.col?.split('/')[1], one.colw]);
		const ours = htmlToBlocks(
			'<p>top</p><div class="column-list"><div class="column" style="flex:2 1 0"><p>L</p><ul><li>k<ul><li>kk</li></ul></li></ul></div>' +
				'<div class="column" style="flex:1 1 0"><div class="column-list"><div class="column"><p>x</p></div>' +
				'<div class="column"><p>y</p></div></div></div></div><p>end</p>'
		);
		const keys = cols(ours);
		expect(keys.map(([html, , share]) => [html, share])).toEqual([
			['top', undefined],
			['L', 2],
			['k', 2],
			['kk', undefined],
			['x', undefined],
			['y', undefined],
			['end', undefined]
		]);
		const [, left, k, kk, x, y] = ours;
		expect(left?.col).toBeDefined();
		expect(k?.col).toBe(left?.col);
		expect(kk?.col).toBeUndefined();
		expect(x?.col).toBe(y?.col);
		expect(x?.col?.split('/')[0]).toBe(left?.col?.split('/')[0]);
		expect(x?.col).not.toBe(left?.col);
		expect(ours[0]?.col).toBeUndefined();
		const notion = htmlToBlocks(
			'<div class="column-list"><div class="column" style="width:25%"><p>a</p></div>' +
				'<div class="column" style="width:75%"><p>b</p></div></div>'
		);
		expect(notion.map((one) => one.colw)).toEqual([0.5, 1.5]);
		const deep = htmlToBlocks('<ul><li>item<div class="column-list"><div class="column"><p>c</p></div></div></li></ul>');
		expect(deep.every((one) => one.col === undefined)).toBe(true);
	});

	it('pastes Notion’s exported to-dos as to-dos, checked as they were', async () => {
		// Mutation caught: `checkbox-on` not read (a done item pasting unchecked); `checkbox-off` read as checked; the
		// box-less mark not read (a bullet); a nested item's mark deciding its parent's state.
		const boxed = htmlToBlocks(
			'<ul class="to-do-list"><li><div class="checkbox checkbox-on"></div> <span class="to-do-children-checked">Done</span>' +
				'<div class="indented"><p>sub</p></div></li><li><div class="checkbox checkbox-off"></div> <span class="to-do-children-unchecked">Open</span></li></ul>'
		);
		expect(flat(boxed)).toEqual([['todo', 'Done', 0], ['p', 'sub', 1], ['todo', 'Open', 0]]);
		expect(boxed.map((b) => b.checked)).toEqual([true, undefined, undefined]);
		const bare = htmlToBlocks(
			'<ul><li><span class="to-do-children-unchecked">outer</span><ul><li><span class="to-do-children-checked">inner</span></li></ul></li></ul>'
		);
		expect(flat(bare)).toEqual([['todo', 'outer', 0], ['todo', 'inner', 1]]);
		expect(bare.map((b) => b.checked)).toEqual([undefined, true]);
	});

	it('maps Notion’s colour classes and highlights onto the colour of the same name, drops one Titus has not', async () => {
		// Mutation caught: the class names not read (a Notion export pasting uncoloured); `_background` read as a text
		// colour; `teal` not taken for green; `data-notion-highlight` not read; an unknown name kept or its text lost.
		expect(htmlToBlocks('<p class="block-color-gray">g</p>')[0]?.color).toBe('gray');
		expect(htmlToBlocks('<p><span class="highlight-red_background">all</span></p>')[0]?.color).toBe('red_bg');
		expect(flat(htmlToBlocks('<p>a <span class="highlight-teal">t</span> <span data-notion-highlight="purple_background">p</span></p>'))).toEqual([
			['p', 'a <span data-color="green">t</span> <span data-color="purple_bg">p</span>', 0]
		]);
		const plain = htmlToBlocks('<p class="block-color-default">d <span data-notion-highlight="cyan">c</span></p>');
		expect(plain).toEqual([{ type: 'p', indent: 0, html: 'd c' }]);
	});

	it('reads Notion’s inline code box as a code span', async () => {
		// Mutation caught: the container read as plain text (the code mark lost).
		expect(
			flat(htmlToBlocks('run <div class="notion-inline-code-container" style="display:inline">npm i</div> now'))
		).toEqual([['p', 'run <code>npm i</code> now', 0]]);
	});

	it('puts a table’s caption above it and leaves the cells a rowspan covers empty, no column shifted', async () => {
		// Mutation caught: the caption's text dropped; the covered cell not left empty (the row shifting left a
		// column); a rowspan with a colspan covering only its first column.
		const blocks = htmlToBlocks(
			'<table><caption>Cap</caption><tr><td rowspan="2">a</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td></tr>' +
				'<tr><td>f</td><td>g</td><td>h</td></tr></table>'
		);
		expect(blocks.map((b) => [b.type, b.html ?? ''])).toEqual([['p', 'Cap'], ['table', '']]);
		expect(cellsOf(blocks[1])).toEqual([
			['a', 'b', 'c'],
			['', 'd', 'e'],
			['f', 'g', 'h']
		]);
		const wide = htmlToBlocks('<table><tr><td>a</td><td rowspan="2" colspan="2">b</td></tr><tr><td>c</td><td>d</td></tr></table>');
		expect(cellsOf(wide[0])).toEqual([
			['a', 'b', '', ''],
			['c', '', '', 'd']
		]);
	});
});

/** KaTeX's markup of `x^2` (inline): a hidden MathML with its TeX, then the drawn copy, a zero-width space in it. */
const KATEX =
	'<p>Area <span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML">' +
	'<semantics><mrow><msup><mi>x</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">x^2</annotation>' +
	'</semantics></math></span><span class="katex-html" aria-hidden="true"><span class="base"><span class="mord">' +
	'<span class="mord mathnormal">x</span><span class="msupsub"><span class="vlist-t"><span class="vlist">' +
	'<span class="sizing reset-size6 size3 mtight">2</span></span><span class="vlist-s">​</span></span></span>' +
	'</span></span></span></span> here</p>';

/** MathJax 3's CHTML markup of `x^2`: the drawn copy is CSS glyphs in `mjx-c`, the assistive MathML has no TeX. */
const MATHJAX3 =
	'<p>Area <mjx-container class="MathJax" jax="CHTML"><mjx-math class="MJX-TEX" aria-hidden="true"><mjx-msup>' +
	'<mjx-mi class="mjx-i"><mjx-c class="mjx-c1D465 TEX-I"></mjx-c></mjx-mi><mjx-script><mjx-mn class="mjx-n">' +
	'<mjx-c class="mjx-c32"></mjx-c></mjx-mn></mjx-script></mjx-msup></mjx-math><mjx-assistive-mml unselectable="on" ' +
	'display="inline"><math xmlns="http://www.w3.org/1998/Math/MathML"><msup><mi>x</mi><mn>2</mn></msup>' +
	'<mo>⁢</mo><mi>y</mi></math></mjx-assistive-mml></mjx-container> here</p>';

/** Wikipedia's display formula: a hidden MathML with `alttext` and TeX, then a rendered picture of it. */
const WIKIPEDIA =
	'<div class="mwe-math-element"><div class="mwe-math-mathml-display mwe-math-mathml-a11y" style="display: none;">' +
	'<math xmlns="http://www.w3.org/1998/Math/MathML" display="block" alttext="{\\displaystyle x^{2}}"><semantics>' +
	'<mrow><msup><mi>x</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">{\\displaystyle x^{2}}' +
	'</annotation></semantics></math></div><img src="https://wikimedia.org/api/rest_v1/media/math/render/svg/abc" ' +
	'class="mwe-math-fallback-image-display" aria-hidden="true" alt="{\\displaystyle x^{2}}"></div>';

/** An equation as Titus stores it. */
const eq = (tex: string): string => `<span data-tex="">${tex}</span>`;

describe('a formula or a drawn picture in another app’s HTML', () => {
	it('a KaTeX formula pastes as an equation of its TeX once, with none of the drawn copy’s characters', () => {
		// Mutation caught: the drawn copy left in (`x^2x2` or `x^2x2​`); the `<math>` dropped whole (`Area  here`);
		// the annotation not preferred over the MathML's own characters (`x2`).
		expect(flat(htmlToBlocks(KATEX))).toEqual([['p', `Area ${eq('x^2')} here`, 0]]);
	});

	it('a MathJax 3 formula with no TeX pastes as its own characters, its invisible times dropped', () => {
		// Mutation caught: the layout characters kept (`x^2⁢y`); the assistive MathML dropped with the `<math>`
		// skipped (`Area  here`); the power read as its bare characters (`x2y`).
		expect(flat(htmlToBlocks(MATHJAX3))).toEqual([['p', `Area ${eq('x^2y')} here`, 0]]);
	});

	it('a formula with no TeX and no alttext writes a power, an index and a fraction as `^`, `_` and `/`', () => {
		// Mutation caught: `<msub>` or `<mfrac>` read as bare characters (`a1`, `a+bc`); a part of more than one
		// token left without brackets (`a+b/c`, `e^x^2`), or a one-token part given them (`(x)^(2)`); the
		// invisible times counted as a token (`(x⁢y)^2`); the annotation-free `<math>` read for anything but the
		// characters of an element it does not write out (`<msqrt>`).
		const math = (inner: string): string => `<p><math xmlns="http://www.w3.org/1998/Math/MathML">${inner}</math></p>`;
		const paste = (inner: string): unknown => flat(htmlToBlocks(math(inner)));
		expect(paste('<msub><mi>a</mi><mn>1</mn></msub>')).toEqual([['p', eq('a_1'), 0]]);
		expect(paste('<mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mi>c</mi></mfrac>')).toEqual([['p', eq('(a+b)/c'), 0]]);
		expect(paste('<msup><mi>e</mi><msup><mi>x</mi><mn>2</mn></msup></msup>')).toEqual([['p', eq('e^(x^2)'), 0]]);
		expect(paste('<msup><mrow><mi>x</mi><mo>⁢</mo></mrow><mn>12</mn></msup>')).toEqual([['p', eq('x^12'), 0]]);
		expect(paste('<msqrt><mi>x</mi><mo>+</mo><mn>1</mn></msqrt>')).toEqual([['p', eq('x+1'), 0]]);
	});

	it('a Wikipedia display formula is one equation block, its rendered picture no image block', () => {
		// Mutation caught: the `aria-hidden` fallback picture kept (an image block after the text); the formula
		// dropped (only the image block standing); a displayed formula landing as a paragraph holding an equation.
		expect(flat(htmlToBlocks(WIKIPEDIA))).toEqual([['equation', 'x^{2}', 0]]);
		// `alttext` stands when there is no TeX annotation
		const alt = '<p><math alttext="a+b"><mi>a</mi><mo>+</mo><mi>b</mi><mo>=</mo></math></p>';
		expect(flat(htmlToBlocks(alt))).toEqual([['p', eq('a+b'), 0]]);
	});

	it('Wikipedia\'s `{\\displaystyle …}` goes only where it wraps the whole formula', () => {
		// Mutation caught: the wrapper kept (`{\displaystyle x^{2}}`); a wrapper taken off one that closes before the
		// end (`x}+{y`); an escaped brace counted (`\}` ending the wrapper early); the alttext's wrapper kept.
		const tex = (source: string): string =>
			`<p><math><semantics><mi>x</mi><annotation encoding="application/x-tex">${source}</annotation></semantics></math></p>`;
		expect(flat(htmlToBlocks(tex('{\\displaystyle \\frac{a}{b}}')))).toEqual([['p', eq('\\frac{a}{b}'), 0]]);
		expect(flat(htmlToBlocks(tex('{\\displaystyle x}+{y}')))).toEqual([['p', eq('{\\displaystyle x}+{y}'), 0]]);
		expect(flat(htmlToBlocks(tex('{\\displaystyle \\{a\\}}')))).toEqual([['p', eq('\\{a\\}'), 0]]);
		const alt = '<p><math alttext="{\\displaystyle y_{1}}"><mi>y</mi></math></p>';
		expect(flat(htmlToBlocks(alt))).toEqual([['p', eq('y_{1}'), 0]]);
	});

	it('a formula inside a sentence takes no neighbour of the paragraph with it', () => {
		// Mutation caught: the hidden siblings of any parent dropped, not only of a wrapper that holds the formula alone.
		const html = '<div><p>Area <math alttext="x^2"><mi>x</mi></math> here</p><p aria-hidden="true">drawn note</p></div>';
		expect(flat(htmlToBlocks(html))).toEqual([['p', `Area ${eq('x^2')} here`, 0], ['p', 'drawn note', 0]]);
	});

	it('a displayed formula inside a sentence stands as an equation block between the two halves', () => {
		// Mutation caught: `display="block"` ignored (the equation left inline in the sentence), or landing as a
		// paragraph holding an equation; the halves around it dropped or joined into one paragraph.
		const html = '<p>Before <math display="block" alttext="a=b"><mi>a</mi></math> after</p>';
		expect(flat(htmlToBlocks(html))).toEqual([['p', 'Before', 0], ['equation', 'a=b', 0], ['p', 'after', 0]]);
	});

	it('a formula with no source at all leaves nothing, no empty equation', () => {
		// Mutation caught: an empty `<span data-tex="">` written for a `<math>` with nothing in it.
		expect(flat(htmlToBlocks('<p>a <math></math>b</p>'))).toEqual([['p', 'a b', 0]]);
	});

	it('Titus\'s own equation comes back as it went, and offidia\'s `data-tex="…"` as an equation of that TeX', () => {
		// Mutation caught: the stored span flattened to text on the way in; offidia's attribute TeX ignored for the
		// drawing inside the span (`drawn`).
		expect(flat(htmlToBlocks(`<p>a ${eq('x<br>y')} b</p>`))).toEqual([['p', `a ${eq('x<br>y')} b`, 0]]);
		expect(flat(htmlToBlocks('<p><span data-tex="\\pi">drawn</span></p>'))).toEqual([['p', eq('\\pi'), 0]]);
	});

	it('a picture gives its title or label, but not inside a link that has text of its own', () => {
		// Mutation caught: the `<title>` or `aria-label` dropped (`Go  now`); a decorative icon beside a link's
		// text read too (`Docs Open`); a picture's drawn `<text>` read as text (`Go chart 42 now`).
		const svg = (inner: string, attrs = ''): string => `<svg ${attrs} viewBox="0 0 8 8">${inner}</svg>`;
		expect(flat(htmlToBlocks(`<p>Go ${svg('<title>chart</title><text>42</text>')} now</p>`))).toEqual([['p', 'Go chart now', 0]]);
		expect(flat(htmlToBlocks(`<p>Go ${svg('<path d="M0 0"/>', 'aria-label="star"')} now</p>`))).toEqual([['p', 'Go star now', 0]]);
		expect(flat(htmlToBlocks(`<p>Go ${svg('<text>42</text>')} now</p>`))).toEqual([['p', 'Go now', 0]]);
		expect(flat(htmlToBlocks(`<p><a href="https://x.test/">${svg('<title>Open</title>')}Docs</a></p>`))).toEqual([
			['p', '<a href="https://x.test/">Docs</a>', 0]
		]);
		expect(flat(htmlToBlocks(`<p><a href="https://x.test/">${svg('<title>Open</title>')}</a></p>`))).toEqual([
			['p', '<a href="https://x.test/">Open</a>', 0]
		]);
	});
});

describe('pasting another app’s HTML at the caret', () => {
	it('a heading and a list into an empty paragraph become those blocks in one Ctrl+Z step', async () => {
		// Mutation caught: the HTML clipboard ignored (everything landing in one paragraph); the paste
		// split into per-block steps (one Ctrl+Z taking back one row); the caret stranded in the old
		// empty block.
		const ed = setup((model) => {
			const [x] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
			model.insert({ after: x }, [{ type: 'p', html: 'after', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const empty = ed.model.blocks()[0];
		if (empty === undefined) throw new Error('no empty block');
		await focusAt(user, ed.txt(empty.id), 0);
		const event = fire(ed.txt(empty.id), htmlDt('<h2>Head</h2><ul><li>one</li><li>two</li></ul>'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([
			['h2', 'Head', 0],
			['bullet', 'one', 0],
			['bullet', 'two', 0],
			['p', 'after', 0]
		]);
		expect(caretState()).toEqual([idOf(ed, 'two'), 3]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', '', 0], ['p', 'after', 0]]));
		expect(caretState()).toEqual([empty.id, 0]);
	});

	it('one bold word pasted mid-text goes inline at the caret with its <b>', async () => {
		// Mutation caught: a one-paragraph HTML clipboard splitting the block instead of inserting at the
		// caret; the mark stripped on the way in.
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 2);
		const event = fire(ed.txt(a.id), htmlDt('<b>XY</b>'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'ab<b>XY</b>cd', 0]]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', 'abcd', 0]]));
	});

	it("a paste of Titus's own date gives the date back at the caret, its reminder too (D-044)", async () => {
		// Mutation caught: the date span read as plain text by the walk (its reminder, or the whole date, lost on a paste
		// inside Titus).
		const U = '11111111-1111-4111-8111-111111111111';
		const date = `<span data-date="2026-12-26T15:00" data-remind="1h" data-at="2026-12-26T13:00Z" data-for="${U}">2026-12-26 15:00</span>`;
		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 2);
		const event = fire(ed.txt(a.id), htmlDt(date, '2026-12-26 15:00'));
		expect(event.defaultPrevented).toBe(true);
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', `ab${date}cd`, 0]]));
	});

	it('a VS Code-like clipboard (white-space: pre spans, no block tags) pastes as its plain text', async () => {
		// Mutation caught: `fromCodeEditor` dropped — the painted spans read as one paragraph of both
		// lines (their breaks as `<br>`) instead of the plain text’s one block per line.
		const ed = setup((model) => {
			const [x] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
			model.insert({ after: x }, [{ type: 'p', html: 'after', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const empty = ed.model.blocks()[0];
		if (empty === undefined) throw new Error('no empty block');
		await focusAt(user, ed.txt(empty.id), 0);
		const span = 'font-family: Consolas; white-space: pre;';
		const event = fire(
			ed.txt(empty.id),
			htmlDt(
				`<div><span style="${span}">let x = 1;</span><br><span style="${span}">let y = 2;</span></div>`,
				'let x = 1;\nlet y = 2;'
			)
		);
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'let x = 1;', 0],
			['p', 'let y = 2;', 0],
			['p', 'after', 0]
		]);
	});

	it('a table pasted into an empty paragraph replaces it in one Ctrl+Z step', async () => {
		// Mutation caught: the convert branch writing the table's text into a paragraph; the empty block
		// kept beside the table; two undo steps.
		const ed = setup((model) => {
			model.insert({}, [
				{ type: 'p', html: 'a', indent: 0 },
				{ type: 'p', html: '', indent: 0 },
				{ type: 'p', html: 'b', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		const empty = ed.model.blocks()[1];
		if (empty === undefined) throw new Error('no empty block');
		await focusAt(user, ed.txt(empty.id), 0);
		const event = fire(ed.txt(empty.id), htmlDt(COLSPAN_TABLE));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		const blocks = ed.model.blocks();
		expect(blocks.map((b) => b.type)).toEqual(['p', 'table', 'p']);
		const table = blocks[1]?.table;
		expect(table?.hrow).toBe(true);
		expect(table?.rows.map((row) => row.cells.map((cell) => cell.html))).toEqual([
			['A', 'B', 'C'],
			['<b>x</b>', '', 'y']
		]);
		expect(table?.rows[1]?.cells[2]?.color).toBe('orange_bg');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() =>
			expect(shape(ed.model)).toEqual([
				['p', 'a', 0],
				['p', '', 0],
				['p', 'b', 0]
			])
		);
	});
});

describe('a figure pasted into the page', () => {
	it('a picture with its caption pasted into an empty paragraph becomes an image block holding the caption', async () => {
		// Mutation caught: the caption never reaching the stored block (the image placed without its text).
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		const event = fire(ed.txt(a), htmlDt('<figure><img src="https://x.y/a.png"><figcaption>Sunset</figcaption></figure>'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['image', 'Sunset', 0]]);
		expect(ed.model.blocks()[0]?.src).toBe('https://x.y/a.png');
	});
});

describe("a comment's mark on the clipboard", () => {
	it('a pasted mark goes, or stays when asked for, and its ground is no colour', () => {
		// Catches: the mark's yellow ground, which the browser writes into a copy, read as a background colour; the
		// mark kept when nobody asked for it.
		const U = '11111111-1111-4111-8111-111111111111';
		const dt = htmlDt(
			`<p>a<span data-comment="${U}" style="background-color: rgba(255, 212, 0, .16)">b</span></p>`,
			'ab'
		);
		const plain = readPaste(dt);
		expect(plain).toEqual({ blocks: [{ type: 'p', indent: 0, html: 'ab' }] });
		const kept = readPaste(dt, (thread) => thread === U);
		expect(kept).toEqual({ blocks: [{ type: 'p', indent: 0, html: `a<span data-comment="${U}">b</span>` }] });
		expect(JSON.stringify(plain)).not.toContain('data-color');
		expect(JSON.stringify(kept)).not.toContain('data-color');
	});
});

describe("a person's chip on the clipboard", () => {
	it('a pasted chip keeps its person and brings no colour', async () => {
		// Catches: the chip's painted ground, which the browser writes into a copy, read as a background colour; its
		// other drawn styles read (the weight as bold); the chip lost on the way in, its text left alone.
		const P = '33333333-3333-4333-8333-333333333333';
		const chip = `<span data-person="${P}">@Ann</span>`;
		const copy =
			`<meta charset="utf-8"><span data-person="${P}" class="mention person" title="ann@x.y" contenteditable="false" ` +
			'style="color: rgb(55, 53, 47); background: rgba(55, 53, 47, 0.08); border-radius: 4px; font-weight: 700">@Ann</span>';
		const read = readPaste(htmlDt(copy, '@Ann'));
		expect(read).toEqual({ blocks: [{ type: 'p', indent: 0, html: chip }] });
		expect(JSON.stringify(read)).not.toContain('data-color');

		const ed = setup((model) => {
			model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const a = ed.model.blocks()[0];
		if (a === undefined) throw new Error('no block');
		await focusAt(user, ed.txt(a.id), 1);
		const event = fire(ed.txt(a.id), htmlDt(copy, '@Ann'));
		expect(event.defaultPrevented).toBe(true);
		await tick();
		expect(shape(ed.model)).toEqual([['p', `a${chip}b`, 0]]);
	});
});
