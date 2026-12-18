/**
 * What a paste into a block carries: the files, but only when no plain text sits beside them. Each test
 * names in a comment the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { pastedFiles } from './paste';

/** The least a `DataTransfer` can be for `pastedFiles`: its files and its plain text. */
function clipboard(files: readonly File[], text: string): DataTransfer {
	return { files, getData: (type: string) => (type === 'text/plain' ? text : '') } as unknown as DataTransfer;
}

describe('pastedFiles', () => {
	it('takes every file of a picture paste, and nothing when text sits beside them or the clipboard is empty', () => {
		// Mutation: files taken even with plain text beside them — cells copied from a spreadsheet carry
		// a rendered picture next to their text, and the text is what was meant. And a null clipboard, or
		// one with no files, answered with files instead of none.
		const png = new File(['x'], 'p.png', { type: 'image/png' });
		const pdf = new File(['y'], 'd.pdf', { type: 'application/pdf' });
		expect(pastedFiles(clipboard([png], ''))).toEqual([png]);
		expect(pastedFiles(clipboard([png, pdf], ''))).toEqual([png, pdf]);
		expect(pastedFiles(clipboard([png], 'a\tb'))).toEqual([]);
		expect(pastedFiles(null)).toEqual([]);
		expect(pastedFiles(clipboard([], 'words'))).toEqual([]);
	});
});
