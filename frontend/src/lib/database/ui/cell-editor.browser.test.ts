/**
 * The Chromium project: the editors of one cell and the cell as read, as a member uses them. The owner is played by the
 * test: it records every `set` and `close`, applies each `set` to the value it hands back, and, where options are made
 * or changed, reads the database's document again after each change, as a view does. Each test names in a comment the
 * mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../../app.css';
import { DatabaseEdit } from '../edit';
import { observeDatabase, readDatabase } from '../read';
import { fieldOf } from '../types';
import type { Field, PropertyType, Row, Value } from '../types';
import type { CellAsk, CloseTo } from './cell-ask';
import CellEditor from './CellEditor.svelte';
import CellValue from './CellValue.svelte';
import { wordsOf } from './labels';

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';
const MEMBERS = [
	{ id: ALICE, name: 'Alice Smith' },
	{ id: BOB, name: 'Bob' }
];
const NOW = new Date(2026, 11, 25, 12);
const words = wordsOf(MEMBERS, NOW, 'en');

const cleanups: Array<() => void> = [];

/** Unmount everything mounted so far: one editor stands at a time, as in a view. */
async function dropAll(): Promise<void> {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
}

afterEach(dropAll);

/** What the owner saw. */
interface Owner {
	sets: Array<Value | null>;
	closes: CloseTo[];
	deleted: string[];
	/** `set` and the database's own changes, in the order they came. */
	order: string[];
	doc: Y.Doc | null;
	edit: DatabaseEdit | null;
	target: HTMLElement;
}

/** A field not kept in a database. */
function plain(type: PropertyType | 'title', name = 'Cell'): Field {
	return { id: type === 'title' ? 'title' : 'p', name, type, options: [] };
}

/** A database holding one property of `type` with options named `options` (a status's in `groups`), and its edit. */
function database(type: PropertyType, options: string[] = [], groups: Array<'todo' | 'doing' | 'done'> = []) {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const id = edit.addProperty({ type, name: 'Tags' }) as string;
	options.forEach((name, i) => edit.addOption(id, name, undefined, groups[i]));
	return { doc, edit, id };
}

/** The editor of `field` (or of property `propId` of `doc`, read again after each change) over a cell, its value
 * `value`; `locked`: no edit is given. */
async function open(
	field: Field | { doc: Y.Doc; edit: DatabaseEdit; id: string },
	value: Value | undefined,
	locked = false
): Promise<Owner> {
	const fromDoc = 'doc' in field ? field : null;
	const read = (): Field => (fromDoc === null ? (field as Field) : (fieldOf(readDatabase(fromDoc.doc), fromDoc.id) as Field));
	const state = new SvelteMap<string, unknown>([
		['field', read()],
		['value', value]
	]);
	const owner: Owner = {
		sets: [],
		closes: [],
		deleted: [],
		order: [],
		doc: fromDoc?.doc ?? null,
		edit: fromDoc?.edit ?? null,
		target: document.createElement('div')
	};
	const stop = fromDoc === null ? () => {} : observeDatabase(fromDoc.doc, () => state.set('field', read()));
	fromDoc?.doc.on('update', () => owner.order.push('database'));
	const ask: CellAsk = {
		get field() {
			return state.get('field') as Field;
		},
		get value() {
			return state.get('value') as Value | undefined;
		},
		words,
		members: MEMBERS,
		edit: locked ? null : (fromDoc?.edit ?? null),
		set(next) {
			owner.sets.push(next);
			owner.order.push('set');
			state.set('value', next ?? undefined);
		},
		close(to) {
			owner.closes.push(to);
		}
	};
	const cell = document.createElement('div');
	cell.style.cssText = 'position:absolute;left:40px;top:40px;width:200px;height:32px';
	document.body.append(cell, owner.target);
	const app = mount(CellEditor, {
		target: owner.target,
		props: { ask, anchor: cell, ondeleted: (name: string) => owner.deleted.push(name) }
	});
	cleanups.push(() => {
		void unmount(app);
		stop();
		cell.remove();
		owner.target.remove();
	});
	await tick();
	return owner;
}

const input = (): HTMLInputElement | HTMLTextAreaElement =>
	document.querySelector<HTMLInputElement | HTMLTextAreaElement>('[data-cell-input] .cf') as HTMLInputElement;
const picker = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-picker]');
const rows = (): string[] =>
	[...(picker()?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].map((one) =>
		(one.textContent ?? '').replace(/\s+/g, ' ').trim()
	);
const pickerField = (): HTMLInputElement => picker()?.querySelector<HTMLInputElement>('input[role="combobox"]') as HTMLInputElement;

describe('the field over a cell', () => {
	it('writes what stands on Enter, once, and an unchanged value not at all', async () => {
		// Mutation caught: a write on every keystroke, or on Enter a second write from the blur the close brings; an
		// unchanged value written again (one edit of the row's history for nothing).
		const owner = await open(plain('text'), { text: 'Old' });
		await expect.poll(() => document.activeElement === input()).toBe(true);
		expect(input().value).toBe('Old');
		await userEvent.keyboard('New{Enter}');
		expect(owner.sets).toEqual([{ text: 'New' }]);
		expect(owner.closes).toEqual(['down']);

		await dropAll();
		const same = await open(plain('url'), { text: 'example.com' });
		input().focus();
		await userEvent.keyboard('{Enter}');
		expect(same.sets).toEqual([]);
		expect(same.closes).toEqual(['down']);
	});

	it('writes nothing on Escape, and goes on with Tab and Shift+Tab', async () => {
		// Mutation caught: Escape writing what stands, or Tab and Shift+Tab sending the owner the same way.
		const owner = await open(plain('title'), { text: 'Plan' });
		input().focus();
		await userEvent.keyboard('Gone{Escape}');
		expect(owner.sets).toEqual([]);
		expect(owner.closes).toEqual(['stay']);

		await dropAll();
		const next = await open(plain('phone'), undefined);
		input().focus();
		await userEvent.keyboard('+1 555{Tab}');
		expect(next.sets).toEqual([{ text: '+1 555' }]);
		expect(next.closes).toEqual(['next']);

		await dropAll();
		const back = await open(plain('email'), { text: 'a@b.c' });
		input().focus();
		await userEvent.keyboard('x@y.z{Shift>}{Tab}{/Shift}');
		expect(back.closes).toEqual(['back']);
	});

	it('keeps a number that is none, says what is wrong beside it, and writes it once mended', async () => {
		// Mutation caught: an unreadable number written as nothing or the editor closed on it (what was typed lost), or the
		// words not tied to the field (a screen reader never hears why).
		const owner = await open(plain('number'), undefined);
		input().focus();
		await userEvent.keyboard('ten{Enter}');
		expect(owner.sets).toEqual([]);
		expect(owner.closes).toEqual([]);
		expect(input().value).toBe('ten');
		expect(input().getAttribute('aria-invalid')).toBe('true');
		const said = document.getElementById(input().getAttribute('aria-describedby') ?? '');
		expect(said?.textContent).toContain('Not a number');
		await userEvent.keyboard('{Control>}a{/Control}1,250.5{Tab}');
		expect(owner.sets).toEqual([{ number: 1250.5 }]);
		expect(owner.closes).toEqual(['next']);
	});

	it('writes what was typed when it is taken down', async () => {
		// Mutation: the field unmounted with what was typed in it, neither written nor said (the view left mid-word); or
		// written after Escape gave it up.
		const owner = await open(plain('text'), { text: 'old' });
		await userEvent.keyboard('new');
		await dropAll();
		expect(owner.sets).toEqual([{ text: 'new' }]);
		const other = await open(plain('text'), { text: 'old' });
		await userEvent.keyboard('new{Escape}');
		await dropAll();
		expect(other.sets).toEqual([]);
	});

	it('takes a line break in a text with Shift+Enter', async () => {
		// Mutation caught: Shift+Enter closing a text, or a text cell made one line.
		const owner = await open(plain('text'), undefined);
		input().focus();
		await userEvent.keyboard('a{Shift>}{Enter}{/Shift}b{Enter}');
		expect(owner.sets).toEqual([{ text: 'a\nb' }]);
	});
});

describe('the option picker', () => {
	it("makes the option first, in offidia's next colour, then chooses it, and a select closes on it", async () => {
		// Mutation caught: the value written before the option exists (a peer reads an id of nothing), the option made in
		// the default colour, or a select left open after its one pick.
		const db = database('select', ['Low']);
		const owner = await open(db, undefined);
		await expect.poll(() => picker() !== null).toBe(true);
		await userEvent.keyboard('Urgent');
		expect(rows()).toEqual(['Create Urgent']);
		owner.order.length = 0;
		await userEvent.keyboard('{Enter}');
		const made = readDatabase(db.doc).properties[0].options.find((o) => o.name === 'Urgent');
		expect(made?.color).toBe('brown');
		expect(owner.sets).toEqual([{ options: [made?.id] }]);
		expect(owner.order).toEqual(['database', 'set']);
		expect(owner.closes).toEqual(['stay']);
	});

	it('opens a single choice on the option chosen, which Enter keeps', async () => {
		// Mutation caught: Enter right after opening taking the value off, or choosing the first option in its place.
		const db = database('select', ['Low', 'High']);
		const [, high] = readDatabase(db.doc).properties[0].options;
		const owner = await open(db, { options: [high.id] });
		await expect.poll(() => picker() !== null).toBe(true);
		await userEvent.keyboard('{Enter}');
		expect(owner.sets).toEqual([]);
		expect(owner.closes).toEqual(['stay']);
	});

	it('stays open on a multi-select, takes the last off with Backspace, and makes nothing when locked', async () => {
		// Mutation caught: a multi-select closing after one pick, Backspace taking the first chosen off, or *Create* offered
		// where options cannot be made.
		const db = database('multi_select', ['Alpha', 'Beta']);
		const [alpha, beta] = readDatabase(db.doc).properties[0].options;
		const owner = await open(db, undefined);
		await expect.poll(() => picker() !== null).toBe(true);
		await userEvent.keyboard('{Enter}{ArrowDown}{Enter}');
		expect(owner.sets).toEqual([{ options: [alpha.id] }, { options: [alpha.id, beta.id] }]);
		expect(owner.closes).toEqual([]);
		expect(picker()?.querySelectorAll('[aria-selected="true"]').length).toBe(2);
		await userEvent.keyboard('{Backspace}');
		expect(owner.sets.at(-1)).toEqual({ options: [alpha.id] });
		await dropAll();

		await open(db, undefined, true);
		await expect.poll(() => picker() !== null).toBe(true);
		await userEvent.keyboard('Zed');
		expect(rows()).toEqual([]);
		expect(picker()?.textContent).toContain('No option by that name');
	});

	it("lists a status's options under their groups, each saying its group", async () => {
		// Mutation caught: a status listed in its stored order, or a group told by the dot's colour alone.
		const db = database('status', ['Shipped', 'Idea', 'Building'], ['done', 'todo', 'doing']);
		await open(db, undefined);
		await expect.poll(() => picker() !== null).toBe(true);
		const headings = [...(picker()?.querySelectorAll('.sec') ?? [])].map((one) => one.textContent);
		expect(headings).toEqual(['To-do', 'In progress', 'Done']);
		expect(rows()).toEqual(['Idea, To-do', 'Building, In progress', 'Shipped, Done']);
	});

	it("renames, recolours and deletes an option from its editor, the delete told to the owner", async () => {
		// Mutation caught: a rename written on every keystroke or never, a colour written to another option, or a delete
		// that removes the option instead of marking it, or does not tell the owner (no undo offered).
		const db = database('select', ['Warm']);
		const owner = await open(db, undefined);
		await expect.poll(() => picker() !== null).toBe(true);
		await userEvent.keyboard('{ArrowRight}');
		const name = (): HTMLInputElement => document.querySelector<HTMLInputElement>('[data-option-edit] .name') as HTMLInputElement;
		await expect.poll(() => document.activeElement === name()).toBe(true);
		await userEvent.keyboard('Hot{Enter}');
		expect(readDatabase(db.doc).properties[0].options[0].name).toBe('Hot');
		await expect.poll(() => rows()).toEqual(['Hot']);
		await userEvent.keyboard('{ArrowRight}');
		await expect.poll(() => document.querySelector('[data-option-edit]') !== null).toBe(true);
		await userEvent.click(document.querySelector<HTMLElement>('[data-option-edit] [role="radio"]:nth-child(10)') as HTMLElement);
		expect(readDatabase(db.doc).properties[0].options[0].color).toBe('red');
		const del = [...document.querySelectorAll<HTMLElement>('[data-option-edit] button')].find((b) => b.textContent?.includes('Delete option'));
		await userEvent.click(del as HTMLElement);
		expect(owner.deleted).toEqual(['Hot']);
		expect(readDatabase(db.doc).properties[0].options).toEqual([]);
		const stored = (db.doc.getMap('props').get(db.id) as Y.Map<Y.Map<Y.Map<unknown>>>).get('options');
		expect([...(stored?.values() ?? [])].map((o) => o.get('deleted'))).toEqual([true]);
		expect(owner.sets).toEqual([]);
	});
});

describe('the person picker', () => {
	it('finds a member by a later word, and shows one no longer a member, who can be taken off', async () => {
		// Mutation caught: a member who left dropped from what is shown (their place in the value unseen and untakeable),
		// or the list finding only by a name's start.
		const owner = await open(plain('person'), { people: [ALICE, GONE] });
		await expect.poll(() => picker() !== null).toBe(true);
		const gone = picker()?.querySelector<HTMLElement>(`[data-person="${GONE}"]`);
		expect(gone?.textContent).toContain('no longer a member');
		await userEvent.click(gone?.querySelector('button') as HTMLElement);
		expect(owner.sets).toEqual([{ people: [ALICE] }]);
		pickerField().focus();
		await userEvent.keyboard('smi');
		expect(rows()).toEqual(['A Alice Smith']);
		await userEvent.keyboard('{Enter}');
		expect(owner.sets.at(-1)).toBeNull();
		expect(owner.closes).toEqual([]);
	});
});

describe('the date picker', () => {
	it('writes a date typed in words, keeps one that is none, and puts a time on both ends', async () => {
		// Mutation caught: an unreadable date written as nothing (the value lost) or the field emptied; a time added to the
		// start alone.
		const owner = await open(plain('date'), { date: '2026-12-10', end: '2026-12-12' });
		await expect.poll(() => document.querySelector('[data-date-picker]') !== null).toBe(true);
		const field = document.querySelector<HTMLInputElement>('[data-date-picker] .dq') as HTMLInputElement;
		await expect.poll(() => document.activeElement === field).toBe(true);
		const time = [...document.querySelectorAll<HTMLLabelElement>('[data-date-picker] label')].find((l) => l.textContent?.includes('Include time'));
		await userEvent.click(time?.querySelector('input') as HTMLElement);
		expect(owner.sets).toEqual([{ date: '2026-12-10T09:00', end: '2026-12-12T09:00' }]);
		field.focus();
		await userEvent.keyboard('nonsense{Enter}');
		expect(owner.sets.length).toBe(1);
		expect(field.value).toBe('nonsense');
		expect(field.getAttribute('aria-invalid')).toBe('true');
		await userEvent.keyboard('{Control>}a{/Control}tomorrow{Enter}');
		expect(owner.sets.at(-1)).toEqual({ date: '2026-12-26' });
		expect(owner.closes).toEqual([]);
	});
});

describe('a date typed and left by a press outside', () => {
	it('is written; a word that is none keeps the picker open', async () => {
		// Mutation: a typed date dropped by the press that closes the picker, or a word that is none lost with it.
		const owner = await open(plain('date'), undefined);
		await userEvent.keyboard('25.12.2026');
		await userEvent.click(document.body, { position: { x: 5, y: 5 } });
		expect(owner.sets).toEqual([{ date: '2026-12-25' }]);
		expect(owner.closes).toEqual(['stay']);
		await dropAll();
		const other = await open(plain('date'), undefined);
		await userEvent.keyboard('nonsense');
		await userEvent.click(document.body, { position: { x: 5, y: 5 } });
		expect(other.closes).toEqual([]);
		expect(document.querySelector('[data-date-picker] [role="alert"]')).not.toBeNull();
	});
});

describe('a cell as read', () => {
	/** A row named `title` holding `values`. */
	function row(values: Record<string, Value>, over: Partial<Row> = {}): Row {
		return {
			id: 'r',
			title: '',
			icon: null,
			position: 'a0',
			createdBy: ALICE,
			createdAt: '2026-12-01T10:00:00Z',
			editedBy: BOB,
			editedAt: '2026-12-01T10:00:00Z',
			number: null,
			values: new Map(Object.entries(values)),
			...over
		};
	}

	function show(field: Field, r: Row, wrap = false): HTMLElement {
		const target = document.createElement('div');
		document.body.append(target);
		const app = mount(CellValue, { target, props: { field, row: r, words, wrap } });
		cleanups.push(() => {
			void unmount(app);
			target.remove();
		});
		return target;
	}

	it('never leads a URL to javascript:, and says the untitled, a box and a status in words', async () => {
		// Mutation caught: a URL linked as it stands whatever its scheme (`javascript:` runs on a press), an untitled row
		// shown blank, a box or a status told by colour alone, or a nameless option drawn as nothing.
		const url = show(plain('url'), row({ p: { text: 'javascript:alert(1)' } }));
		const mail = show(plain('url'), row({ p: { text: 'mailto:a@b.c' } }));
		const titled = show(plain('title'), row({}));
		const box = show(plain('checkbox', 'Done'), row({ p: { check: true } }));
		const status: Field = { id: 'p', name: 'S', type: 'status', options: [{ id: 'o', name: '', group: 'done' }] };
		const st = show(status, row({ p: { options: ['o'] } }));
		await tick();
		expect(url.querySelector('a')?.getAttribute('href')).toBe('https://javascript:alert(1)');
		expect(mail.querySelector('a')?.getAttribute('href')).toBe('mailto:a@b.c');
		expect(titled.querySelector('.faint')?.textContent).toBe('Untitled');
		expect(box.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Done: Checked');
		const pill = st.querySelector<HTMLElement>('[data-option-pill]');
		expect(pill?.textContent).toBe(' , Done');
		expect(pill?.getBoundingClientRect().width).toBeGreaterThan(10);
	});

	it('starts a title at the edge of its cell, and keeps one with an emoji on the same line as one without', async () => {
		// Mutation caught: a blank left in the markup before the title, which a card's wrapping cell shows; the emoji
		// set below the title's line, which makes its row's title stand higher than its neighbours'.
		const bare = show(plain('title'), { ...row({}), title: 'Same' }, true);
		const marked = show(plain('title'), { ...row({}), title: 'Same', icon: '🎨' }, true);
		await tick();
		const title = (cell: HTMLElement): DOMRect => {
			const text = [...(cell.querySelector('.tv')?.childNodes ?? [])].find((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.includes('Same'));
			const range = document.createRange();
			range.selectNode(text as Node);
			return range.getBoundingClientRect();
		};
		expect(bare.querySelector('.tv')?.textContent).toBe('Same');
		const within = (cell: HTMLElement): number => title(cell).top - cell.getBoundingClientRect().top;
		expect(Math.abs(within(marked) - within(bare))).toBeLessThanOrEqual(1);
	});
});
