<!--
	Test-only. The sidebar's page tree under a `QueryClientProvider`, inside a 240px column — the frame a
	browser test mounts with plain Svelte, where the tree's rows get a real width to lay out in.
-->
<script lang="ts">
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import type { QueryClient } from '@tanstack/svelte-query';
	import PageTree from '#lib/shell/PageTree.svelte';

	let { client }: { client: QueryClient } = $props();
</script>

<div style="width: 240px">
	<QueryClientProvider {client}>
		<PageTree />
	</QueryClientProvider>
</div>
