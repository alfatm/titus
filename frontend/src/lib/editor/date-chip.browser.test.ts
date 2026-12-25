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
import PageEditor from './PageEditor.svelte';
import { redrawDates } from './date-chip';
import { caretState, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { PageUndo } from './model/undo';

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

