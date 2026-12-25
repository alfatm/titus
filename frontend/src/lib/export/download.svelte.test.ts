/**
 * The jsdom project (see `vitest.config.ts`): a file handed to the browser's downloads, over a stubbed object URL and
 * fake timers. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { download } from './download';

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('download', () => {
	it('clicks a link named for the file and keeps its address a full minute before letting it go', async () => {
		// Catches: the object URL revoked at once or sooner than a minute (a large archive cut short while the browser
		// still writes it to the disk); never revoked (each export holding its bytes for the life of the tab); the file
		// named other than asked; the link left in the document.
		vi.useFakeTimers();
		const revoke = vi.fn();
		vi.stubGlobal('URL', Object.assign(Object.create(URL), {
			createObjectURL: () => 'blob:test/1',
			revokeObjectURL: revoke
		}));
		const clicked: Array<{ href: string; name: string }> = [];
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
			clicked.push({ href: this.getAttribute('href') ?? '', name: this.download });
		});
		try {
			download(new Blob(['x']), 'Plan.zip');
			expect(clicked).toEqual([{ href: 'blob:test/1', name: 'Plan.zip' }]);
			expect(document.querySelector('a[download]')).toBeNull();
			vi.advanceTimersByTime(59_999);
			expect(revoke).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(revoke).toHaveBeenCalledWith('blob:test/1');
		} finally {
			click.mockRestore();
		}
	});
});
