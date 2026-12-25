/**
 * What a table of contents lists (client project): `tocEntries` over a page's blocks, and `tocTouched`, which keeps
 * the block from recomputing on a change that cannot touch its list. Each test names in a comment the mutation it
 * catches.
 */
import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { PageModel } from './model/page';
import type { BlockView } from './model/schema';
import { tocEntries, tocTouched } from './toc';

/** A block as the model shows one, at `indent`. */
function view(id: string, type: BlockView['type'], html: string, extra: Partial<BlockView> = {}): BlockView {
	return { id, type, pos: id, indent: 0, html, ...extra };
}

describe('tocEntries', () => {
	it('the headings with text, in page order', () => {
		// Mutation caught: a folded heading, or a toggle heading, dropped; an empty heading listed; the depth taken
		// from the level alone (a page of h2 and h3 would stand one level in); a line break kept in the text.
		const blocks: BlockView[] = [
			view('a', 'h1', 'One'),
			view('t', 'h2', 'Two', { toggle: true, open: false }),
			view('b', 'h3', 'Three', { indent: 1 }),
			view('e', 'h2', ''),
			view('p', 'p', 'A paragraph'),
			view('c', 'h2', ' a<br>  b ')
		];
		expect(tocEntries(blocks)).toEqual([
			{ id: 'a', level: 1, depth: 0, text: 'One' },
			{ id: 't', level: 2, depth: 1, text: 'Two' },
			{ id: 'b', level: 3, depth: 2, text: 'Three' },
			{ id: 'c', level: 2, depth: 1, text: 'a b' }
		]);
		const lower: BlockView[] = [view('x', 'h2', 'Two'), view('y', 'h3', 'Three')];
		expect(tocEntries(lower).map((one) => one.depth)).toEqual([0, 1]);
	});
});

describe('tocTouched', () => {
	it('what can change the list', () => {
		// Mutation caught: true for every change (the list recomputed at each keystroke in a paragraph); a heading
		// turned into a paragraph, or removed, missed (its link would stay).
		const model = new PageModel(new Y.Doc());
		const [h, p] = model.insert({}, [
			{ type: 'h1', html: 'Head', indent: 0 },
			{ type: 'p', html: 'Text', indent: 0 }
		]) as [string, string];
		const listed = tocEntries(model.blocks());

		model.setText(p, 'Text typed');
		expect(tocTouched(model, new Set([p]), listed)).toBe(false);

		model.setText(h, 'Head typed');
		expect(tocTouched(model, new Set([h]), listed)).toBe(true);

		model.convert(p, 'h1');
		expect(tocTouched(model, new Set([p]), listed)).toBe(true);

		model.convert(h, 'p');
		expect(tocTouched(model, new Set([h]), listed)).toBe(true);
		model.convert(h, 'h1');

		model.remove([h]);
		expect(tocTouched(model, new Set([h]), listed)).toBe(true);
	});
});
