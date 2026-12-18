/**
 * The page as Markdown (client project): one page holding every block type against the exact export, the
 * inline HTML turned by offidia's rules, a paragraph's start guarded, and the download name cleaned.
 * Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { inlineMarkdown, markdownFileName, pageToMarkdown } from './markdown';
import type { BlockView } from './schema';

describe('the page as Markdown', () => {
	it('exports a page holding every block type, exactly', () => {
		// Catches: a heading marker off; the pad counted from a later block instead of the shallowest;
		// two list items parted by a blank line; a non-exportable `blob:` image or `data:` file still
		// emitting a line; the unknown sub-page named by its raw id; `1. ` written as the block's own
		// number; the checked and unchecked to-do boxes traded; the iconless callout's default missing;
		// the code fence without its language.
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
			{ id: 'p2', type: 'p', pos: 'v', indent: 2, html: 'deep' }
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
			'    deep'
		].join('\n');
		expect(pageToMarkdown('Plan', blocks, 'Untitled', titleOf)).toBe('# Plan\n\n' + body + '\n');

		// An empty page: the title's placeholder, and nothing between the head and the final newline.
		expect(pageToMarkdown('', [], 'Untitled', () => null)).toBe('# Untitled\n\n\n');
	});

	it("turns inline HTML by offidia's rules", () => {
		// Catches: text no longer escaped (`2*3` reaches the file raw); the code's text escaped too;
		// `u` kept as a tag; the hard break without its two spaces; the link written the other way round.
		const html =
			'a <b>b</b> <i>i</i> <s>s</s> <code>c*d</code> <a href="https://x.y">l</a> 2*3 <u>u</u><br>e';
		expect(inlineMarkdown(html)).toBe('a **b** *i* ~~s~~ `c*d` [l](https://x.y) 2\\*3 u  \ne');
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
