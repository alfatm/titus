<!--
	What a row still waits for, on its own page (D-065), under its properties: *Blocked by* and each row it waits for
	that is not done, as a link to its page. The owner draws it only while there is such a row.
-->
<script lang="ts">
	import { Ban } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import type { Row } from '../types';

	let { rows, untitled }: { rows: readonly Row[]; untitled: string } = $props();
</script>

<section class="blocked" aria-label={m.db_dep_waiting()} data-row-blocked>
	<span class="k"><Ban size={13} aria-hidden="true" />{m.db_dep_waiting()}</span>
	<span class="v">
		{#each rows as one (one.id)}
			<a class="rl" href={`/p/${encodeURIComponent(one.id)}`} data-blocked-link={one.id}
				>{#if one.icon !== null}<span class="ic"><IconMark value={one.icon} /></span>{/if}{#if one.title === ''}<span class="faint">{untitled}</span
					>{:else}{one.title}{/if}</a
			>
		{/each}
	</span>
</section>

<style>
	.blocked {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 6px;
		margin: 4px 0 12px;
		font-size: 14px;
	}

	.k {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		color: var(--danger);
		font-size: 13px;
	}

	.v {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
		min-width: 0;
	}

	a.rl {
		display: inline-flex;
		align-items: center;
		max-width: 100%;
		border-radius: 3px;
		padding: 0 4px;
		line-height: 22px;
		color: inherit;
		text-decoration: none;
		overflow-wrap: anywhere;
	}

	a.rl:hover {
		background: var(--press);
	}

	.ic {
		margin-right: 4px;
	}

	.faint {
		color: var(--faint);
	}
</style>
