<!--
	A version of a database where its view would stand (D-073): its properties (name, type, options) and its views (name,
	kind) as two plain lists, what the version added, removed, renamed or retyped marked against the version before it,
	a view whose own settings changed saying so. Its rows are not shown: each has a history of its own, and a line says
	so. It shows what it is given.
-->
<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { kindLabel, typeLabel } from '#lib/database/ui/labels';
	import type { DiffMark } from '#lib/editor/model/diff';
	import type { DatabaseChanges } from './row-compare';

	let { changes }: { changes: DatabaseChanges } = $props();

	/** A mark said in words, for a screen reader and the tooltip. */
	function said(mark: DiffMark | null): string | undefined {
		if (mark === 'add') return m.history_diff_block_add();
		if (mark === 'del') return m.history_diff_block_del();
		if (mark === 'chg') return m.history_diff_block_chg();
		return undefined;
	}
</script>

<div class="hist-db" data-hist-db>
	<h3>{m.history_db_props()}</h3>
	<ul data-hist-db-props>
		{#each changes.properties as p (p.id)}
			{@const name = p.name === '' ? typeLabel(p.type) : p.name}
			<li class="d-line" data-diff={p.mark ?? undefined} data-hist-prop={p.id} title={said(p.mark)}>
				{#if p.mark !== null}<span class="sr-only">{said(p.mark)}: </span>{/if}
				<b>{name}</b>
				{#if p.wasName !== undefined}<del>{p.wasName === '' ? typeLabel(p.wasType ?? p.type) : p.wasName}</del>{/if}
				<span class="faint">{typeLabel(p.type)}</span>
				{#if p.wasType !== undefined}<del class="faint">{typeLabel(p.wasType)}</del>{/if}
				{#if p.options.length > 0}
					<span class="opts">
						{#each p.options as o (o.id)}
							{#if o.mark === 'add'}<ins>{o.name}</ins>{:else if o.mark === 'del'}<del>{o.name}</del>{:else}<span>{o.name}</span>{/if}
						{/each}
					</span>
				{/if}
			</li>
		{/each}
	</ul>
	<h3>{m.history_db_views()}</h3>
	<ul data-hist-db-views>
		{#each changes.views as v (v.id)}
			<li class="d-line" data-diff={v.mark ?? undefined} data-hist-view={v.id} title={said(v.mark)}>
				{#if v.mark !== null}<span class="sr-only">{said(v.mark)}: </span>{/if}
				<b>{v.name === '' ? kindLabel(v.kind) : v.name}</b>
				{#if v.wasName !== undefined}<del>{v.wasName === '' ? kindLabel(v.wasKind ?? v.kind) : v.wasName}</del>{/if}
				<span class="faint">{kindLabel(v.kind)}</span>
				{#if v.wasKind !== undefined}<del class="faint">{kindLabel(v.wasKind)}</del>{/if}
				{#if v.settings}<em class="faint" data-hist-view-settings>{m.history_db_view_settings()}</em>{/if}
			</li>
		{:else}
			<li class="faint">{m.history_db_no_views()}</li>
		{/each}
	</ul>
	<p class="faint" data-hist-db-rows>{m.history_db_rows()}</p>
</div>

<style>
	.hist-db {
		font-size: 14px;
		color: var(--fg);
	}

	h3 {
		margin: 16px 0 6px;
		font-size: 13px;
		font-weight: 600;
		color: var(--muted);
	}

	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 8px;
		padding: 4px 8px;
		border-radius: 4px;
	}

	.opts {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 4px;
	}

	.opts > * {
		padding: 0 6px;
		border-radius: 4px;
		background: var(--hover);
	}

	.faint {
		color: var(--faint);
	}

	em {
		font-style: normal;
	}

	ins {
		color: inherit;
		text-decoration: none;
		box-shadow: inset 0 -2px 0 var(--diff-add);
	}

	del {
		text-decoration: line-through;
		text-decoration-color: var(--diff-del);
		text-decoration-thickness: 2px;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
