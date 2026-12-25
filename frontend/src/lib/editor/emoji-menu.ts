// The emoji menu while a `:name` is typed: offidia's `emojiSuggest` context (edit-autoreplace-emoji.js
// :84-151) over Titus's menu kit. The closed `:fire:` becoming 🔥 is ES1's (`assist.ts`); this module
// watches the half-typed name: a `:` at a line's start or after a space starts the listening, and the
// menu shows only once the name has typed to what matches. While it shows, the menu takes the block's or
// cell's inputs — a pick cuts `:name` out and puts the emoji in its place, one `structural` step, the caret
// right after the emoji. The listening stops on a second input that finds nothing (offidia's two
// misses), on a space or a second `:`, and on any change from elsewhere to the block's or cell's text
// (`closeEmojiIn`): the `:` offset it holds may no longer point at the `:`, and a pick must never
// delete text that is not the name.

import * as m from '#lib/paraglide/messages.js';
import { emojiSuggest } from '#lib/ui/emoji';
import { EMOJI_DATA } from '#lib/ui/emoji-data';
import type { MenuEntry } from '#lib/ui/menu';
import { closeMenu, fillMenu, openMenu } from '#lib/ui/menu-state.svelte';
import { editKey, rangeOf, textLive, textStep } from './assist';
import type { AssistCtx } from './assist';
import { caretRect } from './arrows';
import { caretOffset } from './caret';

interface EmojiMenuState {
	assist: AssistCtx;
	/** The plain-text offset of the `:`. */
	start: number;
	/** Inputs in a row that found nothing. */
	miss: number;
	/** The menu stands open. */
	open: boolean;
}

/** What the menu is listening for, or null (offidia's `emojiCtx`); one at a time — a new trigger
 * replaces the old. */
let emojiCtx: EmojiMenuState | null = null;
/** Whether the close coming is this module's own hide: the listening stands through it. */
let ownHide = false;

/** Stop listening: close the menu when it shows, and forget the state (offidia's `cancelEmoji`). */
function stopListening(): void {
	const state = emojiCtx;
	emojiCtx = null;
	if (state !== null && state.open) closeMenu();
}

/** Whether a line break (`<br>`, a Shift+Enter) stands right before the character just typed in `el`, the one
 * before the caret: plain-text offsets count a `<br>` as nothing, so only the DOM can tell. */
function afterBreak(el: HTMLElement): boolean {
	const sel = document.getSelection();
	const range = sel !== null && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
	if (range === null || range.startContainer.nodeType !== Node.TEXT_NODE || range.startOffset !== 1) return false;
	// the typed character opens its text node: the node before it in the text, climbing out of inline marks
	let node: Node | null = range.startContainer;
	while (node !== null && node !== el && node.previousSibling === null) node = node.parentNode;
	let prev = node === null || node === el ? null : node.previousSibling;
	while (prev !== null && prev.nodeName !== 'BR' && prev.lastChild !== null) prev = prev.lastChild;
	return prev !== null && prev.nodeName === 'BR';
}

/** After a `:` typed into a rich block or a table cell that `afterTextInput` did not replace (offidia's `emojiColon`,
 * its second half): when it stands at a line's start — the block's, or one a Shift+Enter made — or after a
 * space, the emoji menu starts listening — no menu shows yet. */
export function emojiTrigger(ctx: AssistCtx): void {
	stopListening();
	const at = caretOffset(ctx.el);
	const text = ctx.el.textContent ?? '';
	if (at === 1 || /\s/.test(text.charAt(at - 2)) || afterBreak(ctx.el)) {
		emojiCtx = { assist: ctx, start: at - 1, miss: 0, open: false };
	}
}

/** On every input while listening (offidia's `updateEmojiMenu`): refill, show, hide or stop. True when
 * the menu is shown — the input was the menu's, and no typing assist runs for it. `composing`: an IME
 * composition is open, which does not count a miss. */
export function updateEmojiMenu(composing: boolean): boolean {
	const state = emojiCtx;
	if (state === null) return false;
	const el = state.assist.el;
	const off = caretOffset(el);
	const text = el.textContent ?? '';
	const query = text.slice(state.start + 1, off);
	const gone =
		!el.isConnected ||
		off <= state.start ||
		text.charAt(state.start) !== ':' ||
		query.length > 24 ||
		/[\s:]/.test(query);
	if (gone) {
		stopListening();
		return false;
	}
	// An English name is searched from its second character (`:s` alone opens nothing); a non-ASCII one
	// from the first (offidia's Korean composes one character at a time).
	const found = query.length > 1 || /[^\x00-\x7f]/.test(query) ? emojiSuggest(query) : [];
	if (found.length === 0) {
		const counted = query.length > 1 && !composing;
		if (counted) state.miss += 1;
		if (counted && state.miss > 1) {
			stopListening();
			return false;
		}
		if (state.open) {
			ownHide = true;
			closeMenu();
			ownHide = false;
		}
		return false;
	}
	state.miss = 0;
	const entries: MenuEntry[] = [
		{ section: m.emoji_menu_section() },
		...found.map((hit) => ({
			label: hit.name === '' ? firstWord(hit.emoji) : `:${hit.name}:`,
			icon: hit.emoji,
			hint: otherWords(hit.emoji, hit.name),
			action: () => pickEmoji(state, hit.emoji)
		}))
	];
	if (state.open) {
		fillMenu(entries);
	} else {
		const anchor = caretRect() ?? el.getBoundingClientRect();
		openMenu(anchor, entries, {
			keyboard: true,
			onClose: () => {
				state.open = false;
				if (!ownHide && emojiCtx === state) emojiCtx = null;
			}
		});
		state.open = true;
	}
	return true;
}

/** A change from elsewhere rewrote the text of the editable keyed `key` (a block id, or a cell's key): stop
 * listening there and close the menu. */
export function closeEmojiIn(key: string): void {
	if (emojiCtx !== null && editKey(emojiCtx.assist) === key) stopListening();
}

/** `emoji`'s own words, as `EMOJI_DATA` writes them. */
function words(emoji: string): string {
	return EMOJI_DATA.find(([one]) => one === emoji)?.[1] ?? '';
}

/** The first word of `emoji`'s own (offidia's `emojiWords(e)[0]`, the label of a nameless row). */
function firstWord(emoji: string): string {
	return words(emoji).split(' ')[0] ?? '';
}

/** Up to three of `emoji`'s words besides `name`, joined by ` · ` (offidia's hint); undefined when none. */
function otherWords(emoji: string, name: string): string | undefined {
	const rest = words(emoji)
		.split(' ')
		.filter((word) => word !== name)
		.slice(0, 3);
	return rest.length === 0 ? undefined : rest.join(' · ');
}

/** A row's pick (offidia's `pickEmoji`): one `structural` step replaces the text from the `:` to the
 * caret with the emoji, the caret right after it. On a block no longer there, nothing. */
function pickEmoji(state: EmojiMenuState, emoji: string): void {
	const { nav, el } = state.assist;
	if (!textLive(state.assist) || !el.isConnected) return;
	const end = Math.max(caretOffset(el), state.start + 1);
	textStep(state.assist, end, () => {
		const cut = rangeOf(el, state.start, end);
		cut.deleteContents();
		cut.insertNode(document.createTextNode(emoji));
	});
	nav.focus(editKey(state.assist), state.start + emoji.length);
}
