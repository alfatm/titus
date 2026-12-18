<script lang="ts">
	import { page } from '$app/state';

	import LivePageView from '#lib/collab/LivePageView.svelte';
</script>

<!-- The route that opens one page: its live document in the editor, keyed by id, so a new id is a new page. -->
{#key page.params.id}
	{#if page.params.id}
		<LivePageView id={page.params.id} hash={page.url.hash} />
	{/if}
{/key}
