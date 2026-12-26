<!--
	@component
	The blank page's hint (offidia's `renderTplHint`): under the page's one empty line, *This page is empty…* and up to
	five templates, ours first, then *More templates…*, which opens the dialog to fill this page. A stored template is
	written into the page by the server (`fillFromTemplate`); a built-in by its blocks and header. The page's view decides
	when it shows — blank, live, unlocked, not a template — and takes it away at the first character anyone types.

	On a row of a database (`database`) it offers that database's row templates instead (D-060), every one of them and no
	built-in, and nothing when it has none; a pick fills the row's text and the values it has not, by the same call.

	It stands over the page's padding, under its first block, measured again whenever the page's box changes; it never
	takes the caret: a press on it keeps the focus where it was. It is no part of the page on paper.
-->
<script lang="ts">
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { FileText } from '@lucide/svelte';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { rowTemplatesOptions } from '#lib/database/row-templates';
	import { fillWithBuiltin, fillWithTemplate, templatesOptions } from './actions';
	import { BUILTIN_TEMPLATES } from './builtin';
	import { openTemplates } from './templates-dialog.svelte';
	import type { PageNow } from './templates-dialog.svelte';
	import { hintRows, templateRoots } from './templates';
	import type { TemplateRow } from './templates';

	let {
		pageId,
		entry,
		now,
		database
	}: {
		pageId: string;
		entry: HTMLElement;
		now: () => PageNow;
		/** The database the page is a row of: its row templates are offered, not the page templates. */
		database?: string;
	} = $props();

	const client = useQueryClient();
	const templates = createQuery(() => ({ ...templatesOptions(), enabled: database === undefined }));
	const rowTemplates = createQuery(() => ({ ...rowTemplatesOptions(database ?? ''), enabled: database !== undefined }));
	const rows = $derived(
		database === undefined
			? hintRows(templateRoots(templates.data ?? []), BUILTIN_TEMPLATES)
			: (rowTemplates.data ?? []).map((page): TemplateRow => ({ kind: 'ours', page }))
	);
	let busy = $state(false);

	/** Where the hint stands in the page's entry: under the first block, at its left edge; under the page's head on a
	 * page with no block at all. */
	let at = $state<{ top: number; left: number } | null>(null);

	function measure(): void {
		const first = entry.querySelector<HTMLElement>('.blocks .blk') ?? entry.querySelector<HTMLElement>('.page-head');
		if (first === null) {
			at = null;
			return;
		}
		const box = entry.getBoundingClientRect();
		const own = first.getBoundingClientRect();
		at = { top: own.bottom - box.top, left: own.left - box.left };
	}

	$effect(() => {
		measure();
		const page = entry.querySelector('.page') ?? entry;
		const watch = new ResizeObserver(measure);
		watch.observe(page);
		window.addEventListener('resize', measure);
		return () => {
			watch.disconnect();
			window.removeEventListener('resize', measure);
		};
	});

	function label(row: TemplateRow): string {
		if (row.kind === 'builtin') return row.builtin.name();
		return row.page.title === '' ? m.tpl_untitled() : row.page.title;
	}

	async function pick(row: TemplateRow): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			if (row.kind === 'ours') await fillWithTemplate(client, pageId, row.page.id);
			else await fillWithBuiltin(client, pageId, row.builtin, now());
		} finally {
			busy = false;
		}
	}
</script>

{#if at !== null && rows.length > 0}
	<!-- A press anywhere in the hint keeps the caret where it stands: the hint is read and clicked, never typed in. The
	     handlers only hold the focus back; the buttons inside are what the hint offers. -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<div
		class="tpl-hint"
		role="group"
		aria-label={database === undefined ? m.tpl_hint() : m.db_tpl_hint()}
		style:top="{at.top}px"
		style:left="{at.left}px"
		onpointerdown={(event) => event.preventDefault()}
		onmousedown={(event) => event.preventDefault()}
		data-template-hint
	>
		<span class="tpl-hint-text">{database === undefined ? m.tpl_hint() : m.db_tpl_hint()}</span>
		<div class="tpl-chips">
			{#each rows as row (row.kind === 'ours' ? row.page.id : row.builtin.key)}
				<button
					type="button"
					disabled={busy}
					title={row.kind === 'builtin' ? row.builtin.desc() : database === undefined ? m.tpl_ours() : undefined}
					onclick={() => void pick(row)}
				>
					{#if row.kind === 'builtin'}{row.builtin.icon}{:else if drawableIcon(row.page.icon) !== null}<IconMark value={row.page.icon} />{:else}<FileText size={14} />{/if}
					{label(row)}
				</button>
			{/each}
			{#if database === undefined}
				<button type="button" disabled={busy} onclick={() => openTemplates({ kind: 'apply', pageId, now })}>
					{m.tpl_more()}
				</button>
			{/if}
		</div>
	</div>
{/if}

<style>
	/* offidia's `tpl-hint` (page-templates.css): a faint line and quiet chips, standing in the page's padding. */
	.tpl-hint {
		position: absolute;
		right: 24px;
		margin-top: 8px;
		color: var(--faint);
		font-size: 13.5px;
		font-family: var(--font);
		user-select: none;
	}

	.tpl-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 8px;
	}

	.tpl-chips button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 4px 10px;
		font: inherit;
		color: var(--muted);
		background: none;
		border: 1px solid var(--line);
		border-radius: 6px;
		cursor: pointer;
	}

	.tpl-chips button:hover {
		color: var(--fg);
		background: var(--hover);
	}

	.tpl-chips button:disabled {
		opacity: 0.5;
		cursor: default;
	}

	@media print {
		.tpl-hint {
			display: none;
		}
	}
</style>
