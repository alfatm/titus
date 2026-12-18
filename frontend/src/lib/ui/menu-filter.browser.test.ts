/**
 * The Chromium project (see `vitest.config.ts`): `openFilterMenu` where focus and typed text are real —
 * the input it hangs into the body and focuses, the keyboard menu under it, the refill on every `input`,
 * and the three ways out: a pick, Escape, the blur, and the close key. The menu host is mounted into
 * `document.body`, as `Gutter.browser.test.ts` does; the rows are three names filtered by plain
 * `includes`. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, unmount } from 'svelte';

import '../../app.css';
import MenuHost from './MenuHost.svelte';
import { closeMenu } from './menu-state.svelte';
import type { MenuEntry } from './menu';
import { openFilterMenu } from './menu-filter';

let host: ReturnType<typeof mount> | null = null;
/** Everything a test hung into the page, removed again in `afterEach`. */
const extras: Element[] = [];

const NAMES = ['Alpha', 'Beta', 'Gamma'];

/** The rows whose label contains the typed text, each pushing its name into `log` when picked. */
function entriesFor(log: string[]): (query: string) => MenuEntry[] {
	return (query) =>
		NAMES.filter((name) => name.toLowerCase().includes(query)).map((name) => ({
			label: name,
			action: () => {
				log.push(name);
			}
		}));
}

const filter = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('.menu-filter');
const menuBox = (): HTMLElement | null => document.querySelector<HTMLElement>('.menu[data-slot="menu-content"]');
/** The open menu's row labels, in place; [] while none stands. */
function rowLabels(): string[] {
	const box = menuBox();
	if (box === null) return [];
	return [...box.querySelectorAll<HTMLElement>('.item .lb')].map(
		(lb) => lb.firstChild?.textContent?.trim() ?? ''
	);
}
/** The command is gone: no input, no menu. */
async function gone(): Promise<void> {
	await expect.poll(() => filter() === null && menuBox() === null).toBe(true);
}

const under = new DOMRect(80, 60, 200, 24);

describe('the filter menu', () => {
	beforeEach(() => {
		host = mount(MenuHost, { target: document.body });
	});
	afterEach(() => {
		closeMenu();
		if (host !== null) void unmount(host);
		host = null;
		filter()?.remove();
		extras.splice(0).forEach((el) => el.remove());
	});

	it('opens a focused input and its menu, refills on typing, and an Enter closes before the pick runs', async () => {
		// Mutation caught: `input` not refilling; the close running after the action.
		const log: string[] = [];
		const user = userEvent.setup();
		openFilterMenu({
			under,
			placeholder: 'Filter the names…',
			label: 'Test names',
			entries: entriesFor(log),
			onClose: () => {
				log.push('close');
			}
		});
		await expect.poll(() => filter() !== null).toBe(true);
		const input = filter() as HTMLInputElement;
		expect(document.activeElement).toBe(input);
		expect(input.placeholder).toBe('Filter the names…');
		expect(input.getAttribute('aria-label')).toBe('Test names');
		expect(input.spellcheck).toBe(false);
		await expect.poll(() => rowLabels()).toEqual(NAMES);
		await user.keyboard('a');
		await expect.poll(() => rowLabels()).toEqual(NAMES);
		await user.clear(input);
		await user.keyboard('et');
		await expect.poll(() => rowLabels()).toEqual(['Beta']);
		await user.keyboard('{Enter}');
		await expect.poll(() => log).toEqual(['close', 'Beta']);
		expect(filter()).toBeNull();
	});

	it('closes on Escape, on the focus going away, and on the close key', async () => {
		// Mutation caught: the blur close missing; the close key ignored.
		const user = userEvent.setup();

		openFilterMenu({ under, placeholder: 'p', label: 'l', entries: entriesFor([]) });
		await expect.poll(() => filter() !== null).toBe(true);
		await user.keyboard('{Escape}');
		await gone();

		// The blur: the focus moves to a button and stays away — the menu follows the focus out.
		openFilterMenu({ under, placeholder: 'p', label: 'l', entries: entriesFor([]) });
		await expect.poll(() => filter() !== null).toBe(true);
		const button = document.createElement('button');
		button.type = 'button';
		document.body.append(button);
		extras.push(button);
		button.focus();
		document.body.focus();
		await gone();

		// The chord that opened the command closes it again.
		openFilterMenu({
			under,
			placeholder: 'p',
			label: 'l',
			entries: entriesFor([]),
			closeKey: (event) => event.key === 'q'
		});
		await expect.poll(() => filter() !== null).toBe(true);
		await user.keyboard('q');
		await gone();
	});
});
