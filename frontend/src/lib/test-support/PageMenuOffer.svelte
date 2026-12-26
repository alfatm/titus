<!-- One view's offer to the topbar's ⋯, made as the view is drawn and taken back as it goes. -->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import { offerPageMenu } from '#lib/shell/page-menu.svelte';

	let { id }: { id: string } = $props();
	// svelte-ignore state_referenced_locally
	const label = id;
	onDestroy(offerPageMenu(() => [{ label }], 1));
</script>

<p>{id}</p>
