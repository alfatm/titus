<!--
	The list a `toc` block draws (offidia's `view-toc`, `block-toc-breadcrumb.css`): the page's headings with text,
	h1 to h3, each a link to its block, indented by how far below the shallowest heading it stands. The block
	stores only its type; the list is read from the page's own document whenever a change can touch it, so a
	heading typed, renamed, turned or removed, here or by a peer, shows at once and nothing is written for it.
	In the trash the list is the trashed page's headings; in a version of the history, that version's headings.

	A plain click (or Enter) on an entry shows the heading in this page: the closed folds above it open in one
	undo step (`revealBlock`), and the caret goes to the heading's start. That caret is a departure from
	offidia, which only scrolls: the keyboard and a screen reader land on the heading the member asked for.
	Read-only (the trash, a version) the click only scrolls to the row and flashes it: no fold opens, nothing
	is written, the focus stays on the link; on a locked page the folds above it open for this reader alone (D-039).
	A chord or a middle click is the browser's: the address opens the
	page at the block.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { PageModel } from './model/page';
	import type { PageUndo } from './model/undo';
	import { getEditorNav } from './nav';
	import { revealBlock, showRow } from './reveal';
	import { tocEntries, tocTouched } from './toc';
	import type { TocEntry } from './toc';

	let { model, undo, readonly }: { model: PageModel; undo: PageUndo; readonly: boolean } = $props();

	const nav = getEditorNav();

	// The first list, drawn at once; the block's model stands for its life (a block is drawn under one page).
	// svelte-ignore state_referenced_locally
	let entries: TocEntry[] = $state(tocEntries(model.blocks()));
	let list: HTMLElement | undefined = $state();

	/** Whether two lists show the same: the same ids, levels and texts in the same order. */
	function same(a: readonly TocEntry[], b: readonly TocEntry[]): boolean {
		if (a.length !== b.length) return false;
		return a.every((one, i) => one.id === b[i].id && one.level === b[i].level && one.text === b[i].text);
	}

	$effect(() =>
		model.observe((changed) => {
			if (!tocTouched(model, changed, entries)) return;
			const next = tocEntries(model.blocks());
			if (!same(next, entries)) entries = next;
		})
	);

	/** A plain left click, or Enter on a focused entry (the browser's click): the heading shown in this page. A
	 * chord or a middle click is left to the browser. */
	function onClick(event: MouseEvent, id: string): void {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		const root = list?.closest('.page');
		if (root === null || root === undefined) return;
		if (readonly) {
			if (nav.reveal !== undefined) nav.reveal(id);
			else showRow(root, id);
			return;
		}
		const shown = revealBlock(root, model, undo, id);
		if (shown) nav.focus(id, 0);
	}
</script>

<nav class="toc" aria-label={m.slash_toc()} bind:this={list}>
	{#if entries.length === 0}
		<p class="toc-empty">{m.toc_empty()}</p>
	{:else}
		<ul>
			{#each entries as entry (entry.id)}
				<li style="--lv:{entry.depth}">
					<a href={'/p/' + nav.pageId + '#' + entry.id} onclick={(event) => onClick(event, entry.id)}>{entry.text}</a>
				</li>
			{/each}
		</ul>
	{/if}
</nav>

<style>
	/* offidia's block-toc-breadcrumb.css: muted entries underlined in the line colour, 22px in per level, a ground
	   on hover; each on one line, cut with an ellipsis. */
	.toc {
		flex: 1;
		min-width: 0;
		padding: 2px 0;
	}

	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}

	li {
		padding-left: calc(var(--lv, 0) * 22px);
		min-width: 0;
	}

	a {
		display: block;
		width: fit-content;
		max-width: 100%;
		padding: 2px 4px;
		border-radius: 4px;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		color: var(--muted);
		text-decoration: underline;
		text-decoration-color: var(--line);
		text-underline-offset: 3px;
	}

	a:hover {
		background: var(--hover);
	}

	/* A block that wears a colour: its entries wear it too. */
	:global(.blk[data-fg]) .toc a {
		color: inherit;
	}

	.toc-empty {
		margin: 0;
		padding: 2px 4px;
		color: var(--faint);
	}
</style>
