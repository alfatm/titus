<!-- The route's page as the topbar's ⋯ meets it: each page opened is a view of its own in the last one's place. -->
<script lang="ts">
	import PageMenuOffer from './PageMenuOffer.svelte';

	let id = $state('one');

	export function open(next: string): void {
		id = next;
	}
</script>

{#key id}
	<PageMenuOffer {id} />
{/key}
