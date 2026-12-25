/**
 * A comment's mark (D-035) through the editor in real Chromium: typed into, split and joined, formatted across, and
 * left alone by Ctrl+Z. A mark dropped from a text loses a member's comment place, so every test reads the stored
 * string, not the DOM. Each test names in a comment the mutation it catches.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { isSection } from '#lib/ui/menu';
import type { MenuItemData } from '#lib/ui/menu';
import { menuState } from '#lib/ui/menu-state.svelte';

import { focusAt, setup, syncInto } from './editor-test-utils';
import { marksOf } from './model/comment-marks';
import { PageModel } from './model/page';

const U = '11111111-1111-4111-8111-111111111111';
/** `x` marked for thread `U`. */
const mk = (x: string): string => `<span data-comment="${U}">${x}</span>`;

/** The characters a stored text has under its marks, in reading order. */
function marked(html: string): string {
	const div = document.createElement('div');
	div.innerHTML = html;
	return [...div.querySelectorAll('span[data-comment]')].map((span) => span.textContent).join('');
}

/** The format bar's button named by its `data-fmt`. */
function btn(name: string): HTMLElement {
	const el = document.querySelector<HTMLElement>(`.fmtbar [data-fmt="${name}"]`);
	if (el === null) throw new Error(`no ${name} button on the format bar`);
	return el;
}

/** Pick the open menu's row by its label (the module store holds the entries; no host closes it). */
function pickRow(label: string): void {
	const rows = menuState.entries.filter((entry): entry is MenuItemData => !isSection(entry));
	const row = rows.find((item) => item.label === label);
	expect(row, `no menu row named ${label}`).toBeDefined();
	row?.action?.();
}

/** A page of one paragraph holding `html`. */
async function page(html: string) {
	let a = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html, indent: 0 }]);
	});
	const user = userEvent.setup();
	await tick();
	return { ed, user, a, html: (): string => ed.model.block(a)?.html ?? '' };
}

describe("a comment's mark in the editor", () => {
	it('typing inside a mark keeps it', async () => {
		// Catches: the sanitiser unwrapping the mark at the first keystroke.
		const { ed, user, a, html } = await page(`a${mk('bc')}d`);
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('X');
		await vi.waitFor(() => expect(html()).toBe(`a${mk('bXc')}d`));
	});

	it('Enter in the middle of a mark leaves both halves marked, and Backspace joins them', async () => {
		// Catches: one half of the split losing its mark, or the join dropping one.
		const { ed, user, a } = await page(`a${mk('bc')}d`);
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('{Enter}');
		await vi.waitFor(() => expect(ed.model.blocks().map((b) => b.html)).toEqual([`a${mk('b')}`, `${mk('c')}d`]));
		const second = ed.model.blocks()[1].id;
		await focusAt(user, ed.txt(second), 0);
		await user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(ed.model.blocks()).toHaveLength(1));
		const joined = ed.model.block(a)?.html ?? '';
		expect(joined.replace(/<[^>]*>/g, '')).toBe('abcd');
		expect(marked(joined)).toBe('bc');
		expect(marksOf(joined)).toEqual([U]);
	});

	it("formatting across a mark's edge keeps it", async () => {
		// Catches: a colour removed together with the mark; an element rebuilt by a format without the mark inside it.
		const { ed, user, a, html } = await page(`a${mk('b')}cd`);
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		await tick();
		const check = (): void => {
			expect(marksOf(html())).toEqual([U]);
			expect(marked(html())).toBe('b');
		};

		await user.keyboard('{Control>}e{/Control}');
		await vi.waitFor(() => expect(html()).toContain('<code>'));
		check();

		expect(document.getSelection()?.toString()).toBe('bc');
		await user.click(btn('color'));
		pickRow(m.color_red());
		await vi.waitFor(() => expect(html()).toContain('data-color="red"'));
		check();

		expect(document.getSelection()?.toString()).toBe('bc');
		await user.click(btn('color'));
		pickRow(m.color_default());
		await vi.waitFor(() => expect(html()).not.toContain('data-color'));
		check();

		expect(document.getSelection()?.toString()).toBe('bc');
		await user.keyboard('{Control>}k{/Control}');
		const field = (): HTMLInputElement | null => document.querySelector<HTMLInputElement>('.fmtbar input');
		await vi.waitFor(() => expect(field()).not.toBeNull());
		await user.type(field() as HTMLInputElement, 'https://example.com{Enter}');
		await vi.waitFor(() => expect(html()).toContain('href="https://example.com"'));
		check();
	});

	it('one Ctrl+Z after a comment takes back the typing, not the mark', async () => {
		// Catches: the mark, which arrives from the server, taken into this member's undo.
		const { ed, user, a, html } = await page('abcd');
		await focusAt(user, ed.txt(a), 4);
		await user.keyboard('X');
		await vi.waitFor(() => expect(html()).toBe('abcdX'));
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).setText(a, `a${mk('bc')}dX`);
		syncInto(peer, ed.doc);
		await vi.waitFor(() => expect(html()).toBe(`a${mk('bc')}dX`));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(html()).toBe(`a${mk('bc')}d`));
		peer.destroy();
	});
});
