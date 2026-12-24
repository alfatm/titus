<!--
	*Backlinks N* in the hover row above the title, as offidia's `blToolButton` (backlinks.js:36-40): N the pages that
	link here (D-034), shown only while this page's list stands folded and some page links here. A click opens the list
	under the title, whose head the button then becomes (`BacklinksList.svelte`).
-->
<script lang="ts">
	import { ArrowDownLeft, ChevronRight } from '@lucide/svelte';
	import { createQuery } from '@tanstack/svelte-query';

	import * as m from '#lib/paraglide/messages.js';
	import { backlinksOpen, backlinksOptions } from './backlinks.svelte';

	let { id }: { id: string } = $props();

	const query = createQuery(() => backlinksOptions(id));
	const pages = $derived(query.data?.pages ?? 0);
</script>

{#if !backlinksOpen.has(id) && pages > 0}
	<button type="button" class="bl-tool" title={m.backlinks_title()} onclick={() => backlinksOpen.add(id)}>
		<span class="bl-ic"><ArrowDownLeft size={14} /></span>{m.backlinks_count({ count: pages })}<span class="bl-tw"><ChevronRight size={14} /></span>
	</button>
{/if}

<style>
	/* offidia's main.css:50-51: .45em from the arrow to the label, 2px from the label to the chevron. The button wears
	   the row's look (`PageIcon.svelte`), whose own .45em gap is the first and is taken back from the second. */
	.bl-ic {
		display: inline-flex;
	}

	.bl-tw {
		display: inline-flex;
		margin-left: calc(2px - 0.45em);
	}
</style>
