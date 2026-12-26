// The default row template (D-060): read from the database's document, set and cleared as one step of the view's undo
// and none of the title's, one naming no standing template being none; what a template's ⋯ offers under the lock; where
// a page stands as a template.

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import type { Page } from '#lib/api/generated';
import { LOCAL } from '#lib/editor/model/page';
import { DatabaseEdit } from './edit';
import { ROW_TEMPLATE_KEY, defaultOf, observeRowTemplate, readRowTemplate, rowTemplateIn, templateActs } from './row-templates';
import { DatabaseUndo } from './undo';

const T1 = '11111111-1111-4111-8111-1111111111a1';
const T2 = '11111111-1111-4111-8111-1111111111a2';
const DB = '11111111-1111-4111-8111-1111111111db';

function page(id: string, over: Partial<Page> = {}): Page {
	return {
		id,
		position: 'a0',
		title: '',
		template: false,
		database: false,
		created_by: { id: 'm', name: 'M' },
		created_at: '2026-12-26T10:00:00.000Z',
		edited_by: { id: 'm', name: 'M' },
		edited_at: '2026-12-26T10:00:00.000Z',
		...over
	};
}

function setup() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const undo = new DatabaseUndo(doc, { stored: () => undefined, write: () => {} });
	return { doc, edit, undo };
}

describe('the default as the document names it', () => {
	it('reads none, a page id, and nothing of another shape', () => {
		const { doc } = setup();
		expect(readRowTemplate(doc)).toBeNull();
		doc.getMap('page').set(ROW_TEMPLATE_KEY, T1);
		expect(readRowTemplate(doc)).toBe(T1);
		doc.getMap('page').set(ROW_TEMPLATE_KEY, 7);
		expect(readRowTemplate(doc)).toBeNull();
		doc.getMap('page').set(ROW_TEMPLATE_KEY, '');
		expect(readRowTemplate(doc)).toBeNull();
	});

	it('is none when the standing templates do not hold it, and the one named while they are not read', () => {
		const standing = [page(T1, { template: true, template_of: DB })];
		expect(defaultOf(T1, standing)).toBe(T1);
		expect(defaultOf(T2, standing)).toBeNull();
		expect(defaultOf(T2, [])).toBeNull();
		expect(defaultOf(T2, undefined)).toBe(T2);
		expect(defaultOf(null, standing)).toBeNull();
	});
});

describe('setting the default', () => {
	it('writes it, clears it, and writes nothing when it already is so or names no page', () => {
		const { doc, edit } = setup();
		expect(edit.setRowTemplate(T1)).toBe(true);
		expect(readRowTemplate(doc)).toBe(T1);
		expect(edit.setRowTemplate(T1)).toBe(false);
		expect(edit.setRowTemplate('not a page id!')).toBe(false);
		expect(readRowTemplate(doc)).toBe(T1);
		expect(edit.setRowTemplate(T2)).toBe(true);
		expect(readRowTemplate(doc)).toBe(T2);
		expect(edit.setRowTemplate(null)).toBe(true);
		expect(doc.getMap('page').has(ROW_TEMPLATE_KEY)).toBe(false);
		expect(edit.setRowTemplate(null)).toBe(false);
	});

	it('is one step of the view’s Ctrl+Z each time', () => {
		const { doc, edit, undo } = setup();
		edit.setRowTemplate(T1);
		edit.setRowTemplate(T2);
		expect(undo.undo()).toBe(true);
		expect(readRowTemplate(doc)).toBe(T1);
		expect(undo.undo()).toBe(true);
		expect(readRowTemplate(doc)).toBeNull();
		expect(undo.redo()).toBe(true);
		expect(readRowTemplate(doc)).toBe(T1);
	});

	it('leaves the page’s own settings in the map out of the view’s Ctrl+Z', () => {
		const { doc, edit, undo } = setup();
		edit.setRowTemplate(T1);
		// the page's lock, written by the page's own editor
		doc.transact(() => doc.getMap('page').set('locked', true), LOCAL);
		expect(undo.undo()).toBe(true);
		expect(readRowTemplate(doc)).toBeNull();
		expect(doc.getMap('page').get('locked')).toBe(true);
	});

	it('is told to whoever watches the document', () => {
		const { doc, edit } = setup();
		let told = 0;
		const stop = observeRowTemplate(doc, () => told++);
		edit.setRowTemplate(T1);
		doc.getMap('props').set('x', 1);
		stop();
		edit.setRowTemplate(null);
		expect(told).toBe(1);
	});
});

describe('the lock', () => {
	it('leaves out what makes a template or changes the default', () => {
		expect(templateActs(false)).toEqual(['edit', 'duplicate', 'default', 'trash']);
		expect(templateActs(true)).toEqual(['edit', 'trash']);
	});
});

describe('where a page stands as a row template', () => {
	it('is the template itself, a page under it, and nothing for a row or a page template', () => {
		const template = page(T1, { template: true, template_of: DB });
		const under = page(T2, { parent_id: T1 });
		expect(rowTemplateIn(template, [])).toEqual({ template, database: DB });
		expect(rowTemplateIn(under, [template])).toEqual({ template, database: DB });
		expect(rowTemplateIn(page(T2, { parent_id: DB }), [page(DB, { database: true })])).toBeNull();
		expect(rowTemplateIn(page(T2, { template: true }), [])).toBeNull();
	});
});
