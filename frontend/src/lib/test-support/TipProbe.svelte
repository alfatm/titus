<!--
	Test-only. `Tip` around a plain `<button class="probe">`, held at a position the test gives, so a
	browser test can rest the pointer on it and measure where the tip lands against a real rect.
-->
<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import type { TooltipTrigger } from '@ui-sdk/svelte/tooltip';
	import Tip from '#lib/ui/Tip.svelte';

	/** The same props `Tip` passes to its trigger snippet. */
	type TriggerProps = Parameters<NonNullable<ComponentProps<typeof TooltipTrigger>['render']>>[0]['props'];

	let { text, place = 'left:120px;top:120px' }: { text: string; place?: string } = $props();
</script>

{#snippet probe(props: TriggerProps)}
	<button {...props} type="button" class="probe" style={`position:fixed;${place}`}>Tip me</button>
{/snippet}

<Tip {text} trigger={probe} />
