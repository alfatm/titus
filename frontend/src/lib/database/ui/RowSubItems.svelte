<!--
	A row's place in its tree on its own page (D-064), under its properties, while sub-items are on: the parents above it
	as a path, root first, then its sub-items with how many are done, each a link to its page marked done or not (no mark
	where the database has nothing that says done), and *+ Add sub-item*, which makes one last among them. Nothing shows
	while the database's rows are being read; a row with neither parents nor sub-items shows only *+ Add sub-item*.
-->
<script lang="ts">
	import { Check, Circle, CornerDownRight, Plus } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { ancestors, doneOf, isDone } from '../sub-items';
	import type { Tree } from '../sub-items';
	import type { Field, Row } from '../types';

	let {
		row,
		tree,
		rows,
		done,
		untitled,
		onadd = null
	}: {
		/** The row whose page this is. */
		row: string;
		tree: Tree;
		/** The database's rows, by id. */
		rows: ReadonlyMap<string, Row>;
		/** What says a row is done; undefined: nothing does, and only the count is said. */
		done: Field | undefined;
		untitled: string;
		/** *+ Add sub-item*; null: nothing can be made here. */
		onadd?: (() => void) | null;
	} = $props();

	const path = $derived(
		ancestors(tree, row)
			.reverse()
			.map((id) => rows.get(id))
			.filter((one): one is Row => one !== undefined)
	);
	const children = $derived((tree.children.get(row) ?? []).map((id) => rows.get(id)).filter((one): one is Row => one !== undefined));
	const count = $derived(doneOf(children, done));
	const line = $derived.by(() => {
		if (count.done === null) return m.db_sub_count({ n: count.total });
		const pct = count.total === 0 ? 0 : Math.round((count.done / count.total) * 100);
		return m.db_sub_done_line({ done: count.done, total: count.total, pct });
	});
</script>

{#snippet link(one: Row)}
	<a class="rl" href={`/p/${encodeURIComponent(one.id)}`} data-sub-link={one.id}
		>{#if one.icon !== null}<span class="ic"><IconMark value={one.icon} /></span>{/if}{#if one.title === ''}<span class="faint">{untitled}</span
			>{:else}{one.title}{/if}</a
	>
{/snippet}

<section class="subs" aria-label={m.db_sub_title()} data-row-subs>
	{#if path.length > 0}
		<nav class="path" aria-label={m.db_sub_path()} data-sub-path>
			{#each path as one, i (one.id)}
				{#if i > 0}<span class="sep" aria-hidden="true">/</span>{/if}
				{@render link(one)}
			{/each}
		</nav>
	{/if}
	{#if children.length > 0}
		<div class="head" data-sub-done>{line}</div>
		<ul class="kids">
			{#each children as one (one.id)}
				{@const finished = done !== undefined && isDone(done, one.values.get(done.id))}
				<li data-sub-child={one.id} data-done={finished ? '' : undefined}>
					{#if done !== undefined}
						<span class="mk" class:on={finished} role="img" aria-label={finished ? m.db_sub_done_mark() : m.db_sub_open_mark()}>
							{#if finished}<Check size={12} aria-hidden="true" />{:else}<Circle size={12} aria-hidden="true" />{/if}
						</span>
					{:else}
						<CornerDownRight size={13} aria-hidden="true" class="faint" />
					{/if}
					{@render link(one)}
				</li>
			{/each}
		</ul>
	{/if}
	{#if onadd !== null}
		<button type="button" class="add" onclick={() => onadd?.()} data-sub-add-page>
			<Plus size={14} aria-hidden="true" />{m.db_sub_add()}
		</button>
	{/if}
</section>

<style>
	.subs {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 4px 0 12px;
		font-size: 14px;
	}

	.path {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		color: var(--muted);
	}

	.sep {
		color: var(--faint);
		padding: 0 2px;
	}

	.head {
		color: var(--muted);
		font-size: 13px;
		font-variant-numeric: tabular-nums;
	}

	.kids {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.kids li {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.mk {
		display: grid;
		place-items: center;
		width: 16px;
		height: 16px;
		border-radius: 50%;
		color: var(--faint);
	}

	.mk.on {
		background: var(--accent);
		color: var(--bg);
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

	.add {
		align-self: flex-start;
		display: inline-flex;
		align-items: center;
		gap: 4px;
		padding: 2px 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.add:hover {
		background: var(--hover);
		color: var(--fg);
	}
</style>
