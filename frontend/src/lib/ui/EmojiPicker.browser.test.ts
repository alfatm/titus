import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import '../../app.css';
import EmojiPicker from './EmojiPicker.svelte';

let app: ReturnType<typeof mount> | null = null;
let target: HTMLElement;
afterEach(async () => {
	if (app !== null) await unmount(app);
	app = null;
	target?.remove();
	localStorage.removeItem('titus:icon-color');
});

describe('page icon picker', () => {
	it('offers tabs and picks a red icon', async () => {
		// Mutation: hide the icon tab, lose the selected colour, or return an emoji instead.
		localStorage.removeItem('titus:icon-color');
		target = document.createElement('div');
		document.body.append(target);
		const pick = vi.fn();
		app = mount(EmojiPicker, { target, props: { icons: true, onPick: pick } });
		await tick();
		expect(target.querySelectorAll('[role=tab]')).toHaveLength(2);
		const input = target.querySelector('input') as HTMLInputElement;
		input.value = 'file text';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		(target.querySelectorAll('[role=tab]')[1] as HTMLButtonElement).click();
		flushSync();
		(target.querySelector('[role=radio][aria-label="Red"]') as HTMLButtonElement).click();
		flushSync();
		// the icon set loads when the tab first shows
		await expect.poll(() => target.querySelector('button[aria-label="file-text"]') !== null).toBe(true);
		(target.querySelector('button[aria-label="file-text"]') as HTMLButtonElement).click();
		expect(pick).toHaveBeenCalledWith('icon:file-text:red');
		expect(localStorage.getItem('titus:icon-color')).toBe('red');
	});

	it('keeps the emoji-only picker free of tabs', async () => {
		// Mutation: show tabs without the icons prop.
		target = document.createElement('div');
		app = mount(EmojiPicker, { target, props: { onPick: () => {} } });
		await tick();
		expect(target.querySelector('[role=tab]')).toBeNull();
	});
});
