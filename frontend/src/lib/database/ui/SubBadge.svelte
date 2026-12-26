<!--
	A card's sub-items (D-064): `↳ 2/5` and a bar of the share done, or `↳ 5` alone where the database has nothing that
	says done. Said in words to a screen reader and in a title.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';

	let { done, total }: { done: number | null; total: number } = $props();

	const said = $derived(done === null ? m.db_sub_count({ n: total }) : m.db_sub_badge({ done, total }));
</script>

<div class="sb" title={said} data-sub-badge>
	<span class="sr">{said}</span>
	<span aria-hidden="true">{done === null ? `↳ ${total}` : `↳ ${done}/${total}`}</span>
	{#if done !== null}
		<span class="bar" aria-hidden="true"><span class="fill" style:width={`${total === 0 ? 0 : (done / total) * 100}%`}></span></span>
	{/if}
</div>

<style>
	.sb {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--muted);
		font-variant-numeric: tabular-nums;
	}

	.bar {
		flex: 1;
		max-width: 80px;
		height: 4px;
		border-radius: 2px;
		background: var(--line);
		overflow: hidden;
	}

	.fill {
		display: block;
		height: 100%;
		background: var(--accent);
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
