<!--
	Test-only. The search dialog under a `QueryClientProvider`, mounted by a browser test with plain
	Svelte. The dialog portals its own backdrop and content to the document, so it needs no frame of
	its own; the cache must exist, though, for the tree and search queries.
-->
<script lang="ts">
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import type { QueryClient } from '@tanstack/svelte-query';
	import SearchDialog from '#lib/search/SearchDialog.svelte';

	let { client }: { client: QueryClient } = $props();
</script>

<QueryClientProvider {client}>
	<SearchDialog />
</QueryClientProvider>
