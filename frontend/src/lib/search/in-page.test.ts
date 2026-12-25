/**
 * The in-page search's pure core (offidia's search.js:163-178): the text of a block the words are
 * looked for in, the fold, the blocks a query keeps, and the marked window a hit shows. Each test
 * names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { CommentThread } from '#lib/api/generated';
import type { BlockView } from '#lib/editor/model/schema';
import { blockText, fold, inPageCommentHits, inPageHits, inPageSnippet } from './in-page';

/** A paragraph block carrying this html. */
function para(id: string, html: string): BlockView {
	return { id, type: 'p', pos: '', indent: 0, html };
}

describe('blockText', () => {
	it('reads the text a reader sees: the html plain, a code block its own, a file its name, the hidden nothing', () => {
		// Mutation caught: hidden text searched; a file's name missed.
		expect(blockText(para('a', 'a <b>b</b><br>c'))).toBe('a b\nc');
		// A code block's text is its html's plain text — the one the model carries under `text`.
		expect(blockText({ id: 'c', type: 'code', pos: '', indent: 0, text: 'plain code' })).toBe('plain code');
		expect(blockText({ id: 'f', type: 'file', pos: '', indent: 0, name: 'report.pdf' })).toBe('report.pdf');
		expect(blockText({ id: 'd', type: 'divider', pos: '', indent: 0 })).toBe('');
		expect(blockText({ id: 'i', type: 'image', pos: '', indent: 0 })).toBe('');
		expect(blockText({ id: 'g', type: 'page', pos: '', indent: 0 })).toBe('');
	});

	it('reads captions as the server\'s index does: an image its caption, a file its name, a space, its caption', () => {
		// Mutation caught: an image's caption skipped (the server finds it, the page does not); a file's
		// caption skipped, put before its name, or joined without the space; a space left over when the
		// name or the caption is empty.
		const image: BlockView = { id: 'i', type: 'image', pos: '', indent: 0, html: 'A <b>red</b> barn' };
		expect(blockText(image)).toBe('A red barn');
		expect(inPageHits([image], 'barn').map((one) => one.blockId)).toEqual(['i']);
		const file = (name: string, html: string): BlockView => ({ id: 'f', type: 'file', pos: '', indent: 0, name, html });
		expect(blockText(file('report.pdf', 'Q3 <i>numbers</i>'))).toBe('report.pdf Q3 numbers');
		expect(blockText(file('report.pdf', ''))).toBe('report.pdf');
		expect(blockText(file('', 'only the caption'))).toBe('only the caption');
		expect(inPageHits([file('report.pdf', 'Q3 numbers')], 'pdf numbers').map((one) => one.blockId)).toEqual(['f']);
	});

	it('reads the new blocks as the server\'s index does: an equation its TeX, the media as a file, a bookmark and an embed their fields', () => {
		// Mutation caught: an equation's text missed (it is plain, under `text`); a medium's name skipped; a
		// bookmark's description or address skipped or read in another order; an embed's address skipped; an empty
		// part joined with an extra space — each a page hit the server's search finds and this one misses, or the
		// other way round.
		const view = (type: BlockView['type'], over: Partial<BlockView>): BlockView => ({ id: type, type, pos: '', indent: 0, ...over });
		expect(blockText(view('equation', { text: 'e^{i\\pi} + 1 = 0' }))).toBe('e^{i\\pi} + 1 = 0');
		for (const type of ['video', 'audio', 'pdf'] as const) {
			expect(blockText(view(type, { name: `${type}.bin`, html: '<i>seen</i>' }))).toBe(`${type}.bin seen`);
		}
		expect(blockText(view('bookmark', { name: 'Example', desc: '', src: 'https://example.com/', html: 'mine' }))).toBe(
			'Example https://example.com/ mine'
		);
		expect(blockText(view('bookmark', { name: 'X', desc: 'About', src: 'https://x.org/' }))).toBe('X About https://x.org/');
		expect(blockText(view('embed', { src: 'https://example.com/map', html: 'a map' }))).toBe('https://example.com/map a map');
	});

	it('a table of contents is not searched', () => {
		// Mutation caught: the hidden text a paragraph turned into a toc keeps searched, a hit on nothing shown.
		const toc: BlockView = { id: 't', type: 'toc', pos: '', indent: 0, html: 'hidden words' };
		expect(blockText(toc)).toBe('');
		expect(inPageHits([toc], 'hidden')).toEqual([]);
	});

	it('a breadcrumb is not searched', () => {
		// Mutation caught: the hidden text a paragraph turned into a breadcrumb keeps searched, a hit on nothing shown.
		const crumb: BlockView = { id: 'b', type: 'breadcrumb', pos: '', indent: 0, html: 'hidden words' };
		expect(blockText(crumb)).toBe('');
		expect(inPageHits([crumb], 'hidden')).toEqual([]);
	});
});

describe('fold', () => {
	it('lower cases per code point, ё as е, and keeps a code point whose lower case is longer', () => {
		// Mutation caught: positions shifted by a longer lower case.
		expect(fold('ЁЛКА İx')).toBe('елка İx');
	});
});

describe('inPageHits', () => {
	it('keeps the blocks holding every word, in page order, and none for no word', () => {
		// Mutation caught: any word instead of every word; the order.
		const blocks = [para('b1', 'Редактор заметок'), para('b2', 'заметки'), para('b3', 'другое')];
		expect(inPageHits(blocks, 'замет ред').map((one) => one.blockId)).toEqual(['b1']);
		expect(inPageHits(blocks, 'ЗАМЕТ').map((one) => one.blockId)).toEqual(['b1', 'b2']);
		expect(inPageHits(blocks, '')).toEqual([]);
	});
});

describe('inPageSnippet', () => {
	it('windows around the first hit over code points, and merges overlapping marks', () => {
		// Mutation caught: the window counted in UTF-16; overlaps not merged.
		const text = 'x'.repeat(100) + ' needle ' + 'y'.repeat(200);
		expect(inPageSnippet(text, ['needle'])).toEqual([
			{ text: '…' + 'x'.repeat(23) + ' ', hit: false },
			{ text: 'needle', hit: true },
			{ text: ' ' + 'y'.repeat(83) + '…', hit: false }
		]);
		expect(inPageSnippet('abc def', ['ab', 'bc'])).toEqual([
			{ text: 'abc', hit: true },
			{ text: ' def', hit: false }
		]);
	});
});

describe('inPageCommentHits', () => {
	/** A thread of comments, each `[id, body]`, every mention naming Ann. */
	function thread(id: string, bodies: Array<[string, string]>): CommentThread {
		return {
			id,
			comments: bodies.map(([commentId, body]) => ({
				id: commentId,
				author: { id: 'm1', name: 'Ada' },
				body,
				mentions: [{ id: 'u1', name: 'Ann' }],
				created_at: '2026-12-17T08:00:00.000Z'
			}))
		};
	}

	it('keeps each comment holding every word, read as it shows, in the order of the threads', () => {
		// Mutation caught: a thread's comments joined (words found across two comments); the mention read as its id, so
		// the name is not found and the id is; the threads' order lost; a blank query keeping everything.
		const threads = [
			thread('t1', [
				['c1', 'ask @[u1] about the plan'],
				['c2', 'plan only']
			]),
			thread('t2', [['c3', 'the plan, said Ann']])
		];
		const hits = inPageCommentHits(threads, 'plan ann');
		expect(hits.map((one) => [one.threadId, one.commentId])).toEqual([
			['t1', 'c1'],
			['t2', 'c3']
		]);
		expect(hits[0]?.snippet.map((part) => part.text).join('')).toBe('ask @Ann about the plan');
		expect(inPageCommentHits(threads, 'u1')).toEqual([]);
		expect(inPageCommentHits(threads, '  ')).toEqual([]);
	});
});
