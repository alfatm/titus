<!--
	The mark of a row with cells that were not stored, on a board's card or a list's line: an icon, not a colour alone,
	whose popover says each fault in words, the property named, with *Try again* and *Give up*.
-->
<script lang="ts">
	import { CloudAlert } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import type { RowFault } from './view-rows';

	let {
		faults,
		tabbable,
		onretry,
		ongiveup
	}: {
		faults: readonly RowFault[];
		/** Whether the mark is a Tab stop: on the card or the line that is its view's stop. */
		tabbable: boolean;
		onretry: (prop: string) => void;
		ongiveup: (prop: string) => void;
	} = $props();

	let open = $state(false);
</script>

<Popover bind:open>
	<PopoverTrigger>
		{#snippet render({ props })}
			<button
				{...props}
				type="button"
				class="rf"
				tabindex={tabbable ? 0 : -1}
				aria-label={m.db_board_unsaved()}
				title={m.db_board_unsaved()}
				data-row-fault
			>
				<CloudAlert size={15} aria-hidden="true" />
			</button>
		{/snippet}
	</PopoverTrigger>
	<PopoverContent class="row-fault-pop" side="bottom" align="end" sideOffset={4} aria-label={m.db_board_unsaved()}>
		<p class="fh">{m.db_board_unsaved()}</p>
		<ul class="fl">
			{#each faults as f (f.prop)}
				<li data-fault-prop={f.prop}>
					<span class="fn">{f.name}</span>
					<span class="fw">{f.fault}</span>
					<span class="fa">
						<button type="button" aria-label={m.db_board_retry_named({ name: f.name })} onclick={() => onretry(f.prop)}>{m.db_cell_retry()}</button>
						<button
							type="button"
							aria-label={m.db_board_give_up_named({ name: f.name })}
							onclick={() => {
								open = false;
								ongiveup(f.prop);
							}}>{m.db_cell_giveup()}</button
						>
					</span>
				</li>
			{/each}
		</ul>
	</PopoverContent>
</Popover>

<style>
	.rf {
		display: grid;
		place-items: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: var(--bg);
		color: var(--t-red);
		cursor: pointer;
	}

	.rf:hover {
		background: var(--hover);
	}

	:global(.row-fault-pop[data-slot='popover-content']) {
		z-index: 55;
		min-width: 240px;
		max-width: 340px;
		background: var(--bg);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 8px 10px;
		font-size: 14px;
	}

	.fh {
		margin: 0 0 6px;
		font-weight: 600;
	}

	.fl {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 8px;
	}

	.fl li {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.fn {
		font-weight: 500;
	}

	.fw {
		color: var(--muted);
		font-size: 13px;
	}

	.fa {
		display: flex;
		gap: 6px;
		margin-top: 2px;
	}

	.fa button {
		border: 1px solid var(--line);
		border-radius: 5px;
		background: none;
		color: var(--fg);
		padding: 2px 8px;
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.fa button:hover {
		background: var(--hover);
	}
</style>
