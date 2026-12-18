/**
 * The client project (see `vitest.config.ts`): the note a block shows while its upload runs or after it failed —
 * the name and size in a `status` row, the reason in an `alert` row with its own handlers per button, and no
 * *Choose another file* without `onchoose`. Each test names in a comment the mutation it catches.
 */
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import UploadNote from './UploadNote.svelte';
import type { UploadPhase } from './uploads.svelte';

const UPLOADING: UploadPhase = { phase: 'uploading', name: 'pic.png', size: 1536 };
const FAILED: UploadPhase = { phase: 'failed', name: 'pic.png', size: 1536, reason: 'the server refused it' };

/** The button carrying `label`, or null. */
function button(container: HTMLElement, label: string): HTMLButtonElement | null {
	for (const found of container.querySelectorAll('button')) {
		if (found.textContent === label) return found as HTMLButtonElement;
	}
	return null;
}

describe('UploadNote', () => {
	afterEach(() => {
		cleanup();
	});

	it('shows the name and the size in a status row while uploading', () => {
		// Mutation: the row not a status (a screen reader never announces the run).
		const view = render(UploadNote, { phase: UPLOADING, onretry: () => {}, ondismiss: () => {} });
		const status = view.container.querySelector('[role="status"]');
		expect(status?.textContent).toContain('pic.png');
		expect(status?.textContent).toContain('1.5 KB');
		expect(view.container.querySelector('[role="alert"]')).toBeNull();
	});

	it('shows the reason in an alert row, each button its own handler, no choose without one', async () => {
		// Mutation: Retry wired to ondismiss — one handler serving two buttons, Retry doing Dismiss' work.
		const onretry = vi.fn();
		const onchoose = vi.fn();
		const ondismiss = vi.fn();
		const view = render(UploadNote, { phase: FAILED, onretry, ondismiss, onchoose });
		const alert = view.container.querySelector('[role="alert"]');
		expect(alert?.textContent).toContain("Couldn't upload pic.png: the server refused it");
		expect(view.container.querySelector('[role="status"]')).toBeNull();
		const retry = button(view.container, 'Retry');
		const choose = button(view.container, 'Choose another file');
		const dismiss = button(view.container, 'Dismiss');
		expect(retry).not.toBeNull();
		expect(choose).not.toBeNull();
		expect(dismiss).not.toBeNull();
		await fireEvent.click(retry as HTMLButtonElement);
		expect(onretry).toHaveBeenCalledTimes(1);
		expect(ondismiss).not.toHaveBeenCalled();
		await fireEvent.click(choose as HTMLButtonElement);
		expect(onchoose).toHaveBeenCalledTimes(1);
		await fireEvent.click(dismiss as HTMLButtonElement);
		expect(ondismiss).toHaveBeenCalledTimes(1);
	});

	it('leaves the choose button out with no onchoose', () => {
		// Mutation: the button offered with no handler behind it (a click into the void).
		const view = render(UploadNote, { phase: FAILED, onretry: () => {}, ondismiss: () => {} });
		expect(button(view.container, 'Choose another file')).toBeNull();
	});
});