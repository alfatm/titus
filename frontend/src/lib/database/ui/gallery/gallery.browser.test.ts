/**
 * The Chromium project: a database's gallery (D-062) as a member uses it. The owner is played by the test: a real
 * database document, rows kept in a reactive store, written by `onset` and placed by `onplace`, grouped again as a view
 * does, the previews answered from a map, and every call recorded. Pointer drags are dispatched as the browser sends
 * them. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';

import '../../../../app.css';
import type { PagePreview } from '../../gallery';
import { groupRows } from '../../group';
import type { Group } from '../../group';
import { observeDatabase, readDatabase } from '../../read';
import type { Database, Field, Row, Value, View } from '../../types';
import DatabaseGallery from '../DatabaseGallery.svelte';
import { dragTo, frames, makeDatabase, makeRow, placed, words } from '../table/table-harness';

/** A picture a browser shows: one red pixel. */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
/** An upload no server here answers: a picture that does not load. */
const MISSING = 'asset:' + 'cd'.repeat(32);

interface Options {
	rows?: (ids: ReturnType<typeof makeDatabase>['ids'] & { photos: string }) => Row[];
	previews?: Record<string, PagePreview>;
	subs?: Record<string, { done: number | null; total: number }>;
	cover?: 'photos' | 'none';
	card?: 'small' | 'large';
	group?: boolean;
	readonly?: boolean;
}

interface Seen {
	sets: Array<[string, string, Value | null]>;
	places: Array<[string, string | null]>;
	opened: string[];
	adds: Array<string | null>;
	wanted: string[][];
}

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	await tick();
});

/** A gallery 800 px wide over the owner's rows, in a scroller of its own. */
function mountGallery(options: Options = {}) {
	const base = makeDatabase();
	const photos = base.edit.addProperty({ type: 'files', name: 'Photos' }) as string;
	const ids = { ...base.ids, photos };
	const viewId = base.edit.addView('gallery', '') as string;
	if (options.cover !== undefined) base.edit.setCover(viewId, options.cover === 'photos' ? photos : 'none');
	if (options.card !== undefined) base.edit.setCard(viewId, options.card);
	if (options.group === true) base.edit.setGroup(viewId, ids.kind);
	const state = new SvelteMap<string, unknown>();
	state.set('db', readDatabase(base.doc));
	const stop = observeDatabase(base.doc, () => state.set('db', readDatabase(base.doc)));
	state.set('rows', options.rows?.(ids) ?? ['r1', 'r2', 'r3', 'r4', 'r5'].map((id, i) => makeRow(id, `Card ${i + 1}`)));
	const folded = new SvelteSet<string>();
	const seen: Seen = { sets: [], places: [], opened: [], adds: [], wanted: [] };
	const db = (): Database => state.get('db') as Database;
	const view = (): View => db().views.find((v) => v.id === viewId) as View;
	const rows = (): Row[] => state.get('rows') as Row[];
	const setRows = (next: Row[]): void => void state.set('rows', next);
	let made = 0;

	const box = document.createElement('div');
	box.style.cssText = 'height:600px;width:800px;overflow:auto;position:relative';
	document.body.append(box);
	const app = mount(DatabaseGallery, {
		target: box,
		props: {
			get database() {
				return db();
			},
			get view() {
				return view();
			},
			get rows() {
				return rows();
			},
			get groups() {
				return view().group === undefined ? [] : groupRows(rows(), view(), db(), words);
			},
			get total() {
				return rows().length;
			},
			words,
			readonly: options.readonly === true,
			folded,
			sorted: false,
			onfold: (key: string, fold: boolean) => (fold ? folded.add(key) : folded.delete(key)),
			onset: (cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>) => {
				for (const c of cells) seen.sets.push([c.row, c.field.id, c.value]);
				setRows(
					rows().map((r) => {
						const mine = cells.filter((c) => c.row === r.id);
						if (mine.length === 0) return r;
						const values = new Map(r.values);
						for (const c of mine) {
							if (c.value === null) values.delete(c.field.id);
							else values.set(c.field.id, c.value);
						}
						return { ...r, values };
					})
				);
			},
			onplace: (id: string, to: string | null) => {
				seen.places.push([id, to]);
				setRows(placed(rows(), id, to));
			},
			onadd: (group: Group | null) => {
				seen.adds.push(group === null ? null : group.key);
				made++;
				const id = `new${made}`;
				setRows([...rows(), makeRow(id)]);
				return id;
			},
			onopen: (id: string) => void seen.opened.push(id),
			rowEntries: () => [],
			onretry: () => {},
			ongiveup: () => {},
			onhold: () => {},
			preview: (row: string) => options.previews?.[row],
			subOf: (row: string) => options.subs?.[row] ?? null,
			onwant: (wanted: readonly Row[]) => void seen.wanted.push(wanted.map((r) => r.id)),
			ticked: new Set<string>()
		}
	});
	cleanups.push(() => {
		void unmount(app);
		stop();
		box.remove();
	});
	flushSync();
	return { box, base, ids, seen, rows, view, viewId };
}

const cardOf = (box: HTMLElement, row: string): HTMLElement => box.querySelector(`[data-gallery-card][data-row="${CSS.escape(row)}"]`) as HTMLElement;
const previewOf = (box: HTMLElement, row: string): HTMLElement | null => cardOf(box, row).querySelector<HTMLElement>('[data-preview]');
const order = (box: HTMLElement): string[] => Array.from(box.querySelectorAll<HTMLElement>('[data-gallery-card]')).map((c) => c.dataset.row ?? '');
const columnsOf = (box: HTMLElement): number => Number(box.querySelector<HTMLElement>('[data-database-gallery]')?.dataset.columns);

describe('a gallery', () => {
	it("shows each row's page: a picture, its text, the box; a picture that does not load gives way to its text", async () => {
		// Mutation caught: a picture not drawn, a text preview dropped, a broken picture left standing, a picture's text
		// not shown in its place, the cards drawn not wanted, a row's preview waited for.
		const g = mountGallery({
			previews: {
				r1: { image: PIXEL, text: 'unseen' },
				r2: { text: 'Line one\nLine two' },
				r4: { cover: MISSING, text: 'Under the cover' }
			}
		});
		await frames();
		expect(order(g.box)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
		expect(previewOf(g.box, 'r1')?.querySelector('img')?.getAttribute('src')).toBe(PIXEL);
		expect(previewOf(g.box, 'r2')?.textContent).toBe('Line one\nLine two');
		expect(previewOf(g.box, 'r3')?.dataset.preview).toBe('box');
		await expect.poll(() => previewOf(g.box, 'r4')?.dataset.preview).toBe('broken');
		expect(previewOf(g.box, 'r4')?.querySelector('img')).toBeNull();
		expect(previewOf(g.box, 'r4')?.textContent).toBe('Under the cover');
		expect(cardOf(g.box, 'r1').querySelector('.ct')?.textContent).toContain('Card 1');
		expect(g.seen.wanted.at(-1)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
	});

	it('says a card’s sub-items in line with its title', () => {
		// Mutation caught: the badge drawn at the card's very edge, outside the padding its title and values stand in.
		const g = mountGallery({ subs: { r1: { done: 1, total: 2 } } });
		const badge = cardOf(g.box, 'r1').querySelector('[data-sub-badge]') as HTMLElement;
		const title = cardOf(g.box, 'r1').querySelector('.ct') as HTMLElement;
		expect(badge.textContent).toContain('↳ 1/2');
		expect(badge.getBoundingClientRect().left).toBe(title.getBoundingClientRect().left + parseFloat(getComputedStyle(title).paddingLeft));
		expect(cardOf(g.box, 'r2').querySelector('[data-sub-badge]')).toBeNull();
	});

	it('previews a files property by its first picture, leaving it off the card; under none, nothing; neither wants a page', async () => {
		// Mutation caught: the files property repeated on the card, a file that is no picture shown, `none` drawing a box,
		// pages wanted where none is previewed.
		const pictured = (ids: { photos: string; notes: string }): Row[] => [
			makeRow('r1', 'One', {
				[ids.photos]: { files: [{ src: 'http://127.0.0.1:9/a.pdf', name: 'a.pdf' }, { src: 'http://127.0.0.1:9/p.png', name: 'p.png' }] },
				[ids.notes]: { text: 'A note' }
			})
		];
		const g = mountGallery({ cover: 'photos', rows: pictured });
		// The link's picture, which nothing answers here: it stands, then gives way to the box.
		expect(previewOf(g.box, 'r1')?.querySelector('img')?.getAttribute('src')).toBe('http://127.0.0.1:9/p.png');
		await expect.poll(() => previewOf(g.box, 'r1')?.dataset.preview).toBe('broken');
		expect(previewOf(g.box, 'r1')?.textContent).toBe('');
		expect(cardOf(g.box, 'r1').querySelector(`[data-card-prop="${g.ids.photos}"]`)).toBeNull();
		expect(cardOf(g.box, 'r1').querySelector(`[data-card-prop="${g.ids.notes}"]`)?.textContent).toContain('A note');
		expect(g.seen.wanted).toEqual([]);
		const n = mountGallery({ cover: 'none', rows: pictured });
		await frames();
		expect(previewOf(n.box, 'r1')).toBeNull();
		expect(n.seen.wanted).toEqual([]);
	});

	it('lays as many cards across as fit at its size, the size changed at once', async () => {
		// Mutation caught: the columns not following the card size, or a size change not redrawn.
		const g = mountGallery();
		await frames();
		expect(columnsOf(g.box)).toBe(3);
		g.base.edit.setCard(g.viewId, 'small');
		flushSync();
		expect(columnsOf(g.box)).toBe(4);
		g.base.edit.setCard(g.viewId, 'large');
		flushSync();
		expect(columnsOf(g.box)).toBe(2);
		const line = g.box.querySelector<HTMLElement>('[data-key="c::0"] [role="row"]');
		expect(line?.querySelectorAll('[data-gallery-card]')).toHaveLength(2);
	});

	it('draws only the lines of cards near the window of a thousand rows, and wants only their pages', async () => {
		// Mutation caught: every card drawn, or the previews of cards not drawn wanted.
		const g = mountGallery({ rows: () => Array.from({ length: 1000 }, (_, i) => makeRow(`r${i}`, `Card ${i}`)) });
		await frames(3);
		const drawn = g.box.querySelectorAll('[data-gallery-card]').length;
		expect(drawn).toBeGreaterThan(0);
		expect(drawn).toBeLessThan(500);
		expect(Math.max(...g.seen.wanted.map((ids) => ids.length))).toBe(drawn);
		expect(g.box.querySelector('[data-database-gallery]')?.getAttribute('aria-rowcount')).toBe(String(Math.ceil(1001 / 3)));
	});

	it('opens a card on a press and by Enter; the arrows walk the cards across and down as they are laid out', async () => {
		// Mutation caught: a press not opening, ↓ walking to the next card instead of the one below, → not crossing to the
		// next line, Enter not opening the focused card.
		const g = mountGallery();
		await frames();
		await userEvent.click(cardOf(g.box, 'r2').querySelector('.ct') as HTMLElement);
		expect(g.seen.opened).toEqual(['r2']);
		cardOf(g.box, 'r1').focus();
		await userEvent.keyboard('{ArrowDown}');
		expect(document.activeElement).toBe(cardOf(g.box, 'r4'));
		await userEvent.keyboard('{ArrowRight}');
		expect(document.activeElement).toBe(cardOf(g.box, 'r5'));
		await userEvent.keyboard('{ArrowUp}{ArrowRight}');
		expect(document.activeElement).toBe(cardOf(g.box, 'r3'));
		await userEvent.keyboard('{ArrowRight}');
		expect(document.activeElement).toBe(cardOf(g.box, 'r4'));
		await userEvent.keyboard('{Enter}');
		expect(g.seen.opened).toEqual(['r2', 'r4']);
	});

	it('makes a row by *+ New*, the last card, and focuses its card; in the trash none stands', async () => {
		// Mutation caught: *+ New* not last, the row made not focused, *+ New* offered in the trash.
		const g = mountGallery();
		await frames();
		const add = g.box.querySelector<HTMLElement>('[data-gallery-add]') as HTMLElement;
		expect(add.previousElementSibling).toBe(cardOf(g.box, 'r5'));
		await userEvent.click(add.querySelector('button') as HTMLElement);
		expect(g.seen.adds).toEqual([null]);
		await expect.poll(() => document.activeElement).toBe(cardOf(g.box, 'new1'));
		const r = mountGallery({ readonly: true });
		await frames();
		expect(r.box.querySelector('[data-gallery-add]')).toBeNull();
	});

	it('takes a card dragged into another group the value of that group, behind the card it lands after', async () => {
		// Mutation caught: the group's value not written, the place not taken behind the card let go past the middle of,
		// a drag opening the row.
		const g = mountGallery({
			group: true,
			rows: (ids) => [makeRow('r1', 'One', { [ids.kind]: { options: [ids.bug] } }), makeRow('r2', 'Two', { [ids.kind]: { options: [ids.bug] } }), makeRow('r3', 'Three')]
		});
		await frames();
		const target = cardOf(g.box, 'r1').getBoundingClientRect();
		await dragTo(cardOf(g.box, 'r3'), target.right - 4, target.top + target.height / 2)();
		expect(g.seen.sets).toEqual([['r3', g.ids.kind, { options: [g.ids.bug] }]]);
		expect(g.seen.places).toEqual([['r3', 'r1']]);
		expect(g.seen.opened).toEqual([]);
	});
});
