<!--
	The page title, as offidia renders it (`view-page.js:60-62`): an `h1.page-title` that is
	`contenteditable="plaintext-only"`, spellcheck off, with the placeholder in `data-ph` and the edit key
	`title` — the key `PageUndo`'s title run names too, so an undo's `Restore` finds this element.

	Typing runs through `PageUndo.typingTitle`: the caret is taken on the `beforeinput` of the same keystroke
	(as `preInput` does) and travels with the undo step. The text is read on every `input`, an open IME
	composition included (as offidia's `onInput` syncs before its `isComposing` return, `edit-input.js:18`
	reading `textContent` with each newline become a space), and `compositionend` reads once more as the
	final read. Changes not made here — a peer's, or an undo's — replace the text and put the caret back
	after the same character it was after; a local keystroke's own change never touches this DOM, which
	already shows it.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { LOCAL } from './model/page';
	import type { PageModel } from './model/page';
	import type { PageUndo, Restore } from './model/undo';
	import { caretInside, caretOffset, mapCaretOffset, setCaret } from './caret';

	let { model, undo }: { model: PageModel; undo: PageUndo } = $props();

	let el = $state<HTMLHeadingElement | null>(null);

	/** The caret of the keystroke currently arriving, taken on its `beforeinput` (offidia's `preInput`). */
	let pendingBefore: Restore | null = null;
	/** Whether the transaction now running started from this component's own keystroke: its change must not
	 * touch the DOM, which already shows the typed text. */
	let selfEdit = false;

	// offidia's title keys (Enter / ↓ into the first block, Escape) are lane E1b; only the undo keys
	// (`historyUndo` / `historyRedo`) are answered here, by leaving them to the editor's own listener.
	function onBeforeInput(event: Event): void {
		const inputType = (event as InputEvent).inputType;
		if (inputType === 'historyUndo' || inputType === 'historyRedo') return;
		if (el !== null) pendingBefore = { caret: { id: 'title', offset: caretOffset(el) } };
	}

	/**
	 * The whole text of the title into the model, with the caret of this keystroke as the undo anchor —
	 * always, an open composition included (see the header): mid-composition the DOM holds text the
	 * model lacks, and a peer's change would rewrite that DOM and lose the half-typed word. A newline
	 * become a space, as offidia reads the title (edit-input.js:18).
	 */
	function applyText(): void {
		const node = el;
		if (node === null) return;
		const next = (node.textContent ?? '').replace(/\n/g, ' ');
		const before: Restore = pendingBefore ?? { caret: { id: 'title', offset: caretOffset(node) } };
		pendingBefore = null;
		selfEdit = true;
		try {
			undo.typingTitle(next, before);
		} finally {
			selfEdit = false;
		}
	}

	function onInput(): void {
		applyText();
	}

	function onCompositionEnd(): void {
		// The composed text gets its final read with the composition.
		applyText();
	}

	// Keep the DOM text equal to the shared title. `observe` reports blocks only, so the title's own
	// `Y.Text` is watched directly — from the moment this component comes into being, not from the first
	// effect flush, so no change slips through. `selfEdit` marks this component's keystroke, whose DOM is
	// already right.
	// Deliberately bound to the initial `model` (one editor per page; see Block.svelte).
	// svelte-ignore state_referenced_locally
	const titleText = model.doc.getText('title');
	const onTitleChange = (_event: unknown, tr: { origin: unknown }): void => {
		if (tr.origin === LOCAL && selfEdit) return;
		const node = el;
		if (node === null) return;
		const next = titleText.toString();
		const current = node.textContent ?? '';
		if (current === next) return;
		const keep = caretInside(node);
		const offset = keep ? caretOffset(node) : 0;
		node.textContent = next;
		if (keep) setCaret(node, mapCaretOffset(current, next, offset));
	};
	titleText.observe(onTitleChange);
	onDestroy(() => titleText.unobserve(onTitleChange));

	// The element's first content, once it is bound; the handlers and the observer own it from then on.
	$effect(() => {
		const node = el;
		if (node !== null) node.textContent = titleText.toString();
	});
</script>

<h1
	class="page-title"
	bind:this={el}
	data-edit="title"
	data-ph={m.editor_ph_title()}
	contenteditable="plaintext-only"
	spellcheck="false"
	onbeforeinput={onBeforeInput}
	oninput={onInput}
	oncompositionend={onCompositionEnd}
><!-- rendered once; the effect above owns this element's text from then on -->{model.title()}</h1>

<style>
	/* offidia's page-head.css: the title above the blocks, placeholder shown while empty. */
	.page-title {
		font-size: 40px;
		font-weight: 700;
		line-height: 1.2;
		outline: none;
		padding: 3px 2px;
		margin: 0;
		min-height: 1.2em;
		word-break: break-word;
	}

	.page-title:empty::before {
		content: attr(data-ph);
		color: var(--faint);
		pointer-events: none;
	}
</style>
