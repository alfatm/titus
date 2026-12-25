/**
 * The client project (see `vitest.config.ts`): a comment typed and not sent, kept in this browser's `localStorage` —
 * read back by the next view of the page as a reload or a new tab would, the member's alone, its named members still
 * named, following its thread to another page, kept in memory alone while the storage throws or no member is
 * known, and heard by the other tabs of the page without losing what is typed here. A fresh tab is a fresh import of the modules, whose label registry is then empty. Each test names in a
 * comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { commentDrafts, KEEP_DAYS, PageDrafts } from './comment-drafts.svelte';

/** The keys this browser holds, sorted. */
function keys(): string[] {
	return Object.keys(localStorage).sort();
}

afterEach(() => {
	localStorage.clear();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

/** Another tab of the page wrote `field`: the `storage` event it fires in this one, with what the storage holds now. */
function heard(member: string, page: string, field: string): void {
	const key = `titus:comment-draft:${member}:${page}:${field}`;
	window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }));
}

/** A comment field of this tab, holding the focus. */
function focusedField(): HTMLTextAreaElement {
	const box = document.createElement('textarea');
	box.className = 'cm-input';
	document.body.append(box);
	box.focus();
	return box;
}

/** The waiting changes taken: the focus has let go and settled. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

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

	it("two tabs of one page hear each other's drafts", () => {
		// Mutations caught: no `storage` event read (a reply sent in one tab would still show in the other, and its next
		// keystroke there keep it again); another page's or member's key taken in; a draft typed there not shown here.
		const here = commentDrafts('ada', 'p1');
		here.set('thread:t1', 'half a reply');
		const there = commentDrafts('ada', 'p1');
		there.close();
		expect(there.get('thread:t1')).toBe('half a reply');

		there.delete('thread:t1');
		heard('ada', 'p1', 'thread:t1');
		expect(here.get('thread:t1')).toBeUndefined();

		there.set('page', 'typed there');
		heard('ada', 'p1', 'page');
		expect(here.get('page')).toBe('typed there');

		const elsewhere = commentDrafts('ada', 'p2');
		elsewhere.close();
		elsewhere.set('page', 'about p2');
		heard('ada', 'p2', 'page');
		const ben = commentDrafts('ben', 'p1');
		ben.close();
		ben.set('page', "Ben's");
		heard('ben', 'p1', 'page');
		expect(here.get('page')).toBe('typed there');
		here.close();
	});

	it('what is typed here is never lost to another tab', async () => {
		// Mutations caught: another tab's change taken while a field here holds the focus (the text under the caret would
		// change or vanish); a field typed in here since taken over by the older change there; the waiting changes never
		// taken once the focus lets go.
		const here = commentDrafts('ada', 'p1');
		const there = commentDrafts('ada', 'p1');
		there.close();
		there.set('page', 'theirs');
		here.set('page', 'mine'); // typed here after the other tab, before its event came
		heard('ada', 'p1', 'page');
		expect(here.get('page')).toBe('mine');

		const box = focusedField();
		box.value = 'mine'; // the field shows its draft
		there.delete('page');
		heard('ada', 'p1', 'page');
		expect(here.get('page')).toBe('mine');
		here.set('page', 'mine, typed on');
		box.blur();
		await settled();
		expect(here.get('page')).toBe('mine, typed on');
		here.close();
	});

	it("a focused field holds back the other tab's change to its own draft only", async () => {
		// Mutations caught: every change of the page's drafts held while any field holds the focus (a field the member is
		// not in catching up only once the focus leaves); the focused field's own change taken under the caret; a field
		// focused and not typed in yet not told by its text.
		const here = commentDrafts('ada', 'p1');
		const there = commentDrafts('ada', 'p1');
		there.close();
		const box = focusedField();
		here.set('page', 'mine'); // typed in the focused field
		there.set('page', 'theirs');
		heard('ada', 'p1', 'page');
		there.set('thread:t1', 'from there');
		heard('ada', 'p1', 'thread:t1');
		expect(here.get('page')).toBe('mine');
		expect(here.get('thread:t1')).toBe('from there'); // at once

		const other = focusedField(); // another field, not typed in yet, showing the reply's draft
		other.value = 'from there';
		there.set('thread:t1', 'from there, on');
		heard('ada', 'p1', 'thread:t1');
		there.set('edit:c1', 'an edit');
		heard('ada', 'p1', 'edit:c1');
		expect(here.get('thread:t1')).toBe('from there');
		expect(here.get('edit:c1')).toBe('an edit');
		other.blur();
		await settled();
		expect(here.get('thread:t1')).toBe('from there, on');
		expect(here.get('page')).toBe('theirs'); // nothing typed here since its change
		here.close();
	});

	it(`a draft not typed in for ${KEEP_DAYS} days goes at the next read, whoever's; one with no moment stays`, () => {
		// Mutations caught: old drafts never swept (a deleted thread's or a purged page's draft kept for good); only the
		// reader's own swept; a draft with no moment taken for an old one; a fresh one swept; no moment written on `set`.
		const day = 24 * 60 * 60_000;
		const put = (key: string, at?: number): void =>
			localStorage.setItem(`titus:comment-draft:${key}`, JSON.stringify({ body: 'x', mentions: [], at }));
		put('ada:p9:thread:t9', Date.now() - (KEEP_DAYS + 1) * day);
		put('ben:p8:page', Date.now() - (KEEP_DAYS + 1) * day);
		put('ben:p8:thread:t8', Date.now() - (KEEP_DAYS - 1) * day);
		put('ada:p7:page');
		const drafts = commentDrafts('ada', 'p1');
		drafts.set('page', 'fresh');
		expect(keys()).toEqual([
			'titus:comment-draft:ada:p1:page',
			'titus:comment-draft:ada:p7:page',
			'titus:comment-draft:ben:p8:thread:t8'
		]);
		const kept = JSON.parse(localStorage.getItem('titus:comment-draft:ada:p1:page') ?? '{}') as { at?: number };
		expect(typeof kept.at).toBe('number');
		drafts.close();
	});

	it('a page left hears the other tabs no more', () => {
		// Mutation caught: the listener left behind when the view goes or the member changes (a closed page's map
		// written to, the listeners piling up with every page opened).
		const page = new PageDrafts('p1');
		page.follow('ada');
		const first = page.map;
		page.follow('ben');
		const there = commentDrafts('ada', 'p1');
		there.close();
		there.set('page', 'typed there');
		heard('ada', 'p1', 'page');
		expect(first.get('page')).toBeUndefined();

		page.close();
		const bens = commentDrafts('ben', 'p1');
		bens.close();
		bens.set('page', 'Ben typed there');
		heard('ben', 'p1', 'page');
		expect(page.map.get('page')).toBeUndefined();
	});
});
