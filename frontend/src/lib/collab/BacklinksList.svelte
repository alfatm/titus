<!--
	The backlinks list under the title and the last-edited line, as offidia's `renderBacklinks` (backlinks.js:42-49):
	while this page's list stands open, its head — *Backlinks N*, folding it again — then one row per block of another
	page that links here (D-034): the page's icon and title, and the block's text in small type, its dates in words. A row
	is a real link to the block: a plain click opens it in this tab and jumps to the block; a modified or middle click is
	the browser's own.
-->
<script lang="ts">
	import { ArrowDownLeft, ChevronDown, FileText } from '@lucide/svelte';
	import { createQuery } from '@tanstack/svelte-query';

	import { datesInWords } from '#lib/editor/date-text';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { backlinkRows, backlinksOpen, backlinksOptions, openBacklink } from './backlinks.svelte';
	import type { BacklinkRow } from './backlinks.svelte';

	let { id }: { id: string } = $props();

	const query = createQuery(() => backlinksOptions(id));
	const rows = $derived(backlinkRows(query.data));

	/** A plain left click opens the row's block in this tab; anything else — a modifier, another button — is the
	 * browser's (a new tab opens at the block through its hash). */
	function follow(event: MouseEvent, row: BacklinkRow): void {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		openBacklink(row);
	}
</script>

{#if backlinksOpen.has(id) && rows.length > 0}
	<div class="backlinks">
		<button type="button" class="bl-toggle" title={m.backlinks_title()} onclick={() => backlinksOpen.delete(id)}>
			<span class="bl-ic"><ArrowDownLeft size={14} /></span>{m.backlinks_count({ count: query.data?.pages ?? 0 })}<span class="bl-tw"><ChevronDown size={14} /></span>
		</button>
		<div class="bl-list">
			{#each rows as row (`${row.pageId}#${row.blockId}`)}
				<a class="bl" href="/p/{row.pageId}#{row.blockId}" onclick={(event) => follow(event, row)}>
					<span class="bl-i">{#if drawableIcon(row.icon) !== null}<IconMark value={row.icon} />{:else}<FileText size={16} />{/if}</span>
					<span class="bl-t">{row.title === '' ? m.editor_ph_title() : row.title}</span>
					{#if row.text !== ''}<small>{datesInWords(row.text, new Date(), getLocale())}</small>{/if}
				</a>
			{/each}
		</div>
	</div>
{/if}

<style>
	/* offidia's backlinks.css, whole but for the fixed (customize: open) head Titus has no setting for. */
	.backlinks {
		font-family: var(--font); /* the app's own, whatever the page's (D-039) */
		margin: -10px 0 16px;
		font-size: 14px;
	}

	.bl-toggle {
		border: 0;
		background: none;
		color: var(--muted);
		padding: 2px 6px;
		margin-left: -6px;
		border-radius: 4px;
		cursor: pointer;
		display: inline-flex;
		gap: 6px;
		align-items: center;
		font: inherit;
	}

	.bl-toggle:hover {
		background: var(--hover);
	}

	.bl-ic {
		display: inline-flex;
	}

	.bl-tw {
		display: inline-flex;
		font-size: 11px;
		color: var(--faint);
	}

	.bl-list {
		display: flex;
		flex-direction: column;
		margin-top: 4px;
		border-left: 2px solid var(--line);
		padding-left: 6px;
	}

	.bl {
		display: flex;
		gap: 8px;
		align-items: baseline;
		padding: 3px 6px;
		border-radius: 4px;
		color: var(--fg);
		text-decoration: none;
		min-width: 0;
	}

	.bl:hover {
		background: var(--hover);
	}

	.bl .bl-t {
		font-weight: 500;
		border-bottom: 1px solid var(--line);
	}

	.bl small {
		color: var(--faint);
		font-size: 12px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
