<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';

	// The same tree query the sidebar reads: this column only needs to know whether any page stands.
	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	const hasPages = $derived(Array.isArray(tree.data) && tree.data.length > 0);
</script>

<!-- offidia's reading column: with pages it points at the tree in the sidebar, and with none it says so. -->
<article class="page">
	{#if hasPages}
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
</style>
