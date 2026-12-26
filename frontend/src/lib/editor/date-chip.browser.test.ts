/**
 * The Chromium project (see `vitest.config.ts`): a date inside text (D-044) over the real editor — how it is drawn and
 * what stays stored, its colours, the words following a day that changes, the popover a click or Enter opens and what
 * each of its parts writes, a reminder kept over a change, a peer's change and deletion meanwhile, the calendar's
 * keys, and a page that cannot change. The clock is a fixed local moment, Friday 25 December 2026 at noon. Each test
 * names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import PageEditor from './PageEditor.svelte';
import { minuteTick, redrawDates } from './date-chip';
import { caretState, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';
import type { MentionPerson, PageOps } from './page-ops';

const U = '11111111-1111-4111-8111-111111111111';
const date = (d: string, remind = ''): string => `<span data-date="${d}"${remind}>${d.replace('T', ' ')}</span>`;

/** A page of one block of `type` holding `html`. */
async function page(html: string, type: 'p' | 'todo' = 'p', checked = false): Promise<Editor & { a: string }> {
	let a = '';
	const ed = setup((model) => {
		a = model.insert({}, [{ type, html, indent: 0, ...(type === 'todo' ? { checked } : {}) }])[0] ?? '';
	});
	await tick();
	return { ...ed, a };
}

const chips = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('span[data-date]')];
/** What a chip shows: the box in its shadow root. */
const drawn = (chip: HTMLElement | undefined): HTMLElement | null => chip?.shadowRoot?.querySelector<HTMLElement>('.d') ?? null;
const popover = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-datepop]');
const button = (label: string): HTMLButtonElement => {
	const one = [...(popover()?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent?.trim() === label);
	if (one === undefined) throw new Error(`no button ${label}`);
	return one;
};
const dayButton = (d: string): HTMLButtonElement => {
	const one = popover()?.querySelector<HTMLButtonElement>(`[data-day="${d}"]`);
	if (one === null || one === undefined) throw new Error(`no day ${d}`);
	return one;
};
/** The colour a CSS colour value paints as here. */
function colorOf(value: string): string {
	const probe = document.createElement('span');
	probe.style.color = value;
	document.body.append(probe);
	const out = getComputedStyle(probe).color;
	probe.remove();
	return out;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(2026, 11, 25, 12, 0));
});
afterEach(() => {
	vi.useRealTimers();
});

describe('a date drawn', () => {
	it('shows its words in its shadow root, its light text and the stored form staying the date', async () => {
		// Mutation caught: the words written into the span's own text (the stored text would become a language's); no
		// `contenteditable="false"` (the caret walks into the date); no title; the decoration read as a difference and
		// the block re-rendered, or rewritten in the model.
		const h = await page(`by ${date('2026-12-26T15:00')} ok`);
		const chip = chips(h.txt(h.a))[0];
		expect(chip.getAttribute('contenteditable')).toBe('false');
		expect(drawn(chip)?.textContent?.replace(/\s/gu, ' ')).toBe('Tomorrow 3:00 PM');
		expect(drawn(chip)?.title.replace(/\s/gu, ' ')).toMatch(/^Saturday, December 26, 2026.*3:00 PM$/);
		expect(getComputedStyle(drawn(chip) as HTMLElement, '::before').content).toBe('"@"');
		expect(getComputedStyle(drawn(chip) as HTMLElement).whiteSpace).toBe('nowrap');
		expect(chip.textContent).toBe('2026-12-26 15:00');
		expect(h.txt(h.a).textContent).toBe('by 2026-12-26 15:00 ok');
		expect(h.model.block(h.a)?.html).toBe(`by ${date('2026-12-26T15:00')} ok`);
	});

	it('wears the accent colour and a bell with a reminder, muted without', async () => {
		// Mutation caught: the reminder not drawn; the bell left without words for a screen reader; a plain date in the
		// accent colour.
		const remind = ` data-remind="1h" data-at="2026-12-26T13:00Z" data-for="${U}"`;
		const h = await page(`${date('2026-12-26T15:00', remind)} ${date('2026-12-28')}`);
		const [withBell, plainOne] = chips(h.txt(h.a));
		expect(getComputedStyle(drawn(withBell) as HTMLElement).color).toBe(colorOf('var(--accent)'));
		expect(withBell.shadowRoot?.querySelector('svg.bell')).not.toBe(null);
		expect(withBell.shadowRoot?.querySelector('.sr')?.textContent).not.toBe('');
		expect(getComputedStyle(drawn(plainOne) as HTMLElement).color).toBe(colorOf('var(--muted)'));
		expect(plainOne.shadowRoot?.querySelector('svg.bell')).toBe(null);
	});

	it('is in the danger colour gone by in a to-do not ticked, and only there', async () => {
		// Mutation caught: a date gone by in danger everywhere (a paragraph, a ticked to-do); a time gone by today not
		// seen as gone; a day to come in danger.
		const open = await page(`${date('2026-12-24')} ${date('2026-12-25T11:00')} ${date('2026-12-26')}`, 'todo');
		const [yesterday, hourAgo, tomorrow] = chips(open.txt(open.a));
		const danger = colorOf('var(--danger)');
		expect(getComputedStyle(drawn(yesterday) as HTMLElement).color).toBe(danger);
		expect(getComputedStyle(drawn(hourAgo) as HTMLElement).color).toBe(danger);
		expect(getComputedStyle(drawn(tomorrow) as HTMLElement).color).not.toBe(danger);
		const ticked = await page(date('2026-12-24'), 'todo', true);
		expect(getComputedStyle(drawn(chips(ticked.txt(ticked.a))[0]) as HTMLElement).color).not.toBe(danger);
		const para = await page(date('2026-12-24'));
		expect(getComputedStyle(drawn(chips(para.txt(para.a))[0]) as HTMLElement).color).toBe(colorOf('var(--muted)'));
	});

	it('follows a day that changes under the open page, writing nothing', async () => {
		// Mutation caught: the words read once and kept (Tomorrow still said on the day itself); the new words written
		// into the text.
		const h = await page(date('2026-12-26'));
		const chip = chips(h.txt(h.a))[0];
		expect(drawn(chip)?.textContent).toBe('Tomorrow');
		vi.setSystemTime(new Date(2026, 11, 26, 0, 1));
		redrawDates();
		expect(drawn(chips(h.txt(h.a))[0])?.textContent).toBe('Today');
		expect(h.model.block(h.a)?.html).toBe(date('2026-12-26'));
	});

	it('is not drawn again by the minute in a hidden tab, and once when it shows again', async () => {
		// Mutation caught: a background tab redrawing every date each minute; the dates left stale after the tab shows
		// again; every later showing of the tab redrawing them although no minute passed while hidden.
		const h = await page(date('2026-12-26'));
		const words = (): string | null | undefined => drawn(chips(h.txt(h.a))[0])?.textContent;
		expect(words()).toBe('Tomorrow');
		vi.setSystemTime(new Date(2026, 11, 26, 0, 1));
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
		try {
			minuteTick();
			expect(words()).toBe('Tomorrow');
		} finally {
			Reflect.deleteProperty(document, 'visibilityState');
		}
		document.dispatchEvent(new Event('visibilitychange'));
		expect(words()).toBe('Today');
		vi.setSystemTime(new Date(2026, 11, 27, 0, 1));
		document.dispatchEvent(new Event('visibilitychange'));
		expect(words()).toBe('Today');
	});
});

describe('the popover of a date', () => {
	it('opens on a click with the date in words, and a pick in the calendar is one undo step that keeps it open', async () => {
		// Mutation caught: no popover on a click; the pick written as several steps (one Ctrl+Z leaving half), or the
		// popover closed by its own change; the date written with a time it did not have.
		const h = await page(`a ${date('2026-12-26')} b`);
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => popover()).not.toBe(null);
		expect(popover()?.querySelector('.cur')?.textContent).toMatch(/Saturday, December 26, 2026/);
		await user.click(dayButton('2026-12-29'));
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${date('2026-12-29')} b`);
		expect(popover()).not.toBe(null);
		expect(dayButton('2026-12-29').classList.contains('on')).toBe(true);
		await user.click(dayButton('2026-12-30'));
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${date('2026-12-30')} b`);
		h.undo.undo();
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${date('2026-12-29')} b`);
	});

	it('Include time adds 09:00, the time field sets the hour, and taking it away leaves the day', async () => {
		// Mutation caught: the box writing nothing; the time field read on every keystroke as a broken time; the day
		// lost with the time.
		const h = await page(date('2026-12-26'));
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => popover()).not.toBe(null);
		const box = popover()?.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement;
		await user.click(box);
		await expect.poll(() => h.model.block(h.a)?.html).toBe(date('2026-12-26T09:00'));
		const field = popover()?.querySelector<HTMLInputElement>('input[type="time"]') as HTMLInputElement;
		field.value = '15:30';
		field.dispatchEvent(new Event('change', { bubbles: true }));
		await expect.poll(() => h.model.block(h.a)?.html).toBe(date('2026-12-26T15:30'));
		await user.click(popover()?.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement);
		await expect.poll(() => h.model.block(h.a)?.html).toBe(date('2026-12-26'));
	});

	it('Today moves the date to today with its time; Remove takes it out and closes', async () => {
		// Mutation caught: Today dropping the time, or taking the machine's today in another place than the clock's;
		// Remove leaving the span or the popover.
		const h = await page(`a ${date('2027-02-03T08:15')} b`);
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => popover()).not.toBe(null);
		await user.click(button('Today'));
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${date('2026-12-25T08:15')} b`);
		await user.click(button('Remove'));
		await expect.poll(() => h.model.block(h.a)?.html).toBe('a  b');
		await expect.poll(() => popover()).toBe(null);
	});

	it('keeps a reminder over a change: its moment computed again, a value the new form lacks made 0', async () => {
		// Mutation caught: the reminder dropped by a change of the date; its moment left as it was; `1h` kept on a day
		// with no time.
		const remind = ` data-remind="1h" data-at="2026-12-26T13:00Z" data-for="${U}"`;
		const h = await page(date('2026-12-26T15:00', remind));
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => popover()).not.toBe(null);
		await user.click(dayButton('2026-12-27'));
		const at = (d: Date): string => d.toISOString().slice(0, 16) + 'Z';
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(date('2026-12-27T15:00', ` data-remind="1h" data-at="${at(new Date(2026, 11, 27, 14, 0))}" data-for="${U}"`));
		await user.click(popover()?.querySelector<HTMLInputElement>('input[type="checkbox"]') as HTMLInputElement);
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(date('2026-12-27', ` data-remind="0" data-at="${at(new Date(2026, 11, 27, 9, 0))}" data-for="${U}"`));
	});

	it('Escape closes it with the caret after the date; Enter over the selected date opens it again', async () => {
		// Mutation caught: the caret left nowhere (or inside the date) after Escape; Enter over a selected date splitting
		// the block instead of opening the popover.
		const h = await page(`a ${date('2026-12-26')} b`);
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => popover()).not.toBe(null);
		await user.keyboard('{Escape}');
		await expect.poll(() => popover()).toBe(null);
		await expect.poll(() => caretState()[0]).toBe(h.a);
		const sel = document.getSelection() as Selection;
		// the caret right after the date: nothing but the caret's zero-width holder between them (as after an equation)
		const between = document.createRange();
		between.setStartAfter(chips(h.txt(h.a))[0]);
		between.setEnd(sel.anchorNode as Node, sel.anchorOffset);
		expect(between.collapsed || between.toString().replace(/\u200b/gu, '') === '').toBe(true);
		expect(between.toString()).not.toContain(' b');
		const r = document.createRange();
		r.selectNode(chips(h.txt(h.a))[0]);
		sel.removeAllRanges();
		sel.addRange(r);
		await user.keyboard('{Enter}');
		await expect.poll(() => popover()).not.toBe(null);
		expect(h.model.blocks()).toHaveLength(1);
	});

	it('never puts raw markup of a peer into the page with a change', async () => {
		// Mutation caught: the stored text written into the live page as it is; a picture a peer's program stored past
		// the sanitiser would load there and run its handler.
		const h = await page(`a ${date('2026-12-26')} b`);
		const text = (h.doc.getMap('blocks').get(h.a) as Y.Map<unknown>).get('html') as Y.Text;
		text.insert(text.length, '<img src="data:," onerror="window.peerRan = true">');
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => popover()).not.toBe(null);
		await user.click(dayButton('2026-12-29'));
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${date('2026-12-29')} b`);
		await new Promise((done) => setTimeout(done, 100));
		expect(Reflect.get(window, 'peerRan')).toBe(undefined);
	});

	it("shows a peer's change of the date, and closes when a peer takes the date away", async () => {
		// Mutation caught: the popover holding the date it opened on (a peer's change hidden, the next pick writing over
		// it); a date gone leaving the popover writing into nothing.
		const h = await page(`a ${date('2026-12-26')} b`);
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => popover()).not.toBe(null);
		const peerDoc = new Y.Doc();
		syncInto(h.doc, peerDoc);
		const peer = new PageModel(peerDoc);
		peer.setText(h.a, `a ${date('2027-01-02')} b`);
		syncInto(peerDoc, h.doc);
		await expect.poll(() => popover()?.querySelector('.cur')?.textContent ?? '').toMatch(/January 2, 2027/);
		expect(dayButton('2027-01-02').classList.contains('on')).toBe(true);
		peer.setText(h.a, 'a  b');
		syncInto(peerDoc, h.doc);
		await expect.poll(() => popover()).toBe(null);
		peerDoc.destroy();
	});

	it('the calendar walks by keys: arrows, PageDown, Enter; English weeks start on Sunday', async () => {
		// Mutation caught: the keys not walking the days; PageDown not turning the month; Enter not picking; the week
		// starting on Monday in English.
		const h = await page(date('2026-12-26'));
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0]);
		await expect.poll(() => document.activeElement?.getAttribute('data-day')).toBe('2026-12-26');
		expect(popover()?.querySelector('[role="columnheader"]')?.textContent).toBe('Sun');
		await user.keyboard('{ArrowRight}');
		await expect.poll(() => document.activeElement?.getAttribute('data-day')).toBe('2026-12-27');
		await user.keyboard('{ArrowDown}{PageDown}');
		await expect.poll(() => document.activeElement?.getAttribute('data-day')).toBe('2027-02-03');
		expect(popover()?.textContent).toContain('February 2027');
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(date('2027-02-03'));
	});
});

describe('a date on a page that cannot change', () => {
	it('is drawn, and a click opens nothing', async () => {
		// Mutation caught: the popover opening over a read-only page (a version, the trash, a locked page) and writing
		// into it.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a] = model.insert({}, [{ type: 'p', html: date('2026-12-26'), indent: 0 }]);
		const undo = new PageUndo(model);
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', readonly: true } });
		await tick();
		const chip = container.querySelector<HTMLElement>(`.blk[data-id="${a}"] span[data-date]`) as HTMLElement;
		expect(drawn(chip)?.textContent).toBe('Tomorrow');
		expect(chip.hasAttribute('contenteditable')).toBe(false);
		await userEvent.setup().click(chip);
		await tick();
		expect(popover()).toBe(null);
		void unmount(app);
		undo.destroy();
		doc.destroy();
		container.remove();
	});
});


const ANN = '22222222-2222-4222-8222-222222222222';
const BEN = '33333333-3333-4333-8333-333333333333';
const PEOPLE: MentionPerson[] = [
	{ id: U, name: 'Ada', email: null },
	{ id: ANN, name: 'Ann', email: 'ann@example.com' },
	{ id: BEN, name: 'Ben', email: null }
];
/** A moment of this browser's wall clock as a reminder stores it, in UTC. */
const atOf = (d: Date): string => d.toISOString().slice(0, 16) + 'Z';

const opsPages: Array<{ app: ReturnType<typeof mount>; undo: PageUndo; doc: Y.Doc; container: HTMLElement }> = [];
afterEach(() => {
	while (opsPages.length > 0) {
		const one = opsPages.pop();
		if (one === undefined) break;
		void unmount(one.app);
		one.undo.destroy();
		one.doc.destroy();
		one.container.remove();
	}
});

/** A page of one paragraph holding `html`, over an editor whose `ops` knows the members and names `me` signed in. */
async function pageOfMembers(html: string, me: string | null = U): Promise<{ model: PageModel; undo: PageUndo; a: string; txt: () => HTMLElement }> {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const [a] = model.insert({}, [{ type: 'p', html, indent: 0 }]);
	const undo = new PageUndo(model);
	const ops: PageOps = {
		targets: async () => [],
		append: async () => ({ ok: true, count: 0 }),
		createChild: async () => null,
		createDatabase: async () => null,
		pages: () => [],
		watchPages: () => () => {},
		people: () => PEOPLE,
		me: () => me
	};
	const container = document.createElement('div');
	document.body.append(container);
	const app = mount(PageEditor, { target: container, props: { model, undo, pageId: 'page-1', ops } });
	opsPages.push({ app, undo, doc, container });
	await tick();
	const txt = (): HTMLElement => container.querySelector<HTMLElement>(`.blk[data-id="${a}"] .txt`) as HTMLElement;
	return { model, undo, a, txt };
}

const remindSelect = (): HTMLSelectElement | null => popover()?.querySelector<HTMLSelectElement>('select') ?? null;
const whenLine = (): string => popover()?.querySelector('[data-remind-when]')?.textContent?.trim().replace(/\s/gu, ' ') ?? '';

describe('a reminder on a date', () => {
	it('wears the bell only while its moment is to come, and its title says when and whom', async () => {
		// Mutation caught: the bell kept on a reminder already told (the chip saying something is still to come); the
		// title without the moment, or without the names; a member the list lacks dropped from the title.
		const ahead = ` data-remind="1h" data-at="${atOf(new Date(2026, 11, 26, 14, 0))}" data-for="${U} ${ANN}"`;
		const gone = ` data-remind="1d" data-at="${atOf(new Date(2026, 11, 24, 9, 0))}" data-for="${BEN} 44444444-4444-4444-8444-444444444444"`;
		const h = await pageOfMembers(`${date('2026-12-26T15:00', ahead)} ${date('2026-12-25', gone)}`);
		const [soon, told] = chips(h.txt());
		expect(soon.shadowRoot?.querySelector('svg.bell')).not.toBe(null);
		expect(getComputedStyle(drawn(soon) as HTMLElement).color).toBe(colorOf('var(--accent)'));
		const lines = (drawn(soon)?.title ?? '').replace(/[^\S\n]/gu, ' ').split('\n');
		expect(lines.slice(1)).toEqual(['Reminder: Tomorrow 2:00 PM', 'For: Ada, Ann']);
		expect(told.shadowRoot?.querySelector('svg.bell')).toBe(null);
		expect(getComputedStyle(drawn(told) as HTMLElement).color).toBe(colorOf('var(--muted)'));
		expect((drawn(told)?.title ?? '').replace(/[^\S\n]/gu, ' ').split('\n').slice(1)).toEqual([
			'Reminder: Yesterday 9:00 AM',
			'For: Ben, a former member'
		]);
	});

	it('Remind sets one for oneself, counted in this browser and said beside it; None takes it away; each one step', async () => {
		// Mutation caught: the reminder naming nobody (or a member other than the one signed in); its moment counted
		// from the date as UTC, or without the time before it; the moment not shown; None leaving the attributes; the
		// change taking more than one undo step; a day's options shown for a date with a time.
		const h = await pageOfMembers(`a ${date('2026-12-26T15:00')} b`);
		const user = userEvent.setup();
		await user.click(chips(h.txt())[0]);
		await expect.poll(() => remindSelect()).not.toBe(null);
		expect([...(remindSelect()?.options ?? [])].map((one) => one.value)).toEqual(['', '0', '5m', '10m', '15m', '30m', '1h', '2h', '1d', '2d']);
		await user.selectOptions(remindSelect() as HTMLSelectElement, '1h');
		const set = date('2026-12-26T15:00', ` data-remind="1h" data-at="${atOf(new Date(2026, 11, 26, 14, 0))}" data-for="${U}"`);
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${set} b`);
		await expect.poll(whenLine).toBe('Reminder: Tomorrow 2:00 PM');
		await user.selectOptions(remindSelect() as HTMLSelectElement, '');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${date('2026-12-26T15:00')} b`);
		h.undo.undo();
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${set} b`);
	});

	it('a day with no time offers its own list, counted from 09:00', async () => {
		// Mutation caught: the timed list offered for a day; the day's 09:00 not the hour counted from.
		const h = await pageOfMembers(date('2026-12-28'));
		const user = userEvent.setup();
		await user.click(chips(h.txt())[0]);
		await expect.poll(() => remindSelect()).not.toBe(null);
		expect([...(remindSelect()?.options ?? [])].map((one) => one.value)).toEqual(['', '0', '1d', '2d', '1w']);
		expect(remindSelect()?.options[3]?.textContent?.replace(/\s/gu, ' ')).toBe('Two days before, 9:00 AM');
		await user.selectOptions(remindSelect() as HTMLSelectElement, '1d');
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(date('2026-12-28', ` data-remind="1d" data-at="${atOf(new Date(2026, 11, 27, 9, 0))}" data-for="${U}"`));
	});

	it('a moment already gone is said, not refused', async () => {
		// Mutation caught: a reminder whose moment has passed refused (nothing written), or shown as still to come.
		const h = await pageOfMembers(date('2026-12-25T11:00'));
		const user = userEvent.setup();
		await user.click(chips(h.txt())[0]);
		await expect.poll(() => remindSelect()).not.toBe(null);
		await user.selectOptions(remindSelect() as HTMLSelectElement, '0');
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(date('2026-12-25T11:00', ` data-remind="0" data-at="${atOf(new Date(2026, 11, 25, 11, 0))}" data-for="${U}"`));
		await expect.poll(whenLine).toBe(m.remind_passed());
	});

	it('Whom ticks members found by typing, and the last tick cannot go', async () => {
		// Mutation caught: a tick not written; the members not found by what is typed; the last member untickable (a
		// reminder naming nobody); the moment moved by a change of whom.
		const at = atOf(new Date(2026, 11, 26, 15, 0));
		const h = await pageOfMembers(date('2026-12-26T15:00', ` data-remind="0" data-at="${at}" data-for="${U}"`));
		const user = userEvent.setup();
		await user.click(chips(h.txt())[0]);
		await expect.poll(() => remindSelect()).not.toBe(null);
		await user.click(popover()?.querySelector<HTMLButtonElement>('button.whom') as HTMLButtonElement);
		const find = popover()?.querySelector<HTMLInputElement>('input.find') as HTMLInputElement;
		await user.click(find);
		await user.keyboard('ann');
		const member = (name: string): HTMLInputElement | undefined =>
			[...(popover()?.querySelectorAll<HTMLLabelElement>('label.member') ?? [])]
				.find((one) => one.textContent?.trim() === name)
				?.querySelector<HTMLInputElement>('input') ?? undefined;
		await expect.poll(() => member('Ann')).not.toBe(undefined);
		expect(member('Ben')).toBe(undefined);
		expect(member('Ada')?.disabled).toBe(true);
		await user.click(member('Ann') as HTMLInputElement);
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(date('2026-12-26T15:00', ` data-remind="0" data-at="${at}" data-for="${U} ${ANN}"`));
		await user.click(member('Ada') as HTMLInputElement);
		await expect
			.poll(() => h.model.block(h.a)?.html)
			.toBe(date('2026-12-26T15:00', ` data-remind="0" data-at="${at}" data-for="${ANN}"`));
		await expect.poll(() => member('Ann')?.disabled).toBe(true);
	});

	it('is not offered with no member signed in known, and a reminder already there is still shown', async () => {
		// Mutation caught: Remind offered with nobody to name (a pick writing nothing, or a reminder for nobody); a
		// peer's reminder hidden from a member whose session is not known.
		const h = await pageOfMembers(date('2026-12-26'), null);
		const user = userEvent.setup();
		await user.click(chips(h.txt())[0]);
		await expect.poll(() => popover()).not.toBe(null);
		expect(remindSelect()).toBe(null);
		const at = atOf(new Date(2026, 11, 26, 9, 0));
		const peer = await pageOfMembers(date('2026-12-26', ` data-remind="0" data-at="${at}" data-for="${ANN}"`), null);
		await user.click(chips(peer.txt())[0]);
		await expect.poll(() => remindSelect()?.value).toBe('0');
	});
});
