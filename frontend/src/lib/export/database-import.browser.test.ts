/**
 * The Chromium project (the import's readers need `DOMParser`): a database exported as Markdown, read back through the
 * import (D-051): one database, its rows with their values, their pages and the pages under them, each row's properties
 * taken off its text; the database's own Markdown file, which only repeats the CSV, gives it its title and makes no
 * page. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import type { Page, PagesUnder } from '#lib/api/generated';
import { readImport } from '#lib/import/read';
import { unzip } from '#lib/import/zip';
import { runExport } from './archive.svelte';
import type { RunDeps } from './archive.svelte';
import type { ReadPage } from './read-page.svelte';
import { DATABASE, FIRST_VALUES, MEMBERS, PROJECTS, PROJECT_ROWS, WORK, WORK_ROWS, row } from './test-database';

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
		// doubles them beside the table; the database's own file made a second page, or its title lost to the file's name.
		const base = wire('D', 'Tasks: a/b', null, true);
		const first = wire('A', 'First', 'D');
		const notes = wire('N', 'Notes', 'A');
		const second = wire('B', 'Second', 'D');
		const pages: Record<string, ReadPage> = {
			D: { id: 'D', title: 'Tasks: a/b', blocks: [], database: DATABASE },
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
		expect(outcome).toEqual({ kind: 'done', name: 'Tasks- a-b.zip' });
		const [zip] = downloads;
		const plan = await readImport(await unzip(zip!));

		expect(plan.pages.map((page) => [page.key, page.parent, page.title])).toEqual([
			['Tasks- a-b', null, 'Tasks: a/b'],
			['Tasks- a-b/First', 'Tasks- a-b', 'First'],
			['Tasks- a-b/First/Notes', 'Tasks- a-b/First', 'Notes'],
			['Tasks- a-b/Second', 'Tasks- a-b', 'Second']
		]);
		const blocks = (key: string): string => JSON.stringify(plan.pages.find((page) => page.key === key)?.blocks ?? []);
		expect(blocks('Tasks- a-b')).toBe('[]');
		expect(blocks('Tasks- a-b/First')).toBe('[{"type":"p","indent":0,"html":"Body of the row"}]');
		const database = plan.pages[0]?.database;
		expect(database?.rows.map((one) => [one.page, one.title])).toEqual([
			['Tasks- a-b/First', 'First'],
			['Tasks- a-b/Second', 'Second']
		]);
		const status = database?.properties.find((property) => property.name === 'Status');
		const value = database?.rows[0]?.values.get(status?.id ?? '');
		expect(value !== undefined && ('options' in value || 'text' in value)).toBe(true);
		expect(plan.skipped).toEqual([]);
	});

	it('writes a formula, a rollup and a relation worked out, which read back as plain values of new properties', async () => {
		// Catches: the worked-out cells written empty, in the table or the CSV; the import taking a worked-out column for
		// anything but a column of plain values (D-051).
		const answer: PagesUnder = { page: wire('PR', 'Projects', null, true), above: [], pages: [wire('p1', 'Alpha', 'PR'), wire('p2', 'Beta', 'PR')], total: 2 };
		const pages: Record<string, ReadPage> = {
			PR: { id: 'PR', title: 'Projects', blocks: [], database: PROJECTS },
			p1: { id: 'p1', title: 'Alpha', blocks: [], values: PROJECT_ROWS[0]!.values },
			p2: { id: 'p2', title: 'Beta', blocks: [], values: PROJECT_ROWS[1]!.values },
			WK: { id: 'WK', title: 'Work', blocks: [], database: WORK }
		};
		const downloads: Blob[] = [];
		const deps: Partial<RunDeps> = {
			under: async () => answer,
			readPage: async (id) => pages[id] ?? { id, title: '', blocks: [] },
			rows: async (id) => (id === 'WK' ? WORK_ROWS : PROJECT_ROWS),
			members: async () => MEMBERS,
			uploading: () => undefined,
			download: (blob) => downloads.push(blob)
		};
		const outcome = await runExport(
			{ pageId: 'PR', format: 'md', subpages: true, files: false, signal: new AbortController().signal, progress: () => {} },
			deps
		);
		expect(outcome).toEqual({ kind: 'done', name: 'Projects.zip' });
		const files = await unzip(downloads[0]!);
		const csv = files.find((one) => one.path === 'Projects.csv');
		expect(new TextDecoder().decode(await csv?.bytes())).toBe('Project,Tasks,Total,Double,Broken\r\nAlpha,"Draw, Build",5,10,\r\nBeta,Build,3,6,');
		const plan = await readImport(files);
		const database = plan.pages[0]?.database;
		const said = database?.properties.map((one) => [one.name, one.type]);
		// a relation's titles an options column, as an import reads any list of names; the figures numbers; nothing computed
		expect(said).toEqual([
			['Tasks', 'multi_select'],
			['Total', 'number'],
			['Double', 'number'],
			['Broken', 'text']
		]);
		const double = database?.properties.find((one) => one.name === 'Double')?.id ?? '';
		expect(database?.rows.map((one) => one.values.get(double))).toEqual([{ number: 10 }, { number: 6 }]);
	});

	it('a page showing a database comes back with its link and a plain table, never a second database (D-073)', async () => {
		// Catches: the page's table of the database read back as a database of its own (a CSV written beside the page,
		// or a table the import takes for one); the link lost.
		const page = wire('P', 'Plan', null);
		const base = wire('D', 'Tasks', 'P', true);
		const first = wire('A', 'First', 'D');
		const shows = { id: 'blk-db', type: 'database' as const, pos: 'a', indent: 0, page: 'D' };
		const pages: Record<string, ReadPage> = {
			P: { id: 'P', title: 'Plan', blocks: [shows] },
			D: { id: 'D', title: 'Tasks', blocks: [], database: { ...DATABASE, views: [] } },
			A: { id: 'A', title: 'First', blocks: [], values: FIRST_VALUES }
		};
		const downloads: Blob[] = [];
		const deps: Partial<RunDeps> = {
			under: async () => ({ page, above: [], pages: [base, first], total: 2 }),
			readPage: async (id) => pages[id] ?? { id, title: '', blocks: [] },
			rows: async () => [row('A', 'First', FIRST_VALUES)],
			members: async () => MEMBERS,
			uploading: () => undefined,
			download: (blob) => downloads.push(blob)
		};
		const outcome = await runExport(
			{ pageId: 'P', format: 'md', subpages: true, files: false, signal: new AbortController().signal, progress: () => {} },
			deps
		);
		expect(outcome).toEqual({ kind: 'done', name: 'Plan.zip' });
		const plan = await readImport(await unzip(downloads[0]!));
		expect(plan.pages.filter((one) => one.database !== undefined).map((one) => one.key)).toEqual(['Plan/Tasks']);
		const blocks = plan.pages.find((one) => one.key === 'Plan')?.blocks ?? [];
		// the link to the database's page comes back as its sub-page's block, the table as a plain table under it
		expect(blocks.map((block) => block.type)).toEqual(['page', 'table']);
		expect(JSON.stringify(blocks[1])).toContain('First');
		expect(plan.skipped).toEqual([]);
	});
});

