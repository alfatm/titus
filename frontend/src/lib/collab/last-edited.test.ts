import { describe, expect, it } from 'vitest';
import type { Page } from '#lib/api/generated';
import { versionStamp } from '#lib/history/history';
import * as m from '#lib/paraglide/messages.js';
import { lastEditedLine, lastEditOf } from './last-edited';

/** A tree row created by `Ann` and last edited by `editor` at `at`. */
function row(id: string, editor: string, at: string): Page {
	return {
		id,
		position: 'a0',
		template: false,
		database: false,
		title: id,
		created_by: { id: 'u-ann', name: 'Ann' },
		created_at: '2026-01-01T00:00:00.000Z',
		edited_by: { id: `u-${editor}`, name: editor },
		edited_at: at
	};
}

describe('last-edited', () => {
	it("lastEditOf answers the page's edit, and null for a page the tree does not hold or no answer", () => {
		// Mutations caught: the creator's name read instead of the editor's; the first page answered for any id.
		const tree = [row('one', 'Bo', '2026-02-01T10:00:00.000Z'), row('two', 'Bea', '2026-03-05T09:07:00.000Z')];
		expect(lastEditOf(tree, 'two')).toEqual({ at: '2026-03-05T09:07:00.000Z', by: 'Bea' });
		expect(lastEditOf(tree, 'gone')).toBeNull();
		expect(lastEditOf(undefined, 'two')).toBeNull();
	});

	it('lastEditedLine writes the moment as the history panel does, and the name', () => {
		// Mutations caught: the raw ISO shown instead of the formatted moment; the year never written for an
		// edit from another year.
		const edit = { at: '2026-03-05T09:07:00.000Z', by: 'Bea' };
		const now = new Date('2026-06-01T12:00:00.000Z');
		expect(lastEditedLine(edit, now, 'en')).toBe(
			m.page_last_edited({ time: versionStamp(edit.at, now, 'en'), name: 'Bea' })
		);
		expect(lastEditedLine(edit, now, 'en')).not.toContain('2026');
		expect(lastEditedLine(edit, new Date('2027-06-01T12:00:00.000Z'), 'en')).toContain('2026');
	});
});
