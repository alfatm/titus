/**
 * The Chromium project: a row's properties on its page, as a member uses them over a real row document and a real
 * database document, each read again after every change, as the page does. The owner is played by the test: it writes
 * what `onset` hands into the row's document (`writeRowValue`), or refuses it when told to. Each test names in a comment
 * the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../../../app.css';
import { LOCAL } from '#lib/editor/model/page';
import { DatabaseEdit } from '../../edit';
import { fieldsOf, formulasOf, withFormulas, withResults } from '../../formula/columns';
import { observeDatabase, readDatabase } from '../../read';
import { observeRowValues, readRowValues, writeRowValue } from '../../row-doc';
import type { Database, Field, Row, Value } from '../../types';
import { wordsOf } from '../labels';
import RowProperties from '../RowProperties.svelte';
import { unknownRows } from '../../test-rows';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const ALICE = '11111111-1111-4111-8111-111111111111';
const MEMBERS = [{ id: ALICE, name: 'Alice' }];
const words = wordsOf(MEMBERS, new Date(2026, 11, 25, 12), 'en');

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	toastStub.mockClear();
	await tick();
});

/** A database of a text, a number, a checkbox, a select with *Bug*, a URL and a created time; a row holding a text, the
 * select, the URL and a value of a property the database does not have. */
function makePage(options: { readonly?: boolean; locked?: boolean; worked?: boolean; faults?: (ids: { notes: string }) => ReadonlyMap<string, { fault: string | null }> } = {}) {
	const dbDoc = new Y.Doc();
	const edit = new DatabaseEdit(dbDoc);
	const notes = edit.addProperty({ type: 'text', name: 'Notes' }) as string;
	const cost = edit.addProperty({ type: 'number', name: 'Cost' }) as string;
	const done = edit.addProperty({ type: 'checkbox', name: 'Done' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	const bug = edit.addOption(kind, 'Bug') as string;
	const site = edit.addProperty({ type: 'url', name: 'Site' }) as string;
	const made = edit.addProperty({ type: 'created_at', name: 'Made' }) as string;
	// with `worked`: a formula over the cost, the database and the row worked out as the row's page works them
	const twice = options.worked === true ? (edit.addProperty({ type: 'formula', name: 'Twice' }) as string) : '';
	if (options.worked === true) edit.setExpr(twice, `prop("#${cost}") * 2`);

	const rowDoc = new Y.Doc();
	const values = rowDoc.getMap<unknown>('values');
	values.set(notes, { text: 'Hello' });
	values.set(kind, { options: [bug] });
	values.set(site, { text: 'example.com' });
	values.set('other', { text: 'unseen' });

	const rowOf = (): Row => ({
		id: 'r1',
		title: 'Row',
		icon: null,
		position: 'a0',
		createdBy: ALICE,
		createdAt: '2026-12-01T10:00:00Z',
		editedBy: ALICE,
		editedAt: '2026-12-01T10:00:00Z',
		number: null,
		values: readRowValues(rowDoc)
	});
	const state = new SvelteMap<string, Database | Row>([
		['db', readDatabase(dbDoc)],
		['row', rowOf()]
	]);
	const stops = [observeDatabase(dbDoc, () => state.set('db', readDatabase(dbDoc))), observeRowValues(rowDoc, () => state.set('row', rowOf()))];

	const owner = { refuse: false, sets: [] as Array<{ field: string; value: Value | null }>, retried: [] as string[], givenUp: [] as string[] };
	const faults = options.faults?.({ notes });
	const target = document.createElement('div');
	target.style.cssText = 'width:720px;padding:40px';
	document.body.append(target);
	const worked = () => {
		const db = state.get('db') as Database;
		const out = withFormulas([state.get('row') as Row], fieldsOf(db), formulasOf(db), words);
		return { database: withResults(db, out.columns), row: out.rows[0] };
	};
	const app = mount(RowProperties, {
		target,
		props: {
			get database() {
				return options.worked === true ? worked().database : (state.get('db') as Database);
			},
			get row() {
				return options.worked === true ? worked().row : (state.get('row') as Row);
			},
			words,
			members: MEMBERS,
			edit: options.locked === true ? null : edit,
			readonly: options.readonly === true,
			onset: (field: Field, value: Value | null) => {
				owner.sets.push({ field: field.id, value });
				return !owner.refuse && writeRowValue(rowDoc, field, value, LOCAL, unknownRows);
			},
			faults,
			onretry: (prop: string) => owner.retried.push(prop),
			ongiveup: (prop: string) => owner.givenUp.push(prop)
		}
	});
	cleanups.push(() => {
		for (const stop of stops) stop();
		void unmount(app);
		target.remove();
	});
	return { app, dbDoc, edit, rowDoc, owner, ids: { notes, cost, done, kind, bug, site, made, twice } };
}

const valueEl = (prop: string): HTMLElement => document.querySelector<HTMLElement>(`[data-value="${prop}"]`) as HTMLElement;
const nameEl = (prop: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-name="${prop}"]`);
const field = (): HTMLInputElement | HTMLTextAreaElement | null =>
	document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-cell-input] input, [data-cell-input] textarea');
const stored = (doc: Y.Doc, prop: string): unknown => doc.getMap<unknown>('values').get(prop);
const text = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe("a row's properties", () => {
	it("shows a line a property in the database's order, its value or Empty, as names and values", async () => {
		// Mutation caught: the lines in a view's order rather than the database's, the title or a value of no property
		// shown, *Empty* missing on an empty value or shown beside a checkbox's box, or the list not names and values.
		const page = makePage();
		page.edit.moveColumn(readDatabase(page.dbDoc).views[0].id, page.ids.made, null);
		await tick();
		const list = document.querySelector('dl[aria-label="Properties of the row"]');
		expect([...(list?.querySelectorAll('dt') ?? [])].map(text)).toEqual(['Notes', 'Cost', 'Done', 'Kind', 'Site', 'Made']);
		expect(list?.querySelectorAll('dd')).toHaveLength(6);
		expect(text(valueEl(page.ids.notes))).toBe('Hello');
		expect(text(valueEl(page.ids.cost))).toBe('Empty');
		expect(text(valueEl(page.ids.kind))).toBe('Bug');
		expect(text(valueEl(page.ids.done))).not.toContain('Empty');
		expect(valueEl(page.ids.done).getAttribute('role')).toBe('checkbox');
		expect(valueEl(page.ids.done).getAttribute('aria-checked')).toBe('false');
		expect(text(valueEl(page.ids.made))).not.toBe('');
		expect(text(valueEl(page.ids.made))).not.toContain('Empty');
		expect(valueEl(page.ids.made).getAttribute('aria-readonly')).toBe('true');
		expect(list?.textContent).not.toContain('unseen');
		expect(page.app.focusFirst()).toBe(true);
		expect(document.activeElement).toBe(valueEl(page.ids.notes));
	});

	it('writes an edit by Enter into the row, gives up by Escape, and Tab goes on to the next value', async () => {
		// Mutation caught: Escape writing what was typed, Enter moving the focus away from the value, Tab not writing or
		// not reaching the next value, or the computed type taking an editor.
		const page = makePage();
		await userEvent.click(valueEl(page.ids.notes));
		await expect.poll(() => field()?.value).toBe('Hello');
		await userEvent.keyboard('Bye{Escape}');
		expect(field()).toBeNull();
		expect(stored(page.rowDoc, page.ids.notes)).toEqual({ text: 'Hello' });
		await expect.poll(() => document.activeElement).toBe(valueEl(page.ids.notes));

		await userEvent.keyboard('{Enter}');
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('Bye{Enter}');
		expect(stored(page.rowDoc, page.ids.notes)).toEqual({ text: 'Bye' });
		await expect.poll(() => document.activeElement).toBe(valueEl(page.ids.notes));
		expect(text(valueEl(page.ids.notes))).toBe('Bye');

		await userEvent.keyboard('{Enter}');
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('Again{Tab}');
		expect(stored(page.rowDoc, page.ids.notes)).toEqual({ text: 'Again' });
		await expect.poll(() => document.activeElement).toBe(valueEl(page.ids.cost));

		await userEvent.click(valueEl(page.ids.made));
		expect(field()).toBeNull();
	});

	it('says a refusal and keeps what was typed in the field, written again by Enter or given up by Escape', async () => {
		// Mutation caught: a refused value closing its editor (what was typed lost), the refusal not said, Enter on what
		// stands again not writing it, or Escape writing it.
		const page = makePage();
		page.owner.refuse = true;
		await userEvent.click(valueEl(page.ids.cost));
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('12{Enter}');
		expect(toastStub).toHaveBeenCalledWith('Cost was not saved: a row holds at most 200 values, each within its limits');
		await expect.poll(() => field()?.value).toBe('12');
		await expect.poll(() => document.activeElement).toBe(field());
		expect(stored(page.rowDoc, page.ids.cost)).toBeUndefined();

		page.owner.refuse = false;
		await userEvent.keyboard('{Enter}');
		expect(stored(page.rowDoc, page.ids.cost)).toEqual({ number: 12 });
		expect(field()).toBeNull();
		await expect.poll(() => document.activeElement).toBe(valueEl(page.ids.cost));

		page.owner.refuse = true;
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('{Control>}a{/Control}30{Enter}');
		await expect.poll(() => field()?.value).toBe('30');
		page.owner.refuse = false;
		await userEvent.keyboard('{Escape}');
		expect(field()).toBeNull();
		expect(stored(page.rowDoc, page.ids.cost)).toEqual({ number: 12 });
	});

	it('settles no value the row refuses: the editor stands on what was typed, until it is written', async () => {
		// Mutation caught: `settle` closing over a refused value, typed just now or standing from an earlier refusal, or
		// answering true for it: the page would be left, or drawn afresh, without it.
		const page = makePage();
		page.owner.refuse = true;
		await userEvent.click(valueEl(page.ids.cost));
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('12');
		expect(page.app.settle()).toBe(false);
		await expect.poll(() => field()?.value).toBe('12');
		expect(page.app.isEditing()).toBe(true);
		expect(toastStub).toHaveBeenCalledTimes(1);

		expect(page.app.settle()).toBe(false);
		await expect.poll(() => field()?.value).toBe('12');

		page.owner.refuse = false;
		expect(page.app.settle()).toBe(true);
		expect(page.app.isEditing()).toBe(false);
		expect(stored(page.rowDoc, page.ids.cost)).toEqual({ number: 12 });
	});

	it('ticks a checkbox by a press, Space and Enter, clears by Delete, and ↑ ↓ go between values', async () => {
		// Mutation caught: a press on a checkbox opening an editor rather than ticking it, Space not ticking, the box not
		// told as checked, Delete not clearing, or the arrows not moving between values.
		const page = makePage();
		await userEvent.click(valueEl(page.ids.done));
		expect(stored(page.rowDoc, page.ids.done)).toEqual({ check: true });
		await expect.poll(() => valueEl(page.ids.done).getAttribute('aria-checked')).toBe('true');
		expect(field()).toBeNull();
		valueEl(page.ids.done).focus();
		await userEvent.keyboard(' ');
		expect(stored(page.rowDoc, page.ids.done)).toBeUndefined();
		await userEvent.keyboard('{Enter}');
		expect(stored(page.rowDoc, page.ids.done)).toEqual({ check: true });

		await userEvent.keyboard('{ArrowUp}{ArrowUp}');
		expect(document.activeElement).toBe(valueEl(page.ids.notes));
		await userEvent.keyboard('{ArrowDown}');
		expect(document.activeElement).toBe(valueEl(page.ids.cost));
		await userEvent.keyboard('{ArrowUp}{Delete}');
		expect(stored(page.rowDoc, page.ids.notes)).toBeUndefined();
		await expect.poll(() => text(valueEl(page.ids.notes))).toBe('Empty');
	});

	it("copies a focused value's text", async () => {
		// Mutation caught: the copy left to the browser (nothing, or the page's selection, copied) or the value's text
		// not as the cell reads it.
		const page = makePage();
		await tick();
		valueEl(page.ids.kind).focus();
		const data = new DataTransfer();
		const copy = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: data });
		valueEl(page.ids.kind).dispatchEvent(copy);
		expect(copy.defaultPrevented).toBe(true);
		expect(data.getData('text/plain')).toBe('Bug');
	});

	it('pastes into a focused value as the table does: an option named made first, what cannot be read said', async () => {
		// Mutation caught: the paste left to the browser (nothing written), the option chosen before it is made (an id
		// the database lacks), or an unreadable number written or kept silent.
		const page = makePage();
		await tick();
		const paste = (prop: string, words: string): ClipboardEvent => {
			valueEl(prop).focus();
			const data = new DataTransfer();
			data.setData('text/plain', words);
			const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
			valueEl(prop).dispatchEvent(event);
			return event;
		};
		expect(paste(page.ids.kind, 'Feature').defaultPrevented).toBe(true);
		const feature = readDatabase(page.dbDoc)
			.properties.find((p) => p.id === page.ids.kind)
			?.options.find((o) => o.name === 'Feature');
		expect(feature).toBeDefined();
		expect(stored(page.rowDoc, page.ids.kind)).toEqual({ options: [feature?.id] });
		paste(page.ids.cost, 'twelve');
		expect(stored(page.rowDoc, page.ids.cost)).toBeUndefined();
		expect(toastStub).toHaveBeenCalledTimes(1);
		paste(page.ids.cost, '12');
		expect(stored(page.rowDoc, page.ids.cost)).toEqual({ number: 12 });
	});

	it('writes nothing when readonly, its links still opening, and changes no property', async () => {
		// Mutation caught: a locked row or one in the trash edited by a press, Enter, Space or Delete, the names opening a
		// menu that changes the database, *Add a property* offered, or a link no longer a link.
		const page = makePage({ readonly: true });
		await userEvent.click(valueEl(page.ids.notes));
		expect(field()).toBeNull();
		valueEl(page.ids.notes).focus();
		await userEvent.keyboard('{Enter}x{Delete}');
		await userEvent.click(valueEl(page.ids.done));
		valueEl(page.ids.done).focus();
		await userEvent.keyboard(' ');
		expect(field()).toBeNull();
		expect(page.owner.sets).toEqual([]);
		expect(nameEl(page.ids.notes)).toBeNull();
		expect(document.querySelector('[data-row-props] button')).toBeNull();
		const link = valueEl(page.ids.site).querySelector('a');
		expect(link?.getAttribute('href')).toBe('https://example.com');
		expect(link?.tabIndex).toBe(-1);
		expect(valueEl(page.ids.notes).getAttribute('aria-readonly')).toBe('true');
	});

	it("follows a peer's change while the editor stands and nothing is typed yet", async () => {
		// Mutation caught: the editor's value read once when it opened, so a peer's change is shown only after it closes
		// and Enter would write the old value back over it.
		const page = makePage();
		await userEvent.click(valueEl(page.ids.notes));
		await expect.poll(() => field()?.value).toBe('Hello');
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(page.rowDoc));
		peer.getMap<unknown>('values').set(page.ids.notes, { text: 'From Bob' });
		Y.applyUpdate(page.rowDoc, Y.encodeStateAsUpdate(peer), 'remote');
		await expect.poll(() => field()?.value).toBe('From Bob');
		await userEvent.keyboard('{Enter}');
		expect(stored(page.rowDoc, page.ids.notes)).toEqual({ text: 'From Bob' });
		expect(page.owner.sets).toEqual([]);
	});
	it('settles an open editor: a value is written and the editor closes, what is no value keeps it open with the focus', async () => {
		// Mutation caught: `settle` taking the editor down whatever it holds (a number that is none lost unsaid), answering
		// true for it, or not writing what stands; `isEditing` false while an editor stands.
		const page = makePage();
		expect(page.app.isEditing()).toBe(false);
		expect(page.app.settle()).toBe(true);
		await userEvent.click(valueEl(page.ids.cost));
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('abc');
		expect(page.app.isEditing()).toBe(true);
		expect(page.app.settle()).toBe(false);
		expect(field()?.value).toBe('abc');
		expect(document.activeElement).toBe(field());
		expect(page.app.isEditing()).toBe(true);
		expect(stored(page.rowDoc, page.ids.cost)).toBeUndefined();

		await userEvent.keyboard('{Control>}a{/Control}42');
		expect(page.app.settle()).toBe(true);
		await tick();
		expect(field()).toBeNull();
		expect(page.app.isEditing()).toBe(false);
		expect(stored(page.rowDoc, page.ids.cost)).toEqual({ number: 42 });
	});
});

describe("a row's properties and the database", () => {
	it("opens the property's menu on its name, without a view's entries, and adds a property whose value takes the focus", async () => {
		// Mutation caught: the menu offering a view's sorting, filtering, hiding or wrapping on a row's page, a rename not
		// written, *Add a property* making nothing, or the new property's value not focused.
		const page = makePage();
		await userEvent.click(nameEl(page.ids.cost) as HTMLElement);
		const menu = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-property-menu]');
		await expect.poll(() => menu()).not.toBeNull();
		const labels = [...(menu()?.querySelectorAll('button') ?? [])].map(text);
		for (const absent of ['Sort ascending', 'Sort descending', 'Filter', 'Hide in view', 'Wrap content']) expect(labels).not.toContain(absent);
		expect(labels).toContain('Delete property');
		await expect.poll(() => document.activeElement?.getAttribute('aria-label')).toBe('Property name');
		await userEvent.keyboard('Price{Enter}{Escape}');
		await expect.poll(() => menu()).toBeNull();
		expect(text(nameEl(page.ids.cost))).toBe('Price');

		await userEvent.click(document.querySelector('[data-row-props] button.add') as HTMLElement);
		await expect.poll(() => document.activeElement?.getAttribute('placeholder')).toBe('Property name');
		await userEvent.keyboard('Owner{Enter}');
		const db = readDatabase(page.dbDoc);
		const added = db.properties.at(-1);
		expect(added).toMatchObject({ name: 'Owner', type: 'text' });
		await expect.poll(() => document.activeElement).toBe(valueEl(added?.id ?? ''));
	});

	it('changes no property on a locked database, its values still edited', async () => {
		// Mutation caught: a locked database's names opening a menu or *Add a property* offered, or its rows' values no
		// longer edited (D-052: the lock of a database is its properties and views).
		const page = makePage({ locked: true });
		expect(nameEl(page.ids.notes)).toBeNull();
		expect(document.querySelector('[data-row-props] button.add')).toBeNull();
		await userEvent.click(valueEl(page.ids.notes));
		await expect.poll(() => field()).not.toBeNull();
		await userEvent.keyboard('Still{Enter}');
		expect(stored(page.rowDoc, page.ids.notes)).toEqual({ text: 'Still' });
	});
});

describe("a formula on a row's page", () => {
	it('shows its result read only, worked out again when a value it reads changes', async () => {
		// Mutation caught: the row's page showing the formula's text or nothing, its result taking an editor or a write, or
		// kept from before a value it reads changed.
		const page = makePage({ worked: true });
		await userEvent.click(valueEl(page.ids.cost));
		await userEvent.keyboard('21{Enter}');
		await expect.poll(() => text(valueEl(page.ids.twice))).toBe('42');
		expect(valueEl(page.ids.twice).getAttribute('aria-readonly')).toBe('true');
		await userEvent.click(valueEl(page.ids.twice));
		expect(field()).toBeNull();
		await userEvent.keyboard('{Delete}');
		expect(page.owner.sets.map((s) => s.field)).toEqual([page.ids.cost]);
		expect(stored(page.rowDoc, page.ids.twice)).toBeUndefined();
	});
});

describe("a row's properties and a change refused elsewhere", () => {
	it('says a refused change at its value, with Try again and Give up handed back, and nothing at one on its way', async () => {
		// Mutation caught: the fault not shown (the value read as stored), shown at another property or for a change still on
		// its way, not said to a screen reader, or *Try again* and *Give up* not handed back with the property.
		const page = makePage({ faults: ({ notes }) => new Map([[notes, { fault: 'Locked' }], ['on-its-way', { fault: null }]]) });
		await tick();
		const marks = document.querySelectorAll('[data-row-fault]');
		expect(marks.length).toBe(1);
		const line = marks[0].closest('[data-prop]') as HTMLElement;
		expect(line.dataset.prop).toBe(page.ids.notes);
		const described = valueEl(page.ids.notes).getAttribute('aria-describedby') ?? '';
		expect(text(document.getElementById(described))).toContain('Locked');
		expect(valueEl(page.ids.cost).hasAttribute('aria-describedby')).toBe(false);
		await userEvent.click(marks[0] as HTMLElement);
		await userEvent.click(await vi.waitUntil(() => document.querySelector<HTMLElement>('[data-fault-prop] button')));
		expect(page.owner.retried).toEqual([page.ids.notes]);
		const giveUp = document.querySelectorAll<HTMLElement>('[data-fault-prop] button')[1];
		await userEvent.click(giveUp);
		expect(page.owner.givenUp).toEqual([page.ids.notes]);
		expect(field()).toBeNull();
	});
});
