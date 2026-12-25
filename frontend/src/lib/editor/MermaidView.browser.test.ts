/**
 * The Chromium project (see `vitest.config.ts`): a Mermaid diagram (D-048) over the real editor — how it is drawn and
 * redrawn, its three views and the keys around a diagram shown alone, a peer's switch under the caret, the theme, and the
 * read-only and history views. The slash row is `slash.browser.test.ts`'s. Each test names in a comment the mutation it
 * catches.
 */
import { userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { theme } from '#lib/theme/theme.svelte';
import PageEditor from './PageEditor.svelte';
import { caretState, focusAt, setup } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import type { BlockData } from './model/page';
import type { NewBlock } from './model/schema';
import { PageUndo } from './model/undo';

const FLOW = 'flowchart LR\n  A[Start] --> B(Check)';

/** A page of `blocks`, their ids in order. */
async function page(blocks: NewBlock[]): Promise<Editor & { ids: string[] }> {
	let ids: string[] = [];
	const ed = setup((model) => {
		ids = model.insert({}, blocks);
	});
	await tick();
	return { ...ed, ids };
}

const diagram = (text: string, more: Partial<BlockData> = {}): NewBlock =>
	({ type: 'code', indent: 0, text, lang: 'mermaid', ...more }) as NewBlock;

const rowOf = (root: HTMLElement, id: string): HTMLElement => {
	const el = root.querySelector<HTMLElement>(`.blk[data-id="${id}"]`);
	if (el === null) throw new Error(`no row ${id}`);
	return el;
};
const imgOf = (root: HTMLElement, id: string): HTMLImageElement | null =>
	rowOf(root, id).querySelector<HTMLImageElement>('.mmd img');
/** The drawn image's address, once one stands. */
const srcOf = async (root: HTMLElement, id: string): Promise<string> => {
	await expect.poll(() => imgOf(root, id)?.src ?? '').toMatch(/^blob:/);
	return imgOf(root, id)?.src ?? '';
};
const codeOf = (root: HTMLElement, id: string): HTMLElement | null =>
	rowOf(root, id).querySelector<HTMLElement>('.txt');
const button = (root: HTMLElement, id: string, label: string): HTMLButtonElement => {
	const found = [...rowOf(root, id).querySelectorAll<HTMLButtonElement>('.mmd-modes button')].find(
		(b) => b.textContent?.trim() === label
	);
	if (found === undefined) throw new Error(`no ${label} button`);
	return found;
};
const selected = (root: HTMLElement): string[] =>
	[...root.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((row) => row.dataset.id ?? '');

/** A read-only editor over a page of `blocks`, with optional history marks. */
function readonlyPage(
	blocks: NewBlock[],
	history?: (ids: string[]) => { marks: Map<string, 'chg'>; before: Map<string, string> }
): { box: HTMLElement; ids: string[]; close: () => void } {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	const ids = model.insert({}, blocks);
	const undo = new PageUndo(model);
	const box = document.createElement('div');
	document.body.append(box);
	const app = mount(PageEditor, { target: box, props: { model, undo, pageId: 'p', readonly: true, ...history?.(ids) } });
	return {
		box,
		ids,
		close: () => {
			void unmount(app);
			undo.destroy();
			doc.destroy();
			box.remove();
		}
	};
}

afterEach(() => {
	if (theme.current !== 'light') theme.set('light');
});

describe('a Mermaid diagram drawn', () => {
	it('stands under its code as an image named by its title, at its natural size and never wider than the block', async () => {
		// Mutation caught: the drawing put in as SVG markup (an `<svg>` in the page) or as no image; the alt not the
		// diagram's title; no natural width given; the image let out wider than its block.
		const h = await page([diagram(`flowchart LR\n  accTitle: Release flow\n  ${'A --> B --> C --> D --> E --> F --> G'}`)]);
		const [a] = h.ids;
		const svgs = document.querySelectorAll('svg').length;
		await srcOf(h.container, a);
		const img = imgOf(h.container, a) as HTMLImageElement;
		expect(img.alt).toBe('Release flow');
		expect(Number(img.getAttribute('width'))).toBeGreaterThan(0);
		expect(codeOf(h.container, a)?.textContent).toContain('accTitle');
		expect(document.querySelectorAll('svg').length).toBe(svgs);
		rowOf(h.container, a).style.width = '160px';
		await expect.poll(() => img.getBoundingClientRect().width).toBeLessThanOrEqual(160);
	});

	it('redraws only after a pause in typing, holding its height while the new drawing is on its way', async () => {
		// Mutation caught: a draw on every key (no pause); the box collapsing while a drawing is pending (no height kept);
		// the old drawing never replaced.
		const user = userEvent.setup();
		const h = await page([diagram(FLOW)]);
		const [a] = h.ids;
		const was = await srcOf(h.container, a);
		await focusAt(user, codeOf(h.container, a) as HTMLElement, FLOW.length);
		await user.keyboard(' --> C');
		const typed = performance.now();
		const box = rowOf(h.container, a).querySelector<HTMLElement>('.mmd') as HTMLElement;
		expect(box.style.minHeight).not.toBe('');
		await expect.poll(() => imgOf(h.container, a)?.src).not.toBe(was);
		expect(performance.now() - typed).toBeGreaterThanOrEqual(200);
		await expect.poll(() => box.style.minHeight).toBe('');
	});

	it('code that does not draw leaves the last drawing faint with the reason under it; an empty code shows the example', async () => {
		// Mutation caught: a bad code wiping the last drawing; the drawing left at full strength; the reason not shown, or
		// not in the danger colour; an empty block drawing nothing at all or an error.
		const h = await page([diagram(FLOW), diagram('flowchart LR\n  A --> \n  B -->-->'), diagram('')]);
		const [ok, bad, empty] = h.ids;
		await srcOf(h.container, ok);
		const reason = (): HTMLElement | null => rowOf(h.container, bad).querySelector('.mmd-msg.err');
		await expect.poll(() => reason()?.textContent ?? '').not.toBe('');
		const danger = document.createElement('span');
		danger.style.color = 'var(--danger)';
		h.container.append(danger);
		expect(getComputedStyle(reason() as HTMLElement).color).toBe(getComputedStyle(danger).color);
		danger.remove();
		expect(rowOf(h.container, empty).querySelector('.mmd-msg')?.textContent).toBe(m.mermaid_example());
		const user = userEvent.setup();
		await focusAt(user, codeOf(h.container, ok) as HTMLElement, FLOW.length);
		const drawn = imgOf(h.container, ok)?.src;
		await user.keyboard(' -->-->');
		await expect.poll(() => imgOf(h.container, ok)?.classList.contains('faint')).toBe(true);
		expect(imgOf(h.container, ok)?.src).toBe(drawn);
		expect(rowOf(h.container, ok).querySelector('.mmd-msg.err')?.textContent ?? '').not.toBe('');
	});

	it('the theme turned dark draws it again in the dark colours', async () => {
		// Mutation caught: the drawing not following the theme (the light one kept on a dark page).
		const h = await page([diagram(FLOW)]);
		const [a] = h.ids;
		const light = await srcOf(h.container, a);
		const lightSvg = await (await fetch(light)).text();
		theme.set('dark');
		await expect.poll(() => imgOf(h.container, a)?.src).not.toBe(light);
		const darkSvg = await (await fetch(imgOf(h.container, a)?.src ?? '')).text();
		expect(darkSvg).not.toBe(lightSvg);
	});
});

describe('the three views of a diagram', () => {
	it('Code, Both and Diagram each change the view in one undo step; Diagram from inside the code selects the block', async () => {
		// Mutation caught: a button writing nothing, or the wrong view; the switch not one undo step; *Diagram* leaving the
		// caret in a code that is gone (no block selection); *Both* not pressed by default.
		const user = userEvent.setup();
		const h = await page([diagram(FLOW)]);
		const [a] = h.ids;
		await srcOf(h.container, a);
		expect(button(h.container, a, m.mermaid_view_split()).getAttribute('aria-pressed')).toBe('true');
		await focusAt(user, codeOf(h.container, a) as HTMLElement, 3);
		await user.click(button(h.container, a, m.mermaid_view_code()));
		await tick();
		expect(h.model.block(a)?.mview).toBe('code');
		expect(imgOf(h.container, a)).toBe(null);
		expect(caretState()).toEqual([a, 3]);
		await user.click(button(h.container, a, m.mermaid_view_diagram()));
		await tick();
		expect(h.model.block(a)?.mview).toBe('preview');
		expect(selected(h.container)).toEqual([a]);
		await expect.poll(() => codeOf(h.container, a)).toBe(null);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(a)?.mview).toBe('code');
	});

	it('shown alone, the arrows pass it, Backspace and Delete beside it select it, and Enter over it shows the code with the caret in it', async () => {
		// Mutation caught: an arrow landing in the hidden code; Backspace or Delete merging into the diagram (its code
		// rewritten); Enter over the selected diagram leaving it shown alone, or the caret not at the code's end.
		const user = userEvent.setup();
		const h = await page([
			{ type: 'p', html: 'above', indent: 0 },
			diagram(FLOW, { mview: 'preview' }),
			{ type: 'p', html: 'below', indent: 0 }
		]);
		const [above, a, below] = h.ids;
		await srcOf(h.container, a);
		expect(codeOf(h.container, a)).toBe(null);
		await focusAt(user, h.txt(above), 5);
		await user.keyboard('{ArrowDown}');
		await expect.poll(() => caretState()[0]).toBe(below);
		await focusAt(user, h.txt(below), 0);
		await user.keyboard('{Backspace}');
		await expect.poll(() => selected(h.container)).toEqual([a]);
		expect(h.model.block(a)?.text).toBe(FLOW);
		expect(h.model.block(below)?.html).toBe('below');
		await focusAt(user, h.txt(above), 5);
		await user.keyboard('{Delete}');
		await expect.poll(() => selected(h.container)).toEqual([a]);
		expect(h.model.block(above)?.html).toBe('above');
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(a)?.mview).toBe('split');
		expect(caretState()).toEqual([a, FLOW.length]);
	});

	it('a peer switching to the diagram alone under the caret keeps the code until the caret leaves', async () => {
		// Mutation caught: the code taken away from under the caret (what is being typed lost with it); the code never
		// going once the caret leaves.
		const user = userEvent.setup();
		const h = await page([diagram(FLOW), { type: 'p', html: 'after', indent: 0 }]);
		const [a, after] = h.ids;
		await focusAt(user, codeOf(h.container, a) as HTMLElement, 2);
		h.model.set(a, { mview: 'preview' });
		await tick();
		expect(codeOf(h.container, a)).not.toBe(null);
		expect(caretState()).toEqual([a, 2]);
		await focusAt(user, h.txt(after), 0);
		await expect.poll(() => codeOf(h.container, a)).toBe(null);
	});
});

describe('a diagram read-only and in the history', () => {
	it('read-only, the diagram stands alone unless the code was chosen, and no view buttons stand', async () => {
		// Mutation caught: the read-only page showing the code by default; a chosen *Code* ignored there; the buttons (an
		// edit) offered on a page that cannot change.
		const r = readonlyPage([diagram(FLOW), diagram(FLOW, { mview: 'code' })]);
		const [plain, code] = r.ids;
		await srcOf(r.box, plain);
		expect(codeOf(r.box, plain)).toBe(null);
		expect(codeOf(r.box, code)?.textContent).toBe(FLOW);
		expect(imgOf(r.box, code)).toBe(null);
		expect(r.box.querySelector('.mmd-modes')).toBe(null);
		r.close();
	});

	it('in the history, a changed diagram shows its code with the marks and the drawing of that version', async () => {
		// Mutation caught: the history showing the diagram alone (the change unseen); the marks missing from the code.
		const r = readonlyPage([diagram(`${FLOW} --> C`)], ([a]) => ({
			marks: new Map([[a, 'chg' as const]]),
			before: new Map([[a, FLOW]])
		}));
		const [a] = r.ids;
		await srcOf(r.box, a);
		expect(codeOf(r.box, a)?.querySelector('ins.d-ins')?.textContent).toContain('C');
		r.close();
	});
});
