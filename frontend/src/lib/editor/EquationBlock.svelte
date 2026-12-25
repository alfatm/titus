<!--
	An equation block (D-040, offidia's `.eq`): the block's plain text is its TeX, drawn as a displayed formula (the same
	shadow root an equation inside text draws in, `drawMath`), centred, scrolling sideways when too wide. Before the
	library has loaded the source shows, muted; a formula that does not parse shows its source in the danger colour, the
	reason as its title. In a page that can change it is a button: a click, Enter or Space opens the editor of
	`TexPopover.svelte` over it, as Enter over the selected block does and a new block at once (`openTexBlock`), and the
	block is drawn from the editor's TeX as it is typed, nothing stored until the save; empty, it shows a hint. Read-only it is drawn and answers nothing, empty it shows nothing. With `before` (the history's
	preview) a changed equation stands struck as it was and marked as it is, each whole.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import { drawMath, openBlockTex, setTexBlockOpener } from './math-chip';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';
	import { getEditorNav } from './nav';

	let {
		model,
		undo,
		id,
		tex,
		readonly = false,
		before
	}: {
		model: PageModel;
		undo: PageUndo;
		id: string;
		/** The block's text: its TeX. */
		tex: string;
		readonly?: boolean;
		/** The TeX in the version before (the history's preview); absent, nothing is marked. */
		before?: string;
	} = $props();

	const nav = getEditorNav();
	let box = $state<HTMLElement | null>(null);
	/** The TeX in the editor open over this block, as it is typed; null while none is open. */
	let draft = $state<string | null>(null);
	/** What the block draws: the editor's TeX while it is open, else the stored one. */
	const shown = $derived(draft ?? tex);

	/** The editor over this block, opening on what the block holds now; false read-only or when none is mounted. */
	function open(): boolean {
		const el = box;
		if (readonly || el === null || !el.isConnected) return false;
		const text = model.block(id)?.text ?? '';
		const block = { model, undo, nav, id };
		return openBlockTex({ block, tex: text, anchor: el.getBoundingClientRect(), draft: (next) => (draft = next) });
	}

	// One component per drawn block: `readonly` and `id` do not change while it is mounted.
	// svelte-ignore state_referenced_locally
	if (!readonly) onDestroy(setTexBlockOpener(id, open));

	function onKeydown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' && event.key !== ' ') return;
		event.preventDefault();
		event.stopPropagation();
		open();
	}

	/** `node` drawn as the displayed formula `source`: its light text the TeX, the MathML in its shadow root. */
	function formula(node: HTMLElement, source: string): { update: (next: string) => void } {
		const draw = (next: string): void => {
			node.textContent = next;
			drawMath(node, true);
		};
		draw(source);
		return { update: draw };
	}
</script>

{#if readonly}
	<div class="eq" class:empty={tex.trim() === ''} data-eq>
		{#if before !== undefined && before !== tex}
			{#if before.trim() !== ''}<del class="d-del"><span class="tex" use:formula={before}></span></del>{/if}
			{#if tex.trim() !== ''}<ins class="d-ins"><span class="tex" use:formula={tex}></span></ins>{/if}
		{:else if tex.trim() !== ''}
			<span class="tex" use:formula={tex}></span>
		{/if}
	</div>
{:else}
	<div
		bind:this={box}
		class="eq edit"
		class:empty={shown.trim() === ''}
		role="button"
		tabindex="0"
		title={m.equation_block_edit()}
		data-eq
		onclick={open}
		onkeydown={onKeydown}
	>
		{#if shown.trim() === ''}
			{m.equation_block_empty()}
		{:else}
			<span class="tex" use:formula={shown}></span>
		{/if}
	</div>
{/if}

<style>
	/* offidia's `.eq`. */
	.eq {
		flex: 1;
		min-width: 0;
		min-height: 24px;
		padding: 14px 8px;
		border-radius: 6px;
		text-align: center;
		font-size: 1.15em;
		overflow-x: auto;
		overflow-y: hidden;
	}

	.tex {
		display: block;
	}

	.edit {
		cursor: pointer;
	}

	.edit:hover {
		background: var(--hover);
	}

	.edit:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.eq.empty {
		padding: 12px 14px;
		font-size: 14px;
		text-align: left;
		color: var(--faint);
	}

	.edit.empty {
		background: var(--callout);
	}

	.eq del,
	.eq ins {
		display: block;
	}

	@media print {
		.eq {
			overflow: visible;
		}

		.eq.empty {
			display: none;
		}
	}
</style>
