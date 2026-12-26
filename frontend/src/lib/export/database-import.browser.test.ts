/**
 * The Chromium project (the import's readers need `DOMParser`): a database exported as Markdown, read back through the
 * import as it stands (D-051), as far as it goes before it knows databases: the CSV is the database's page, a table
 * whose rows link to the rows' pages, which stand under it in their order with the page under a row, each row's
 * properties taken off its text; the database's own Markdown file stands beside it as a page of its own until the
 * import reads the two as one. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Page, PagesUnder } from '#lib/api/generated';
import { readImport } from '#lib/import/read';
import { unzip } from '#lib/import/zip';
import { runExport } from './archive.svelte';
import type { RunDeps } from './archive.svelte';
import type { ReadPage } from './read-page.svelte';
import { DATABASE, FIRST_VALUES, MEMBERS, row } from './test-database';

/** A page as the server answers it. */
function wire(id: string, title: string, parent: string | null, database = false): Page {
	return {
		id,
		parent_id: parent,
		position: `p-${id}`,
		title,
		icon: null,
		template: false,
		database,
		created_by: { id: 'm1', name: 'Ada' },
		edited_by: { id: 'm2', name: 'Grace' },
		created_at: '2026-12-01T10:00:00.000Z',
		edited_at: '2026-12-02T10:00:00.000Z'
	};
}

describe('a database exported and read back', () => {
	it('stands with its table, its rows under it in their order, a page under a row, the rows without their property lines', async () => {
		// Catches: an archive the import cannot read (its paths, or its CSV not beside the folder of the rows); the rows'
		// pages not under the database's, or out of their order; a row's property lines left in its text, so an import
		// doubles them beside the table; a title of the table not linking to its row's page.
		const base = wire('D', 'Tasks', null, true);
		const first = wire('A', 'First', 'D');
		const notes = wire('N', 'Notes', 'A');
		const second = wire('B', 'Second', 'D');
		const pages: Record<string, ReadPage> = {
			D: { id: 'D', title: 'Tasks', blocks: [], database: DATABASE },
			A: { id: 'A', title: 'First', blocks: [{ id: 'b', type: 'p', pos: 'a', indent: 0, html: 'Body of the row' }], values: FIRST_VALUES },
			N: { id: 'N', title: 'Notes', blocks: [] },
			B: { id: 'B', title: 'Second', blocks: [] }
		};
		const answer: PagesUnder = { page: base, above: [], pages: [first, notes, second], total: 3 };
		const downloads: Blob[] = [];
		const deps: Partial<RunDeps> = {
			under: async () => answer,
			readPage: async (id) => pages[id] ?? { id, title: '', blocks: [] },
			rows: async () => [row('A', 'First', FIRST_VALUES), row('B', 'Second')],
			members: async () => MEMBERS,
			uploading: () => undefined,
			download: (blob) => downloads.push(blob)
		};
		const outcome = await runExport(
			{ pageId: 'D', format: 'md', subpages: true, files: false, signal: new AbortController().signal, progress: () => {} },
			deps
		);
		expect(outcome).toEqual({ kind: 'done', name: 'Tasks.zip' });
		const [zip] = downloads;
		const plan = await readImport(await unzip(zip!));

		expect(plan.pages.map((page) => [page.key, page.parent, page.title])).toEqual([
			['Tasks', null, 'Tasks'],
			['Tasks/First', 'Tasks', 'First'],
			['Tasks/First/Notes', 'Tasks/First', 'Notes'],
			['Tasks/Second', 'Tasks', 'Second'],
			['Tasks.md', null, 'Tasks']
		]);
		const blocks = (key: string): string => JSON.stringify(plan.pages.find((page) => page.key === key)?.blocks ?? []);
		expect(blocks('Tasks')).toContain('pTasks%2FFirst');
		expect(blocks('Tasks')).toContain('Done');
		expect(blocks('Tasks/First')).toBe('[{"type":"p","indent":0,"html":"Body of the row"}]');
		expect(blocks('Tasks.md')).toContain('"type":"table"');
		expect(plan.skipped).toEqual([]);
	});
});
