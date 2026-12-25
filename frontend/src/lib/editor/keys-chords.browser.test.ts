/**
 * The arrow navigation and the block chords in real Chromium: ↑/↓/←/→ across blocks, Ctrl+Enter (the
 * to-do check, the toggle, leaving code), Ctrl+D, Ctrl+Shift+↑↓ and Ctrl+Alt+digit, and `altGrText`.
 * They move or change the page only through real keys (`userEvent.keyboard`); every test names the
 * mutation it catches. Changing chords answer through `editor-test-utils.ts`'s `pinned` contract —
 * the page and the caret after the key, ONE `Ctrl+Z` restoring both, `Ctrl+Shift+Z` re-applying; the
 * caret-moves (the arrows) additionally pin that `undo.canUndo()` stayed false.
 */

import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import { setCaret } from './caret';
import {
	caretState,
	focusAt,
	pinned,
	setup,
	shape,
	state
} from './editor-test-utils';
import { altGrText } from './keys';

// The toast is another lane's component: what these tests pin is *that* the fold flip speaks and with
// what words, so the queue stands in as a spy. The real module still backs every other export.
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', async (importOriginal) => {
	const actual = await importOriginal<typeof import('#lib/ui/toast.svelte')>();
	return { ...actual, toast: toastSpy };
});

describe('the arrows', () => {
	it('↓ and ↑ keep the caret’s x across two blocks', async () => {
		// Mutation caught: landing at 0 or at the end instead of at the caret’s old x.
		let a = '';
		let b = '';
		const ed = setup((model) => {
			[a, b] = model.insert({}, [
				{ type: 'p', html: 'abcdefgh', indent: 0 },
				{ type: 'p', html: 'abcdefgh', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 4);
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(caretState()).toEqual([b, 4]);
		await user.keyboard('{ArrowUp}');
		await tick();
		expect(caretState()).toEqual([a, 4]);
		expect(shape(ed.model)).toEqual([
			['p', 'abcdefgh', 0],
			['p', 'abcdefgh', 0]
		]);
		expect(ed.undo.canUndo()).toBe(false); // a caret move records no step
	});

	it('↑ on the second line of a soft break stays in the block', async () => {
		// Mutation caught: the edge-line test missing — the caret on a middle line would be thrown
		// out of the block to the title above.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'ab<br>cd', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 3); // the caret sits on the second line, after `c`
		await user.keyboard('{ArrowUp}');
		await tick();
		expect(caretState()[0]).toBe(a); // the key was not the editor’s to consume
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('↓ skips a divider and the children of a closed toggle', async () => {
		// Mutation caught: walking one neighbour only — the divider right below `a` has no editable,
		// so a single step would drop the key instead of arriving at the toggle.
		let a = '';
		let t = '';
		let k = '';
		let b = '';
		const ed = setup((model) => {
			[a, , t, k, b] = model.insert({}, [
				{ type: 'p', html: 'a1', indent: 0 },
				{ type: 'divider', indent: 0 },
				{ type: 'toggle', html: 'T', indent: 0 },
				{ type: 'p', html: 'kid', indent: 1 },
				{ type: 'p', html: 'b1', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		expect(ed.container.querySelector(`.blk[data-id="${k}"]`)).toBeNull(); // hidden already
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(caretState()[0]).toBe(t); // the divider showed no editable: passed over
		await user.keyboard('{ArrowDown}');
		await tick();
		expect(caretState()[0]).toBe(b); // the closed toggle’s hidden child never gets the caret
		await user.keyboard('{ArrowUp}');
		await tick();
		expect(caretState()[0]).toBe(t);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('↑ from the first block reaches the title', async () => {
		// Mutation caught: stopping at the first block — the title sits above the walk’s end.
		let first = '';
		const ed = setup((model) => {
			model.setTitle('Ti');
			[first] = model.insert({}, [{ type: 'p', html: 'first', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(first), 2);
		await user.keyboard('{ArrowUp}');
		await tick();
		expect(caretState()[0]).toBe('title');
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('← at 0 goes to the end above; → at the end to 0 below', async () => {
		// Mutation caught: no collapsed-selection check — a mid-text caret or a live selection
		// would jump out of the block too.
		let a = '';
		let b = '';
		let c = '';
		const ed = setup((model) => {
			[a, b, c] = model.insert({}, [
				{ type: 'p', html: 'ab', indent: 0 },
				{ type: 'p', html: 'cd', indent: 0 },
				{ type: 'p', html: 'ef', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(b), 0);
		await user.keyboard('{ArrowLeft}');
		await tick();
		expect(caretState()).toEqual([a, 2]);
		await focusAt(user, ed.txt(b), 2);
		await user.keyboard('{ArrowRight}');
		await tick();
		expect(caretState()).toEqual([c, 0]);

		// ← at 1: the key stays the browser’s own caret move, not the editor’s jump.
		await focusAt(user, ed.txt(c), 1);
		await user.keyboard('{ArrowLeft}');
		await tick();
		expect(caretState()[0]).toBe(c);

		// ← with a selection: the same — the editor never consumes it.
		const node = ed.txt(c).firstChild;
		if (node === null) throw new Error('no text');
		const range = document.createRange();
		range.setStart(node, 0);
		range.setEnd(node, 2);
		const sel = document.getSelection();
		if (sel === null) throw new Error('no selection');
		sel.removeAllRanges();
		sel.addRange(range);
		await user.keyboard('{ArrowLeft}');
		await tick();
		expect(caretState()[0]).toBe(c);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('the code block’s arrows count newlines', async () => {
		// Mutation caught: measuring code with `caretOffset` — in a code editable whose DOM broke
		// into `<br>` lines that measure loses every break, so the caret at the start of the
		// second line reads as offset 0 and ← would abandon it to the block above. The end is the
		// mirror: `readCodeText` counts the newline, so ← has left the caret short of it and only
		// the code measure lets the final → out.
		let up = '';
		let down = '';
		let c = '';
		const ed = setup((model) => {
			[up, c, down] = model.insert({}, [
				{ type: 'p', html: 'up', indent: 0 },
				{ type: 'code', text: '\ncd', indent: 0 },
				{ type: 'p', html: 'down', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		const el = ed.txt(c);
		el.innerHTML = '<br>cd'; // the line-broken DOM a browser leaves; the code text is still `\ncd`
		await focusAt(user, el, 0); // the start of the SECOND line: a code offset of 1, a text one of 0
		await user.keyboard('{ArrowLeft}');
		await tick();
		expect(caretState()[0]).toBe(c); // not at the text’s start: ← stays the browser’s
		setCaret(el, 3); // the end counts the newline
		await user.keyboard('{ArrowRight}');
		await tick();
		expect(caretState()).toEqual([down, 0]);
		expect(ed.undo.canUndo()).toBe(false);
	});
});

describe('Ctrl+Enter', () => {
	it('on a to-do checks it, one step, the caret kept', async () => {
		// Mutation caught: the check recorded no step or more than one, or the caret dropped —
		// `shape` does not show `checked`, so the whole cycle is pinned on the flag itself.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'todo', html: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Control>}{Enter}{/Control}');
		await tick();
		expect(ed.model.block(a)?.checked).toBe(true);
		expect(caretState()).toEqual([a, 1]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.checked).toBeFalsy());
		expect(caretState()).toEqual([a, 1]); // the caret where the key arrived
		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.checked).toBe(true));
		expect(caretState()).toEqual([a, 1]);
	});

	it('on a toggle closes it, hiding the child; undo opens it again', async () => {
		// Mutation caught: `open` toggled outside a step (the child would stay hidden after the
		// Ctrl+Z), or the caret pulled out of the heading.
		const ed = setup();
		const user = userEvent.setup();
		const [t, k] = ed.model.insert({}, [
			{ type: 'toggle', html: 'T', open: true, indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 }
		]);
		await tick();
		expect(ed.container.querySelector(`.blk[data-id="${k}"]`)).not.toBeNull();
		await focusAt(user, ed.txt(t), 1);
		await user.keyboard('{Control>}{Enter}{/Control}');
		await tick();
		expect(ed.model.block(t)?.open).toBeFalsy();
		expect(ed.container.querySelector(`.blk[data-id="${k}"]`)).toBeNull(); // the child hidden
		expect(caretState()).toEqual([t, 1]);
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(t)?.open).toBe(true));
		expect(ed.container.querySelector(`.blk[data-id="${k}"]`)).not.toBeNull();
		expect(caretState()).toEqual([t, 1]);
		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await vi.waitFor(() => expect(ed.model.block(t)?.open).toBeFalsy());
	});

	it('on a toggle keeps the caret where it stands in the toggle’s text, opening and closing', async () => {
		// Mutation caught: the caret sent to the end of the toggle's text — it stays in sight, and moving it
		// surprises.
		const ed = setup();
		const user = userEvent.setup();
		const [t] = ed.model.insert({}, [
			{ type: 'toggle', html: 'Toggle', open: true, indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 }
		]);
		await tick();
		await focusAt(user, ed.txt(t), 2);
		await user.keyboard('{Control>}{Enter}{/Control}');
		await tick();
		expect(ed.model.block(t)?.open).toBeFalsy();
		expect(caretState()).toEqual([t, 2]);
		await user.keyboard('{Control>}{Enter}{/Control}');
		await tick();
		expect(ed.model.block(t)?.open).toBe(true);
		expect(caretState()).toEqual([t, 2]);
	});

	it('on a p splits exactly like Enter', async () => {
		// Mutation caught: Ctrl+Enter falling through to the browser (nothing would split) or
		// reaching the code branch instead of `onEnter`.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 1);
		const was = state(ed);
		await user.keyboard('{Control>}{Enter}{/Control}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['p', 'a', 0], ['p', 'b', 0]], [b, 0]);
	});

	it('in code leaves it: a p right after the block, caret at 0', async () => {
		// Mutation caught: Ctrl+Enter running the code Enter (a newline instead of the exit) or
		// doing Shift+Enter’s placement after the subtree.
		const ed = setup();
		const user = userEvent.setup();
		const [c] = ed.model.insert({}, [{ type: 'code', text: 'x', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(c), 1);
		const was = state(ed);
		await user.keyboard('{Control>}{Enter}{/Control}');
		const b = ed.model.blocks()[1].id;
		await pinned(ed, user, was, [['code', 'x', 0], ['p', '', 0]], [b, 0]);
	});
});

describe('Ctrl+D', () => {
	it('duplicates with the subtree, the caret at the end of the copy', async () => {
		// Mutation caught: the caret landing at 0 (on the copy’s 1-character text the offsets are
		// worlds apart), the copy placed before the child, or the copy taking more than one undo
		// step — one Ctrl+Z would leave one of the two copies standing.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 },
			{ type: 'p', html: 'z', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(a), 1);
		const was = state(ed);
		await user.keyboard('{Control>}d{/Control}');
		const copy = ed.model.blocks()[2].id;
		await pinned(
			ed,
			user,
			was,
			[
				['p', 'A', 0],
				['p', 'kid', 1],
				['p', 'A', 0],
				['p', 'kid', 1],
				['p', 'z', 0]
			],
			[copy, 1]
		);
	});
});

describe('Ctrl+Shift+↑↓', () => {
	it('moves a block past the next block and its child, the caret following', async () => {
		// Mutation caught: moving only this row (the child would stay under `N`, not follow `A`),
		// or the caret not following the block.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [
			{ type: 'p', html: 'A', indent: 0 },
			{ type: 'p', html: 'N', indent: 0 },
			{ type: 'p', html: 'kid', indent: 1 },
			{ type: 'p', html: 'B', indent: 0 }
		]);
		await tick();
		await focusAt(user, ed.txt(a), 1);
		const was = state(ed);
		await user.keyboard('{Control>}{Shift>}{ArrowDown}{/Shift}{/Control}');
		await pinned(
			ed,
			user,
			was,
			[
				['p', 'N', 0],
				['p', 'kid', 1],
				['p', 'A', 0],
				['p', 'B', 0]
			],
			[a, 1]
		);
	});

	it('on the first block changes nothing and records no step', async () => {
		// Mutation caught: recording an empty step. Yjs keeps no undo item for a change-less
		// transaction, so `canUndo` alone cannot see it; what shows is the typing run it splits — `x`,
		// the refused move, `y`, and ONE Ctrl+Z must take back `xy` together.
		let first = '';
		const ed = setup((model) => {
			[first] = model.insert({}, [
				{ type: 'p', html: 'one', indent: 0 },
				{ type: 'p', html: 'two', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(first), 1);
		await user.keyboard('{Control>}{Shift>}{ArrowUp}{/Shift}{/Control}');
		await tick();
		expect(shape(ed.model)).toEqual([
			['p', 'one', 0],
			['p', 'two', 0]
		]);
		expect(caretState()).toEqual([first, 1]);
		expect(ed.undo.canUndo()).toBe(false);

		await user.keyboard('x');
		await user.keyboard('{Control>}{Shift>}{ArrowUp}{/Shift}{/Control}');
		await user.keyboard('y');
		await tick();
		expect(ed.model.block(first)?.html).toBe('oxyne');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(first)?.html).toBe('one'));
	});
});

describe('Ctrl+Alt+digit', () => {
	it('leaves AltGr typing its character: AltGr+7 is `{`, not a toggle', async () => {
		// Mutation caught: the dispatcher's `altGrText` guard dropped — on a German or Polish layout
		// AltGr arrives as Ctrl+Alt, so AltGr+7 would turn the block into a toggle and eat the `{`.
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'ab', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		const el = ed.txt(a);
		await focusAt(user, el, 1);
		const altGr = new KeyboardEvent('keydown', {
			key: '{',
			code: 'Digit7',
			ctrlKey: true,
			altKey: true,
			modifierAltGraph: true,
			bubbles: true,
			cancelable: true
		} as KeyboardEventInit);
		el.dispatchEvent(altGr);
		await tick();
		expect(altGr.defaultPrevented).toBe(false);
		expect(shape(ed.model)).toEqual([['p', 'ab', 0]]);
		expect(ed.undo.canUndo()).toBe(false);
	});

	it('turns a p into an h1, the caret at the end', async () => {
		// Mutation caught: the caret landing at 0 instead of at the end (`offidia`’s `focusText`).
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'Head', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 1);
		const was = state(ed);
		await user.keyboard('{Control>}{Alt>}{Digit1}{/Alt}{/Control}');
		await pinned(ed, user, was, [['h1', 'Head', 0]], [a, 4]);
	});

	it('turns `a<b>b</b>` into code `ab`, and undo brings the bold back', async () => {
		// Mutation caught: the step losing the stripped formatting — the Ctrl+Z would restore the
		// type but leave the text without its `<b>`.
		const ed = setup();
		const user = userEvent.setup();
		const [a] = ed.model.insert({}, [{ type: 'p', html: 'a<b>b</b>', indent: 0 }]);
		await tick();
		await focusAt(user, ed.txt(a), 1);
		await user.keyboard('{Control>}{Alt>}{Digit8}{/Alt}{/Control}');
		await tick();
		expect(ed.model.block(a)?.text).toBe('ab');
		expect(ed.txt(a).getAttribute('contenteditable')).toBe('plaintext-only');
		expect(caretState()).toEqual([a, 2]); // the end, where the conversion leaves the caret
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.html).toBe('a<b>b</b>'));
		expect(caretState()).toEqual([a, 1]); // the caret as the keystroke arrived
		await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await vi.waitFor(() => expect(ed.model.block(a)?.text).toBe('ab'));
	});

	it('records no step on the type the block already has', async () => {
		// Mutation caught: a step for the no-change convert — Ctrl+Z would strand the caret with
		// nothing taken back (the key is still prevented, the page and caret unmoved).
		let a = '';
		const ed = setup((model) => {
			[a] = model.insert({}, [{ type: 'p', html: 'stay', indent: 0 }]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 2);
		await user.keyboard('{Control>}{Alt>}{Digit0}{/Alt}{/Control}');
		await tick();
		expect(shape(ed.model)).toEqual([['p', 'stay', 0]]);
		expect(caretState()).toEqual([a, 2]);
		expect(ed.undo.canUndo()).toBe(false);
	});
});

describe('Ctrl+Alt+T', () => {
	it('opens every closed toggle as ONE step and says so in a toast', async () => {
		// Mutation caught: a `model.set` per fold outside `structural` — each fold would be its own
		// undo step, and one Ctrl+Z would reopen only the last fold while the other stayed closed.
		let a = '';
		let t1 = '';
		let t2 = '';
		const ed = setup((model) => {
			[a, t1, , t2] = model.insert({}, [
				{ type: 'p', html: 'caret', indent: 0 },
				{ type: 'toggle', html: 'T1', indent: 0 }, // closed: no `open` stored
				{ type: 'p', html: 'kid', indent: 1 },
				{ type: 'toggle', html: 'T2', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.txt(a), 3);
		await user.keyboard('{Control>}{Alt>}{KeyT}{/Alt}{/Control}');
		await tick();
		expect(ed.model.block(t1)?.open).toBe(true);
		expect(ed.model.block(t2)?.open).toBe(true);
		expect(toastSpy).toHaveBeenCalledWith('Expanded all toggles');
		expect(caretState()).toEqual([a, 3]); // the caret kept in its block at its offset

		await user.keyboard('{Control>}z{/Control}'); // ONE step back: both close again
		await vi.waitFor(() => {
			expect(ed.model.block(t1)?.open).toBeFalsy();
			expect(ed.model.block(t2)?.open).toBeFalsy();
		});
		expect(caretState()).toEqual([a, 3]); // where the keystroke arrived
	});

	it('answers from anywhere on the page: with the focus on the title, it opens two closed toggles as ONE step', async () => {
		// Mutation caught: the window listener not answering the chord — offidia's Ctrl+Alt+T is a
		// global key, so with the caret in the title (no block handler to take it) both folds must
		// still open, in one step, and one Ctrl+Z must close both again.
		let t1 = '';
		let t2 = '';
		const ed = setup((model) => {
			[t1, , t2] = model.insert({}, [
				{ type: 'toggle', html: 'T1', indent: 0 }, // closed: no `open` stored
				{ type: 'p', html: 'kid', indent: 1 },
				{ type: 'toggle', html: 'T2', indent: 0 }
			]);
		});
		const user = userEvent.setup();
		await tick();
		await focusAt(user, ed.title(), 0);
		await user.keyboard('{Control>}{Alt>}{KeyT}{/Alt}{/Control}');
		await tick();
		expect(ed.model.block(t1)?.open).toBe(true);
		expect(ed.model.block(t2)?.open).toBe(true);
		expect(toastSpy).toHaveBeenCalledWith('Expanded all toggles');

		await user.keyboard('{Control>}z{/Control}'); // ONE step back: both close again
		await vi.waitFor(() => {
			expect(ed.model.block(t1)?.open).toBeFalsy();
			expect(ed.model.block(t2)?.open).toBeFalsy();
		});
	});

	it('leaves AltGr typing its character: AltGr arriving as Ctrl+Alt+T flips no fold', () => {
		// Mutation caught: the `altGrText` guard dropped — on a layout where AltGr arrives as Ctrl+Alt,
		// the letter being typed would also flip every fold of the page and eat the keystroke.
		let a = '';
		let t = '';
		const ed = setup((model) => {
			[a, t] = model.insert({}, [
				{ type: 'p', html: 'ab', indent: 0 },
				{ type: 'toggle', html: 'T', indent: 0 }
			]);
		});
		const el = ed.txt(a);
		const altGr = new KeyboardEvent('keydown', {
			key: 'ţ',
			code: 'KeyT',
			ctrlKey: true,
			altKey: true,
			modifierAltGraph: true,
			bubbles: true,
			cancelable: true
		} as KeyboardEventInit);
		el.dispatchEvent(altGr);
		expect(altGr.defaultPrevented).toBe(false); // the key stays the IME's to type with
		expect(ed.model.block(t)?.open).toBeFalsy();
		expect(ed.model.block(a)?.html).toBe('ab');
		expect(ed.undo.canUndo()).toBe(false);
	});
});

// `KEYS_MAC` reads `navigator.platform`: on a Mac, Ctrl+Alt never types a character, so these answers hold
// only off it.
describe.skipIf(/Mac|iPhone|iPad/i.test(navigator.platform))('altGrText', () => {
	// Mutation caught: the guard flipped or dropped — AltGr’s letter would be eaten as a chord and
	// never typed, or Ctrl+Alt+key would stop being a chord. Built events, this Chromium (a non-Mac
	// platform: `KEYS_MAC` reads `navigator.platform` as offidia’s does).
	const ch = (init: KeyboardEventInit): KeyboardEvent => new KeyboardEvent('keydown', init);

	it('reads the Polish ł with Ctrl+Alt as text', () => {
		expect(altGrText(ch({ key: 'ł', code: 'KeyL', ctrlKey: true, altKey: true }))).toBe(true);
	});

	it('reads the printed 1 with Ctrl+Alt as a chord', () => {
		expect(altGrText(ch({ key: '1', code: 'Digit1', ctrlKey: true, altKey: true }))).toBe(false);
	});

	it('reads a Cyrillic й with Ctrl+Alt as a chord', () => {
		// Ctrl+Alt cannot type it: its printed key came back, so the chord stands.
		expect(altGrText(ch({ key: 'й', code: 'KeyQ', ctrlKey: true, altKey: true }))).toBe(false);
	});
});
