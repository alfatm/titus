/**
 * The registry of open pages: whether any of them holds an edit the server has not stored, and who hears
 * about the member signing in again. Plain module state, so the tests release everything they register.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { anyUnsaved, askAgain, holdUnsaved, onAskAgain, onSignedInAgain, signedInAgain } from './unsaved';

const releases: Array<() => void> = [];

describe('unsaved registry', () => {
	afterEach(() => {
		for (const release of releases.splice(0)) release();
	});

	it('answers "any unsaved" from the registered reads and forgets a released one', () => {
		// Mutation: a release clears the whole `Set` instead of deleting its own entry (a page that stays
		// open stops answering, and the gate lets its unsaved edits die), or a release deletes nothing (a
		// closed page keeps the gate holding forever).
		expect(anyUnsaved()).toBe(false);
		let quiet = false;
		let dirty = false;
		const releaseQuiet = holdUnsaved(() => quiet);
		releases.push(releaseQuiet);
		const releaseDirty = holdUnsaved(() => dirty);
		releases.push(releaseDirty);

		expect(anyUnsaved()).toBe(false);
		dirty = true;
		expect(anyUnsaved()).toBe(true);
		dirty = false;
		expect(anyUnsaved()).toBe(false);

		const releaseLater = holdUnsaved(() => true);
		releases.push(releaseLater);
		releaseDirty();
		releaseDirty(); // a second call removes nothing else: the read registered after it still answers
		expect(anyUnsaved()).toBe(true);
		releaseLater();
		expect(anyUnsaved()).toBe(false);
	});

	it('calls every surviving callback once, in registration order', () => {
		// Mutation: callbacks run twice (a page reconnects twice over one sign-in), out of order, or a
		// released one still runs (a closed page reaches for the wire).
		const calls: string[] = [];
		const releaseFirst = onSignedInAgain(() => calls.push('first'));
		releases.push(releaseFirst);
		const releaseSecond = onSignedInAgain(() => calls.push('second'));
		releases.push(releaseSecond);
		const releaseGone = onSignedInAgain(() => calls.push('gone'));
		releaseGone();

		signedInAgain();
		expect(calls).toEqual(['first', 'second']);
	});

	it('askAgain calls each registered asker once, and none after release', () => {
		// Mutation: a released asker still called (a closed page keeps asking the gate), or an asker called
		// twice (one Reconnect click asks `whoami` twice).
		const calls: string[] = [];
		const releaseFirst = onAskAgain(() => calls.push('first'));
		releases.push(releaseFirst);
		const releaseSecond = onAskAgain(() => calls.push('second'));
		releases.push(releaseSecond);
		const releaseGone = onAskAgain(() => calls.push('gone'));
		releaseGone();

		askAgain();
		expect(calls).toEqual(['first', 'second']);
	});
});
