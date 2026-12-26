<!--
	A cell as read (offidia's `renderValue`, db-render.js): options as pills, a status's with its dot; a checkbox's box,
	ticked or not, said in words; people by name; a link for a URL (http, https and mailto as they stand, anything else
	under https, as offidia does, so never a `javascript:`), an e-mail and a phone; a number in its format; a date in
	words; the row's created and edited moments faint; the title after the row's icon, the untitled word faint when it has
	none; a relation's rows by their icons and titles as links to their pages (`data-related-row`: a plain press is the
	owner's to open as it opens a row, Ctrl or a middle press a new tab), a quiet mark while its database is read and a
	fault in words when it cannot be (D-055). A worked-out column that cannot be worked out (a formula's fault, D-057)
	shows a quiet mark, its sentence as its title and its name, never an empty cell that would read as nothing. It reads
	only through the model (`rowValue`, `momentOf`, `shown`) and holds no button: what a press does is the owner's. `wrap`
	lets a long text and many pills break into lines.
-->
<script lang="ts">
	import { Check, TriangleAlert } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { momentOf, rowValue, shown } from '../values';
	import type { Field, Row, Words } from '../types';
	import { fieldName } from './labels';
	import OptionPill from './OptionPill.svelte';

	let { field, row, words, wrap = false }: { field: Field; row: Row; words: Words; wrap?: boolean } = $props();

	/** Why the column shows nothing, when it is worked out and cannot be. */
	const fault = $derived(words.fault?.(field));
	const value = $derived(rowValue(field, row));
	const text = $derived(shown(field, row, words));
	const options = $derived.by(() => {
		const v = value;
		if (v === undefined || !('options' in v)) return [];
		const byId = new Map(field.options.map((o) => [o.id, o]));
		return v.options.flatMap((id) => {
			const o = byId.get(id);
			return o === undefined ? [] : [o];
		});
	});
	const people = $derived(value !== undefined && 'people' in value ? value.people : []);
	/** A relation's rows that show, each with its title and icon. */
	const related = $derived.by(() => {
		const v = value;
		const target = field.target;
		if (v === undefined || !('rows' in v) || target === undefined) return [];
		return v.rows.flatMap((id) => {
			const one = words.row(target, id);
			return one === undefined || one === null ? [] : [{ id, ...one }];
		});
	});
	/** What a relation's cell can show now. */
	const relatedShow = $derived(field.type === 'relation' ? (words.related?.(field) ?? 'ready') : 'ready');
	const relatedFault = $derived.by(() => {
		switch (relatedShow) {
			case 'trashed':
				return m.db_related_trashed();
			case 'refused':
				return m.db_related_refused();
			case 'gone':
				return m.db_related_gone();
			case 'unlinked':
				return m.db_related_unlinked();
			default:
				return null;
		}
	});

	/** Where a URL leads: as it stands for http, https and mailto, else under https (offidia). */
	function urlHref(url: string): string {
		return /^(https?:|mailto:)/i.test(url) ? url : `https://${url}`;
	}

	/** The first letter of a name, for the face beside it. */
	function initial(name: string): string {
		return (Array.from(name.trim())[0] ?? '?').toLocaleUpperCase(words.locale);
	}
</script>

<span class="cv" class:wrap data-cell-value={field.type}>
	{#if fault !== undefined}
		<span class="faint fx-fault" role="img" aria-label={m.db_fx_fault_mark({ fault })} title={fault} data-formula-fault
			><TriangleAlert size={13} aria-hidden="true" /></span
		>
	{:else if field.type === 'title'}
		<span class="tv">
			{#if row.icon !== null}<span class="ic"><IconMark value={row.icon} /></span>{/if}
			{#if row.title === ''}<span class="faint">{words.untitled}</span>{:else}{row.title}{/if}
		</span>
	{:else if field.type === 'checkbox'}
		{@const on = value !== undefined}
		<span class="box" class:on role="img" aria-label={`${fieldName(field)}: ${on ? m.db_checked() : m.db_unchecked()}`}>
			{#if on}<Check size={12} strokeWidth={3} aria-hidden="true" />{/if}
		</span>
	{:else if field.type === 'select' || field.type === 'status' || field.type === 'multi_select'}
		{#if options.length > 0}
			<span class="pills">
				{#each options as o (o.id)}
					<OptionPill name={o.name} color={o.color} group={field.type === 'status' ? (o.group ?? 'todo') : undefined} />
				{/each}
			</span>
		{/if}
	{:else if field.type === 'person' || field.type === 'created_by' || field.type === 'edited_by'}
		{#if people.length > 0}
			<span class="pills people">
				{#each people as id (id)}
					{@const name = words.member(id)}
					<span class="person" data-person={id}
						><span class="pf" aria-hidden="true">{initial(name)}</span><span class="pn">{name}</span></span
					>
				{/each}
			</span>
		{/if}
	{:else if field.type === 'relation'}
		{#if relatedFault !== null}
			<span class="faint fault" data-related-fault={relatedShow}>{relatedFault}</span>
		{:else if relatedShow === 'reading'}
			<span class="faint" role="img" aria-label={m.db_related_reading()} title={m.db_related_reading()} data-related-reading>…</span>
		{:else if related.length > 0}
			<span class="pills rel">
				{#each related as one (one.id)}
					<a class="rel-row" href={`/p/${encodeURIComponent(one.id)}`} data-related-row={one.id}
						>{#if one.icon !== null}<span class="ic"><IconMark value={one.icon} /></span>{/if}{#if one.title === ''}<span class="faint"
								>{words.untitled}</span
							>{:else}{one.title}{/if}</a
					>
				{/each}
			</span>
		{/if}
	{:else if text === ''}
		<!-- no value -->
	{:else if field.type === 'url'}
		<a href={urlHref(text)} target="_blank" rel="noopener noreferrer">{text}</a>
	{:else if field.type === 'email'}
		<a href={`mailto:${text}`}>{text}</a>
	{:else if field.type === 'phone'}
		<a href={`tel:${text.replace(/[^\d+]/g, '')}`}>{text}</a>
	{:else if field.type === 'number'}
		<span class="num">{text}</span>
	{:else if momentOf(field, row) !== undefined}
		<span class="faint">{text}</span>
	{:else}
		<span class="tx">{text}</span>
	{/if}
</span>

<style>
	/* offidia's cell (db-view-table.css, people.css): one line cut with an ellipsis, unless wrapped. */
	.cv {
		display: inline-flex;
		align-items: center;
		min-width: 0;
		max-width: 100%;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		vertical-align: middle;
	}

	.cv > :global(*) {
		min-width: 0;
	}

	.tv,
	.tx,
	a {
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.cv.wrap,
	.cv.wrap .tv,
	.cv.wrap .tx,
	.cv.wrap a {
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.ic {
		display: inline-flex;
		vertical-align: -3px;
		margin-right: 4px;
	}

	.faint {
		color: var(--faint);
	}

	.fx-fault {
		display: inline-flex;
		align-items: center;
	}

	a {
		color: inherit;
		text-decoration: underline;
		text-decoration-color: var(--line);
		text-underline-offset: 2px;
	}

	a:hover {
		text-decoration-color: currentColor;
	}

	.num {
		font-variant-numeric: tabular-nums;
	}

	/* offidia's `.db-rel` (db-prop-types.css): a related row as a quiet chip that links to its page. */
	a.rel-row {
		display: inline-flex;
		align-items: center;
		max-width: 100%;
		border-radius: 3px;
		padding: 0 5px;
		line-height: 20px;
		font-size: 13px;
		background: var(--hover);
		color: var(--fg);
		text-decoration: none;
		white-space: nowrap;
	}

	a.rel-row:hover {
		background: var(--press);
	}

	a.rel-row .ic {
		margin-right: 4px;
		vertical-align: 0;
	}

	/* A box drawn, not an input: the press is the owner's. Ticked, it holds ✓, so its colour is not alone in telling. */
	.box {
		display: inline-grid;
		place-items: center;
		flex: none;
		width: 16px;
		height: 16px;
		border: 1.5px solid var(--muted);
		border-radius: 3px;
		color: var(--bg);
	}

	.box.on {
		background: var(--accent);
		border-color: var(--accent);
	}

	.pills {
		display: inline-flex;
		flex-wrap: nowrap;
		gap: 4px;
		min-width: 0;
	}

	.cv.wrap .pills {
		flex-wrap: wrap;
	}

	.pills.people {
		gap: 4px 10px;
	}

	.person {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
	}

	.pf {
		display: inline-grid;
		place-items: center;
		flex: none;
		width: 20px;
		height: 20px;
		border-radius: 50%;
		font-size: 11px;
		font-weight: 600;
		line-height: 1;
		color: #fff;
		background: var(--t-gray);
		user-select: none;
	}

	.pn {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
