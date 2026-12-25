/**
 * The placeholders an imported page carries until the runner knows the ids and the uploaded files, and the paths inside
 * an import. Pure functions: no DOM. Each test names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import type { ImportPage } from './types';
import { fileRef, importPath, isRelative, mentionHtml, pageRef, pictureOf, pictureUrl, readRef, relHref, resolvePlan } from './links';

const page = (blocks: ImportPage['blocks']): ImportPage => ({ key: 'k', parent: null, title: 'T', icon: null, tags: ['a'], blocks });

describe('resolvePlan', () => {
	it('names the id in a mention, a page block and the uploaded file in a picture', () => {
		// catches: a placeholder left in `href`, `data-page`, `page` or `src` (the server refusing a page it cannot read)
		const plan = page([
			{ type: 'p', indent: 0, html: 'see ' + mentionHtml('Notes/B', '<b>B</b>') + ' now' },
			{ type: 'page', indent: 1, page: pageRef('Notes/C') },
			{ type: 'image', indent: 0, src: fileRef('img/a b.png'), name: 'a b.png', html: 'cap' }
		]);
		const ids: Record<string, string> = { 'Notes/B': 'id-b', 'Notes/C': 'id-c' };
		const out = resolvePlan(plan, (key) => ids[key], (path) => (path === 'img/a b.png' ? 'asset:ff' : undefined));
		expect(out.blocks).toEqual([
			{ type: 'p', indent: 0, html: 'see <a href="#p/id-b" data-page="id-b"><b>B</b></a> now' },
			{ type: 'page', indent: 1, page: 'id-c' },
			{ type: 'image', indent: 0, src: 'asset:ff', name: 'a b.png', html: 'cap' }
		]);
	});

	it('leaves a mention of a page with no id as its words and drops its page block', () => {
		// catches: an unknown key written as an id, or the mention's words lost with it
		const out = resolvePlan(
			page([
				{ type: 'p', indent: 0, html: mentionHtml('gone', 'Gone page') },
				{ type: 'page', indent: 0, page: pageRef('gone') }
			]),
			() => undefined,
			() => undefined
		);
		expect(out.blocks).toEqual([{ type: 'p', indent: 0, html: 'Gone page' }]);
	});

	it('turns a file with no upload into a paragraph of its name, its caption after it', () => {
		// catches: a block whose file failed dropped whole, or kept with a placeholder `src`
		const out = resolvePlan(
			page([{ type: 'pdf', indent: 2, src: fileRef('docs/r.pdf'), name: 'Report <1>.pdf', html: '<i>cap</i>' }]),
			() => undefined,
			() => undefined
		);
		expect(out.blocks).toEqual([
			{ type: 'p', indent: 2, html: 'Report &lt;1&gt;.pdf' },
			{ type: 'p', indent: 2, html: '<i>cap</i>' }
		]);
	});

	it('resolves mentions in table cells and leaves the plan it was given as it was', () => {
		// catches: cells skipped; the caller's page mutated in place (a retried page written with stale ids)
		const plan = page([
			{ type: 'table', indent: 0, table: { hrow: true, cols: [{}], rows: [{ cells: [{ html: mentionHtml('r', 'Row') }] }] } }
		]);
		const before = JSON.stringify(plan);
		const out = resolvePlan(plan, () => 'id-r', () => undefined);
		expect(out.blocks[0]?.table?.rows[0]?.cells[0]?.html).toBe('<a href="#p/id-r" data-page="id-r">Row</a>');
		expect(JSON.stringify(plan)).toBe(before);
		expect(out.tags).toEqual(['a']);
	});

	it('reads back what a placeholder names, and nothing from other text', () => {
		// catches: `readRef` matching a placeholder inside longer text, or decoding the key wrong
		expect(readRef(pageRef('a/b c'))).toEqual({ kind: 'page', name: 'a/b c' });
		expect(readRef(fileRef('x.png'))).toEqual({ kind: 'file', name: 'x.png' });
		expect(readRef('x' + pageRef('a'))).toBeNull();
		expect(readRef('asset:00')).toBeNull();
	});
});

describe('paths', () => {
	it('reads a relative address from its folder: decoded, climbing, without query or fragment', () => {
		// catches: `%20` left encoded, `..` not climbing, a `#heading` kept in the path
		expect(importPath('A/B', '../C%20D/e.md#top')).toBe('A/C D/e.md');
		expect(importPath('', './x.png?v=1')).toBe('x.png');
		expect(importPath('A', 'bad%zz.md')).toBe('A/bad%zz.md');
	});

	it('tells an address inside the import from a web, root or fragment one', () => {
		// catches: `https:`, `/p/…` or `#x` taken for a file of the import
		expect(isRelative('note.md')).toBe(true);
		expect(isRelative('../a.png')).toBe(true);
		expect(['https://x.y', 'mailto:a@b', '#top', '/p/1', '//cdn/x', '']).toEqual(
			['https://x.y', 'mailto:a@b', '#top', '/p/1', '//cdn/x', ''].filter((h) => !isRelative(h))
		);
	});

	it('writes a relative address importPath reads back', () => {
		// catches: a segment left unencoded or a `..` too many
		expect(importPath('A/B', relHref('A/B', 'A/C (1)/d e.md'))).toBe('A/C (1)/d e.md');
		expect(importPath('', relHref('', 'x/y.md'))).toBe('x/y.md');
	});

	it('carries a path through a picture address, parentheses and all', () => {
		// catches: `(` or `)` left in the address, which ends a Markdown image early
		const url = pictureUrl('a (1)/b!.png');
		expect(url).not.toMatch(/[()!]/);
		expect(pictureOf(url)).toEqual({ path: 'a (1)/b!.png', words: '' });
		expect(pictureOf(pictureUrl('a?.png', 'what (is) it?'))).toEqual({ path: 'a?.png', words: 'what (is) it?' });
		expect(pictureOf('https://example.com/a.png')).toBeNull();
	});
});
