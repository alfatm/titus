// The server project: the new-page hand-off's module state, no DOM, no wire.
import { describe, expect, it, vi } from 'vitest';
import { newPageFromKeys, registerNewPage } from './new-page';

describe('new-page hand-off', () => {
	// Catches: true with nothing registered (the key taken for nothing).
	it('answers false with no maker, and runs the standing one', () => {
		expect(newPageFromKeys()).toBe(false);
		const make = vi.fn();
		const release = registerNewPage(make);
		expect(newPageFromKeys()).toBe(true);
		expect(make).toHaveBeenCalledTimes(1);
		release();
	});

	// Catches: a release that clears whatever stands.
	it('a stale release leaves the newer maker standing', () => {
		const a = vi.fn();
		const b = vi.fn();
		const releaseA = registerNewPage(a);
		const releaseB = registerNewPage(b);
		releaseA();
		expect(newPageFromKeys()).toBe(true);
		expect(b).toHaveBeenCalledTimes(1);
		expect(a).not.toHaveBeenCalled();
		releaseB();
		expect(newPageFromKeys()).toBe(false);
	});
});
