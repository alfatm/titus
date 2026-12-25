/**
 * The client project (see `vitest.config.ts`): a comment typed and not sent, kept in this browser's `localStorage` —
 * read back by the next view of the page as a reload or a new tab would, the member's alone, its named members still
 * named, following its thread to another page, and kept in memory alone while the storage throws or no member is
 * known. A fresh tab is a fresh import of the modules, whose label registry is then empty. Each test names in a
 * comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { commentDrafts, PageDrafts } from './comment-drafts.svelte';

/** The keys this browser holds, sorted. */
function keys(): string[] {
	return Object.keys(localStorage).sort();
}

afterEach(() => {
	localStorage.clear();
	vi.restoreAllMocks();
});

describe('comment drafts', () => {
	it('a draft outlives the view, the member\'s alone, and goes once sent', () => {
		// Mutations caught: nothing written through on `set` (a reload loses the draft); one key for the whole page (two
		// tabs would overwrite each other's other fields); the member left out of the key (Ben would read Ada's draft);
		// `delete` not taking the key back (a sent comment would come back at the next visit).
		const drafts = commentDrafts('ada', 'p1');
		drafts.set('page', 'half a thought');
		drafts.set('thread:t1', 'half a reply');
		expect(keys()).toEqual(['titus:comment-draft:ada:p1:page', 'titus:comment-draft:ada:p1:thread:t1']);

		const again = commentDrafts('ada', 'p1');
		expect(again.get('page')).toBe('half a thought');
		expect(again.get('thread:t1')).toBe('half a reply');
		expect(commentDrafts('ben', 'p1').get('page')).toBeUndefined();
		expect(commentDrafts('ada', 'p2').get('page')).toBeUndefined();

		again.delete('page');
		expect(keys()).toEqual(['titus:comment-draft:ada:p1:thread:t1']);
		expect(commentDrafts('ada', 'p1').get('page')).toBeUndefined();
	});

	it('a member named in a draft is still named in a fresh tab', async () => {
		// Mutations caught: the field's text kept as shown (`@Ada` read back in a tab that never made the label would go
		// out as plain text and tell nobody); the names not kept beside the ids (the draft would read `@[u-ada]`, or wait
		// for the member list).
		const mentions = await import('#lib/editor/comment-mentions');
		const label = mentions.labelFor({ id: 'u-ada', name: 'Ada' });
		commentDrafts('ben', 'p1').set('text', `ask ${label} first`);

		vi.resetModules();
		const fresh = await import('#lib/editor/comment-mentions');
		const store = await import('./comment-drafts.svelte');
		expect(fresh.toBody('ask @Ada first')).toBe('ask @Ada first');
		const read = store.commentDrafts('ben', 'p1').get('text');
		expect(read).toBe('ask @Ada first');
		expect(fresh.toBody(read ?? '')).toBe('ask @[u-ada] first');
	});

	it('a reply follows its thread to another page, and is kept there alone once typed in', () => {
		// Mutations caught: only the page's own keys read (a reply half typed before its block moved would stay out of
		// sight under the old page); every field followed (the old page's new-thread field would show on another page);
		// the old key left behind once typed in here (the draft would come back on the old page).
		const source = commentDrafts('ada', 'p1');
		source.set('thread:t1', 'half a reply');
		source.set('page', 'about p1');
		const target = commentDrafts('ada', 'p2');
		expect(target.get('thread:t1')).toBe('half a reply');
		expect(target.get('page')).toBeUndefined();

		target.set('thread:t1', 'half a reply, and more');
		expect(keys()).toEqual(['titus:comment-draft:ada:p1:page', 'titus:comment-draft:ada:p2:thread:t1']);
	});

	it('a storage that throws leaves the drafts in memory', () => {
		// Mutation caught: a throwing `setItem` or `getItem` let through (the keystroke, or the page's opening, would
		// fail and what was typed be lost).
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('full', 'QuotaExceededError');
		});
		vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
			throw new DOMException('forbidden', 'SecurityError');
		});
		const drafts = commentDrafts('ada', 'p1');
		drafts.set('page', 'still here');
		expect(drafts.get('page')).toBe('still here');
		expect(drafts.delete('page')).toBe(true);
	});

	it('what is typed before the member is known is theirs once they are, and nobody else\'s', () => {
		// Mutations caught: a draft kept under no member (`titus:comment-draft:null:…`); what was typed meanwhile dropped
		// when the member arrives; the drafts handed on to the next member signed in.
		const page = new PageDrafts('p1');
		page.map.set('page', 'typed early');
		expect(keys()).toEqual([]);

		page.follow('ada');
		expect(page.map.get('page')).toBe('typed early');
		expect(keys()).toEqual(['titus:comment-draft:ada:p1:page']);

		page.follow(null);
		expect(page.map.get('page')).toBeUndefined();
		page.follow('ben');
		expect(page.map.get('page')).toBeUndefined();
		expect(keys()).toEqual(['titus:comment-draft:ada:p1:page']);
		page.follow('ada');
		expect(page.map.get('page')).toBe('typed early');
	});

	it('a draft kept before is not lost under what is typed before the member is known', () => {
		// Mutation caught: the text typed meanwhile written over the kept draft of the same field.
		commentDrafts('ada', 'p1').set('page', 'from yesterday');
		const page = new PageDrafts('p1');
		page.map.set('page', 'typed early');
		page.follow('ada');
		expect(page.map.get('page')).toBe('from yesterday\ntyped early');
	});
});
