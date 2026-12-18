<!--
	@component
	offidia's `hoverTip` (ui-dialog.js:52-78) on the SDK's Tooltip: the dark tip that opens after the
	pointer rests on the trigger for 400ms, centred under it (above when there is no room below, 8px
	from the window's edges), and walks at once at a press, a key or the wheel anywhere. A touch
	never opens it — the SDK's own rule. `trigger` renders the caller's own element with the trigger
	props spread on, so the trigger keeps its place and look in the caller's scoped style.
-->
<script lang="ts">
	import { Tooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/svelte/tooltip';
	import type { ComponentProps, Snippet } from 'svelte';

	/** What `TooltipTrigger` hands its `render` snippet to spread. */
	type TriggerProps = Parameters<NonNullable<ComponentProps<typeof TooltipTrigger>['render']>>[0]['props'];

	let { text, trigger }: { text: string; trigger: Snippet<[TriggerProps]> } = $props();

	let open = $state(false);

	// offidia hangs `hideTip` on the window for the life of one tip (ui-dialog.js:74): the first
	// press, key or wheel anywhere, wherever it lands, walks the tip at once.
	$effect(() => {
		if (!open) return;
		const hide = (): void => {
			open = false;
		};
		window.addEventListener('pointerdown', hide, { capture: true });
		window.addEventListener('keydown', hide, { capture: true });
		window.addEventListener('wheel', hide, { capture: true });
		return () => {
			window.removeEventListener('pointerdown', hide, { capture: true });
			window.removeEventListener('keydown', hide, { capture: true });
			window.removeEventListener('wheel', hide, { capture: true });
		};
	});
</script>

<Tooltip bind:open delay={400} closeDelay={0}>
	<TooltipTrigger>
		{#snippet render({ props })}
			{@render trigger(props)}
		{/snippet}
	</TooltipTrigger>
	<TooltipContent class="hint-tip" side="bottom" align="center" sideOffset={8} collisionPadding={8}>
		{text}
	</TooltipContent>
</Tooltip>
