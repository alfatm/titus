<!--
	@component
	A block's comment badge (D-035): 💬 and how many comments its open threads hold, in the row's right margin before
	`↩ N`, as offidia's `.cm-badge` stands. A click opens the block's comments at the badge; the press keeps the caret
	where it stands and starts no band, and the popover closing gives the caret, or the block selection, back to where
	it was at the click. Pressing the badge of the popover that stands open closes it. The badge is reached by Tab too:
	Enter or Space opens the comments, and a key closing them gives the focus back to the badge.
-->
<script lang="ts" module>
	/** The block whose popover the last press on its own badge closed; the badge's click then opens nothing. The kit
	 * closes a popover on the press, before any handler of the badge runs, so the popover tells the badge. */
	let pressClosed: string | null = null;

	/** The popover over block `blockId` was closed by a press on that block's badge. */
	export function noteBadgePress(blockId: string): void {
		pressClosed = blockId;
	}
</script>

<script lang="ts">
	import { MessageSquare } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { caretOffset, codeCaretOffset } from './caret';
	import type { Restore } from './model/undo';
	import { getEditorNav } from './nav';
	import { cellCaret } from './table-cell';

	let { blockId, count }: { blockId: string; count: number } = $props();

	const nav = getEditorNav();
	const label = $derived(m.comments_badge({ count }));

	/** Whether this press closed this block's popover: read at the press, spent by the click that follows. */
	let closedNow = false;

	/** Where the caret or the selection stands as the badge is clicked: the block selection, the caret in a cell of
	 * this table, the caret in the block whose editable holds the focus (code measured as code); else nothing. */
	function before(): Restore {
		const selection = nav.selection;
		if (selection !== undefined && selection.active) return { selection: [...selection.ids] };
		const cell = cellCaret(blockId);
		if (cell !== null) return cell;
		const el = document.activeElement;
		if (!(el instanceof HTMLElement) || !el.isContentEditable) return null;
		const row = el.closest<HTMLElement>('.blk[data-id]');
		const id = row?.getAttribute('data-id') ?? null;
		if (id === null || el.getAttribute('data-edit') !== id || nav.el(id) !== el) return null;
		const offset = row?.getAttribute('data-type') === 'code' ? codeCaretOffset(el) : caretOffset(el);
		return { caret: { id, offset } };
	}

	/** The press: whether it closed this block's popover is read now, after the kit's own close ran. */
	function onPointerdown(): void {
		closedNow = pressClosed === blockId;
		pressClosed = null;
	}

	/** No focus moves and no band starts (offidia's `onmousedown`). */
	function onMousedown(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
	}

	/** A click opens the block's comments. One no pointer made (Enter or Space on the badge, which Tab reaches, or a
	 * screen reader's) gives the focus back to the badge as a key closes them, as `↩ N` does. */
	function onClick(event: MouseEvent): void {
		event.stopPropagation();
		if (closedNow) {
			closedNow = false;
			return;
		}
		const badge = event.currentTarget;
		const back = event.detail === 0 && badge instanceof HTMLElement ? badge : undefined;
		nav.comments?.open(blockId, before(), back);
	}
</script>

<button
	type="button"
	class="cm-badge"
	contenteditable="false"
	title={label}
	aria-label={label}
	onpointerdown={onPointerdown}
	onmousedown={onMousedown}
	onclick={onClick}
><MessageSquare size={14} /><span>{count}</span></button>

<style>
	/* offidia's comments.css:6-7,41, as `↩ N` stands beside it: narrow, the number hidden. */
	.cm-badge {
		display: inline-flex;
		align-items: center;
		gap: 3px;
		border: 0;
		background: none;
		color: var(--muted);
		font-size: 12px;
		line-height: 1.4;
		padding: 2px 3px;
		border-radius: 4px;
		cursor: pointer;
		white-space: nowrap;
		user-select: none;
	}

	.cm-badge:hover {
		background: var(--hover);
		color: var(--fg);
	}

	@media (max-width: 760px) {
		.cm-badge {
			padding: 2px 1px;
		}

		.cm-badge span {
			display: none;
		}
	}
</style>
