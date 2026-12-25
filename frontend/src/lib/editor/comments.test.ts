/** What the editor reads off a block's threads (D-035): the addresses in a comment's text, and the badge's number. */
import { describe, expect, it } from 'vitest';

import { blockThreads, linkParts, openCount, openTexts, threadOf } from './comments';
import type { ThreadView } from './comments';

/** A thread on block `b` holding `n` comments. */
function thread(n: number, extra: Partial<ThreadView> = {}): ThreadView {
	const comments = Array.from({ length: n }, (_, i) => ({
		id: `c${i}`,
		authorId: 'u-1',
		author: 'U',
		body: `comment ${i}`,
		createdAt: '2026-12-20T10:00:00.000Z',
		editedAt: null
	}));
	return { id: `t${n}`, blockId: 'b', quote: null, resolved: null, comments, ...extra };
}

/** The parts joined: what the body read before it was cut. */
const joined = (parts: { text: string }[]): string => parts.map((part) => part.text).join('');

describe("a comment's text", () => {
	it('cuts the addresses out of a comment and loses nothing', () => {
		// Mutations caught: the full stop taken into the address; another scheme made clickable.
		const sentence = 'see https://a.b/c?d=1.';
		expect(linkParts(sentence)).toEqual([
			{ text: 'see ' },
			{ text: 'https://a.b/c?d=1', href: 'https://a.b/c?d=1' },
			{ text: '.' }
		]);

		const bracketed = '(https://a.b/x_(y))';
		expect(linkParts(bracketed)).toEqual([
			{ text: '(' },
			{ text: 'https://a.b/x_(y)', href: 'https://a.b/x_(y)' },
			{ text: ')' }
		]);

		const two = 'http://one.example https://two.example/p';
		expect(linkParts(two)).toEqual([
			{ text: 'http://one.example', href: 'http://one.example' },
			{ text: ' ' },
			{ text: 'https://two.example/p', href: 'https://two.example/p' }
		]);

		const others = 'javascript:alert(1) and www.a.b';
		expect(linkParts(others)).toEqual([{ text: others }]);

		for (const body of [sentence, bracketed, two, others, 'line one\nhttps://x.y/z, line two', '']) {
			expect(joined(linkParts(body))).toBe(body);
			expect(linkParts(body).every((part) => part.href === undefined || /^https?:\/\//.test(part.href))).toBe(true);
		}
	});
});

describe("a block's badge", () => {
	it('counts the comments of open threads only', () => {
		// Mutations caught: threads counted instead of comments; resolved ones counted.
		const threads = [
			thread(2),
			thread(1),
			thread(3, { resolved: { at: '2026-12-21T10:00:00.000Z', by: 'U' } }),
			thread(4, { quote: 'the selected words' })
		];
		expect(openCount(threads)).toBe(3);
		expect(openCount([])).toBe(0);
		expect(openCount(undefined)).toBe(0);
	});
});

describe('the threads about a text', () => {
	it('tells the threads about a text apart', () => {
		// Mutations caught: a resolved thread lit; a block's popover without its *Add* field because of a thread about
		// its text.
		const resolved = { at: '2026-12-21T10:00:00.000Z', by: 'U' };
		const onBlock = thread(1, { id: 'on-block' });
		const openQuoted = thread(1, { id: 'open-quoted', quote: 'some words' });
		const doneQuoted = thread(1, { id: 'done-quoted', quote: 'other words', resolved });
		const doneOnBlock = thread(1, { id: 'done-block', resolved });
		const elsewhere = thread(2, { id: 'elsewhere', blockId: 'c', quote: 'far words' });
		const threads = new Map([
			['b', [onBlock, openQuoted, doneQuoted, doneOnBlock]],
			['c', [elsewhere]]
		]);

		expect([...openTexts(threads)].sort()).toEqual(['elsewhere', 'open-quoted']);
		expect(openTexts(new Map()).size).toBe(0);

		expect(blockThreads(threads.get('b')).map((one) => one.id)).toEqual(['on-block', 'done-quoted', 'done-block']);
		expect(blockThreads([openQuoted])).toEqual([]); // the block's popover then offers its *Add* field
		expect(blockThreads(undefined)).toEqual([]);

		expect(threadOf(threads, 'elsewhere')).toBe(elsewhere);
		expect(threadOf(threads, 'done-quoted')).toBe(doneQuoted);
		expect(threadOf(threads, 'none')).toBeUndefined();
	});
});
