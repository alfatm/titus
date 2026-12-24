<script lang="ts">
	import { goto } from '$app/navigation';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { onMount } from 'svelte';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { RECENT_READ } from '#lib/shell/side-sections.svelte';

	const queryClient = useQueryClient();

	// The same tree query the sidebar reads: this column only needs to know whether any page stands.
	const tree = createQuery(() => api.pagesservice.tree.queryOptions());
	const hasPages = $derived((tree.data ?? []).length > 0);

	/** True while `/` looks for the member's latest Recent page and while it opens it: the column shows nothing
	 * then, so it never flashes before the page. False once Recent answered with no page, or failed. */
	let opening = $state(true);

	/** The member's latest Recent page (D-033), read from the server now — never the cached answer, which may
	 * still hold a page trashed a moment ago — under the sidebar's key, so the sidebar's Recent is refreshed by
	 * the same answer. Null when Recent is empty or the read failed. */
	async function latestRecentPage(): Promise<string | null> {
		try {
			const recent = await queryClient.fetchQuery({
				...api.recentservice.list.queryOptions({ limit: RECENT_READ }),
				staleTime: 0
			});
			return recent[0]?.page.id ?? null;
		} catch {
			return null;
		}
	}

	// D-033: `/` opens the member's latest Recent page in its own place — a replace, so Back never comes back here
	// to be sent on again. A member who left before the answer is not pulled back by it.
	onMount(() => {
		let left = false;
		void latestRecentPage().then((id) => {
			if (left) return;
			if (id === null) {
				opening = false;
				return;
			}
			void goto(`/p/${id}`, { replaceState: true });
		});
		return () => {
			left = true;
		};
	});
</script>

<!-- `/` opens the member's latest Recent page (D-033); only with none — never opened one, or Recent failed — does
     offidia's reading column stand, answering the tree query the way the sidebar does: nothing while the
     answer is on its way, the failure and a way back when it failed, and the point at the tree once pages
     stand; with none yet, it says so. -->
<article class="page">
	{#if opening}
		<!-- Finding the latest Recent page, or opening it: a column painted now would flash before the page. -->
	{:else if tree.isPending}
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
