/**
 * A page as an export reads it (client project), against fake deps: the page open in this tab from its live model,
 * any other at its newest stored edit, a page with no edit as an empty one, and a failure thrown, never read as an
 * empty page. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import type { PageVersion, PageVersionDocument, PageVersions } from '#lib/api/generated';
import { PageModel } from '#lib/editor/model/page';
import { readPage } from './read-page.svelte';
import type { ReadDeps } from './read-page.svelte';

const ID = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

/** The newest-first version list of the given seqs. */
function versions(...seqs: number[]): PageVersions {
	const list: PageVersion[] = seqs.map((seq) => ({
		seq,
		first_seq: seq,
		started_at: '2026-12-18T00:00:00.000Z',
		ended_at: '2026-12-18T00:00:00.000Z',
		authors: [{ id: 'u-1', name: 'U' }]
	}));
	return { versions: list, next: null };
}

/** A document holding `title` and one paragraph reading `text`. */
function pageDoc(title: string, text: string): Y.Doc {
	const doc = new Y.Doc();
	doc.transact(() => {
		doc.getText('title').insert(0, title);
		const block = new Y.Map<unknown>();
		block.set('type', 'p');
		block.set('pos', 'a0');
		block.set('html', new Y.Text(text));
		doc.getMap('blocks').set('b-1', block);
	});
	return doc;
}

/** `doc` as `version/get` answers it at `seq`. */
function stored(doc: Y.Doc, seq: number): PageVersionDocument {
	let raw = '';
	for (const byte of Y.encodeStateAsUpdate(doc)) raw += String.fromCharCode(byte);
	return { seq, update: btoa(raw) };
}

/** Deps with no page open and the history given. */
function deps(history: ReadDeps['history'], open: ReadDeps['open'] = { id: null, model: null }): ReadDeps {
	return { history, open };
}

describe('a page as an export reads it', () => {
	it('the open page is read from its live model', async () => {
		// Catches: the open page read from the server, losing the typing its tab has not had acknowledged.
		const list = vi.fn(async () => versions(3));
		const get = vi.fn(async () => stored(pageDoc('Stored', 'old'), 3));
		const model = new PageModel(pageDoc('Live', 'typed just now'));
		const read = await readPage(ID, undefined, deps({ list, get }, { id: ID, model }));
		expect(read).toMatchObject({ id: ID, title: 'Live', blocks: model.blocks(), look: {}, tags: [] });
		expect(read.blocks[0]?.html).toBe('typed just now');
		expect(list).not.toHaveBeenCalled();
		expect(get).not.toHaveBeenCalled();
	});

	it('another page at its newest edit', async () => {
		// Catches: `get` with the oldest version's `seq` (the list is newest first); the page open in this tab read
		// in place of the one asked for; the abort signal not passed on.
		const list = vi.fn(async () => versions(7, 4, 1));
		const get = vi.fn(async () => stored(pageDoc('Plan', 'Body'), 7));
		const other = new PageModel(pageDoc('Open elsewhere', 'x'));
		const signal = new AbortController().signal;
		const read = await readPage(ID, signal, deps({ list, get }, { id: 'another', model: other }));
		expect(list).toHaveBeenCalledWith({ id: ID }, { signal });
		expect(get).toHaveBeenCalledWith({ id: ID, seq: 7 }, { signal });
		expect(read.id).toBe(ID);
		expect(read.title).toBe('Plan');
		expect(read.blocks.map((one) => [one.type, one.html])).toEqual([['p', 'Body']]);
	});

	it('carries the page\'s look, the open page\'s and a stored one\'s alike', async () => {
		// Catches: the look left out of the read (the export written in the default font whatever the page wears).
		const open = new PageModel(pageDoc('Live', 'x'));
		open.setLook({ font: 'serif', smallText: true });
		const live = await readPage(ID, undefined, deps({ list: vi.fn(), get: vi.fn() }, { id: ID, model: open }));
		expect(live.look).toEqual({ font: 'serif', smallText: true });
		const doc = pageDoc('Plan', 'Body');
		doc.getMap('page').set('font', 'mono');
		const read = await readPage(ID, undefined, deps({ list: async () => versions(2), get: async () => stored(doc, 2) }));
		expect(read.look).toEqual({ font: 'mono' });
	});

	it("carries the page's tags, the open page's and a stored one's alike", async () => {
		// Catches: the tags left out of the read (the export drawn without them), or read from the raw entries (a
		// peer's number taken for a tag).
		const open = new PageModel(pageDoc('Live', 'x'));
		open.addTag('Work');
		const live = await readPage(ID, undefined, deps({ list: vi.fn(), get: vi.fn() }, { id: ID, model: open }));
		expect(live.tags).toEqual(['Work']);
		const doc = pageDoc('Plan', 'Body');
		doc.getMap('page').set('tag:home', 'Home');
		doc.getMap('page').set('tag:n', 7);
		const read = await readPage(ID, undefined, deps({ list: async () => versions(2), get: async () => stored(doc, 2) }));
		expect(read.tags).toEqual(['Home']);
	});

	it('a page with no edit reads as untitled and empty', async () => {
		// Catches: a `get` with `seq` 0 (the server refuses it, failing the export of a page nobody has typed in).
		const get = vi.fn(async () => stored(pageDoc('', ''), 0));
		const read = await readPage(ID, undefined, deps({ list: async () => versions(), get }));
		expect(read).toEqual({ id: ID, title: '', blocks: [] });
		expect(get).not.toHaveBeenCalled();
	});

	it("carries a database's properties and a row's values, the open page's and a stored one's alike", async () => {
		// Catches: the properties or the values not read off the document (a database exported with its title alone, a
		// row with no properties); read from the live page only, or from the stored one only.
		const doc = pageDoc('Tasks', '');
		doc.transact(() => {
			const prop = new Y.Map<unknown>();
			prop.set('name', 'Due');
			prop.set('type', 'date');
			prop.set('pos', 'a0');
			doc.getMap('props').set('due', prop);
			doc.getMap('values').set('due', { date: '2026-12-25' });
		});
		const live = await readPage(ID, undefined, deps({ list: vi.fn(), get: vi.fn() }, { id: ID, model: new PageModel(doc) }));
		const read = await readPage(ID, undefined, deps({ list: async () => versions(2), get: async () => stored(doc, 2) }));
		for (const one of [live, read]) {
			expect(one.database?.properties.map((p) => [p.id, p.name, p.type])).toEqual([['due', 'Due', 'date']]);
			expect([...(one.values ?? new Map())]).toEqual([['due', { date: '2026-12-25' }]]);
		}
	});

	it('a failed read throws', async () => {
		// Catches: a failure read as an empty page (an export that downloads a blank file and says it worked).
		const failure = new Error('version/get failed');
		const get = vi.fn(async () => {
			throw failure;
		});
		await expect(readPage(ID, undefined, deps({ list: async () => versions(2), get }))).rejects.toBe(failure);
	});
});
