<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';

	// The same tree query the sidebar reads: this column only needs to know whether any page stands.
	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	const hasPages = $derived((tree.data ?? []).length > 0);
</script>

<!-- offidia's reading column: it answers the tree query the same way the sidebar does — nothing while the
     answer is on its way, the failure and a way back when it failed, and the point at the tree once pages
     stand; with none yet, it says so. -->
<article class="page">
	{#if tree.isPending}
		<!-- The answer is still on its way: a column that promised pages it does not have yet is a lie. -->
	{:else if tree.isError}
		<p class="empty">{m.tree_load_failed()}</p>
		<button class="retry" type="button" onclick={() => void tree.refetch()}>{m.session_try_again()}</button>
	{:else if hasPages}
		<p class="empty">{m.home_pick_page()}</p>
	{:else}
		<p class="empty">{m.shell_pages_empty()}</p>
	{/if}
</article>

<style>
	.page {
		max-width: 780px;
		margin: 0 auto;
		padding: 64px 72px;
	}

	/* offidia's empty state: the tone of a line that names nothing to click, centred in the column it belongs to. */
	.empty {
		padding: 16px 8px;
		color: var(--faint);
		font-size: 13.5px;
		text-align: center;
		line-height: 1.6;
	}

	/* The way back from a failed answer: a small button under the line it answers for, centred alike. */
	.retry {
		display: block;
		margin: 0 auto;
		padding: 2px 10px;
		font: inherit;
		font-size: 13.5px;
		color: var(--fg);
		background: var(--hover);
		border: 0;
		border-radius: 5px;
		cursor: pointer;
	}

	.retry:hover {
		background: var(--press);
	}
</style>
