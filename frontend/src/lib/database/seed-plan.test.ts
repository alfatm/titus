/**
 * The demo's seed writes sub-items, dependencies, automations, the layout of rows' pages and how a view groups as this
 * client reads them (D-064, D-065, D-069, D-070, D-072): the seed's own test holds `seed-plan-case.json` to what the seed writes, and the readers
 * here read that very document. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { readAutomations } from './automations';
import { blockedByProperty, blockingProperty, depSettings } from './dependencies';
import { readDatabase } from './read';
import { planRow, readRowLayout } from './row-layout';
import case_ from './seed-plan-case.json';
import { childrenProperty, parentProperty } from './sub-items';
import { row } from './test-rows';
import type { Database } from './types';

const PLAN = case_.pages.plan;

/** The plan's document as the seed wrote it. */
function seeded(): { doc: Y.Doc; database: Database } {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, Uint8Array.from(atob(case_.update), (c) => c.charCodeAt(0)));
	return { doc, database: readDatabase(doc) };
}

describe('the seed as this client reads it', () => {
	// Mutation: the role on the side read backwards, or written under another key, so no relation acts as the parent's
	// or as what a row waits for; the settings beside `blocked_by` dropped or in offidia's words.
	it('reads sub-items and dependencies on, over the sides that hold the values', () => {
		const { database } = seeded();
		const parent = parentProperty(database, PLAN);
		expect(parent?.id).toBe('up');
		expect(parent && childrenProperty(database, parent)?.id).toBe('down');
		const blockedBy = blockedByProperty(database, PLAN);
		expect(blockedBy?.id).toBe('before');
		expect(blockedBy && blockingProperty(database, blockedBy)?.id).toBe('after');
		expect(blockedBy && depSettings(blockedBy)).toEqual({ shift: 'gap', weekends: true, dates: 'when' });
		const views = new Map(database.views.map((v) => [v.id, v]));
		expect(views.get('v1')?.sub).toBe('flat');
		expect(views.get('v6')?.sub).toBeUndefined();
		expect(views.get('v5')?.noDeps).toBe(true);
	});

	// Mutation: an automation's *when* or a set written in a shape the reader takes as at fault or as nothing (a bare
	// option id, `now`, a set as a Yjs map), `off` dropped, the map of automations under another root.
	it('reads every automation acting, with its sets', () => {
		const { doc, database } = seeded();
		const automations = readAutomations(doc, database);
		expect(automations.map((a) => ({ id: a.id, name: a.name, off: a.off, on: a.on, fault: a.fault }))).toEqual([
			{ id: 'a1', name: 'When done', off: false, on: { prop: 'st', to: 'done' }, fault: null },
			{ id: 'a2', name: '', off: true, on: null, fault: null },
			{ id: 'a3', name: '', off: false, on: { prop: 'ok', to: false }, fault: null }
		]);
		expect(automations[0].sets).toEqual([
			{ prop: 'num', to: { value: { number: 100 } } },
			{ prop: 'ok', to: { value: { check: true } } }
		]);
		expect(automations[1].sets).toEqual([
			{ prop: 'pri', to: { value: { options: ['hi'] } } },
			{ prop: 'tags', to: { value: { options: ['t1'] } } },
			{ prop: 'when', to: { today: true } },
			{ prop: 'num', to: { clear: true } },
			{ prop: 'ok', to: { clear: true } },
			{ prop: 'note', to: { value: { text: '새' } } }
		]);
	});

	// Mutation: a level's setting under offidia's name, a step written as text, a hidden group's key in offidia's words,
	// or the second level's settings mixed with the first's: each reads as the default.
	it('groups each view by the settings of both levels', () => {
		const views = new Map(seeded().database.views.map((v) => [v.id, v]));
		expect(views.get('v1')).toMatchObject({
			group: 'when',
			grouping: { by: 'relative' },
			subgroup: 'st',
			subgrouping: { by: 'group', sort: 'desc', hidden: ['g:done'] }
		});
		expect(views.get('v2')).toMatchObject({ group: 'num', grouping: { step: 10, sort: 'asc', hidden: ['', '20'] } });
		expect(views.get('v3')?.group).toBe('when');
		expect(views.get('v3')?.grouping).toBeUndefined();
		expect(views.get('v6')).toMatchObject({ group: 'note', grouping: { by: 'alpha' } });
	});

	// Mutation: a place, an order key or a hide written under another key or shape, so the page shows the database's
	// order; the sections not in their own map; a switch under offidia's name or its default value.
	it('lays a row page out as the seed placed it', () => {
		const { doc, database } = seeded();
		const layout = readRowLayout(doc);
		expect(layout.sections).toEqual([
			{ id: 'g1', name: 'Details' },
			{ id: 'section-2', name: '' }
		]);
		expect({ pinNames: layout.pinNames, icons: layout.icons, side: layout.side, wide: layout.wide }).toEqual({ pinNames: false, icons: false, side: true, wide: true });
		const plan = planRow(layout, database.properties, row('r'));
		const ids = (list: readonly { id: string }[]): string[] => list.map((f) => f.id);
		expect(ids(plan.pins)).toEqual(['st', 'when']);
		expect(ids(plan.first)).toEqual(['fx', 'down', 'up', 'before', 'after']);
		expect(plan.sections.map((s) => [s.section.id, ids(s.fields)])).toEqual([
			['g1', ['ok', 'tags']],
			['section-2', ['pri']]
		]);
		expect(ids(plan.hidden)).toEqual(['num', 'note']);
	});
});
