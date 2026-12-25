/**
 * The Chromium project (see `vitest.config.ts`): an equation inside text (D-040) over the real editor — how it is
 * drawn and what stays stored, the `$$…$$` typed, Ctrl+Shift+E, the click and Enter that open its editor, what the
 * editor saves and puts back, a peer's deletion meanwhile, and the keys beside it, which behave as beside a person's
 * chip. Each test names in a comment the mutation it catches.
 */
import { userEvent } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { tick } from 'svelte';
import * as Y from 'yjs';

import '../../app.css';
import * as m from '#lib/paraglide/messages.js';
import { setCaret } from './caret';
import { caretState, focusAt, setup, syncInto } from './editor-test-utils';
import type { Editor } from './editor-test-utils';
import { PageModel } from './model/page';
import { loadTex } from './tex';

const P = '0b5c2a1e-6b1f-4c39-9e8e-5f0a3c2d1b40';
const eq = (tex: string): string => `<span data-tex="">${tex}</span>`;
const person = `<span data-person="${P}">@Ann</span>`;

/** A page of one paragraph holding `html`. */
async function page(html: string): Promise<Editor & { a: string }> {
	let a = '';
	const ed = setup((model) => {
		a = model.insert({}, [{ type: 'p', html, indent: 0 }])[0] ?? '';
	});
	await tick();
	return { ...ed, a };
}

const popover = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-texpop]');
const field = (): HTMLTextAreaElement => {
	const el = popover()?.querySelector<HTMLTextAreaElement>('textarea');
	if (el === undefined || el === null) throw new Error('no TeX field');
	return el;
};
const chips = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('span[data-tex]')];

describe('an equation drawn', () => {
	it('shows MathML in its shadow root, its light text and the stored form staying the TeX', async () => {
		// Mutation caught: the MathML written into the span's own content (the stored text would become the drawing);
		// no `contenteditable="false"` (the caret walks into the TeX); no TeX annotation (a copy into another app loses
		// the source); the decoration read as a difference and the block re-rendered under the caret.
		await loadTex();
		const h = await page(`a ${eq('x^2')} b`);
		const chip = chips(h.txt(h.a))[0] as HTMLElement;
		expect(chip.getAttribute('contenteditable')).toBe('false');
		await expect.poll(() => chip.shadowRoot?.querySelector('math') !== null).toBe(true);
		expect(chip.shadowRoot?.querySelector('annotation[encoding="application/x-tex"]')?.textContent).toBe('x^2');
		expect(chip.textContent).toBe('x^2');
		expect(h.model.block(h.a)?.html).toBe(`a ${eq('x^2')} b`);
		const before = chip;
		h.model.setText(h.a, `a ${eq('x^2')} bc`);
		await tick();
		expect(chips(h.txt(h.a))[0]).not.toBe(undefined);
		expect(h.txt(h.a).textContent).toBe('a x^2 bc');
		expect(before.isConnected || chips(h.txt(h.a))[0]?.shadowRoot?.querySelector('math') !== null).toBe(true);
	});

	it('shows a formula that does not parse as its source in the danger colour, the reason as its title', async () => {
		// Mutation caught: a bad formula thrown out of the drawing (an empty chip, or the page failing); no reason given;
		// the stored TeX rewritten to what parsed.
		await loadTex();
		const h = await page(eq('\\frac{a'));
		const chip = chips(h.txt(h.a))[0] as HTMLElement;
		await expect.poll(() => chip.shadowRoot?.querySelector('.bad') !== null).toBe(true);
		const bad = chip.shadowRoot?.querySelector<HTMLElement>('.bad') as HTMLElement;
		expect(bad.getAttribute('title') ?? '').not.toBe('');
		const probe = document.createElement('span');
		probe.style.color = 'var(--danger)';
		document.body.append(probe);
		expect(getComputedStyle(bad).color).toBe(getComputedStyle(probe).color);
		probe.remove();
		expect(bad.querySelector('slot')).not.toBe(null);
		expect(h.model.block(h.a)?.html).toBe(eq('\\frac{a'));
	});

	it('is drawn in a page that cannot change, with no editor and no unit', async () => {
		// Mutation caught: the read-only view left with the raw TeX; `contenteditable` written there.
		await loadTex();
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a] = model.insert({}, [{ type: 'p', html: eq('y_1'), indent: 0 }]);
		const { mount, unmount } = await import('svelte');
		const { default: PageEditor } = await import('./PageEditor.svelte');
		const { PageUndo } = await import('./model/undo');
		const undo = new PageUndo(model);
		const box = document.createElement('div');
		document.body.append(box);
		const app = mount(PageEditor, { target: box, props: { model, undo, pageId: 'p', readonly: true } });
		await tick();
		const chip = box.querySelector<HTMLElement>(`.blk[data-id="${a}"] span[data-tex]`) as HTMLElement;
		await expect.poll(() => chip.shadowRoot?.querySelector('math') !== null).toBe(true);
		expect(chip.hasAttribute('contenteditable')).toBe(false);
		expect(box.querySelector('[data-texpop]')).toBe(null);
		void unmount(app);
		undo.destroy();
		doc.destroy();
		box.remove();
	});
});

describe('typing $$…$$', () => {
	it('turns the TeX between into an equation as the second $$ lands, one undo step, the caret after it', async () => {
		// Mutation caught: the rule firing on the first `$$`, or leaving the `$$` in the text; the conversion joined to
		// the typing run (one Ctrl+Z taking the typed characters too); the caret left inside the equation.
		const user = userEvent.setup();
		const h = await page('a ');
		await focusAt(user, h.txt(h.a), 2);
		await user.keyboard('$$x^2$');
		expect(h.model.block(h.a)?.html).toBe('a $$x^2$');
		await user.keyboard('$');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('x^2')}`);
		await user.keyboard('b');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('x^2')}b`);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('x^2')}`);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('a $$x^2$$');
	});

	it('leaves an empty $$ $$ as text, and keeps -> itself inside an open $$', async () => {
		// Mutation caught: an equation made of blanks; the auto-replace turning `->` into an arrow while TeX is typed.
		const user = userEvent.setup();
		const h = await page('');
		await focusAt(user, h.txt(h.a), 0);
		await user.keyboard('$$ $$');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('$$ $$');
		await user.keyboard(' $$a->');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('$$ $$ $$a-&gt;');
	});

	it('is plain text in a code block', async () => {
		// Mutation caught: the rule running in code, where nothing of this happens.
		const user = userEvent.setup();
		let a = '';
		const h = setup((model) => {
			a = model.insert({}, [{ type: 'code', text: '', indent: 0 }])[0] ?? '';
		});
		await focusAt(user, h.txt(a), 0);
		await user.keyboard('$$x$$');
		await expect.poll(() => h.model.block(a)?.text).toBe('$$x$$');
	});
});

describe('the editor of an equation', () => {
	it('Ctrl+Shift+E turns the selected words into an equation and opens it; Enter keeps it, the caret after', async () => {
		// Mutation caught: the selection's words left as text; the editor not opening; Enter writing a second step or
		// splitting the block; the caret not back in the text after the equation.
		const user = userEvent.setup();
		const h = await page('a x^2 b');
		const el = h.txt(h.a);
		await focusAt(user, el, 2);
		const sel = document.getSelection() as Selection;
		const text = el.firstChild as Text;
		sel.setBaseAndExtent(text, 2, text, 5);
		await user.keyboard('{Control>}{Shift>}e{/Shift}{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('x^2')} b`);
		await expect.poll(() => popover() !== null).toBe(true);
		expect(field().value).toBe('x^2');
		await user.keyboard('{Enter}');
		await expect.poll(() => popover()).toBe(null);
		expect(h.model.block(h.a)?.html).toBe(`a ${eq('x^2')} b`);
		// after the equation and the DOM-only U+200B the caret rests behind (`caretAfter`), which typing drops
		expect(caretState()).toEqual([h.a, 6]);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('a x^2 b');
	});

	it('Ctrl+Shift+E with no selection opens it empty: nothing is written until something is typed and saved', async () => {
		// Mutation caught: an empty equation written at once (a peer would see it, and Escape leave it); the TeX put
		// anywhere but the caret; the save not one undo step.
		const user = userEvent.setup();
		const h = await page('ab');
		await focusAt(user, h.txt(h.a), 1);
		await user.keyboard('{Control>}{Shift>}e{/Shift}{/Control}');
		await expect.poll(() => popover() !== null).toBe(true);
		expect(h.model.block(h.a)?.html).toBe('ab');
		await user.keyboard('{Escape}');
		await expect.poll(() => popover()).toBe(null);
		expect(h.model.block(h.a)?.html).toBe('ab');
		await user.keyboard('{Control>}{Shift>}e{/Shift}{/Control}');
		await expect.poll(() => popover() !== null).toBe(true);
		await user.keyboard('y+1{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a${eq('y+1')}b`);
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('ab');
	});

	it('opens on a click; Shift+Enter is a new line, Enter saves, Escape puts it back, empty removes it', async () => {
		// Mutation caught: a click on the drawing opening nothing; Shift+Enter saving; Escape saving what was typed; a
		// line break stored as anything but `<br>`; an emptied equation left as an empty shell.
		await loadTex();
		const user = userEvent.setup();
		const h = await page(`a ${eq('x')} b`);
		const open = async (): Promise<void> => {
			await user.click(chips(h.txt(h.a))[0] as HTMLElement);
			await expect.poll(() => popover() !== null).toBe(true);
		};
		await open();
		expect(field().value).toBe('x');
		await user.keyboard('{Control>}a{/Control}y{Shift>}{Enter}{/Shift}z');
		expect(popover()).not.toBe(null);
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('y<br>z')} b`);
		await open();
		expect(field().value).toBe('y\nz');
		await user.keyboard('{Control>}a{/Control}q{Escape}');
		await expect.poll(() => popover()).toBe(null);
		expect(h.model.block(h.a)?.html).toBe(`a ${eq('y<br>z')} b`);
		await open();
		await user.keyboard('{Control>}a{/Control}{Backspace}{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('a  b');
		await user.keyboard('{Control>}z{/Control}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('y<br>z')} b`);
	});

	it('never puts raw markup of a peer into the page with a save', async () => {
		// Mutation caught: the stored text written into the live page as it is; a picture a peer's program stored past
		// the sanitiser would load there and run its handler.
		const h = await page(`a ${eq('x')} b`);
		const text = (h.doc.getMap('blocks').get(h.a) as Y.Map<unknown>).get('html') as Y.Text;
		text.insert(text.length, '<img src="data:," onerror="window.peerRanTex = true">');
		const user = userEvent.setup();
		await user.click(chips(h.txt(h.a))[0] as HTMLElement);
		await expect.poll(() => popover()).not.toBe(null);
		await user.fill(field(), 'y');
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('y')} b`);
		await new Promise((done) => setTimeout(done, 100));
		expect(Reflect.get(window, 'peerRanTex')).toBe(undefined);
	});

	it('saves on a press outside it', async () => {
		// Mutation caught: an outside press dropping what was typed, or leaving the popover open.
		const user = userEvent.setup();
		const h = await page(`a ${eq('x')} b`);
		await user.click(chips(h.txt(h.a))[0] as HTMLElement);
		await expect.poll(() => popover() !== null).toBe(true);
		await user.keyboard('{Control>}a{/Control}w');
		await user.click(document.body);
		await expect.poll(() => popover()).toBe(null);
		expect(h.model.block(h.a)?.html).toBe(`a ${eq('w')} b`);
	});

	it('Enter over a selected equation opens it, splitting nothing', async () => {
		// Mutation caught: Enter splitting the block over a selected equation.
		const user = userEvent.setup();
		const h = await page(`a ${eq('x')} b`);
		const el = h.txt(h.a);
		await focusAt(user, el, 1);
		const chip = chips(el)[0] as HTMLElement;
		const r = document.createRange();
		r.selectNode(chip);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(r);
		await user.keyboard('{Enter}');
		await expect.poll(() => popover() !== null).toBe(true);
		expect(h.model.blocks()).toHaveLength(1);
		expect(field().value).toBe('x');
	});

	it('keeps what was typed when a peer deletes the equation meanwhile, and puts it back at the end of the text', async () => {
		// Mutation caught: the popover closing, or saving into whatever now stands where the equation stood; the typed
		// TeX dropped; no line telling the member.
		const user = userEvent.setup();
		const h = await page(`a ${eq('x')} b`);
		const peer = new Y.Doc();
		syncInto(h.doc, peer);
		await user.click(chips(h.txt(h.a))[0] as HTMLElement);
		await expect.poll(() => popover() !== null).toBe(true);
		await user.keyboard('{Control>}a{/Control}k');
		new PageModel(peer).setText(h.a, 'a  b!');
		syncInto(peer, h.doc);
		await expect.poll(() => popover()?.textContent ?? '').toContain(m.tex_deleted());
		expect(field().value).toBe('k');
		await user.keyboard('{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a  b!${eq('k')}`);
		peer.destroy();
	});

	it('follows a peer’s typing before the equation and saves into the same equation', async () => {
		// Mutation caught: the equation's place not followed through a peer's edit (the save landing on other text).
		const user = userEvent.setup();
		const h = await page(`a ${eq('x')} b ${eq('z')}`);
		const peer = new Y.Doc();
		syncInto(h.doc, peer);
		await user.click(chips(h.txt(h.a))[1] as HTMLElement);
		await expect.poll(() => popover() !== null).toBe(true);
		new PageModel(peer).setText(h.a, `NEW a ${eq('x')} b ${eq('z')}`);
		syncInto(peer, h.doc);
		await user.keyboard('{Control>}a{/Control}w{Enter}');
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`NEW a ${eq('x')} b ${eq('w')}`);
		peer.destroy();
	});

	it('saves what was typed when a lock arrives meanwhile', async () => {
		// Mutation caught: the editor going with the lock and the typed TeX with it (`settle` not called).
		const user = userEvent.setup();
		const h = await page(`a ${eq('x')}`);
		await user.click(chips(h.txt(h.a))[0] as HTMLElement);
		await expect.poll(popover).not.toBe(null);
		await user.fill(field(), 'x + y');
		h.model.setLocked(true);
		expect(h.model.block(h.a)?.html).toBe(`a ${eq('x + y')}`);
	});

	it('stays open, saying so, when the block it stood in is gone', async () => {
		// Mutation caught: the typed TeX vanishing with the block; Enter closing over nothing.
		const user = userEvent.setup();
		const h = await page(`a ${eq('x')}`);
		h.model.insert({}, [{ type: 'p', html: 'other', indent: 0 }]);
		await user.click(chips(h.txt(h.a))[0] as HTMLElement);
		await expect.poll(() => popover() !== null).toBe(true);
		await user.keyboard('{Control>}a{/Control}k');
		const peer = new Y.Doc();
		syncInto(h.doc, peer);
		new PageModel(peer).remove([h.a]);
		syncInto(peer, h.doc);
		await expect.poll(() => popover()?.textContent ?? '').toContain(m.tex_gone());
		await user.keyboard('{Enter}');
		expect(popover()).not.toBe(null);
		expect(field().value).toBe('k');
		await user.keyboard('{Escape}');
		await expect.poll(() => popover()).toBe(null);
		peer.destroy();
	});
});

describe('the keys beside an equation', () => {
	/** What `keys` typed with the caret right `side` of the chip does to a paragraph holding `make(chip)`, the chip a
	 * person's or an equation: the stored text after, the chip written as `@`, and the caret counting the chip as one. */
	async function run(make: (chip: string) => string, chip: string, side: 'before' | 'after', keys: string): Promise<string> {
		const user = userEvent.setup();
		const h = await page(make(chip));
		const el = h.txt(h.a);
		const shown = el.querySelector('span[data-tex], span[data-person]') as HTMLElement;
		const at = [...el.childNodes].indexOf(shown) + (side === 'after' ? 1 : 0);
		// put as a click beside it puts it, never inside the chip's own text (and no click: one on an equation opens it)
		el.focus();
		const r = document.createRange();
		r.setStart(el, at);
		r.collapse(true);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(r);
		await user.keyboard(keys);
		await tick();
		const html = (h.model.block(h.a)?.html ?? '').replace(chip, '@');
		const label = (shown.textContent ?? '').length;
		const live = el.querySelector('span[data-tex], span[data-person]');
		const chipAt = live === null ? -1 : caretOffsetOf(el, live);
		const [, caret] = caretState();
		return `${html}|${chipAt >= 0 && caret > chipAt ? caret - (label - 1) : caret}`;
	}

	/** The plain-text offset `node` starts at inside `el`. */
	function caretOffsetOf(el: HTMLElement, node: Node): number {
		const r = document.createRange();
		r.selectNodeContents(el);
		r.setEndBefore(node);
		return r.toString().length;
	}

	const cases: Array<[string, (chip: string) => string, 'before' | 'after', string]> = [
		['Backspace right after it, alone', (c) => c, 'after', '{Backspace}'],
		['Backspace right after it, first', (c) => `${c}ab`, 'after', '{Backspace}'],
		['Delete right before it, last', (c) => `ab${c}`, 'before', '{Delete}'],
		['Delete right before it, first', (c) => `${c}ab`, 'before', '{Delete}'],
		['ArrowLeft then a letter, last', (c) => `ab${c}`, 'after', '{ArrowLeft}x'],
		['ArrowRight then a letter, first', (c) => `${c}ab`, 'before', '{ArrowRight}x'],
		['Home then a letter', (c) => `ab${c}`, 'after', '{Home}x'],
		['End then a letter', (c) => `${c}ab`, 'before', '{End}x'],
		['Shift+ArrowLeft then Backspace, last', (c) => `ab${c}`, 'after', '{Shift>}{ArrowLeft}{/Shift}{Backspace}'],
		['Shift+ArrowRight then Delete, first', (c) => `${c}ab`, 'before', '{Shift>}{ArrowRight}{/Shift}{Delete}']
	];

	for (const [name, make, side, keys] of cases) {
		it(`${name}: as beside a person's chip`, async () => {
			// Mutation caught: the equation not one unit (the key cutting into its TeX, or the caret stopping inside it).
			const withPerson = await run(make, person, side, keys);
			const withTex = await run(make, eq('abc'), side, keys);
			expect(withTex).toBe(withPerson);
		});
	}

	it('a caret put at a chip by its offset stands outside it, and a letter typed there goes beside it', async () => {
		// Mutation caught: `pointAt` walking into a chip's light text (an equation's TeX, a person's `@Name`, a date's
		// stored text) at its start with nothing before it, at its end with nothing after it, or inside it; the letter
		// then typed into the chip.
		const date = '<span data-date="2026-12-26">2026-12-26</span>';
		for (const chip of [eq('abc'), person, date]) {
			const user = userEvent.setup();
			const h = await page(chip);
			const el = h.txt(h.a);
			const length = (el.textContent ?? '').length;
			// at its start with nothing before it; at its end with nothing after it (after the `x`); inside it
			for (const [at, typed, want] of [
				[0, 'x', `x${chip}`],
				[1 + length, 'y', `x${chip}y`],
				[1 + 2, 'z', `x${chip}zy`]
			] as const) {
				setCaret(el, at);
				const shown = el.querySelector<HTMLElement>('[contenteditable="false"]') as HTMLElement;
				expect(shown.contains(document.getSelection()?.anchorNode ?? null)).toBe(false);
				await user.keyboard(typed);
				await expect.poll(() => h.model.block(h.a)?.html).toBe(want);
			}
		}
	});

	it('a double click beside it selects the word beside it, not the TeX', async () => {
		// Mutation caught: a double click selecting into the equation's TeX.
		const user = userEvent.setup();
		const h = await page(`word ${eq('abc')} more`);
		const el = h.txt(h.a);
		const text = [...el.childNodes].find((one) => one instanceof Text) as Text;
		const r = document.createRange();
		r.setStart(text, 1);
		r.setEnd(text, 2);
		const box = r.getBoundingClientRect();
		const at = el.getBoundingClientRect();
		await user.dblClick(el, { position: { x: box.left - at.left + 1, y: box.top - at.top + box.height / 2 } });
		expect(document.getSelection()?.toString().trim()).toBe('word');
	});
});

describe('an equation on the clipboard', () => {
	/** A `kind` clipboard event dispatched on `target`, with its own `DataTransfer`. */
	function clip(kind: 'copy' | 'cut' | 'paste', target: HTMLElement, dt = new DataTransfer()): DataTransfer {
		target.dispatchEvent(new ClipboardEvent(kind, { bubbles: true, cancelable: true, clipboardData: dt }));
		return dt;
	}

	/** The selection set over `el`'s child nodes `from..to`. */
	function selectNodes(el: HTMLElement, from: number, to: number): void {
		const r = document.createRange();
		r.setStart(el, from);
		r.setEnd(el, to);
		document.getSelection()?.removeAllRanges();
		document.getSelection()?.addRange(r);
	}

	it('a copy writes the stored span into the HTML and the TeX into the text, and a paste gives the equation back', async () => {
		// Mutation caught: the copy left to the browser (the HTML without `data-tex`, the text without the TeX, which the
		// drawing hides); the paste flattening the equation to its TeX.
		const h = await page(`a ${eq('x^2')} b`);
		const el = h.txt(h.a);
		el.focus();
		selectNodes(el, 0, el.childNodes.length);
		const dt = clip('copy', el);
		expect(dt.getData('text/html')).toContain(eq('x^2'));
		expect(dt.getData('text/plain')).toBe('a x^2 b');
		setCaret(el, 0);
		clip('paste', el, dt);
		await expect.poll(() => h.model.block(h.a)?.html).toBe(`a ${eq('x^2')} ba ${eq('x^2')} b`);
	});

	it('a copy from a locked page gives the equation too', async () => {
		// Mutation caught: a page that cannot change left to the browser's copy, which writes the drawing's look.
		const doc = new Y.Doc();
		const model = new PageModel(doc);
		const [a] = model.insert({}, [{ type: 'p', html: `a ${eq('x^2')}`, indent: 0 }]);
		const { mount, unmount } = await import('svelte');
		const { default: PageEditor } = await import('./PageEditor.svelte');
		const { PageUndo } = await import('./model/undo');
		const undo = new PageUndo(model);
		const box = document.createElement('div');
		document.body.append(box);
		const app = mount(PageEditor, { target: box, props: { model, undo, pageId: 'p', locked: true } });
		await tick();
		const el = box.querySelector<HTMLElement>(`.blk[data-id="${a}"] .txt`) as HTMLElement;
		selectNodes(el, 0, el.childNodes.length);
		const dt = clip('copy', el);
		expect(dt.getData('text/html')).toContain(eq('x^2'));
		expect(dt.getData('text/plain')).toBe('a x^2');
		expect(clip('cut', el).getData('text/html')).toBe('');
		void unmount(app);
		undo.destroy();
		doc.destroy();
		box.remove();
	});

	it('a cut takes the equation whole, as one undo step', async () => {
		// Mutation caught: the cut leaving the equation or half its TeX behind; the cut not one step (an undo taking
		// back less than the cut).
		const h = await page(`a${eq('xyz')}b`);
		const el = h.txt(h.a);
		el.focus();
		selectNodes(el, 0, 2);
		const dt = clip('cut', el);
		expect(dt.getData('text/plain')).toBe('axyz');
		await expect.poll(() => h.model.block(h.a)?.html).toBe('b');
		h.undo.undo();
		await tick();
		expect(h.model.block(h.a)?.html).toBe(`a${eq('xyz')}b`);
	});
});

