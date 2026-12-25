<script lang="ts">
	import type { Component } from 'svelte';
	import { drawableIcon, loadIcon, parseIcon } from './page-icon';

	// A stored page icon, drawn only when `drawableIcon` lets it through: a peer's plain word draws
	// nothing, as no icon does. A menu's own text marks (`A`, `¶`) are MenuHost's to draw.
	let { value, size = 16 }: { value: string | null | undefined; size?: number } = $props();
	const shown = $derived(drawableIcon(value));
	const ref = $derived(shown === null ? null : parseIcon(shown));
	let component = $state.raw<Component<{ size?: number; color?: string; strokeWidth?: number }> | null>(null);

	$effect(() => {
		const name = ref?.name;
		component = null;
		let alive = true;
		if (name !== undefined) void loadIcon(name).then((icon) => { if (alive) component = icon; });
		return () => { alive = false; };
	});
</script>

{#if ref !== null}
	<span class="icon-mark" style:width={`${size}px`} style:height={`${size}px`}>
		{#if component}
			{@const Icon = component}
			<Icon {size} color={ref.color === '' ? 'currentColor' : `var(--t-${ref.color})`} strokeWidth={2} />
		{/if}
	</span>
{:else if shown !== null}
	{shown}
{/if}

<style>
	.icon-mark {
		display: inline-flex;
		vertical-align: middle;
		flex: none;
	}
</style>
