/**
 * The Chromium project (see `vitest.config.ts`): a block wearing its colour — the `data-fg` / `data-bg`
 * attributes and the rules that paint the text or lay the rounded ground behind the row (`Block.svelte`,
 * offidia's blocks.css:3-7). Colours are compared against a probe element styled with the same token,
 * so every comparison is between resolved values. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { tick } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import { setup, syncInto } from './editor-test-utils';
import { PageModel } from './model/page';

/** The value `prop` resolves to for a throwaway element styled with the `--<name>` token alone. */
function tokenValue(prop: 'color' | 'backgroundColor', name: string): string {
	const probe = document.createElement('div');
	probe.style[prop] = `var(--${name})`;
	document.body.append(probe);
	const value = getComputedStyle(probe)[prop];
	probe.remove();
	return value;
}

function blk(id: string): HTMLElement {
	const el = document.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no block ${id}`);
	return el;
}

describe('a block wears its colour', () => {
	it('text colour paints the block, a background lays the ground from its indent, a callout carries it on the box', async () => {
		// Mutation caught: an attribute or a rule missing; the ground ignoring the indent.
		let red = '';
		let blue = '';
		let callout = '';
		setup((model) => {
			[red] = model.insert({}, [{ type: 'p', html: 'red text', indent: 0, color: 'red' }]);
			[blue] = model.insert({}, [{ type: 'p', html: 'on the ground', indent: 2, color: 'blue_bg' }]);
			[callout] = model.insert({}, [{ type: 'callout', html: 'green ground', indent: 0, color: 'green_bg' }]);
		});
		await tick();

		expect(blk(red).dataset.fg).toBe('red');
		expect(getComputedStyle(blk(red).querySelector('.txt') as Element).color).toBe(tokenValue('color', 't-red'));

		expect(blk(blue).dataset.bg).toBe('blue');
		const ground = getComputedStyle(blk(blue), '::before');
		expect(ground.backgroundColor).toBe(tokenValue('backgroundColor', 'b-blue'));
		expect(ground.left).toBe('52px'); // the ground starts at the indent: 2 × 26px

		expect(blk(callout).dataset.bg).toBe('green');
		expect(getComputedStyle(blk(callout), '::before').display).toBe('none');
		expect(getComputedStyle(blk(callout).querySelector('.body') as Element).backgroundColor).toBe(
			tokenValue('backgroundColor', 'b-green')
		);
	});

	it('a peer setting a colour recolours the block, and clearing it takes the attribute away', async () => {
		// Mutation caught: the colour read once instead of from `view`.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'text', indent: 0 }]);
		});
		const peer = new Y.Doc();
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(ed.doc));
		new PageModel(peer).set(a, { color: 'red' });
		syncInto(peer, ed.doc);
		await expect.poll(() => blk(a).dataset.fg).toBe('red');
		new PageModel(peer).set(a, { color: '' });
		syncInto(peer, ed.doc);
		await expect.poll(() => blk(a).hasAttribute('data-fg')).toBe(false);
		peer.destroy();
	});
});

describe('a link in a painted row', () => {
	it("takes the text's own colour for its underline under the pointer", async () => {
		// Mutation caught: the hover rule dropped (the underline staying faint), or tied to the page's foreground (a red
		// row's link underlined in the page's ink).
		let a = '';
		setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'a<a href="https://example.com">bc</a>d', indent: 0, color: 'red' }]);
		});
		await tick();
		const link = blk(a).querySelector('.txt a') as HTMLElement;
		const red = tokenValue('color', 't-red');
		expect(getComputedStyle(link).color).toBe(red);
		expect(getComputedStyle(link).textDecorationColor).not.toBe(red);
		await userEvent.setup().hover(link);
		await expect.poll(() => getComputedStyle(link).textDecorationColor).toBe(red);
	});
});
