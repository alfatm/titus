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

	it('draws an icon only as its cell nears the view, and the arrows bring a far cell in drawn', async () => {
		// Mutation: every cell drawing at once (three hundred icon chunks requested on opening the tab); a
		// cell left empty after the arrows scroll it into view; an undrawn cell of another size (the grid
		// jumps as icons arrive); a drawn icon dropped again once its cell scrolls away.
		target = document.createElement('div');
		document.body.append(target);
		app = mount(EmojiPicker, { target, props: { icons: true, onPick: () => {} } });
		await tick();
		(target.querySelectorAll('[role=tab]')[1] as HTMLButtonElement).click();
		flushSync();
		const cells = (): HTMLButtonElement[] => [...target.querySelectorAll<HTMLButtonElement>('.ep-scroll button[data-icon]')];
		await expect.poll(() => cells().length).toBe(300);
		await expect.poll(() => cells()[0].querySelector('svg') !== null, { timeout: 5000 }).toBe(true);
		const last = cells()[299];
		expect(last.querySelector('.icon-mark')).toBeNull();
		expect(target.querySelectorAll('.ep-scroll .icon-mark').length).toBeLessThan(300);
		expect(last.getBoundingClientRect().height).toBe(cells()[0].getBoundingClientRect().height);
		const input = target.querySelector('input') as HTMLInputElement;
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
		flushSync();
		const far = cells()[291];
		expect(far.classList.contains('active')).toBe(true);
		// Drawn once the observer sees it near; its icon's own module may come cold from the dev server.
		await expect.poll(() => far.querySelector('.icon-mark') !== null).toBe(true);
		await expect.poll(() => far.querySelector('svg') !== null, { timeout: 5000 }).toBe(true);
		const scroller = target.querySelector<HTMLElement>('.ep-scroll')!;
		scroller.scrollTop = 0;
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(far.querySelector('svg')).not.toBeNull();
	});

	it('keeps the emoji-only picker free of tabs', async () => {
		// Mutation: show tabs without the icons prop.
		target = document.createElement('div');
		app = mount(EmojiPicker, { target, props: { onPick: () => {} } });
		await tick();
		expect(target.querySelector('[role=tab]')).toBeNull();
	});
});
