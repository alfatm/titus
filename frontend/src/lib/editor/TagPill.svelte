<!--
	A tag as a coloured pill (offidia's `.pill.ptag`, D-047): an option's pill (`OptionPill`, where the colours live), its
	colour from the tag's key (`tagColor`), never from a value a peer stored. The name is text; `children` stands after it
	(the row's `×`).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	import OptionPill from '#lib/database/ui/OptionPill.svelte';
	import { tagColor } from './model/tag';

	let { name, small = false, children }: { name: string; small?: boolean; children?: Snippet } = $props();

	const color = $derived(tagColor(name));
</script>

<OptionPill {name} {color} {small} {children} data-tag-pill />
