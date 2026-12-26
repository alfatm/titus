/**
 * The Chromium project: the *ID* property of a table (D-058), added from the `+` of its head and given a prefix in its
 * menu, over rows the server has numbered and one it has not answered yet. The owner is played by `table-harness.ts`.
 * Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { tick } from 'svelte';

import '../../../../app.css';
import { dropTables, makeRow, mountTable, rowCell } from './table-harness';

afterEach(dropTables);

describe('the ID property', () => {
	it('shows the numbers at once when added from the head, then its prefix as typed in its menu', async () => {
		// Mutation caught: the numbers read from the rows' values (none stands there, so empty cells), a row the server
		// has not answered shown with a guessed number, the prefix field missing from the menu, or the prefix not
		// written on Enter.
		const t = mountTable({
			rows: [
				{ ...makeRow('r1', 'One'), number: 3 },
				{ ...makeRow('r2', 'Two'), number: 12 },
				{ ...makeRow('r3', 'Three'), number: null }
			]
		});
		await tick();
		await userEvent.click(t.box.querySelector('.th.add') as HTMLElement);
		await expect.poll(() => document.querySelector('[data-picker] input')).not.toBeNull();
		const options = [...document.querySelectorAll<HTMLElement>('[data-picker] [role="option"]')];
		const id = options.find((one) => one.textContent?.trim() === 'ID');
		expect(id).toBeDefined();
		await userEvent.click(id as HTMLElement);
		const prop = t.db().properties.find((p) => p.type === 'row_number')?.id ?? '';
		expect(prop).not.toBe('');
		await expect.poll(() => rowCell(t.box, 'r1', prop)?.textContent?.trim()).toBe('3');
		expect(rowCell(t.box, 'r2', prop)?.textContent?.trim()).toBe('12');
		expect(rowCell(t.box, 'r3', prop)?.textContent?.trim()).toBe('');

		await userEvent.click(t.box.querySelector(`[role="columnheader"][data-prop="${prop}"]`) as HTMLElement);
		await expect.poll(() => document.querySelector('[data-property-menu] input[placeholder="None"]')).not.toBeNull();
		await userEvent.click(document.querySelector('[data-property-menu] input[placeholder="None"]') as HTMLElement);
		await userEvent.keyboard(' TASK {Enter}');
		await expect.poll(() => rowCell(t.box, 'r1', prop)?.textContent?.trim()).toBe('TASK-3');
		expect(rowCell(t.box, 'r2', prop)?.textContent?.trim()).toBe('TASK-12');
		expect(t.db().properties.find((p) => p.id === prop)?.prefix).toBe('TASK');
	});
});
