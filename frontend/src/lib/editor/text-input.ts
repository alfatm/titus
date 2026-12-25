// What an editable's input sets off after it is stored (offidia's `onInput`, edit-input.js:30-75): an open menu
// takes the input first, else the typing assists run on the character just typed, then the DOM is checked against
// what was stored. Shared by a text block, a caption and a table cell.

import { afterTextInput, autoReplace } from './assist';
import type { AssistCtx } from './assist';
import { emojiTrigger, updateEmojiMenu } from './emoji-menu';
import { mentionTrigger, updateMentionMenu } from './mention';
import { slashTrigger, updateSlash } from './slash';
import type { TextSync } from './text-sync';

/** Which assists an editable's typing gets: `text` a rich text block — the slash, emoji and mention menus, the
 * Markdown line start, inline Markdown and auto-replace; `cell` a table cell (D-031) — the same without the slash
 * menu and the line start; `caption` a picture's or file's caption — the auto-replace and the mention menu; `none` anything else
 * (code). */
export type InputPlace = 'text' | 'cell' | 'caption' | 'none';

/**
 * After `sync.write(ctx.el, …)` of `input`. In this order, as `Block.svelte`'s `onInput` ran them: an open slash
 * menu takes the input (`updateSlash()`), then a shown emoji menu (`updateEmojiMenu(input.isComposing)`), then a
 * mention menu (`updateMentionMenu(input.isComposing)`) — the first that answers true ends it, after
 * `sync.verify(ctx.el)` unless composing. Else, on an `insertText` outside a composition: for `text` and `cell`,
 * `afterTextInput(ctx, input.data ?? '')` — true ends it (its step re-synced the editable); then `slashTrigger(ctx)`
 * on `/` for `text` only, `emojiTrigger(ctx)` on `:`, `mentionTrigger(ctx, data)` on `[` or `@`; for `caption`,
 * `autoReplace(ctx)` — true ends it — then `mentionTrigger` on `[` or `@`. Last, unless composing, `sync.verify(ctx.el)`.
 */
export function afterInput(ctx: AssistCtx, sync: TextSync, input: InputEvent, place: InputPlace): void {
	const composing = input.isComposing;
	// An open slash menu takes every input, a composition's included (offidia edit-input.js:40): it filters or
	// closes, and no typing assist runs. A shown emoji menu and a page mention menu take it the same way.
	const slashOpen = updateSlash();
	if (slashOpen) {
		if (!composing) sync.verify(ctx.el);
		return;
	}
	const emojiOpen = updateEmojiMenu(composing);
	if (emojiOpen) {
		if (!composing) sync.verify(ctx.el);
		return;
	}
	const mentionOpen = updateMentionMenu(composing);
	if (mentionOpen) {
		if (!composing) sync.verify(ctx.el);
		return;
	}
	const data = input.data ?? '';
	if (input.inputType === 'insertText' && !composing) {
		if (place === 'text' || place === 'cell') {
			// A conversion or replacement is a step of its own, and the editable is re-synced from what that step
			// stored: the check below has nothing left to find.
			const changed = afterTextInput(ctx, data);
			if (changed) return;
			if (data === '/' && place === 'text') slashTrigger(ctx);
			if (data === ':') emojiTrigger(ctx);
			if (data === '[' || data === '@') mentionTrigger(ctx, data);
		} else if (place === 'caption') {
			// The auto-replace and the page mention are the typing assists a caption gets (offidia's edit-input.js runs
			// both there); the Markdown line start would turn the picture into a heading, and so does not.
			if (autoReplace(ctx)) return;
			if (data === '[' || data === '@') mentionTrigger(ctx, data);
		}
	}
	// Not mid-composition: rewriting the DOM there would disturb the IME. `compositionend` runs the check.
	if (!composing) sync.verify(ctx.el);
}
