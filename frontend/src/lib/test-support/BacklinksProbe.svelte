<!--
	Test-only. The backlinks bar of one page under a `QueryClientProvider`: *Backlinks N* inside a `.page-tools` box
	(the hover row it stands in) and the list in a box of its own, the frame a browser test mounts with plain Svelte.
-->
<script lang="ts">
	import { QueryClientProvider } from '@tanstack/svelte-query';
	import type { QueryClient } from '@tanstack/svelte-query';
	import BacklinksList from '#lib/collab/BacklinksList.svelte';
	import BacklinksTool from '#lib/collab/BacklinksTool.svelte';

	let { client, id }: { client: QueryClient; id: string } = $props();
</script>

<QueryClientProvider {client}>
	<div class="probe" data-id={id}>
		<div class="page-tools"><BacklinksTool {id} /></div>
		<div class="list"><BacklinksList {id} /></div>
	</div>
</QueryClientProvider>
