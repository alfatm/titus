// offidia's button feel, from app.css's base layer: what every plain button wears, and that a utility's
// own rule still wins over it.
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import '../../app.css';

const added: Element[] = [];

/** A button in the document, removed after the test. */
function button(className = ''): HTMLButtonElement {
	const one = document.createElement('button');
	one.type = 'button';
	one.textContent = 'Press';
	one.className = className;
	document.body.append(one);
	added.push(one);
	return one;
}

afterEach(() => {
	for (const one of added.splice(0)) one.remove();
	(document.activeElement as HTMLElement | null)?.blur();
});

describe('button feel', () => {
	it('a plain button eases over .15s and wears the accent ring on a keyboard focus', async () => {
		// Mutation caught: the transition or the focus ring missing from app.css.
		const plain = button();
		const style = getComputedStyle(plain);
		const properties = style.transitionProperty.split(',').map((one) => one.trim());
		const durations = style.transitionDuration.split(',').map((one) => one.trim());
		expect(properties).toContain('scale');
		expect(properties).toContain('background-color');
		expect(durations[properties.indexOf('scale')]).toBe('0.15s');
		expect(durations[properties.indexOf('background-color')]).toBe('0.15s');

		await userEvent.tab();
		expect(document.activeElement).toBe(plain);
		expect(getComputedStyle(plain).outlineStyle).toBe('solid');
		expect(getComputedStyle(plain).outlineOffset).toBe('2px');
	});

	it('a utility class of a button\'s own wins over the ring', async () => {
		// Mutation caught: the rules written outside the base layer (unlayered, they would beat every
		// utility class and every component's own rule).
		const own = document.createElement('style');
		own.textContent = '@layer utilities { .own:focus-visible { outline-style: none } }';
		document.head.append(own);
		added.push(own);
		const styled = button('own');

		await userEvent.tab();
		expect(document.activeElement).toBe(styled);
		expect(getComputedStyle(styled).outlineStyle).toBe('none');
	});
});
