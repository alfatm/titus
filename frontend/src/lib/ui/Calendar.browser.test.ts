// The month calendar's keys in real Chromium (D-044); the date popover's own walk through it is `date-chip`'s file.
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';

import '../../app.css';
import Calendar from './Calendar.svelte';

const mounted: Array<{ app: ReturnType<typeof mount>; target: HTMLElement }> = [];

afterEach(() => {
	for (const { app, target } of mounted.splice(0)) {
		void unmount(app);
		target.remove();
	}
});

/** A calendar on `day`, its days picked into `picked`. */
async function calendar(day: string): Promise<{ target: HTMLElement; picked: string[] }> {
	const target = document.createElement('div');
	document.body.append(target);
	const picked: string[] = [];
	const app = mount(Calendar, { target, props: { day, locale: 'en', onpick: (one: string) => picked.push(one) } });
	mounted.push({ app, target });
	await tick();
	return { target, picked };
}

const focused = (): string | null => document.activeElement?.getAttribute('data-day') ?? null;

describe('the calendar', () => {
	it('Shift+PageDown and Shift+PageUp move a year, the day kept within the month', async () => {
		// Mutation caught: no key for a year (Shift+PageDown taken for a month); the 29th of February past its month in a
		// year without one (landing on March 1st).
		const { target, picked } = await calendar('2028-02-29');
		const user = userEvent.setup();
		target.querySelector<HTMLButtonElement>('[data-day="2028-02-29"]')?.focus();
		await user.keyboard('{Shift>}{PageDown}{/Shift}');
		await expect.poll(focused).toBe('2029-02-28');
		expect(target.textContent).toContain('February 2029');
		await user.keyboard('{Shift>}{PageUp}{PageUp}{/Shift}');
		await expect.poll(focused).toBe('2027-02-28');
		await user.keyboard('{PageDown}');
		await expect.poll(focused).toBe('2027-03-28');
		await user.keyboard('{Enter}');
		expect(picked).toEqual(['2027-03-28']);
	});
});
