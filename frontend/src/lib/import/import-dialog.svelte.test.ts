/**
 * The tab's one import (client project): files handed over read and made under the place asked, the dialog folding
 * rather than closing while it runs, leaving the tab asked first, a zip refused said by name, and *Move to trash* with
 * its *Undo*. The API answers through a stub; the run's deps are fakes. Each test names in a comment the mutation it
 * catches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageFilledCreateInput } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import type { RunDeps } from './run';

const { calls, toastStub } = vi.hoisted(() => ({
	calls: { tree: 0, deleted: [] as string[], restored: [] as string[] },
	toastStub: vi.fn()
}));

vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));
vi.mock('#lib/api', () => ({
	api: {
		pagesservice: {
			tree: {
				call: async () => {
					calls.tree += 1;
					return [
						{ id: 'here', parent_id: null, title: 'Here' },
						{ id: 'kid', parent_id: 'here', title: 'Kid' }
					];
				},
				queryKey: () => ['pagesservice', 'tree']
			},
			delete: { call: async ({ id }: { id: string }) => void calls.deleted.push(id) },
			restore: { call: async ({ id }: { id: string }) => void calls.restored.push(id) }
		},
		favoritesservice: { list: { queryKey: () => ['favoritesservice', 'list'] } }
	}
}));

const { cancelImport, dismissImport, importName, importState, openImport, startImport, trashImport } = await import(
	'./import-dialog.svelte'
);

const md = (name: string, text: string, path?: string) => ({ file: new File([text], name), ...(path === undefined ? {} : { path }) });

/** Fake deps whose page writes wait for `gate` once it is set; the inputs they got. */
function fakes() {
	const filled: PageFilledCreateInput[] = [];
	let gate: Promise<void> | null = null;
	let n = 0;
	const deps: RunDeps = {
		createFilled: async (input) => {
			if (gate !== null) await gate;
			filled.push(input);
		},
		createBlocks: async (input) => ({ count: input.blocks.length }),
		createDatabase: async () => {},
		createRows: async () => {},
		setValues: async () => {},
		upload: async () => ({ src: 'asset:x', size: 1, mediaType: '' }),
		uploadLimit: async () => 1000,
		blockCount: async () => 0,
		newId: () => `id-${++n}`,
		wait: async () => {}
	};
	return { deps, filled, hold: (p: Promise<void>) => (gate = p) };
}

beforeEach(() => {
	calls.tree = 0;
	calls.deleted = [];
	calls.restored = [];
	toastStub.mockReset();
	openImport('here');
});

describe('startImport', () => {
	it('makes several files under one page of the import, under the open page after its last child', async () => {
		// catches: the import's page placed first (before the open page's children) or at the top level when asked
		// under the page; the outcome not reached
		const f = fakes();
		await startImport([md('a.md', '# A\n\ntext'), md('b.md', '# B')], 'here', f.deps);
		expect(f.filled[0]).toMatchObject({ parent_id: 'here', after_id: 'kid' });
		expect(f.filled[0]?.title).toMatch(/^Import a and 1 more, /);
		expect(f.filled.slice(1).map((one) => [one.title, one.parent_id])).toEqual([
			['A', 'id-3'],
			['B', 'id-3']
		]);
		expect(importState.phase).toBe('ended');
		expect(importState.outcome).toMatchObject({ end: 'done', made: 2, top: 'id-3' });
	});

	it('folds instead of closing while it runs, and asks before the tab is left', async () => {
		// catches: closing the dialog ending or hiding the run for good; a second import started over the first;
		// leaving the tab without a word mid-run, or the question still asked after the run
		const f = fakes();
		let open!: () => void;
		f.hold(new Promise<void>((resolve) => (open = resolve)));
		const run = startImport([md('a.md', '# A')], null, f.deps);
		await vi.waitFor(() => expect(importState.phase).toBe('run'));
		dismissImport();
		expect(importState).toMatchObject({ open: true, folded: true });
		openImport(null);
		expect(importState).toMatchObject({ folded: false, phase: 'run' });
		expect(toastStub).toHaveBeenCalledWith(m.import_busy());
		const leaving = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(leaving);
		expect(leaving.defaultPrevented).toBe(true);
		open();
		await run;
		const after = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(after);
		expect(after.defaultPrevented).toBe(false);
		dismissImport();
		expect(importState.open).toBe(false);
	});

	it('says a zip it cannot read by name and stays to choose again', async () => {
		// catches: a refused archive ending as a failed import, or said in no words
		const f = fakes();
		await startImport([{ file: new File(['not a zip'], 'export.zip') }], null, f.deps);
		expect(importState.refused).toBe(m.import_zip_unreadable());
		expect(importState.phase).toBe('choose');
		expect(f.filled).toEqual([]);
	});

	it("after a cancel, sends what was made to the trash only at the member's word, with Undo", async () => {
		// catches: a cancel that trashes or deletes on its own; *Move to trash* trashing anything but the import's
		// page; the toast without its *Undo*
		const f = fakes();
		let open!: () => void;
		f.hold(new Promise<void>((resolve) => (open = resolve)));
		const run = startImport([md('a.md', '# A'), md('b.md', '# B')], null, f.deps);
		await vi.waitFor(() => expect(importState.phase).toBe('run'));
		cancelImport();
		open();
		await run;
		expect(importState.outcome).toMatchObject({ end: 'cancelled', top: 'id-3' });
		expect(calls.deleted).toEqual([]);
		await trashImport();
		expect(calls.deleted).toEqual(['id-3']);
		expect(importState.trashed).toBe(true);
		const [, opts] = toastStub.mock.calls.at(-1) as [string, { action: { label: string; run: () => void } }];
		expect(opts.action.label).toBe(m.toast_undo());
		opts.action.run();
		await vi.waitFor(() => expect(calls.restored).toEqual(['id-3']));
	});
});

describe('importName', () => {
	it('names the import after its folder, zip or file, else the first and how many more', () => {
		// catches: the extension kept, a folder named after its first file, the others left unsaid
		expect(importName([md('a.md', '', 'Vault/a.md'), md('b.md', '', 'Vault/sub/b.md')])).toBe('Vault');
		expect(importName([{ file: new File([], 'Export.zip') }])).toBe('Export');
		expect(importName([md('a.md', ''), md('b.md', ''), md('c.md', '')])).toBe(m.import_name_more({ name: 'a', n: 2 }));
	});
});
