/**
 * The read of a page the room calls gone, and its restore, against fake deps: `get` then the history
 * answers what the view shows, and a restore refreshes the queries the way the trash dialog does. The
 * toast is a stub. Each test names the mutation it catches, at its `it`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import { api } from '#lib/api';
import type { Page, PageVersion, PageVersionGetInput, PageVersionListInput, PageVersions } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import * as m from '#lib/paraglide/messages.js';
import { TrashedPage } from './trashed-page.svelte';
import type { TrashedDeps, TrashedView } from './trashed-page.svelte';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

/** A page id: the real `get` and `restore` validate their input, so the fakes that stand in for them
 * never run — only the defaults the tests leave in place do. */
const ID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

/** A page as `get` answers one. */
function page(title = 'Gone page'): Page {
	return {
		id: ID,
		position: 'a0',
		template: false,
		database: false,
		title,
		created_by: { id: 'u-1', name: 'U' },
		edited_by: { id: 'u-1', name: 'U' },
		created_at: '2026-12-18T00:00:00.000Z',
		edited_at: '2026-12-18T00:00:00.000Z'
	};
}

/** The newest-first version list of the given seqs. */
function versions(...seqs: number[]): PageVersions {
	const authors = [{ id: 'u-1', name: 'U' }];
	const list: PageVersion[] = seqs.map((seq) => ({
		seq,
		first_seq: seq,
		started_at: '2026-12-18T00:00:00.000Z',
		ended_at: '2026-12-18T00:00:00.000Z',
		authors
	}));
	return { versions: list, next: null };
}

/** A stored version as one base64 update: the title and one paragraph block, as the model reads them. */
function versionDoc(title: string, text: string): { seq: number; update: string } {
	const doc = new Y.Doc();
	doc.transact(() => {
		doc.getText('title').insert(0, title);
		const block = new Y.Map<unknown>();
		block.set('type', 'p');
		block.set('pos', 'a0');
		block.set('html', new Y.Text(text));
		doc.getMap('blocks').set('b-1', block);
	});
	const bytes = Y.encodeStateAsUpdate(doc);
	let raw = '';
	for (const byte of bytes) raw += String.fromCharCode(byte);
	return { seq: 7, update: btoa(raw) };
}

/** Deps that stand: the page is there, one version, the restore answers the page. */
function deps(overrides: Partial<TrashedDeps> = {}): TrashedDeps {
	return {
		get: async () => page(),
		history: {
			list: async (_input: PageVersionListInput) => versions(7),
			get: async (_input: PageVersionGetInput) => versionDoc('Gone title', 'Gone text')
		},
		restore: async () => page('Back page'),
		...overrides
	};
}

afterEach(() => {
	toastStub.mockClear();
	vi.restoreAllMocks();
});

describe('the trashed page', () => {
	it('a page `get` does not know is deleted, and the history is never asked', async () => {
		// Mutations: `not_found` read as a plain failure (a deleted page would read the history for
		// nothing, and a history down there would dress it `failed`); the history asked anyway (a
		// deleted page's read would throw into the view).
		const asked: string[] = [];
		const gone = new TrashedPage(ID, {
			get: async () => {
				asked.push('get');
				throw new RpcError(404, [{ code: 'not_found' }]);
			},
			history: {
				list: async () => {
					asked.push('list');
					return versions(7);
				},
				get: async () => versionDoc('Gone title', 'Gone text')
			}
		});
		expect(await gone.load()).toEqual({ kind: 'deleted' });
		expect(asked).toEqual(['get']);
	});

	it('no versions reads empty, and versions read the newest at its own seq', async () => {
		// Mutations: an empty list read as a failure or the `get` asked anyway; the newest taken from
		// the wrong end (the oldest version shown); the `seq` not passed on (another version read).
		const askedSeqs: number[] = [];
		const emptyGet = vi.fn(async (_input: PageVersionGetInput) => versionDoc('t', 'x'));
		const bare = new TrashedPage(ID, deps({ history: { list: async () => ({ versions: [], next: null }), get: emptyGet } }));
		expect(await bare.load()).toEqual({ kind: 'empty' });
		expect(emptyGet).not.toHaveBeenCalled();

		const full = new TrashedPage(ID, deps({
			history: {
				list: async () => versions(9, 7, 3),
				get: async (input) => {
					askedSeqs.push(input.seq);
					return versionDoc('Gone title', 'Gone text');
				}
			}
		}));
		const view: TrashedView = await full.load();
		expect(view.kind).toBe('version');
		expect(askedSeqs).toEqual([9]);
		if (view.kind !== 'version') throw new Error('unreachable');
		expect(view.model.title()).toBe('Gone title');
		expect(view.model.blocks()[0].html).toBe('Gone text');
	});

	it('a history that fails reads failed, and load never throws', async () => {
		// Mutations: the failure escaping `load` (the view would take it down); the failed list dressed
		// as `empty` (the member told the page holds nothing) or `deleted`.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const broken = new TrashedPage(ID, deps({
			history: {
				list: async () => {
					throw new Error('history is down');
				},
				get: async () => versionDoc('t', 'x')
			}
		}));
		expect(await broken.load()).toEqual({ kind: 'failed' });
		expect(warn).toHaveBeenCalled();
	});

	it('a restore refreshes the tree and toasts the page, and a failed one says so', async () => {
		// Mutations: the tree query left unrefreshed (the restored page missing from the sidebar); the
		// toast missing; the failure answering `restored` (the view would reconnect to a page still in
		// the trash); the failure un-toasted.
		const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined as never);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const ok = new TrashedPage(ID, deps());
		expect(await ok.restore()).toBe('restored');
		const keys = invalidate.mock.calls.map((call) => call[0]?.queryKey);
		expect(keys).toContainEqual(api.pagesservice.tree.queryKey());
		expect(keys).toContainEqual(api.pagesservice.trash.queryKey());
		expect(keys).toContainEqual(['recentservice', 'list']);
		expect(toastStub).toHaveBeenCalledWith(m.toast_restored({ title: 'Back page' }));

		invalidate.mockClear();
		const bad = new TrashedPage(ID, {
			restore: async () => {
				throw new Error('no');
			}
		});
		expect(await bad.restore()).toBe('failed');
		expect(invalidate).not.toHaveBeenCalled();
		expect(toastStub).toHaveBeenCalledWith(m.toast_restore_failed());
		expect(warn).toHaveBeenCalled();
	});

	it('a probe that reads neither the page nor `not_found` answers failed, and the load with it', async () => {
		// Mutations: the plain failure read as `deleted` (a read that failed tells the member a page
		// still stands is gone for good, the way back down with it); the failure escaping `probe`
		// (never throws) or the history asked for a page that could not be read.
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const asked: string[] = [];
		const broken = new TrashedPage(ID, deps({
			get: async () => {
				asked.push('get');
				throw new Error('the api is down');
			},
			history: {
				list: async () => {
					asked.push('list');
					return versions(7);
				},
				get: async () => versionDoc('Gone title', 'Gone text')
			}
		}));
		expect(await broken.probe()).toBe('failed');
		expect(await broken.load()).toEqual({ kind: 'failed' });
		expect(asked).toEqual(['get', 'get']); // the load starts with the probe; the history never asked
		expect(warn).toHaveBeenCalled();
	});

	it('an undecodable version document reads failed', async () => {
		// Mutations: the decode throw escaping `load` (the view would take it down); the version
		// dressed as `empty` (the member told a page holds nothing).
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const broken = new TrashedPage(ID, deps({
			history: {
				list: async () => versions(7),
				get: async () => ({ seq: 7, update: 'nope!!' })
			}
		}));
		expect(await broken.load()).toEqual({ kind: 'failed' });
		expect(warn).toHaveBeenCalled();
	});

	it('a restore the server does not know answers deleted, and toasts nothing', async () => {
		// Mutations: `not_found` from the restore toasting the failure (the page deleted for good is
		// not a failed restore); the answer `failed` (the banner would stand over a page that is
		// gone, its Restore able only to fail again).
		const gone = new TrashedPage(ID, {
			restore: async () => {
				throw new RpcError(404, [{ code: 'not_found' }]);
			}
		});
		expect(await gone.restore()).toBe('deleted');
		expect(toastStub).not.toHaveBeenCalled();
	});
});
