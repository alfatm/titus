import { afterEach, describe, expect, it, vi } from 'vitest';
import { JUMP_TTL_MS } from '#lib/editor/block-jump.svelte';
import { requestTitleSelect, takeTitleSelect } from './title-select';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('title-select', () => {
	it('a request is taken once, by its own page only', () => {
		// Mutations caught: a request taken twice (the title selected again on a later visit to the page);
		// another page taking it (or spending it, so its own page never gets it).
		requestTitleSelect('a');
		expect(takeTitleSelect('b')).toBe(false);
		expect(takeTitleSelect('a')).toBe(true);
		expect(takeTitleSelect('a')).toBe(false);
	});

	it('a request past the budget is dropped', () => {
		// Mutation caught: the age never checked, so a page that never opened has its title selected on
		// the next visit, however much later.
		const now = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(now);
		requestTitleSelect('a');
		vi.spyOn(Date, 'now').mockReturnValue(now + JUMP_TTL_MS + 1);
		expect(takeTitleSelect('a')).toBe(false);
	});
});
