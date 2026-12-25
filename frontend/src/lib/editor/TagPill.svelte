<!--
	A tag as a coloured pill (offidia's `.pill.ptag`, D-047): its ground the tag's colour, mixed into the page's ground,
	so the dark theme needs nothing of its own. The colour comes from the tag's key (`tagColor`), never from a value a
	peer stored. The name is text; `children` stands after it (the row's `×`).
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	import { tagColor } from './model/tag';

	let { name, small = false, children }: { name: string; small?: boolean; children?: Snippet } = $props();

	const color = $derived(tagColor(name));
</script>

<span class="pill" class:small data-c={color} data-tag-pill>{name}{@render children?.()}</span>

<style>
	.pill {
		--pc: var(--faint);
		display: inline-flex;
		align-items: center;
		border-radius: 3px;
		padding: 0 6px;
		font-size: 14px;
		line-height: 22px;
		white-space: nowrap;
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		vertical-align: middle;
		color: var(--fg);
		background: color-mix(in srgb, var(--pc) 24%, var(--bg));
	}

	.pill.small {
		font-size: 12px;
		line-height: 18px;
	}

	.pill[data-c='brown'] {
		--pc: var(--t-brown);
	}
	.pill[data-c='orange'] {
		--pc: var(--t-orange);
	}
	.pill[data-c='yellow'] {
		--pc: var(--t-yellow);
	}
	.pill[data-c='green'] {
		--pc: var(--t-green);
	}
	.pill[data-c='blue'] {
		--pc: var(--t-blue);
	}
	.pill[data-c='purple'] {
		--pc: var(--t-purple);
	}
	.pill[data-c='pink'] {
		--pc: var(--t-pink);
	}
	.pill[data-c='red'] {
		--pc: var(--t-red);
	}
</style>
