/**
 * The Chromium project: a property's menu, a new property and a view's settings, as a member uses them over a real
 * database document read again after each change, as a view does. The owner is played by the test: it records what the
 * menus hand it. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../../app.css';
import { getLocale, overwriteGetLocale } from '#lib/paraglide/runtime.js';
import { DatabaseEdit } from '../edit';
import { observeDatabase, readDatabase } from '../read';
import { allGroups, levelOf } from '../group';
import type { Group } from '../group';
import { row, words } from '../test-rows';
import { fieldOf } from '../types';
import type { Database, Sort } from '../types';
import NewProperty from './NewProperty.svelte';
import PropertyMenu from './PropertyMenu.svelte';
import ViewMenu from './ViewMenu.svelte';

const cleanups: Array<() => void> = [];
/** The databases' observers, kept until the test ends. */
const stops: Array<() => void> = [];
afterEach(async () => {
	for (const drop of [...cleanups.splice(0), ...stops.splice(0)]) drop();
	await tick();
});

/** What the owner was handed. */
interface Owner {
	sorts: Sort[];
	filters: string[];
	closes: number;
	deleted: string[];
	opened: string[];
}

/** A database of a number, a select and a created time, read into a reactive store after each change. */
function makeDatabase() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const cost = edit.addProperty({ type: 'number', name: 'Cost' }) as string;
	const kind = edit.addProperty({ type: 'select', name: 'Kind' }) as string;
	edit.addOption(kind, 'Bug');
	const made = edit.addProperty({ type: 'created_at', name: 'Made' }) as string;
	const state = new SvelteMap<string, Database>([['db', readDatabase(doc)]]);
	const stop = observeDatabase(doc, () => state.set('db', readDatabase(doc)));
	stops.push(stop);
	return { doc, edit, ids: { cost, kind, made }, db: () => state.get('db') as Database };
}

function place(): { anchor: HTMLElement; target: HTMLElement } {
	const anchor = document.createElement('div');
	anchor.style.cssText = 'position:absolute;left:40px;top:40px;width:160px;height:30px';
	const target = document.createElement('div');
	document.body.append(anchor, target);
	return { anchor, target };
}

function owner(): Owner {
	return { sorts: [], filters: [], closes: 0, deleted: [], opened: [] };
}

/** The menu of property `prop`; `locked`: no edit. */
async function openProperty(base: ReturnType<typeof makeDatabase>, prop: string, locked = false, viewless = false): Promise<Owner> {
	const seen = owner();
	const { anchor, target } = place();
	const app = mount(PropertyMenu, {
		target,
		props: {
			get database() {
				return base.db();
			},
			get view() {
				return viewless ? null : base.db().views[0];
			},
			field: fieldOf(base.db(), prop) as NonNullable<ReturnType<typeof fieldOf>>,
			edit: locked ? null : base.edit,
			anchor,
			words: words(),
			onsort: (s: Sort) => seen.sorts.push(s),
			onfilter: (p: string) => seen.filters.push(p),
			onclose: () => (seen.closes += 1),
			ondeleted: (name: string) => seen.deleted.push(name),
			onopen: (id: string) => seen.opened.push(id)
		}
	});
	cleanups.push(() => {
		void unmount(app);
		anchor.remove();
		target.remove();
	});
	await expect.poll(() => menu()).not.toBeNull();
	return seen;
}

const menu = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-property-menu]');
const buttons = (root: HTMLElement | null): string[] =>
	[...(root?.querySelectorAll<HTMLButtonElement>('button') ?? [])].map((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').replace(/\s+/g, ' ').trim());
const button = (root: HTMLElement | null, name: string): HTMLButtonElement =>
	[...(root?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
		(b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim() === name || b.getAttribute('aria-label') === name
	) as HTMLButtonElement;

describe("a property's menu", () => {
	it('renames on Enter, a blank name taking its type\'s, and changes the type from the list', async () => {
		// Mutation caught: the name written on every keystroke, a blank name stored blank (a column with no heading), the
		// type list writing the type it already has, or offering a relation (which needs a database to point at).
		const base = makeDatabase();
		await openProperty(base, base.ids.cost);
		const name = menu()?.querySelector<HTMLInputElement>('input[aria-label="Property name"]') as HTMLInputElement;
		await expect.poll(() => document.activeElement === name).toBe(true);
		expect(name.value).toBe('Cost');
		const writes: number[] = [];
		base.doc.on('update', () => writes.push(1));
		await userEvent.keyboard('Price{Enter}');
		expect(writes).toHaveLength(1);
		expect(fieldOf(base.db(), base.ids.cost)?.name).toBe('Price');
		await userEvent.clear(name);
		await userEvent.keyboard('{Enter}');
		expect(fieldOf(base.db(), base.ids.cost)?.name).toBe('Number');

		await userEvent.click(menu()?.querySelector('button[aria-expanded]') as HTMLButtonElement);
		expect(menu()?.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Number');
		const types = [...(menu()?.querySelectorAll('[role="radio"]') ?? [])].map((one) => one.textContent ?? '');
		expect(types.some((one) => one.includes('Text'))).toBe(true);
		expect(types.some((one) => one.includes('Relation'))).toBe(false);
		await userEvent.click(button(menu(), 'Checkbox'));
		expect(fieldOf(base.db(), base.ids.cost)?.type).toBe('checkbox');
		await expect.poll(() => menu()?.querySelector('input[aria-label="Property name"]')).not.toBeNull();
	});

	it('hands sorting and filtering to the owner, and hides, wraps and deletes in the view', async () => {
		// Mutation caught: a sort or a filter written into the view (it is the member's own, D-054), *Hide* hiding in every
		// view, wrap not told as pressed, or a deletion not told to the owner (no undo offered).
		const base = makeDatabase();
		let seen = await openProperty(base, base.ids.cost);
		await userEvent.click(button(menu(), 'Sort descending'));
		expect(seen.sorts).toEqual([{ prop: base.ids.cost, desc: true }]);
		expect(seen.closes).toBe(1);
		expect(base.db().views[0].sorts).toEqual([]);
		cleanups.splice(0).forEach((d) => d());
		await tick();

		seen = await openProperty(base, base.ids.cost);
		await userEvent.click(button(menu(), 'Filter'));
		expect(seen.filters).toEqual([base.ids.cost]);
		cleanups.splice(0).forEach((d) => d());
		await tick();

		seen = await openProperty(base, base.ids.cost);
		const wrap = button(menu(), 'Wrap content');
		await userEvent.click(wrap);
		expect(base.db().views[0].columns.find((c) => c.prop === base.ids.cost)?.wrap).toBe(true);
		expect(button(menu(), 'Wrap content').getAttribute('aria-pressed')).toBe('true');
		await userEvent.click(button(menu(), 'Hide in view'));
		expect(base.db().views[0].columns.find((c) => c.prop === base.ids.cost)?.hidden).toBe(true);
		cleanups.splice(0).forEach((d) => d());
		await tick();

		seen = await openProperty(base, base.ids.kind);
		await userEvent.click(button(menu(), 'Delete property'));
		expect(seen.deleted).toEqual(['Kind']);
		expect(base.db().properties.map((p) => p.name)).toEqual(['Cost', 'Made']);
	});

	it('inserts a text property right of it, in the database and in the view, and tells its id', async () => {
		// Mutation caught: the new column placed last in the view (inserted where the member did not ask), or its id not
		// told (its menu cannot open for the name).
		const base = makeDatabase();
		const seen = await openProperty(base, base.ids.cost);
		await userEvent.click(button(menu(), 'Insert right'));
		const made = seen.opened[0];
		expect(base.db().views[0].columns.map((c) => c.prop)).toEqual(['title', base.ids.cost, made, base.ids.kind, base.ids.made]);
		expect(fieldOf(base.db(), made)).toMatchObject({ type: 'text', name: 'Text' });
	});

	it('edits options in its place, and a computed type keeps none', async () => {
		// Mutation caught: *Add option* making an option with no editor to name it, or an options section on a created time.
		const base = makeDatabase();
		await openProperty(base, base.ids.kind);
		await userEvent.click(button(menu(), 'Add option'));
		expect(base.db().properties.find((p) => p.id === base.ids.kind)?.options.map((o) => o.name)).toEqual(['Bug', 'Option 2']);
		await expect.poll(() => document.querySelector('[data-option-edit]')).not.toBeNull();
		await userEvent.keyboard('Feature{Enter}');
		expect(base.db().properties.find((p) => p.id === base.ids.kind)?.options.map((o) => o.name)).toEqual(['Bug', 'Feature']);
		cleanups.splice(0).forEach((d) => d());
		await tick();

		await openProperty(base, base.ids.made);
		expect(menu()?.textContent).not.toContain('Options');
		expect(menu()?.querySelector('button[aria-expanded]')?.textContent).toContain('Created time');
	});

	it("gives the title its name, sort, filter and wrap only, and a locked database nothing that writes", async () => {
		// Mutation caught: the title offered a type, *Hide* or *Delete* (a database without its title), or a locked
		// database offered a rename or a deletion.
		const base = makeDatabase();
		await openProperty(base, 'title');
		expect(buttons(menu())).toEqual(['Sort ascending', 'Sort descending', 'Filter', 'Wrap content']);
		expect(menu()?.querySelector('input[aria-label="Property name"]')).not.toBeNull();
		cleanups.splice(0).forEach((d) => d());
		await tick();

		await openProperty(base, base.ids.cost, true);
		expect(buttons(menu())).toEqual(['Sort ascending', 'Sort descending', 'Filter']);
		expect(menu()?.querySelector('input')).toBeNull();
		expect(menu()?.textContent).toContain('Cost');
	});

	it("without a view (a row's page) offers no view's entry, and inserts in the database's order alone", async () => {
		// Mutation caught: sorting, filtering, hiding, wrapping or the width offered where no view is, an insertion
		// writing into a view (or failing for want of one), or a locked database left with an empty frame of entries.
		const base = makeDatabase();
		const seen = await openProperty(base, base.ids.cost, false, true);
		expect(buttons(menu()).slice(-4)).toEqual(['Insert left', 'Insert right', 'Duplicate property', 'Delete property']);
		for (const absent of ['Sort ascending', 'Sort descending', 'Filter', 'Hide in view', 'Wrap content']) expect(buttons(menu())).not.toContain(absent);
		expect(menu()?.querySelector('input[type="number"]')).toBeNull();
		await userEvent.click(button(menu(), 'Insert left'));
		const made = seen.opened[0];
		expect(base.db().properties.map((p) => p.id)).toEqual([made, base.ids.cost, base.ids.kind, base.ids.made]);
		expect(base.doc.getMap('views').size).toBe(0);
		cleanups.splice(0).forEach((d) => d());
		await tick();

		await openProperty(base, base.ids.cost, true, true);
		expect(buttons(menu())).toEqual([]);
		expect(menu()?.querySelector('.acts')).toBeNull();
		expect(menu()?.textContent).toContain('Cost');
	});
});

describe('a new property', () => {
	it('is made of the name typed and the type picked, after the one given, in the view too', async () => {
		// Mutation caught: the typed name dropped (the type's name stored), the property placed last in the view, or made
		// twice (a pick and the close it brings).
		const base = makeDatabase();
		const made: string[] = [];
		let closes = 0;
		const { anchor, target } = place();
		const app = mount(NewProperty, {
			target,
			props: {
				edit: base.edit,
				anchor,
				after: 'title',
				get view() {
					return base.db().views[0];
				},
				onmade: (id: string) => made.push(id),
				onclose: () => (closes += 1)
			}
		});
		cleanups.push(() => {
			void unmount(app);
			anchor.remove();
			target.remove();
		});
		await expect.poll(() => document.querySelector('[data-picker] input')).not.toBeNull();
		// Mutation caught: a relation offered among the types, made with no database to point at.
		expect(document.querySelector('[data-picker]')?.textContent).toContain('Last edited by');
		expect(document.querySelector('[data-picker]')?.textContent).not.toContain('Relation');
		await userEvent.keyboard('Price{ArrowDown}{Enter}');
		expect(made).toHaveLength(1);
		expect(closes).toBe(1);
		expect(fieldOf(base.db(), made[0])).toMatchObject({ name: 'Price', type: 'number' });
		expect(base.db().views[0].columns.map((c) => c.prop).slice(0, 2)).toEqual(['title', made[0]]);
		expect(base.db().properties).toHaveLength(4);
	});
});

describe("a view's settings", () => {
	async function openView(base: ReturnType<typeof makeDatabase>, locked = false, groups?: () => Group[]) {
		const seen = { closes: 0, deleted: [] as string[], opened: [] as string[], csv: 0 };
		const { anchor, target } = place();
		const first = base.db().views[0];
		const app = mount(ViewMenu, {
			target,
			props: {
				get database() {
					return base.db();
				},
				view: first,
				edit: locked ? null : base.edit,
				anchor,
				onclose: () => (seen.closes += 1),
				ondeleted: (name: string) => seen.deleted.push(name),
				oncsv: () => (seen.csv += 1),
				onopen: (id: string) => seen.opened.push(id),
				get groups() {
					return groups?.() ?? [];
				}
			}
		});
		cleanups.push(() => {
			void unmount(app);
			anchor.remove();
			target.remove();
		});
		await expect.poll(() => document.querySelector('[data-view-menu]')).not.toBeNull();
		return seen;
	}
	const vm = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-view-menu]');

	it('holds every kind’s name in its button, in Russian too', async () => {
		// Mutation caught: the kinds four across, *Календарь* and *Форма* past the menu's edge.
		const was = getLocale;
		overwriteGetLocale(() => 'ru');
		cleanups.push(() => overwriteGetLocale(was));
		await openView(makeDatabase());
		const kinds = [...(vm()?.querySelectorAll<HTMLElement>('.kind') ?? [])];
		expect(kinds.map((k) => k.textContent?.trim())).toContain('Календарь');
		const edge = (vm() as HTMLElement).getBoundingClientRect().right;
		for (const kind of kinds) {
			expect(kind.scrollWidth).toBeLessThanOrEqual(kind.clientWidth);
			expect(kind.getBoundingClientRect().right).toBeLessThan(edge);
		}
	});

	it('renames, changes the kind and the grouping, each one edit shared at once', async () => {
		// Mutation caught: the name written blank as the kind's English word, the kind not told as checked, or grouping by a
		// property of a type not grouped by offered, or a number (grouped by since D-072) left out.
		const base = makeDatabase();
		await openView(base);
		await userEvent.keyboard('Open bugs{Enter}');
		const id = base.db().views[0].id;
		expect(base.db().views[0].name).toBe('Open bugs');
		await userEvent.click(button(vm(), 'Board'));
		expect(base.db().views.find((v) => v.id === id)?.kind).toBe('board');
		expect(vm()?.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toContain('Board');
		const group = vm()?.querySelector<HTMLSelectElement>('select') as HTMLSelectElement;
		expect([...group.options].map((o) => o.textContent)).toEqual(['None', 'Cost', 'Kind', 'Made']);
		await userEvent.selectOptions(group, 'Made');
		expect(base.db().views[0].group).toBe(base.ids.made);
		await userEvent.click(vm()?.querySelector('input[data-hide-empty]') as HTMLInputElement);
		expect(base.db().views[0].hideEmpty).toBe(true);
	});

	it('hides a group by its tick, says how many are hidden, and groups dates by the unit chosen', async () => {
		// Mutation caught: a group's tick not writing its key, the count of hidden groups not said, the tick left on, the
		// hidden groups kept for another property, or no unit offered or written for a date.
		const base = makeDatabase();
		const viewId = base.db().views[0].id;
		base.edit.setGroup(viewId, base.ids.kind);
		const bug = base.db().properties.find((p) => p.id === base.ids.kind)?.options[0]?.id ?? '';
		const rows = [row('a', { [base.ids.kind]: { options: [bug] } }), row('b')];
		const groups = (): Group[] => {
			const level = levelOf(base.db().views[0], base.db(), words());
			return level === undefined ? [] : allGroups(rows, level, words());
		};
		await openView(base, false, groups);
		const item = (key: string): HTMLInputElement => vm()?.querySelector(`[data-group-item="${key}"] input`) as HTMLInputElement;
		expect([...(vm()?.querySelectorAll<HTMLElement>('[data-group-item]') ?? [])].map((el) => el.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['No Kind 1', 'Bug 1']);
		expect(vm()?.querySelector('[data-group-hidden]')).toBeNull();
		await userEvent.click(item(bug));
		expect(base.db().views[0].grouping?.hidden).toEqual([bug]);
		await expect.poll(() => vm()?.querySelector('[data-group-hidden]')?.textContent).toBe('Hidden groups: 1');
		expect(item(bug).checked).toBe(false);
		const group = vm()?.querySelector<HTMLSelectElement>('select') as HTMLSelectElement;
		await userEvent.selectOptions(group, 'Made');
		expect(base.db().views[0].grouping).toBeUndefined();
		const unit = vm()?.querySelector<HTMLSelectElement>('[data-group-unit]') as HTMLSelectElement;
		expect([...unit.options].map((o) => o.textContent)).toEqual(['Relative', 'Day', 'Week', 'Month', 'Year']);
		expect(unit.value).toBe('month');
		await userEvent.selectOptions(unit, 'Week');
		expect(base.db().views[0].grouping).toEqual({ by: 'week' });
		await expect.poll(() => (vm()?.querySelector('[data-group-unit]') as HTMLSelectElement).value).toBe('week');
	});

	it('lays a calendar by a date property where the grouping stands, the grouping kept', async () => {
		// Mutation caught: *Calendar by* offering properties of other types, the choice not written, *Group by* still shown
		// on a calendar, or the grouping dropped when the view becomes a calendar.
		const base = makeDatabase();
		const due = base.edit.addProperty({ type: 'date', name: 'Due' }) as string;
		const start = base.edit.addProperty({ type: 'date', name: 'Start' }) as string;
		base.edit.setGroup(base.db().views[0].id, base.ids.kind);
		await openView(base);
		await userEvent.click(button(vm(), 'Calendar'));
		expect(base.db().views[0]).toMatchObject({ kind: 'calendar', date: due, group: base.ids.kind });
		const by = vm()?.querySelector<HTMLSelectElement>('[data-calendar-by]') as HTMLSelectElement;
		expect([...by.options].map((o) => o.textContent)).toEqual(['Due', 'Start']);
		expect(vm()?.querySelectorAll('select')).toHaveLength(1);
		expect(vm()?.textContent).not.toContain('Group by');
		await userEvent.selectOptions(by, 'Start');
		expect(base.db().views[0].date).toBe(start);
		await userEvent.click(button(vm(), 'Table'));
		const group = vm()?.querySelector<HTMLSelectElement>('select') as HTMLSelectElement;
		expect(group.value).toBe(base.ids.kind);
	});

	it('lays a timeline by a date to an end, at a scale, its table at the left and the columns there, the grouping kept', async () => {
		// Mutation caught: *End date* offering the view's own date or no *None*, the end, the scale or month written as a
		// key not written, the table at the left not dropped, a property's place there not written or the title's offered,
		// *Group by* not shown on a timeline.
		const base = makeDatabase();
		const due = base.edit.addProperty({ type: 'date', name: 'Due' }) as string;
		const until = base.edit.addProperty({ type: 'date', name: 'Until' }) as string;
		base.edit.setGroup(base.db().views[0].id, base.ids.kind);
		await openView(base);
		await userEvent.click(button(vm(), 'Timeline'));
		expect(base.db().views[0]).toMatchObject({ kind: 'timeline', date: due, group: base.ids.kind });
		expect(vm()?.textContent).toContain('Group by');
		const end = vm()?.querySelector<HTMLSelectElement>('[data-timeline-end]') as HTMLSelectElement;
		expect([...end.options].map((o) => o.textContent)).toEqual(["None: one day, or the date's own range", 'Until']);
		await userEvent.selectOptions(end, 'Until');
		expect(base.db().views[0].dateEnd).toBe(until);
		const scale = vm()?.querySelector<HTMLSelectElement>('[data-timeline-scale]') as HTMLSelectElement;
		expect(scale.value).toBe('');
		await userEvent.selectOptions(scale, 'Week');
		expect(base.db().views[0].scale).toBe('week');
		await userEvent.selectOptions(scale, 'Month');
		expect(base.db().views[0].scale).toBeUndefined();
		expect(vm()?.querySelector<HTMLInputElement>('[data-side-col="title"]')?.disabled).toBe(true);
		await userEvent.click(vm()?.querySelector('[data-side-col="' + base.ids.cost + '"]') as HTMLInputElement);
		expect(base.db().views[0].columns.find((c) => c.prop === base.ids.cost)?.side).toBe(true);
		await userEvent.click(vm()?.querySelector('[data-timeline-side]') as HTMLInputElement);
		expect(base.db().views[0].noSide).toBe(true);
		expect(vm()?.querySelector('[data-side-col]')).toBeNull();
	});

	it("turns into a gallery whose cards preview a files property or nothing, at a size, the grouping kept", async () => {
		// Mutation caught: *Card preview* offering properties that are no files, `none` or the page's own not written, the
		// card size not written or medium written as a key, *Group by* not shown on a gallery, the settings shown on a table.
		const base = makeDatabase();
		const photos = base.edit.addProperty({ type: 'files', name: 'Photos' }) as string;
		base.edit.setGroup(base.db().views[0].id, base.ids.kind);
		await openView(base);
		expect(vm()?.querySelector('[data-card-preview]')).toBeNull();
		await userEvent.click(button(vm(), 'Gallery'));
		expect(base.db().views[0]).toMatchObject({ kind: 'gallery', group: base.ids.kind });
		const preview = vm()?.querySelector<HTMLSelectElement>('[data-card-preview]') as HTMLSelectElement;
		expect([...preview.options].map((o) => o.textContent)).toEqual(['Page cover and content', 'Photos', 'None']);
		await userEvent.selectOptions(preview, 'Photos');
		expect(base.db().views[0].cover).toBe(photos);
		await userEvent.selectOptions(preview, 'None');
		expect(base.db().views[0].cover).toBe('none');
		await userEvent.selectOptions(preview, 'Page cover and content');
		expect(base.db().views[0].cover).toBeUndefined();
		const size = vm()?.querySelector<HTMLSelectElement>('[data-card-size]') as HTMLSelectElement;
		expect([...size.options].map((o) => o.textContent)).toEqual(['Small', 'Medium', 'Large']);
		await userEvent.selectOptions(size, 'Large');
		expect(base.db().views[0].card).toBe('large');
		await userEvent.selectOptions(size, 'Medium');
		expect(base.db().views[0].card).toBeUndefined();
		expect(vm()?.textContent).toContain('Group by');
	});

	it('hides a property and moves it by the keyboard, the title always shown', async () => {
		// Mutation caught: the title hidden, or ↓ on a grip placing the column after the wrong one.
		const base = makeDatabase();
		await openView(base);
		const rows = (): HTMLElement[] => [...(vm()?.querySelectorAll<HTMLElement>('[data-column-row]') ?? [])];
		expect(rows()[0].querySelector<HTMLInputElement>('input')?.disabled).toBe(true);
		await userEvent.click(rows()[1].querySelector('input') as HTMLInputElement);
		expect(base.db().views[0].columns.find((c) => c.prop === base.ids.cost)?.hidden).toBe(true);
		(rows()[1].querySelector('.grip') as HTMLElement).focus();
		await userEvent.keyboard('{ArrowDown}');
		expect(base.db().views[0].columns.map((c) => c.prop)).toEqual(['title', base.ids.kind, base.ids.cost, base.ids.made]);
		await expect.poll(() => document.activeElement === rows()[2].querySelector('.grip')).toBe(true);
	});

	it('duplicates, deletes all but the last view, and offers only the export when locked', async () => {
		// Mutation caught: the last view deletable (a database left showing its fallback table unasked), the copy's id not
		// told, or a locked database offered a write.
		const base = makeDatabase();
		let seen = await openView(base);
		expect(button(vm(), 'Delete view').disabled).toBe(true);
		await userEvent.click(button(vm(), 'Duplicate view'));
		expect(base.db().views.map((v) => v.name)).toEqual(['', 'Table (copy)']);
		expect(seen.opened).toEqual([base.db().views[1].id]);
		cleanups.splice(0).forEach((d) => d());
		await tick();

		seen = await openView(base);
		await userEvent.click(button(vm(), 'Delete view'));
		expect(seen.deleted).toEqual(['Table']);
		expect(base.db().views.map((v) => v.name)).toEqual(['Table (copy)']);
		cleanups.splice(0).forEach((d) => d());
		await tick();

		seen = await openView(base, true);
		expect(buttons(vm())).toEqual(['Export as CSV']);
		await userEvent.click(button(vm(), 'Export as CSV'));
		expect(seen.csv).toBe(1);
	});
});
