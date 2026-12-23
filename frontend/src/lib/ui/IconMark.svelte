<script lang="ts">
	import type { Component } from 'svelte';
	import { loadIcon, parseIcon } from './page-icon';

	let { value, size = 16 }: { value: string | null; size?: number } = $props();
	const ref = $derived(value === null ? null : parseIcon(value));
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
{:else if value}
	{value}
{/if}

<style>
	.icon-mark {
		display: inline-flex;
		vertical-align: middle;
		flex: none;
	}
</style>
