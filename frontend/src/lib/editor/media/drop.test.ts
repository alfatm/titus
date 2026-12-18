/**
 * The server project (see `vitest.config.ts`): `hasFiles` reads the drag's `types` — a stand-in carries them, as
 * the browser's `DataTransfer` would. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { hasFiles } from './drop';

describe('hasFiles', () => {
	it('reads Files out of the types the drag carries, and says no to a text drag and to none', () => {
		// Mutation: any drag taken as a file drop — the block drag or a dragged link would then insert
		// nothing but swallow the drop.
		const files = { types: ['Files'] } as unknown as DataTransfer;
		const text = { types: ['text/plain'] } as unknown as DataTransfer;
		expect(hasFiles(files)).toBe(true);
		expect(hasFiles(text)).toBe(false);
		expect(hasFiles(null)).toBe(false);
	});
});
