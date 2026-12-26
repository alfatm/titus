<!--
	@component
	A database's feed (D-068, offidia's `feedView`, db-view-feed.js): the rows one under another as posts, each card its
	icon and title, the properties shown that hold something with their names, then its page's text read only
	(`FeedBody`), unless the view hides it. When grouped, each group's heading folds, its cards and its *+ New* after
	them; *+ New* last of all otherwise; the empty view's words as the table's. It shows what it is given and calls back:
	the owner searches, filters, sorts, groups, stores and keeps the bodies. A body is wanted only while its card is
	near the window.

	A press on a card opens its row, one on a link inside its text follows the link. The cards are a feed to a screen
	reader, each an article reached by Tab, Enter opening it; the ⋯ opens the row's menu, as the menu key or Shift+F10
	does. Where no sort stands, a card is dragged by its grip, or moved by ↑ and ↓ on it, within its group. Where rows are
	ticked, a card's checkbox ticks its row (with Shift, the rows between).
-->
<script lang="ts">
	import { ChevronDown, ChevronRight, Ellipsis, GripVertical } from '@lucide/svelte';
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { SvelteSet } from 'svelte/reactivity';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import type { FeedBodies } from '../../feed-bodies.svelte';
	import type { Group } from '../../group';
	import { TITLE, fieldOf } from '../../types';
	import type { Database, Field, Row, View, Words } from '../../types';
	import CellValue from '../CellValue.svelte';
	import { dragRow } from '../drag-order';
	import { groupLabel } from '../group-label';
	import { fieldName } from '../labels';
	import RowFault from '../RowFault.svelte';
	import { scrollerOf } from '../scroller';
	import { faultsOf, holds, rowFields } from '../view-rows';
	import FeedBody from './FeedBody.svelte';

	interface Props {
		database: Database;
		view: View;
		/** Already searched, filtered and sorted. */
		rows: readonly Row[];
		/** `groupRows` of them; empty: not grouped. */
		groups: readonly Group[];
		/** The rows of the database: *No rows match* apart from *No rows yet*. */
		total: number;
		words: Words;
		/** In the trash: nothing changes, rows open. */
		readonly?: boolean;
		/** By row, then property: the fault in words, null while on its way. */
		unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
		/** Group keys. */
		folded: ReadonlySet<string>;
		onfold(key: string, folded: boolean): void;
		/** A row dragged or moved by the keys: its place among the rows, after `after` (null: first). */
		onplace(row: string, after: string | null): void;
		/** A sort stands: a card keeps its place. */
		sorted: boolean;
		/** *+ New*: the owner makes the row and answers its id. */
		onadd(group: Group | null): string | null;
		onopen(row: string): void;
		rowEntries(row: string): MenuEntry[];
		onretry(row: string, prop: string): void;
		ongiveup(row: string, prop: string): void;
		/** The cards' page texts. */
		bodies: FeedBodies;
		/** The rows ticked, by id; with `ontick`, each card has its checkbox. */
		ticked?: ReadonlySet<string>;
		ontick?(row: string, run: boolean): void;
	}

	let {
		database,
		view,
		rows,
		groups,
		total,
		words,
		readonly = false,
		unstored,
		folded,
		onfold,
		onplace,
		sorted,
		onadd,
		onopen,
		rowEntries,
		onretry,
		ongiveup,
		bodies,
		ticked = new Set<string>(),
		ontick
	}: Props = $props();

	let root = $state<HTMLElement | undefined>(undefined);

	const fields = $derived(rowFields(database, view));
	const titleField = $derived(fieldOf(database, TITLE) as Field);
	const groupField = $derived(view.group === undefined ? undefined : fieldOf(database, view.group));
	/** What is drawn: one part a group, or one of all the rows. */
	const parts = $derived<ReadonlyArray<{ group: Group | null; rows: readonly Row[] }>>(groups.length > 0 ? groups.map((group) => ({ group, rows: group.rows })) : [{ group: null, rows }]);
	const movable = $derived(!readonly && !sorted);
	const showBody = $derived(view.noBody !== true);

	// ---- The bodies of the cards near the window ---------------------------------------------------------------------

	/** How far from the window a card's body is read. */
	const NEAR = '600px';
	const near = new SvelteSet<string>();
	let watch: IntersectionObserver | null = null;
	const watched = new Map<Element, string>();

	onMount(() => {
		if (root === undefined) return;
		const scroller = scrollerOf(root);
		const page = scroller === document.scrollingElement || scroller === document.documentElement;
		watch = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					const row = watched.get(entry.target);
					if (row === undefined) continue;
					if (entry.isIntersecting) near.add(row);
					else near.delete(row);
				}
			},
			{ root: page ? null : scroller, rootMargin: `${NEAR} 0px` }
		);
		for (const el of watched.keys()) watch.observe(el);
	});

	onDestroy(() => watch?.disconnect());

	/** Watch a card's coming near the window. */
	function nearing(node: HTMLElement, row: string): { update(next: string): void; destroy(): void } {
		watched.set(node, row);
		watch?.observe(node);
		return {
			update: (next) => {
				watched.set(node, next);
			},
			destroy: () => {
				watched.delete(node);
				watch?.unobserve(node);
				near.delete(row);
			}
		};
	}

	$effect(() => {
		if (!showBody) return;
		for (const row of rows) {
			if (!near.has(row.id)) continue;
			const editedAt = row.editedAt;
			untrack(() => bodies.want(row.id, editedAt));
		}
	});

	// ---- What a card does -----------------------------------------------------------------------------------------------

	function onCardClick(event: MouseEvent, row: string): void {
		if (event.defaultPrevented) return;
		const target = event.target as Element | null;
		// a link inside the page's text follows itself
		if (target?.closest('a[href]') != null) return;
		if (target?.closest('button, input, label') != null) return;
		onopen(row);
	}

	function onCardKey(event: KeyboardEvent, row: string): void {
		if (event.target !== event.currentTarget) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			onopen(row);
			return;
		}
		if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
			event.preventDefault();
			menu(row, event.currentTarget as HTMLElement);
		}
	}

	function menu(row: string, anchor: HTMLElement): void {
		const entries = rowEntries(row);
		if (entries.length > 0) openMenu(anchor, entries);
	}

	/** The cards of a part, as drawn. */
	function cardsOf(part: HTMLElement | null): HTMLElement[] {
		return part === null ? [] : [...part.querySelectorAll<HTMLElement>(':scope > [data-feed-card]')];
	}

	/** A card moved from `from` to `to` among its part's rows: placed after the row then before it. */
	function place(list: readonly Row[], from: number, to: number): void {
		const moved = list[from];
		if (moved === undefined) return;
		const rest = list.filter((_, i) => i !== from);
		const after = to === 0 ? null : (rest[to - 1]?.id ?? null);
		onplace(moved.id, after);
	}

	async function onGripKey(event: KeyboardEvent, list: readonly Row[], i: number): Promise<void> {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		const to = event.key === 'ArrowUp' ? i - 1 : i + 1;
		if (to < 0 || to >= list.length) return;
		const row = list[i].id;
		place(list, i, to);
		await tick();
		root?.querySelector<HTMLElement>(`[data-feed-card="${CSS.escape(row)}"] .grip`)?.focus();
	}

	/** The focus to `row`'s card; false when it is not drawn. */
	export function focusRow(row: string): boolean {
		const card = root?.querySelector<HTMLElement>(`[data-feed-card="${CSS.escape(row)}"]`);
		if (card == null) return false;
		card.focus();
		return true;
	}
</script>

<div class="db-feed" bind:this={root} data-feed>
	{#each parts as part (part.group?.key ?? '')}
		{@const group = part.group}
		{@const open = group === null || !folded.has(group.key)}
		{#if group !== null}
			{@const label = groupLabel(group, groupField, words)}
			<div class="fd-group" data-feed-group={group.key}>
				<button type="button" class="fd-fold" aria-expanded={open} title={open ? m.db_group_fold() : m.db_group_unfold()} onclick={() => onfold(group.key, open)}>
					{#if open}<ChevronDown size={14} aria-hidden="true" />{:else}<ChevronRight size={14} aria-hidden="true" />{/if}
					<span class="fd-gl">{label}</span>
					<span class="fd-gn">{new Intl.NumberFormat(words.locale).format(group.rows.length)}</span>
				</button>
			</div>
		{/if}
		{#if open}
			<div class="fd-list" role="feed" aria-label={group === null ? m.db_feed_label() : groupLabel(group, groupField, words)}>
				{#each part.rows as row, i (row.id)}
					{@const faults = faultsOf(unstored, database, row.id)}
					{@const shown = fields.filter((f) => holds(f, row))}
					{@const isTicked = ticked.has(row.id)}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions: a feed's posts are
					     articles each reached by Tab (the ARIA feed), a press or Enter opening its row -->
					<article
						class="fd-card"
						class:ticked={isTicked}
						tabindex="0"
						aria-posinset={i + 1}
						aria-setsize={part.rows.length}
						aria-label={row.title !== '' ? row.title : m.editor_ph_title()}
						data-feed-card={row.id}
						use:nearing={row.id}
						onclick={(event) => onCardClick(event, row.id)}
						onkeydown={(event) => onCardKey(event, row.id)}
					>
						<div class="fd-head">
							<div class="fd-title"><CellValue field={titleField} {row} {words} wrap /></div>
							{#if faults.length > 0 && !readonly}
								<RowFault {faults} tabbable onretry={(prop) => onretry(row.id, prop)} ongiveup={(prop) => ongiveup(row.id, prop)} />
							{/if}
							{#if ontick !== undefined}
								<input type="checkbox" class="ck" title={m.db_ticks_row()} checked={isTicked} data-tick onclick={(event) => (event.stopPropagation(), ontick?.(row.id, event.shiftKey))} />
							{/if}
							{#if movable}
								<button
									type="button"
									class="ib grip"
									title={m.db_order_drag()}
									aria-label={m.db_order_drag()}
									aria-keyshortcuts="ArrowUp ArrowDown"
									onclick={(event) => event.stopPropagation()}
									onpointerdown={(event) => dragRow(event, i, () => cardsOf(root?.querySelector<HTMLElement>(`[data-feed-card="${CSS.escape(row.id)}"]`)?.parentElement ?? null), (from, to) => place(part.rows, from, to))}
									onkeydown={(event) => void onGripKey(event, part.rows, i)}><GripVertical size={14} aria-hidden="true" /></button
								>
							{/if}
							<button type="button" class="ib menu" aria-label={m.db_row_menu()} title={m.db_row_menu()} onclick={(event) => (event.stopPropagation(), menu(row.id, event.currentTarget))}>
								<Ellipsis size={15} aria-hidden="true" />
							</button>
						</div>
						{#if shown.length > 0}
							<div class="fd-props">
								{#each shown as field (field.id)}
									{@const name = fieldName(field)}
									<div class="fd-prop" data-feed-prop={field.id}>
										<span class="fd-pn">{name}</span>
										<span class="fd-pv"><CellValue {field} {row} {words} wrap /></span>
									</div>
								{/each}
							</div>
						{/if}
						{#if showBody}
							<FeedBody row={row.id} body={bodies.body(row.id)} height={bodies.height(row.id)} onretry={() => bodies.retry(row.id)} onmeasure={(px) => bodies.measured(row.id, px)} />
						{/if}
					</article>
				{/each}
				{#if part.rows.length === 0 && group === null}
					<div class="empty">{total > 0 ? m.db_rows_no_match() : m.db_rows_none()}</div>
				{/if}
			</div>
			{#if !readonly}
				<button type="button" class="fd-add" aria-label={group === null ? m.db_new() : m.db_new_in({ name: groupLabel(group, groupField, words) })} onclick={() => onadd(group)} data-feed-add>+ {m.db_new()}</button>
			{/if}
		{/if}
	{/each}
</div>

<style>
	/* offidia's feed (db-view-feed.css): a column of cards, 760px at most. */
	.db-feed {
		max-width: 760px;
		padding: 12px 0;
		font-size: 14px;
	}

	.fd-group {
		margin: 14px 0 6px;
	}

	.fd-fold {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 2px 4px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--fg);
		font: inherit;
		font-weight: 600;
		cursor: pointer;
	}

	.fd-fold:hover {
		background: var(--hover);
	}

	.fd-gn {
		font-weight: 400;
		color: var(--muted);
	}

	.fd-list {
		display: flex;
		flex-direction: column;
		gap: 14px;
	}

	/* offidia's `.db-fcard`. */
	.fd-card {
		position: relative;
		padding: 14px 18px 10px;
		border: 1px solid var(--line);
		border-radius: 8px;
		background: var(--bg);
		cursor: pointer;
		outline: none;
	}

	.fd-card:hover {
		border-color: var(--muted);
	}

	.fd-card:focus-visible {
		box-shadow: 0 0 0 2px var(--accent);
	}

	.fd-card.ticked {
		background: var(--sel);
	}

	.fd-head {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.fd-title {
		flex: 1;
		min-width: 0;
		font-size: 18px;
		font-weight: 600;
		line-height: 1.3;
	}

	.ib {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 24px;
		height: 24px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.ib:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.ib:focus-visible,
	.fd-fold:focus-visible,
	.fd-add:focus-visible {
		outline: 2px solid var(--accent);
	}

	.grip {
		cursor: grab;
	}

	.menu,
	.grip,
	.ck {
		opacity: 0;
	}

	.fd-card:hover .menu,
	.fd-card:hover .grip,
	.fd-card:hover .ck,
	.fd-card:focus-within .menu,
	.fd-card:focus-within .grip,
	.fd-card:focus-within .ck,
	.fd-card.ticked .ck {
		opacity: 1;
	}

	/* offidia's `.fd-props`: each property's name beside its value, one after another in a line that wraps. */
	.fd-props {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 14px;
		margin-top: 6px;
		font-size: 13px;
	}

	.fd-prop {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.fd-pn {
		color: var(--muted);
	}

	.fd-add {
		margin-top: 8px;
		padding: 4px 8px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		font: inherit;
		cursor: pointer;
	}

	.fd-add:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.empty {
		padding: 12px 4px;
		color: var(--muted);
	}

	.fd-card:global(.drop-before) {
		box-shadow: 0 -2px 0 var(--accent);
	}

	.fd-card:global(.drop-after) {
		box-shadow: 0 2px 0 var(--accent);
	}

	@media print {
		.menu,
		.grip,
		.ck,
		.fd-add {
			display: none;
		}

		.fd-card {
			break-inside: avoid;
		}
	}
</style>
