<!--
	The page title, as offidia renders it (`view-page.js:60-62`): an `h1.page-title` that is
	`contenteditable="plaintext-only"`, spellcheck off, with the placeholder in `data-ph` and the edit key
	`title` — the key `PageUndo`'s title run names too, so an undo's `Restore` finds this element.

	Typing runs through `PageUndo.typingTitle`: the caret is taken on the `beforeinput` of the same keystroke
	(as `preInput` does) and travels with the undo step. The text is read on every `input`, an open IME
	composition included (as offidia's `onInput` syncs before its `isComposing` return, `edit-input.js:18`
	reading `textContent` with each newline turned into a space), and `compositionend` reads once more as the
	final read. Whenever the stored title differs from what the DOM shows — a peer's change, an undo, or a
	newline this keystroke stored as a space — the text is replaced and the caret put back after the same
	character it was after; plain typing stores exactly what is shown, so it never touches the DOM. While an IME
	composition is open a change made elsewhere is stored but drawn only once it ends, as a block's is: the
	member's typing meanwhile is carried onto the title as it stands, never taking that change back. A
	paste puts the clipboard's plain text in through `insertText` with every `\s*\n\s*` run collapsed to
	one space — the title is one line; one past one edit's bytes is refused whole, as a block's paste is.

	The title's keys are offidia's `titleKeydown` (`edit-keys.js:96-112`): Escape blurs; any Enter — with
	Shift, Ctrl, Meta or bare — goes into the page, into the first block when it is an empty text one,
	else into a fresh `p` opened above it, one structural step; and ArrowDown at the title's end follows
	to the first block that shows an editable, opening one when the page has none — a simplification of
	offidia's last-line test that lane E1c replaces with real arrow navigation. With `readonly` the title
	cannot change (the history preview), and `diff` can carry the history's mark of what a version
	changed of it — a bar beside the title and a tooltip naming what it was. Marked `chg`, the title marks
	the characters the version changed of it.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { parseIcon } from '#lib/ui/page-icon';
	import type { PageModel } from './model/page';
	import type { PageUndo, Restore } from './model/undo';
	import { htmlToText } from './model/sanitize';
	import { TEXT_TYPES } from './model/schema';
	import { getEditorNav } from './nav';
	import { caretOffset, holdSelection, mapCaretOffset, mapStartOffset, offsetOf, putSelection, setCaret } from './caret';
	import { arrowVertical } from './arrows';
	import { clipTooLarge, refusePaste } from './paste-blocks';
	import { markText } from './text-marks';
	import type { TitleDiff } from './model/diff';

	let {
		model,
		undo,
		readonly = false,
		diff
	}: { model: PageModel; undo: PageUndo; readonly?: boolean; diff?: TitleDiff } = $props();

	/** The tooltip of the mark: what the title was in the version before (offidia's `DIFF_LABEL` reading). */
	const titleHint = $derived(
		diff === undefined || diff.mark === null
			? undefined
			: diff.mark === 'add'
				? m.history_diff_title_add()
				: m.history_diff_title_was({
						title: (diff.icon === null || parseIcon(diff.icon) !== null ? '' : diff.icon + ' ') + (diff.title === '' ? '—' : diff.title)
					})
	);

	let el = $state<HTMLHeadingElement | null>(null);

	/** The caret of the keystroke currently arriving, taken on its `beforeinput` (offidia's `preInput`). */
	let pendingBefore: Restore | null = null;

	// The page's nav, asked once while this component initialises.
	const nav = getEditorNav();

	/** offidia's Enter from the title (`edit-keys.js:102-108`): an empty first text row is entered, not
	 * duplicated; else a fresh `p` opens above every block, as one structural step with the caret's
	 * undo anchor. */
	function enterPage(): void {
		const node = el;
		if (node === null) return;
		const first = model.blocks()[0];
		if (first !== undefined && TEXT_TYPES.has(first.type) && htmlToText(first.html ?? '') === '') {
			nav.focus(first.id, 0); // offidia :104 — the empty first row is entered, not duplicated
			return;
		}
		let newId = '';
		undo.structural({ caret: { id: 'title', offset: caretOffset(node) } }, () => {
			// above every block, at full width even when the page opens with columns (D-049)
			const ids = model.insert(first === undefined ? {} : { before: first.id, col: null }, [
				{ type: 'p', indent: 0 }
			]);
			newId = ids[0] ?? '';
		});
		if (newId !== '') nav.focus(newId, 0);
	}

	/** The keys named in the header. What the title does not answer travels on — the modified chords
	 * other than Enter, the arrows and all typing, the editor's globally-routed undo keys among
	 * them. */
	function onKeydown(event: KeyboardEvent): void {
		const node = el;
		// Safari sends the composition-commit Enter after `compositionend`, with `isComposing` already
		// false but the `keyCode` still 229 (offidia `edit-keys.js:26`): that Enter belongs to the IME.
		if (node === null || event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Escape') {
			node.blur();
			return;
		}
		if (event.key === 'Enter') {
			// offidia's `titleKeydown` checks no modifier here: whatever travels with it, Enter goes
			// into the page.
			event.preventDefault();
			enterPage();
			return;
		}
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		if (event.key === 'ArrowDown' && !event.shiftKey) {
			// the first block that shows an editable (a table: one of its first row's cells): a divider, a card or a row
			// under a closed toggle is passed over
			const first = model
				.blocks()
				.find((b) => nav.el(b.id) !== undefined || nav.tableEntry?.(b.id, 1, null) !== undefined);
			if (first !== undefined) {
				arrowVertical({ ...nav, neighbor: (id, dir) => id === 'title' ? first.id : nav.neighbor(id, dir) }, 'title', node, event);
			} else {
				// The page has no target to ask arrowVertical to focus yet.
				const all = document.createRange();
				all.selectNodeContents(node);
				const sel = document.getSelection();
				const caret = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
				caret?.collapse(true);
				const cr = caret?.getClientRects()[0];
				const rects = all.getClientRects();
				const lh = parseFloat(getComputedStyle(node).lineHeight) || 22;
				if (!cr || !rects.length || rects[rects.length - 1].bottom - cr.bottom < lh / 2) {
					event.preventDefault();
					enterPage();
				}
			}
		}
	}

	/** offidia's title paste (`import-html-blocks.js:343-350`): the clipboard's plain text with every
	 * `\s*\n\s*` run collapsed to one space — the title is one line. The browser's own plaintext paste
	 * keeps the whitespace around the breaks, so the text is put in through `insertText` and the
	 * default prevented; the insert reaches the model through the same `beforeinput`/`input` pair as
	 * typing. A clipboard with no plain text is left alone; one whose plain text is past one edit's bytes is refused
	 * whole, in the words the blocks' paste uses (`clipTooLarge`, `refusePaste`). */
	function onPaste(event: ClipboardEvent): void {
		if (clipTooLarge(event.clipboardData)) {
			refusePaste(event);
			return;
		}
		const text = event.clipboardData?.getData('text/plain') ?? '';
		if (text === '') return;
		event.preventDefault();
		document.execCommand('insertText', false, text.replace(/\s*\n\s*/g, ' '));
	}

	// The undo keys ride the editor's own listener; nothing else of `beforeinput` needs an answer here
	// beyond the caret capture below.
	function onBeforeInput(event: Event): void {
		const inputType = (event as InputEvent).inputType;
		if (inputType === 'historyUndo' || inputType === 'historyRedo') return;
		if (el !== null) pendingBefore = { caret: { id: 'title', offset: caretOffset(el) } };
	}

	/**
	 * The whole text of the title into the model, with the caret of this keystroke as the undo anchor —
	 * always, an open composition included (see the header): mid-composition the DOM holds text the
	 * model lacks, and a peer's change would rewrite that DOM and lose the half-typed word. A newline
	 * becomes a space, as offidia reads the title (edit-input.js:18).
	 */
	function applyText(): void {
		const node = el;
		if (node === null) return;
		const next = (node.textContent ?? '').replace(/\n/g, ' ');
		const before: Restore = pendingBefore ?? { caret: { id: 'title', offset: caretOffset(node) } };
		pendingBefore = null;
		const shown = picture;
		if (shown === null) {
			undo.typingTitle(next, before);
			return;
		}
		// the DOM is held back from a change made elsewhere: the member's own edit of what it shows (the one span
		// between that and the DOM now) is carried onto the title as it stands, so it takes none of that change back
		const now = titleText.toString();
		let from = 0;
		while (from < shown.length && from < next.length && shown[from] === next[from]) from++;
		let tail = 0;
		while (tail < shown.length - from && tail < next.length - from && shown[shown.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
		const start = mapStartOffset(shown, now, from);
		const end = Math.max(start, mapCaretOffset(shown, now, shown.length - tail));
		picture = next;
		undo.typingTitle(now.slice(0, start) + next.slice(from, next.length - tail) + now.slice(end), before);
	}

	function onInput(): void {
		applyText();
	}

	/** Whether an IME composition is open in the title (`compositionstart` to `compositionend`). */
	let composing = false;
	/** While a composition holds the DOM back from a change made elsewhere: the title the DOM shows; null otherwise. */
	let picture: string | null = null;

	function onCompositionStart(): void {
		composing = true;
	}

	/** `compositionend`, and a blur that leaves a composition open (the browser may send no `compositionend` then): the
	 * composed text's last read, then the title drawn as it stands when a change made elsewhere was held back. */
	function onCompositionEnd(): void {
		if (!composing) return;
		applyText();
		composing = false;
		const shown = picture;
		picture = null;
		if (shown !== null) onTitleChange();
	}

	// Keep the DOM text equal to the shared title. `observe` reports blocks only, so the title's own
	// `Y.Text` is watched directly — from the moment this component comes into being, not from the first
	// effect flush, so no change slips through. A change equal to what the DOM shows (this component's own
	// plain typing) leaves the DOM alone.
	// Deliberately bound to the initial `model` (one editor per page; see Block.svelte).
	// svelte-ignore state_referenced_locally
	const titleText = model.doc.getText('title');
	const onTitleChange = (): void => {
		const node = el;
		if (node === null) return;
		const next = titleText.toString();
		const current = node.textContent ?? '';
		if (current === next) return;
		// as a block's text (`text-sync.ts`): while a composition is open the DOM is the IME's, and redrawing it would
		// lose the composition's node and put its word in twice; the change is stored and drawn once it ends
		if (composing) {
			picture ??= current;
			return;
		}
		const held = holdSelection(node, (at, offset) => offsetOf(node, at, offset));
		node.textContent = next;
		if (held !== null) putSelection(node, held, (offset, start) => (start ? mapStartOffset : mapCaretOffset)(current, next, offset));
	};
	titleText.observe(onTitleChange);
	onDestroy(() => titleText.unobserve(onTitleChange));

	// The element's first content, once it is bound; the handlers and the observer own it from then on.
	$effect(() => {
		const node = el;
		if (node !== null) {
			node.textContent = titleText.toString();
			if (readonly && diff?.mark === 'chg') markText(node, diff.title);
		}
	});
</script>

<h1
	class="page-title"
	class:d-add={diff?.mark === 'add'}
	class:d-chg={diff?.mark === 'chg'}
	title={titleHint}
	bind:this={el}
	data-edit="title"
	data-ph={m.editor_ph_title()}
	contenteditable={readonly ? 'false' : 'plaintext-only'}
	spellcheck="false"
	onbeforeinput={readonly ? undefined : onBeforeInput}
	onkeydown={readonly ? undefined : onKeydown}
	oninput={readonly ? undefined : onInput}
	onpaste={readonly ? undefined : onPaste}
	oncompositionstart={readonly ? undefined : onCompositionStart}
	oncompositionend={readonly ? undefined : onCompositionEnd}
	onfocusout={readonly ? undefined : onCompositionEnd}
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
