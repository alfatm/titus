/**
 * The typing assists in real Chromium: the markdown line starts, the auto-replace of `->`-style
 * pairs and the Backspace that takes one back, and the inline format keys Ctrl+E, Ctrl+Shift+S/X
 * and Ctrl+Shift+H. Everything is driven by real typing (`userEvent.keyboard`); each test names the
 * mutation it catches. Conversions are typing PLUS one step of their own: the tests pin that ONE
 * `Ctrl+Z` takes back only the conversion (or the replacement) and leaves the typed text, caret
 * where it arrived — and that the step restores that text exactly.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import { setCaret } from './caret';
import { pointAt, rangeOf } from './assist';
import { caretState, focusAt, pinned, setup, shape, state } from './editor-test-utils';

/** A fresh page with one empty `p`, its id and the user; the caret sits at 0, focused. */
async function emptyP(): Promise<{ ed: ReturnType<typeof setup>; user: ReturnType<typeof userEvent.setup>; a: string }> {
	let a = '';
	const ed = setup((model) => {
		[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
	});
	const user = userEvent.setup();
	await tick();
	await focusAt(user, ed.txt(a), 0);
	return { ed, user, a };
}

describe('markdown line starts', () => {
	it('"# " converts as its own undo step: Ctrl+Z leaves "# ", another takes the typing', async () => {
		// Mutation caught: the conversion folded into the typing step — the first Ctrl+Z would take
		// back the typing along with it instead of leaving `p` "# " with the caret at 2.
		const { ed, user, a } = await emptyP();
		await user.keyboard('# ');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['h1', '', 0]]));
		expect(caretState()).toEqual([a, 0]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', '# ', 0]]));
		expect(caretState()).toEqual([a, 2]); // the caret as the conversion keystroke left it
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(shape(ed.model)).toEqual([['p', '', 0]]));
		expect(caretState()).toEqual([a, 0]); // and the typing's own step took the characters back
	});

	// Each rule of the table, once. After one Ctrl+Z the typed characters stand (the conversion is
	// its own step), with the caret at their end — where the step was anchored.
	for (const [typed, type] of [
		['# ', 'h1'],
		['## ', 'h2'],
		['### ', 'h3'],
		['- ', 'bullet'],
		['* ', 'bullet'],
		['+ ', 'bullet'],
		['1. ', 'number'],
		['12) ', 'number'],
		['[] ', 'todo'],
		['[ ] ', 'todo'],
		['[x] ', 'todo'],
		['[X] ', 'todo'],
		['>> ', 'toggle'],
		['> ', 'quote'],
		['" ', 'quote'],
		['```', 'code']
	] as const) {
		it(`turns a typed "${typed}" into ${type}`, async () => {
			// Mutation caught: this rule dropped, the typed text lost to the conversion, or the
			// caret left somewhere else than the match's end.
			const { ed, user, a } = await emptyP();
			// `[` and `]` are reserved to user-event's legacy chord syntax — typed as key descriptors.
			await user.keyboard(typed.replace(/\[/g, '{[}').replace(/\]/g, '{]}'));
			await pinned(
				ed,
				user,
				// the stored form of the typed text: the sanitiser writes `>` as `&gt;`
				{ blocks: [['p', typed.replaceAll('>', '&gt;'), 0]], caret: [a, typed.length] },
				[[type, '', 0]],
				[a, 0]
			);
			if (typed === '[x] ' || typed === '[X] ') expect(ed.model.block(a)?.checked).toBe(true);
		});
	}

	it('--- turns the block into a divider with a fresh p after it, the caret in the p', async () => {
		// Mutation caught: the `p` not inserted (the caret would sit on a row that shows no
		// editable), or the caret left in the divider.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('---');
		const p = ed.model.blocks()[1].id;
		await pinned(
			ed,
			user,
			{ blocks: [['p', '---', 0]], caret: [a, 3] },
			[['divider', '', 0], ['p', '', 0]],
			[p, 0]
		);
	});

	it('*** does the same', async () => {
		// Mutation caught: only the `---` alternative of the divider rule in place.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('***');
		const p = ed.model.blocks()[1].id;
		await pinned(
			ed,
			user,
			{ blocks: [['p', '***', 0]], caret: [a, 3] },
			[['divider', '', 0], ['p', '', 0]],
			[p, 0]
		);
	});

	it('keeps the rest of the text when "# " is typed before it', async () => {
		// Mutation caught: the step deleting the whole text instead of the matched prefix — `abc`
		// would be gone, and the Ctrl+Z would come back without it.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abc', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('# ');
		await pinned(ed, user, { blocks: [['p', '# abc', 0]], caret: [a, 2] }, [['h1', 'abc', 0]], [a, 0]);
	});

	it('converts nothing for a# , and nothing with the caret inside the match', async () => {
		// Mutation caught: the `^` anchor dropped (`a# ` would convert mid-line), or the caret-at-
		// the-match's-end check dropped — a third backtick typed with the caret at 2 inside `` ``` ``
		// would turn the block into code while typing continues; `off !== m[0].length` refuses it.
		const { ed, user, a } = await emptyP();
		await user.keyboard('a# ');
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'a# ', 0]]);
		expect(caretState()).toEqual([a, 3]);

		const second = await emptyP();
		await second.user.keyboard('``');
		await second.user.keyboard('{ArrowLeft}'); // the caret between the two backticks
		await second.user.keyboard('`'); // the whole text now matches, the caret sits at 2
		await tick();
		expect(shape(second.ed.model)).toEqual([['p', '```', 0]]);
		expect(caretState()).toEqual([second.a, 2]); // still a p — the caret is not at the match's end
	});

	it('converts nothing outside a p', async () => {
		// Mutation caught: the `p`-only guard dropped — the bullet would lose its kind to the
		// heading rule.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'bullet', html: 'ab', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('# ');
		await tick();
		expect(shape(ed.model)).toEqual([['bullet', 'ab# ', 0]]);
		expect(caretState()).toEqual([a, 4]);
	});
});

describe('auto-replace', () => {
	it('a-> becomes a→ with the caret after it; Backspace brings a-> back', async () => {
		// Mutation caught: the replacement folded into the typing run (the Backspace's undo would
		// erase the `a` too), or the caret not put right after the replacement.
		const { ed, user, a } = await emptyP();
		await user.keyboard('a->');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a→'));
		expect(caretState()).toEqual([a, 2]);
		await user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a-&gt;'));
		expect(caretState()).toEqual([a, 3]); // the caret where the replacement step arrived
		// the typed characters are stored as the sanitiser writes them: `a-&gt;`
	});

	it('<- becomes ←, then ←> becomes ↔; => becomes ⇒', async () => {
		// Mutation caught: a link of the `<-` → `←` → `←>` → `↔` chain dropped (with the `←>` rule
		// gone the arrow stops at `←>`), or the rules out of order (`=>` after a rule stealing
		// its `>`).
		const { ed, user, a } = await emptyP();
		await user.keyboard('<-');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('←'));
		expect(caretState()).toEqual([a, 1]);
		await user.keyboard('>');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('↔'));
		const second = await emptyP();
		await second.user.keyboard('=>');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('⇒'));
		expect(caretState()).toEqual([second.a, 1]);

		// A whole `<->` in the text: `<-` replaced, Backspace brings `<-` back, then `>`. Mutation caught:
		// `->` tried before `<->`, which would leave `<→`.
		const third = await emptyP();
		await third.user.keyboard('<-');
		await vi.waitFor(() => expect(third.ed.model.block(third.a)?.html).toBe('←'));
		await third.user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(third.ed.model.block(third.a)?.html).toBe('&lt;-'));
		await third.user.keyboard('>');
		await vi.waitFor(() => expect(third.ed.model.block(third.a)?.html).toBe('↔'));
	});

	it('a Backspace after another change on the page deletes a character and undoes nothing else', async () => {
		// Mutation caught: the page-unchanged check dropped — the Backspace's undo would take back the
		// type change made after the replacement, or the whole typing run once Ctrl+Z had already
		// taken the replacement back.
		const { ed, user, a } = await emptyP();
		await user.keyboard('a->');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a→'));
		await user.keyboard('{Control>}{Alt>}1{/Alt}{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.type).toBe('h1'));
		await user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a'));
		expect(ed.model.block(a)?.type).toBe('h1');

		const second = await emptyP();
		await second.user.keyboard('ab->');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('ab→'));
		await second.user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('ab-&gt;'));
		setCaret(second.ed.txt(second.a), 3); // after the `-`: the offset the replacement left
		await second.user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('ab&gt;'));
	});

	it('the leading -- waits for the third dash; a-- still takes its em dash', async () => {
		// Mutation caught: the p's `--` escape dropped — `--` becomes `—` right away and the
		// divider never comes; or the escape drawn too wide, so `a--` keeps its plain dashes.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: '', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0);
		await user.keyboard('--');
		await tick();
		expect(shape(ed.model)).toEqual([['p', '--', 0]]);
		expect(caretState()).toEqual([a, 2]);
		await user.keyboard('-');
		await pinned(
			ed,
			user,
			{ blocks: [['p', '---', 0]], caret: [a, 3] }, // the typed dashes stand, all three of them
			[['divider', '', 0], ['p', '', 0]],
			[ed.model.blocks()[1].id, 0]
		);

		const second = await emptyP();
		await second.user.keyboard('a--');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('a—'));
		expect(caretState()).toEqual([second.a, 2]);
	});

	it('a caption takes the arrows and the emoji, but no Markdown line start', async () => {
		// Mutation caught: the auto-replace still kept to the text blocks (a caption's `->` and `:fire:` staying as typed);
		// the line start let in with it (`# ` turning the picture into a heading).
		const PNG =
			'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		let img = '';
		const ed = setup((model) => {
			[img] = model.insert({}, [{ type: 'image', html: 'cap', src: PNG, indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(img), 3);
		await user.keyboard(' -> :fire:');
		await vi.waitFor(() => expect(ed.model.block(img)?.html).toBe('cap → 🔥'));
		setCaret(ed.txt(img), 0);
		await user.keyboard('# ');
		await vi.waitFor(() => expect(ed.model.block(img)?.html).toBe('# cap → 🔥'));
		expect(shape(ed.model)).toEqual([['image', '# cap → 🔥', 0]]);
	});

	it('replaces nothing in a code block, or inside an inline code', async () => {
		// Mutation caught: the gates dropped — the code's text or the `<code>` element's text
		// would be rewritten with arrows.
		let c = '';
		const ed = setup((model) => {
			[c] = model.insert({}, [{ type: 'code', text: 'x', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(c), 1);
		await user.keyboard('a->');
		await vi.waitFor(() => expect(ed.model.block(c)?.text).toBe('xa->'));

		let p = '';
		const second = setup((model) => {
			[p] = model.insert({}, [{ type: 'p', html: 'a<code>bc</code>d', indent: 0 }]);
		});
		await tick();
		await focusAt(user, second.txt(p), 3); // inside the <code>, after `bc`
		await user.keyboard('--');
		await vi.waitFor(() => expect(second.model.block(p)?.html).toBe('a<code>bc--</code>d'));
	});

	it('a Backspace after the caret moved deletes a character and undoes nothing', async () => {
		// Mutation caught: the dispatcher's forget on other keys dropped — ← then → then Backspace
		// would undo the replacement; and the offset check dropped — a caret moved WITHOUT a
		// keystroke (`setCaret` to another offset) would undo it all the same.
		const { ed, user, a } = await emptyP();
		await user.keyboard('a->');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a→'));
		await user.keyboard('{ArrowLeft}{ArrowRight}');
		await user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a'));
		expect(caretState()).toEqual([a, 1]); // the browser deleted `→`, as it deletes any character

		const second = await emptyP();
		await second.user.keyboard('a->');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('a→'));
		setCaret(second.ed.txt(second.a), 1); // the caret moves with no keystroke: nothing forgets
		await second.user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('→'));
		expect(caretState()).toEqual([second.a, 0]); // `a` deleted — no replacement undone
	});

	it(':fire: becomes 🔥 as one step; Backspace brings :fire: back', async () => {
		// Mutation caught: the replacement folded into the typing run (the Backspace's undo would
		// erase the `a ` along with it), or `lastAuto` not recorded (the Backspace would just delete
		// the emoji, leaving `a `).
		const { ed, user, a } = await emptyP();
		await user.keyboard('a :fire:');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a 🔥'));
		// a, space, and the emoji as `caretOffset` counts it — UTF-16 units, so 🔥 takes two.
		expect(caretState()).toEqual([a, 4]);
		await user.keyboard('{Backspace}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a :fire:'));
		expect(caretState()).toEqual([a, 8]); // the caret where the replacement keystroke arrived
	});

	it('a name with no emoji, or a colon glued to a word, stays as typed', async () => {
		// Mutation caught: the `(?:^|\s)` anchor dropped (`a:fire:` would take its emoji), or the
		// `code` guard skipped for the new rule (the text inside the `<code>` would be rewritten).
		const first = await emptyP();
		await first.user.keyboard(':nosuchname:');
		await tick();
		expect(shape(first.ed.model)).toEqual([['p', ':nosuchname:', 0]]);

		const second = await emptyP();
		await second.user.keyboard('a:fire:');
		await tick();
		expect(shape(second.ed.model)).toEqual([['p', 'a:fire:', 0]]);

		let p = '';
		const third = setup((model) => {
			[p] = model.insert({}, [{ type: 'p', html: 'a<code>bc</code>d', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, third.txt(p), 3); // inside the <code>, after `bc`
		await user.keyboard(':fire:');
		await vi.waitFor(() => expect(third.model.block(p)?.html).toBe('a<code>bc:fire:</code>d'));
	});
});

describe('the inline format keys', () => {
	/** `abcd`, the caret at 1 and `bc` selected. */
	async function selectBc(): Promise<{
		ed: ReturnType<typeof setup>;
		user: ReturnType<typeof userEvent.setup>;
		a: string;
	}> {
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'abcd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Shift>}{ArrowRight}{ArrowRight}{/Shift}');
		return { ed, user, a };
	}

	it('Ctrl+E wraps the selection in code, and unwraps it again, one step each', async () => {
		// Mutation caught: the toggle recording no separate step (one Ctrl+Z would take back both
		// toggles), or the selection not kept inside the tag — the second Ctrl+E would wrap again
		// instead of unwrapping.
		const { ed, user, a } = await selectBc();
		await user.keyboard('{Control>}e{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a<code>bc</code>d'));
		const sel = document.getSelection();
		expect(sel?.toString()).toBe('bc'); // the new element's contents are selected
		await user.keyboard('{Control>}e{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('abcd'));
		await user.keyboard('{Control>}z{/Control}'); // back to the wrapped one — one step
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a<code>bc</code>d'));
		await user.keyboard('{Control>}z{/Control}'); // and back to the plain text — the other
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('abcd'));
	});

	it('Ctrl+E with a collapsed selection changes nothing but is still prevented', async () => {
		// Mutation caught: the key reaching the browser (whose own caret dance the model would
		// never see), or the no-change case recording an empty step.
		const { ed, a } = await emptyP();
		const el = ed.txt(a);
		const ev = new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true, cancelable: true });
		el.dispatchEvent(ev);
		await tick();
		expect(ev.defaultPrevented).toBe(true);
		expect(shape(ed.model)).toEqual([['p', '', 0]]);
		expect(el.querySelector('code')).toBeNull();
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('Ctrl+Shift+S and Ctrl+Shift+X toggle <s>, Ctrl+Shift+H toggles <mark>', async () => {
		// Mutation caught: one of the three chords missing or routed to the wrong tag. (S/X must
		// go through the same toggle as Ctrl+E, as this lane's contract rules, not `execCommand`.)
		const { ed, user, a } = await selectBc();
		const was = state(ed);
		await user.keyboard('{Control>}{Shift>}s{/Shift}{/Control}');
		await pinned(ed, user, was, [['p', 'a<s>bc</s>d', 0]], [a, 1]);
		const second = await selectBc();
		await second.user.keyboard('{Control>}{Shift>}x{/Shift}{/Control}');
		await vi.waitFor(() => expect(second.ed.model.block(second.a)?.html).toBe('a<s>bc</s>d'));
		const third = await selectBc();
		await third.user.keyboard('{Control>}{Shift>}h{/Shift}{/Control}');
		await vi.waitFor(() => expect(third.ed.model.block(third.a)?.html).toBe('a<mark>bc</mark>d'));
	});

	it('changes nothing in a code block', async () => {
		// Mutation caught: the code guard dropped — Ctrl+E would wrap the code's text in a nested
		// inline `<code>` the code type cannot show.
		let c = '';
		const ed = setup((model) => {
			[c] = model.insert({}, [{ type: 'code', text: 'x', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(c), 0);
		const el = ed.txt(c);
		const sel = document.getSelection();
		if (sel !== null) {
			// a selection over the code's text: in a text block this is what Ctrl+E wraps
			const range = document.createRange();
			range.selectNodeContents(el.firstChild as Node);
			sel.removeAllRanges();
			sel.addRange(range);
		}
		const ev = new KeyboardEvent('keydown', { key: 'e', ctrlKey: true, bubbles: true, cancelable: true });
		el.dispatchEvent(ev);
		await tick();
		expect(ed.model.block(c)?.text).toBe('x');
		expect(shape(ed.model)).toEqual([['code', 'x', 0]]);
		expect(ed.undo.canUndo()).toBe(false);
	});
});

describe('the IME', () => {
	it('composing "# " converts nothing, and its end converts nothing either', async () => {
		// Mutation caught: the `isComposing` gate dropped — the half-open composition would
		// convert the block under the IME, rewriting the DOM it is still typing into.
		const { ed, a } = await emptyP();
		const el = ed.txt(a);
		el.textContent = '# ';
		setCaret(el, 2); // the caret at the match's end, where a conversion would fire
		el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		el.dispatchEvent(
			new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '# ', isComposing: true })
		);
		await tick();
		expect(shape(ed.model)).toEqual([['p', '# ', 0]]); // typed through, but nothing converted
		el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
		await tick();
		expect(shape(ed.model)).toEqual([['p', '# ', 0]]); // and the composition's end does not convert
	});
});

describe('inline markdown', () => {
	it('a **bold** turns into a <b> with the caret outside it: the next x joins the tail, not the b', async () => {
		// Mutation caught: the caret left inside the `<b>` (the `x` would be swallowed by it), or the
		// DOM-only U+200B reaching the model or still standing in the DOM after the next keystroke.
		const { ed, user, a } = await emptyP();
		await user.keyboard('a **bold**');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a <b>bold</b>'));
		expect(ed.model.block(a)?.html).not.toContain('\u200b');
		await user.keyboard('x');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a <b>bold</b>x'));
		expect(ed.txt(a).textContent).not.toContain('\u200b');
	});

	it('Ctrl+Z leaves the typed a **bold** with the caret at its end; another takes the typing', async () => {
		// Mutation caught: the conversion folded into the typing run (the first Ctrl+Z would take the
		// characters back instead of leaving `a **bold**`), or the step anchored elsewhere than the
		// caret as the closing mark arrived.
		const { ed, user, a } = await emptyP();
		await user.keyboard('a **bold**');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a <b>bold</b>'));
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a **bold**'));
		expect(caretState()).toEqual([a, 10]); // the caret where the conversion keystroke arrived
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe(''));
	});

	// Each rule once, in its own block.
	for (const [typed, html] of [
		['`c`', '<code>c</code>'],
		['~~s~~', '<s>s</s>'],
		['*it*', '<i>it</i>'],
		['x*it*', 'x<i>it</i>']
	] as const) {
		it(`turns a typed "${typed}" into ${html}`, async () => {
			// Mutation caught: this rule dropped, the element got the wrong tag or text, or the
			// marks were left standing next to the element; for `x*it*`, the `- 1` of the `i` rule's
			// length dropped (its match takes the character before the `*`, which then goes with the marks).
			const { ed, user, a } = await emptyP();
			await user.keyboard(typed);
			await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe(html));
		});
	}

	it('converts nothing for **, x* *, a**, inside an inline code, or in a code block', async () => {
		// Mutation caught: the `i` rule's `[^*\s]` or no-`*`-before-the-opening guards dropped
		// (`**`, `* *` and `a**` would wrap), or the code gates dropped (an inline `<code>`'s or a
		// code block's text would convert). A bare `* ` is the bullet line rule's, so the italic
		// guard is tried after a letter.
		const first = await emptyP();
		await first.user.keyboard('**');
		await tick();
		expect(shape(first.ed.model)).toEqual([['p', '**', 0]]);

		const second = await emptyP();
		await second.user.keyboard('x* *');
		await tick();
		expect(shape(second.ed.model)).toEqual([['p', 'x* *', 0]]);

		const third = await emptyP();
		await third.user.keyboard('a*');
		await third.user.keyboard('*');
		await tick();
		expect(shape(third.ed.model)).toEqual([['p', 'a**', 0]]);

		let p = '';
		const fourth = setup((model) => {
			[p] = model.insert({}, [{ type: 'p', html: 'a<code>b</code>c', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, fourth.txt(p), 2); // inside the <code>, after `b`
		await user.keyboard('**x**');
		await vi.waitFor(() => expect(fourth.model.block(p)?.html).toBe('a<code>b**x**</code>c'));

		let c = '';
		const fifth = setup((model) => {
			[c] = model.insert({}, [{ type: 'code', text: 'x', indent: 0 }]);
		});
		await tick();
		await focusAt(user, fifth.txt(c), 1);
		await user.keyboard('**y**');
		await vi.waitFor(() => expect(fifth.model.block(c)?.text).toBe('x**y**'));
	});

	it('**b** typed before a tail turns into <b>b</b>tail, and the next character lands between them', async () => {
		// Mutation caught: the caret put inside the `<b>` (the `x` would join the bold), or before the
		// element (the `x` would land ahead of `b`), by the next-sibling placement dropped.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'tail', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 0); // the whole run is typed before the standing `tail`
		await user.keyboard('**b**');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('<b>b</b>tail'));
		await user.keyboard('x');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('<b>b</b>xtail'));
	});
});

describe('a point by offset', () => {
	it('never lands between the two halves of an emoji', () => {
		// Mutation caught: `pointAt` walking UTF-16 units without the caret's pair check: a range built at offset 2 of
		// `a🔥b` would cut the 🔥 in half, and what it wraps or colours would hold half a character.
		const el = document.createElement('div');
		el.textContent = 'a🔥b';
		document.body.append(el);
		const [node, at] = pointAt(el, 2);
		expect(node).toBe(el.firstChild);
		expect(at).toBe(3);
		expect(rangeOf(el, 0, 2).toString()).toBe('a🔥');
		el.remove();
	});
});
