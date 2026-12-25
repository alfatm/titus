import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import '../../app.css';
import IconMark from './IconMark.svelte';

let app: ReturnType<typeof mount> | null = null;
let target: HTMLElement;
afterEach(async () => {
	if (app !== null) await unmount(app);
	app = null;
	target?.remove();
});

describe('IconMark', () => {
	it('loads an SVG using the selected text colour', async () => {
		// Mutation: render raw icon text, or ignore its colour.
		target = document.createElement('div');
		document.body.append(target);
		app = mount(IconMark, { target, props: { value: 'icon:file-text:red', size: 24 } });
		await tick();
		await expect.poll(() => target.querySelector('svg')).not.toBeNull();
		const svg = target.querySelector('svg') as SVGElement;
		expect(svg.getAttribute('stroke')).toBe('var(--t-red)');
		expect(svg.getAttribute('width')).toBe('24');
		const swatch = document.createElement('span');
		swatch.style.color = 'var(--t-red)';
		target.append(swatch);
		expect(getComputedStyle(svg).stroke).toBe(getComputedStyle(swatch).color);
	});

	it('leaves emoji as text and null empty', async () => {
		// Mutation: hide emoji or draw a placeholder for a null value.
		target = document.createElement('div');
		app = mount(IconMark, { target, props: { value: '🙂' } });
		await tick();
		expect(target.textContent).toBe('🙂');
		await unmount(app);
		app = mount(IconMark, { target, props: { value: null } });
		await tick();
		expect(target.textContent).toBe('');
		expect(target.querySelector('svg')).toBeNull();
	});

	it('draws nothing for a stored value that is neither an emoji nor an icon value', async () => {
		// Mutation: IconMark drawing any non-icon value as text (`{:else if value}`), not only what
		// `drawableIcon` lets through — a peer's plain word or a letter would stand as the page's icon.
		target = document.createElement('div');
		for (const value of ['hello', 'A', 'icon:Bad Name']) {
			app = mount(IconMark, { target, props: { value } });
			await tick();
			expect(target.textContent, value).toBe('');
			await unmount(app);
			app = null;
		}
	});
});
