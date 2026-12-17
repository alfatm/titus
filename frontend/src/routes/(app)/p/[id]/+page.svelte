<script lang="ts">
	import { page } from '$app/state';
</script>

<!--
	The page's own editor is a later lane, so this route prints nothing: the main area is empty and the address's id is
	all the page says about itself, in the tab.
-->
<svelte:head>
	<title>{page.params.id}</title>
</svelte:head>
