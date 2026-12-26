// The gallery's model (D-062): how many cards stand in a line, the lines they are cut into, the arrows' walk over them,
// and what each card previews.

import { describe, expect, it } from 'vitest';

import { cardColumns, cardPreview, galleryLines, keyAt, placeOf, walk } from './gallery';
import type { GalleryLine } from './gallery';
import type { Group } from './group';
import { database, prop, row } from './test-rows';
import { NO_COVER } from './types';
import type { Row, View } from './types';
import { viewLines } from './ui/lines';

const ASSET = 'asset:' + 'ab'.repeat(32);

function gallery(over: Partial<View> = {}): View {
	return { id: 'g', name: '', kind: 'gallery', columns: [], hideEmpty: false, filter: null, sorts: [], ...over };
}

/** The keys of each line's stops: a heading's own, a line of cards' cards'. */
function shape(lines: readonly GalleryLine[]): string[][] {
	return lines.map((line) => (line.kind === 'cards' ? line.cards.map((c) => c.key) : [line.key]));
}

describe('cardColumns', () => {
	// Mutation: the gap left out of the fit, a width too narrow answering 0 columns, the sizes swapped.
	it('fits as many cards as their narrowest allows, one at least', () => {
		expect(cardColumns(220, undefined)).toBe(1);
		expect(cardColumns(453, undefined)).toBe(1);
		expect(cardColumns(454, undefined)).toBe(2);
		expect(cardColumns(1000, 'small')).toBe(5);
		expect(cardColumns(1000, 'large')).toBe(3);
		expect(cardColumns(1000, undefined)).toBe(4);
		expect(cardColumns(300, 'large')).toBe(1);
		expect(cardColumns(0, undefined)).toBe(1);
	});
});

describe('galleryLines', () => {
	const rows: Row[] = ['a', 'b', 'c', 'd', 'e'].map((id) => row(id));

	// Mutation: *+ New* not last, a line holding more cards than the columns, the empty view's words dropped.
	it('cuts the cards into lines of the columns, *+ New* last', () => {
		const flat = viewLines(rows, [], new Set(), { add: true, groupFoot: false, foot: false }, new Map());
		expect(shape(galleryLines(flat, 2, new Map()))).toEqual([['r:a', 'r:b'], ['r:c', 'r:d'], ['r:e', 'add']]);
		const none = viewLines([], [], new Set(), { add: true, groupFoot: false, foot: false }, new Map());
		expect(shape(galleryLines(none, 3, new Map()))).toEqual([['empty'], ['add']]);
	});

	// Mutation: a group's cards run on in the line of the group before, a folded group's cards drawn, the cache not kept.
	it('starts each group on a line of its own and keeps a line while its cards are the same', () => {
		const groups: Group[] = [
			{ key: 'x', of: { kind: 'none' }, label: '', path: ['x'], rows: rows.slice(0, 3) },
			{ key: 'y', of: { kind: 'none' }, label: '', path: ['y'], rows: rows.slice(3) },
			{ key: 'z', of: { kind: 'none' }, label: '', path: ['z'], rows: [] }
		];
		const cache = new Map();
		const flat = viewLines(rows, groups, new Set(['z']), { add: true, groupFoot: false, foot: false }, new Map());
		const first = galleryLines(flat, 3, cache);
		expect(shape(first)).toEqual([['h:x'], ['g:x:r:a', 'g:x:r:b', 'g:x:r:c'], ['a:x'], ['h:y'], ['g:y:r:d', 'g:y:r:e', 'a:y'], ['h:z']]);
		const again = galleryLines(flat, 3, cache);
		expect(again[1]).toBe(first[1]);
	});
});

describe('walk', () => {
	const rows: Row[] = ['a', 'b', 'c', 'd', 'e'].map((id) => row(id));
	const groups: Group[] = [
		{ key: 'x', of: { kind: 'none' }, label: '', path: ['x'], rows: rows.slice(0, 3) },
		{ key: 'y', of: { kind: 'none' }, label: '', path: ['y'], rows: rows.slice(3) }
	];
	const lines = galleryLines(viewLines(rows, groups, new Set(), { add: false, groupFoot: false, foot: false }, new Map()), 2, new Map());
	const go = (from: string, key: Parameters<typeof walk>[2], page?: number): string | undefined => {
		const at = placeOf(lines, from);
		const to = at === undefined ? undefined : walk(lines, at, key, page);
		return to === undefined ? undefined : keyAt(lines, to);
	};

	// Mutation: ← → stopping at a line's end, ↓ ↑ not keeping the column or not falling back to a shorter line's last
	// card, a heading skipped, Home and End not the first and last stops, a page not as many lines.
	it('walks the cards as they are laid out, in two directions', () => {
		expect(shape(lines)).toEqual([['h:x'], ['g:x:r:a', 'g:x:r:b'], ['g:x:r:c'], ['h:y'], ['g:y:r:d', 'g:y:r:e']]);
		expect(go('g:x:r:a', 'ArrowRight')).toBe('g:x:r:b');
		expect(go('g:x:r:b', 'ArrowRight')).toBe('g:x:r:c');
		expect(go('g:x:r:c', 'ArrowLeft')).toBe('g:x:r:b');
		expect(go('g:x:r:b', 'ArrowDown')).toBe('g:x:r:c');
		expect(go('g:x:r:c', 'ArrowDown')).toBe('h:y');
		expect(go('h:y', 'ArrowDown')).toBe('g:y:r:d');
		expect(go('g:y:r:e', 'ArrowUp')).toBe('h:y');
		expect(go('g:x:r:b', 'ArrowUp')).toBe('h:x');
		expect(go('h:x', 'ArrowUp')).toBeUndefined();
		expect(go('g:y:r:e', 'ArrowRight')).toBeUndefined();
		expect(go('g:x:r:c', 'Home')).toBe('h:x');
		expect(go('g:x:r:a', 'End')).toBe('g:y:r:e');
		expect(go('g:x:r:b', 'PageDown', 3)).toBe('g:y:r:e');
		expect(go('g:y:r:d', 'PageUp', 2)).toBe('g:x:r:c');
	});
});

describe('cardPreview', () => {
	const files = prop('f', 'files');
	const db = database([files]);
	const picture = { files: [{ src: ASSET, name: 'a.png', type: 'image/png', size: 1 }] };
	const paper = { files: [{ src: ASSET, name: 'a.pdf', type: 'application/pdf', size: 1 }] };

	// Mutation: `none` showing a preview, a files cover asking the page or showing a file that is no picture, the first
	// picture of the value not taken.
	it('under a files property, shows its first picture, else the box; under none, nothing', () => {
		const view = gallery({ cover: 'f' });
		expect(cardPreview(db, gallery({ cover: NO_COVER }), row('a', { f: picture }), { text: 'x' })).toEqual({ kind: 'none' });
		expect(cardPreview(db, view, row('a', { f: { files: [...paper.files, ...picture.files] } }), { text: 'page' })).toEqual({
			kind: 'picture',
			url: '/v1/assets/' + 'ab'.repeat(32),
			pos: 50,
			text: ''
		});
		expect(cardPreview(db, view, row('a', { f: paper }), { text: 'page' })).toEqual({ kind: 'box' });
		expect(cardPreview(db, view, row('a'), undefined)).toEqual({ kind: 'box' });
	});

	// Mutation: the cover not before the picture, its position dropped, a preset drawn as a picture, an unknown preset
	// or a `data:` cover shown, the text not kept for a picture that fails, an empty text shown as text, a preview
	// waited for.
	it("shows the page's own: its cover with its position, else its first picture, else its text, else the box", () => {
		const view = gallery();
		const a = row('a');
		expect(cardPreview(db, view, a, undefined)).toEqual({ kind: 'box' });
		expect(cardPreview(db, view, a, { cover: ASSET, cover_pos: 20, image: 'https://x.test/i.png', text: 'hi' })).toEqual({
			kind: 'picture',
			url: '/v1/assets/' + 'ab'.repeat(32),
			pos: 20,
			text: 'hi'
		});
		expect(cardPreview(db, view, a, { cover: 'preset:sunrise', image: ASSET, text: '' })).toEqual({
			kind: 'fill',
			background: 'linear-gradient(120deg,#f6d365,#fda085)'
		});
		expect(cardPreview(db, view, a, { cover: 'preset:nothing', image: 'https://x.test/i.png', text: 'hi' })).toEqual({
			kind: 'picture',
			url: 'https://x.test/i.png',
			pos: 50,
			text: 'hi'
		});
		expect(cardPreview(db, view, a, { cover: 'data:image/png;base64,AA', text: 'one\ntwo' })).toEqual({ kind: 'text', text: 'one\ntwo' });
		expect(cardPreview(db, view, a, { text: '' })).toEqual({ kind: 'box' });
	});
});
