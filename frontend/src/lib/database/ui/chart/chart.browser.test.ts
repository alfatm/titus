/**
 * The Chromium project: a database's chart (D-066) as a member uses it. The owner is played by the test: a real database
 * document read again after each change, its settings set beside the chart as the view's menu sets them, the rows handed
 * in as the view passes them, and every row opened recorded. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import '../../../../app.css';
import { fieldsOf, formulasOf, withFormulas, withResults } from '../../formula/columns';
import { observeDatabase, readDatabase } from '../../read';
import type { ChartStored } from '../../chart';
import type { Database, Row, View } from '../../types';
import { makeDatabase, makeRow, words } from '../table/table-harness';
import ChartSettings from './ChartSettings.svelte';
import DatabaseChart from './DatabaseChart.svelte';

interface Options {
	chart?: ChartStored;
	rows?: (ids: ReturnType<typeof makeDatabase>['ids'] & { twice: string }) => Row[];
	table?: boolean;
}

const cleanups: Array<() => void> = [];
afterEach(async () => {
	for (const drop of cleanups.splice(0)) drop();
	delete document.documentElement.dataset.theme;
	await tick();
});

/** A chart 600 px wide over five rows: *Bug* costing 4, 6 and 2, two of no kind; *Twice* a formula of the cost. */
function mountChart(options: Options = {}) {
	const base = makeDatabase();
	const twice = base.edit.addProperty({ type: 'formula', name: 'Twice' }) as string;
	base.edit.setExpr(twice, `prop("#${base.ids.cost}") * 2`);
	const ids = { ...base.ids, twice };
	const viewId = base.edit.addView('chart', '') as string;
	base.edit.setChart(viewId, 'x', ids.kind);
	for (const [key, value] of Object.entries(options.chart ?? {})) base.edit.setChart(viewId, key as keyof ChartStored, value as never);
	const stored =
		options.rows?.(ids) ??
		[
			makeRow('r1', 'One', { [ids.kind]: { options: [ids.bug] }, [ids.cost]: { number: 4 } }),
			makeRow('r2', 'Two', { [ids.kind]: { options: [ids.bug] }, [ids.cost]: { number: 6 } }),
			makeRow('r3', 'Three', { [ids.cost]: { number: 1 } }),
			makeRow('r4', 'Four', { [ids.kind]: { options: [ids.bug] }, [ids.cost]: { number: 2 } }),
			makeRow('r5', 'Five', {})
		];
	const state = new SvelteMap<string, unknown>();
	state.set('db', readDatabase(base.doc));
	const stop = observeDatabase(base.doc, () => state.set('db', readDatabase(base.doc)));
	// the worked database and rows, as the view hands them: each formula's result among the values, its type its result's
	const worked = (): { database: Database; rows: readonly Row[] } => {
		const raw = state.get('db') as Database;
		const done = withFormulas(stored, fieldsOf(raw), formulasOf(raw), words);
		return { database: withResults(raw, done.columns), rows: done.rows };
	};
	const view = (): View => worked().database.views.find((v) => v.id === viewId) as View;
	const opened: Array<{ row: string; order: string[]; newTab: boolean }> = [];
	const settings: HTMLElement[] = [];

	const box = document.createElement('div');
	box.style.cssText = 'width:600px;position:relative';
	document.body.append(box);
	const app = mount(DatabaseChart, {
		target: box,
		props: {
			get database() {
				return worked().database;
			},
			get view() {
				return view();
			},
			get rows() {
				return worked().rows;
			},
			total: stored.length,
			words,
			table: options.table ?? false,
			onopen: (row: string, order: string[], newTab: boolean) => void opened.push({ row, order, newTab }),
			onsettings: (anchor: HTMLElement) => void settings.push(anchor)
		}
	});
	const menu = document.createElement('div');
	document.body.append(menu);
	const side = mount(ChartSettings, {
		target: menu,
		props: {
			get database() {
				return worked().database;
			},
			get view() {
				return view();
			},
			edit: base.edit
		}
	});
	flushSync();
	cleanups.push(() => {
		stop();
		void unmount(app);
		void unmount(side);
		box.remove();
		menu.remove();
		for (const el of document.querySelectorAll('[data-chart-rows]')) el.closest('[data-popover-content], [role="dialog"]')?.remove();
	});
	return { box, menu, ids, viewId, base, opened, settings };
}

const marks = (box: HTMLElement): SVGGElement[] => [...box.querySelectorAll<SVGGElement>('.ch-mark')];
const names = (box: HTMLElement): string[] => marks(box).map((el) => el.getAttribute('aria-label') ?? '');
const kindShown = (box: HTMLElement): string | null => box.querySelector('[data-chart-kind]')?.getAttribute('data-chart-kind') ?? null;
const listed = (): string[] => [...document.querySelectorAll<HTMLElement>('[data-chart-rows] [data-row]')].map((el) => el.dataset.row ?? '');
const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

describe('a chart', () => {
	it('is drawn from its settings and drawn again when its kind or its figure changes', async () => {
		// Mutation caught: the settings read once (a change of kind not redrawn), a kind written but another drawn, a sum
		// drawn as a count, the rows without a value left out of the axis, or a ring split by the series of a bar.
		const c = mountChart();
		await expect.poll(() => names(c.box)).toEqual(['Bug: Count 3', 'No Kind: Count 2']);
		expect(kindShown(c.box)).toBe('bar');
		expect(text(c.box.querySelector('[data-chart-count]'))).toBe('5 rows · 2 categories');

		const y = c.menu.querySelector<HTMLSelectElement>('[data-chart-y]') as HTMLSelectElement;
		await userEvent.selectOptions(y, c.ids.cost);
		await expect.poll(() => names(c.box)).toEqual(['Bug: Sum of Cost 12', 'No Kind: Sum of Cost 1']);

		await userEvent.click(c.menu.querySelector('[data-chart-kind-pick="donut"]') as HTMLElement);
		await expect.poll(() => kindShown(c.box)).toBe('donut');
		expect(readDatabase(c.base.doc).views.find((v) => v.id === c.viewId)?.chart).toEqual({ x: c.ids.kind, y: c.ids.cost, kind: 'donut' });
		expect(c.menu.querySelector('[data-chart-series]')).toBeNull();
		expect(text(c.box.querySelector('[data-chart-legend]'))).toContain('Bug');

		await userEvent.click(c.menu.querySelector('[data-chart-kind-pick="bar"]') as HTMLElement);
		await expect.poll(() => kindShown(c.box)).toBe('bar');
		expect(readDatabase(c.base.doc).views.find((v) => v.id === c.viewId)?.chart).toEqual({ x: c.ids.kind, y: c.ids.cost });
	});

	it('opens a pressed mark\'s rows, and a row of them with the list as the panel\'s walk', async () => {
		// Mutation caught: the list holding every row or the other mark's, a row opened with the view's order rather than the
		// list's (the panel's previous and next walking rows of another bar), Ctrl ignored for a new tab.
		const c = mountChart();
		await expect.poll(() => marks(c.box).length).toBe(2);
		await userEvent.click(marks(c.box)[0]);
		await expect.poll(() => listed()).toEqual(['r1', 'r2', 'r4']);
		expect(text(document.querySelector('[data-chart-rows] .sec'))).toContain('3');
		await userEvent.click(document.querySelector('[data-chart-rows] [data-row="r2"]') as HTMLElement);
		expect(c.opened).toEqual([{ row: 'r2', order: ['r1', 'r2', 'r4'], newTab: false }]);
		await expect.poll(() => listed()).toEqual([]);

		await userEvent.click(marks(c.box)[1]);
		await expect.poll(() => listed()).toEqual(['r3', 'r5']);
		await userEvent.keyboard('{Control>}');
		await userEvent.click(document.querySelector('[data-chart-rows] [data-row="r5"]') as HTMLElement);
		await userEvent.keyboard('{/Control}');
		expect(c.opened[1]).toEqual({ row: 'r5', order: ['r3', 'r5'], newTab: true });
	});

	it('walks its marks with the keyboard from one Tab stop, says each, and opens one with Enter', async () => {
		// Mutation caught: every mark a Tab stop (or none), an arrow not moving the stop, the tooltip not shown on focus,
		// Enter not opening the list, Escape not handing the focus back to the mark.
		const c = mountChart();
		await expect.poll(() => marks(c.box).length).toBe(2);
		expect(marks(c.box).map((el) => el.getAttribute('tabindex'))).toEqual(['0', '-1']);
		marks(c.box)[0].focus();
		await expect.poll(() => text(c.box.querySelector('[data-chart-tip]'))).toContain('Bug');
		await userEvent.keyboard('{ArrowRight}');
		expect(document.activeElement).toBe(marks(c.box)[1]);
		expect(marks(c.box).map((el) => el.getAttribute('tabindex'))).toEqual(['-1', '0']);
		await expect.poll(() => text(c.box.querySelector('[data-chart-tip]'))).toContain('No Kind');
		await userEvent.keyboard('{Home}');
		expect(document.activeElement).toBe(marks(c.box)[0]);
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => listed()).toEqual(['r1', 'r2', 'r4']);
		await userEvent.keyboard('{Escape}');
		await expect.poll(() => listed()).toEqual([]);
		await expect.poll(() => document.activeElement).toBe(marks(c.box)[0]);
	});

	it('shows its figures as a table, a split chart\'s series and totals in columns', async () => {
		// Mutation caught: the table missing a series or its total, a cell of another series, the plot drawn beside it.
		const c = mountChart({
			table: true,
			chart: {},
			rows: (ids) => [
				makeRow('r1', 'One', { [ids.kind]: { options: [ids.bug] }, [ids.tags]: { options: [ids.a, ids.b] } }),
				makeRow('r2', 'Two', { [ids.kind]: { options: [ids.bug] }, [ids.tags]: { options: [ids.a] } })
			]
		});
		await userEvent.selectOptions(c.menu.querySelector('[data-chart-series]') as HTMLSelectElement, c.ids.tags);
		const table = (): string[][] => [...c.box.querySelectorAll('[data-chart-table] tr')].map((tr) => [...tr.children].map(text));
		await expect.poll(() => table()).toEqual([
			['Kind', 'A', 'B', 'Total'],
			['Bug', '2', '1', '3']
		]);
		expect(c.box.querySelector('[data-chart-kind]')).toBeNull();
	});

	it('works out a formula\'s number', async () => {
		// Mutation caught: a formula read as the text it is stored as (not offered as a figure, or counted rather than
		// added up), its results not those of the rows.
		const c = mountChart();
		const y = c.menu.querySelector<HTMLSelectElement>('[data-chart-y]') as HTMLSelectElement;
		expect([...y.options].map((o) => o.textContent?.trim())).toContain('Twice');
		await userEvent.selectOptions(y, c.ids.twice);
		await userEvent.selectOptions(c.menu.querySelector('[data-chart-agg]') as HTMLSelectElement, 'max');
		await expect.poll(() => names(c.box)).toEqual(['Bug: Max of Twice 12', 'No Kind: Max of Twice 2']);
	});

	it('paints the chart\'s colours from the theme, dark as well as light', async () => {
		// Mutation caught: a colour written into the drawing rather than a token (the dark theme painting light bars).
		const c = mountChart({ chart: { palette: 'chart' } });
		await expect.poll(() => marks(c.box).length).toBe(2);
		const fill = (): string => getComputedStyle(c.box.querySelector('.ch-bar') as Element).fill;
		expect(fill()).toBe('rgb(37, 125, 224)');
		document.documentElement.dataset.theme = 'dark';
		await expect.poll(() => fill()).toBe('rgb(51, 140, 237)');
	});

	it('says what to set when there is nothing to draw, and offers its settings', async () => {
		// Mutation caught: an empty plot drawn for rows of no figure, the settings button not handing its anchor.
		const c = mountChart({ chart: {}, rows: () => [] });
		await expect.poll(() => text(c.box.querySelector('[data-chart-empty]'))).not.toBe('');
		expect(c.box.querySelector('[data-chart-kind]')).toBeNull();
		await userEvent.click(c.box.querySelector('[data-chart-settings]') as HTMLElement);
		expect(c.settings).toHaveLength(1);
	});
});
