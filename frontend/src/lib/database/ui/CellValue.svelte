<!--
	A cell as read (offidia's `renderValue`, db-render.js): options as pills, a status's with its dot; a checkbox's box,
	ticked or not, said in words; people by name; a link for a URL (http, https and mailto as they stand, anything else
	under https, as offidia does, so never a `javascript:`), an e-mail and a phone; a number in its format; a date in
	words; the row's created and edited moments and its number faint; the title after the row's icon, the untitled word faint when it has
	none, and a mark after it when the row waits for rows not done (D-065), naming them; a relation's rows by their icons and titles as links to their pages (`data-related-row`: a plain press is the
	owner's to open as it opens a row, Ctrl or a middle press a new tab), a quiet mark while its database is read and a
	fault in words when it cannot be (D-055). A worked-out column that cannot be worked out (a formula's or a rollup's
	fault, D-057, D-061) shows a quiet mark, its sentence as its title and its name, never an empty cell that would read as nothing. A row's files (D-059) show as links: a picture as its thumbnail of the line's
	height, its name where it fails to load, any other file as its mark and name. A press on a picture opens the viewer over
	the value's pictures here; another file is the browser's, a download or a new tab. It reads only through the model
	(`rowValue`, `momentOf`, `shown`) and holds no button but those of the uploads into the cell (`rowFiles`) and a button
	property's own (D-071, `rowButtons`): what a press does is the owner's. `wrap` lets a long text and many pills break
	into lines.
-->
<script lang="ts">
	import { Ban, Check, FileArchive, FileImage, FileMusic, FilePlay, FileSpreadsheet, FileText, File as FileMark, Link, Presentation, TriangleAlert } from '@lucide/svelte';
	import { SvelteSet } from 'svelte/reactivity';

	import type { FileShape } from '#lib/editor/media/files';
	import { openPictures } from '#lib/editor/media/open-lightbox';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { momentOf, rowValue, shown } from '../values';
	import type { Field, Row, Words } from '../types';
	import { filesShown } from '../files';
	import ButtonCell from './ButtonCell.svelte';
	import FileUploadMarks from './FileUploadMarks.svelte';
	import { rowFiles } from './files-context';
	import { fieldName, madeAs } from './labels';
	import OptionPill from './OptionPill.svelte';

	let { field, row, words, wrap = false }: { field: Field; row: Row; words: Words; wrap?: boolean } = $props();

	/** Why the column shows nothing, when it is worked out and cannot be. */
	const fault = $derived(words.fault?.(field));
	const value = $derived(rowValue(field, row));
	/** What the row still waits for (D-065): a mark beside its title, naming them. */
	const blockers = $derived(field.type === 'title' ? (words.blockers?.(row) ?? []) : []);
	const blockedWords = $derived(blockers.length === 0 ? '' : m.db_dep_blocked({ items: blockers.join(', ') }));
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

	/** A file's mark by its look (offidia's `fileIcon`, as a file block has it). */
	const FILE_ICON: Record<FileShape, typeof FileText> = {
		pdf: FileText,
		video: FilePlay,
		audio: FileMusic,
		archive: FileArchive,
		sheet: FileSpreadsheet,
		slides: Presentation,
		doc: FileText,
		image: FileImage,
		other: FileMark
	};
	const files = $derived(value !== undefined && 'files' in value ? filesShown(value.files) : []);
	/** The thumbnails that failed to load, by address: their names show instead. */
	const broken = new SvelteSet<string>();
	const owner = rowFiles();
	const uploading = $derived(field.type === 'files' && owner !== undefined ? owner.uploads.of(row.id, field.id) : []);

	/** A plain press on a picture opens the viewer over the value's pictures, from that one; with Ctrl, Shift or a middle
	 * press the link is the browser's. */
	function openPicture(event: MouseEvent): void {
		if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		const link = event.target instanceof Element ? event.target.closest<HTMLElement>('a[data-file-picture]') : null;
		if (link === null) return;
		event.preventDefault();
		const pictures = files.flatMap((f) => (f.picture && f.url !== undefined && !broken.has(f.url) ? [{ src: f.url, name: f.name, at: f.at }] : []));
		const at = pictures.findIndex((p) => String(p.at) === link.dataset.cellFile);
		openPictures(pictures, Math.max(0, at));
	}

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
		<span
			class="faint fx-fault"
			role="img"
			aria-label={madeAs(field) === 'rollup' ? m.db_rollup_fault_mark({ fault }) : m.db_fx_fault_mark({ fault })}
			title={fault}
			data-formula-fault
			><TriangleAlert size={13} aria-hidden="true" /></span
		>
	{:else if field.type === 'button'}
		<ButtonCell {field} {row} />
	{:else if field.type === 'title'}
		<!-- no blank between the parts: a wrapping cell keeps its blanks, and would show one before the title -->
		<span class="tv"
			>{#if row.icon !== null}<span class="ic"><IconMark value={row.icon} /></span>{/if}{#if row.title === ''}<span class="faint"
					>{words.untitled}</span
				>{:else}{row.title}{/if}</span
		>{#if blockers.length > 0}<span class="blocked" role="img" aria-label={blockedWords} title={blockedWords} data-blocked
				><Ban size={12} aria-hidden="true" /></span
			>{/if}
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
	{:else if field.type === 'files'}
		{#if files.length > 0}
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions: the links inside take the keys -->
			<span class="pills files" data-cell-files onclick={openPicture}>
				{#each files as f (f.at)}
					{@const Icon = f.link && !f.picture ? Link : FILE_ICON[f.shape]}
					{#if f.url === undefined}
						<span class="file"><Icon size={13} aria-hidden="true" /><span class="fn">{f.name}</span></span>
					{:else if f.picture && !broken.has(f.url)}
						<a class="file pic" href={f.url} target="_blank" rel="noopener noreferrer" title={f.name} data-cell-file={f.at} data-file-picture
							><img src={f.url} alt={f.name} loading="lazy" referrerpolicy="no-referrer" draggable="false" onerror={() => broken.add(f.url ?? '')} /></a
						>
					{:else if f.link}
						<a class="file" href={f.url} target="_blank" rel="noopener noreferrer" title={f.name} data-cell-file={f.at}
							><Icon size={13} aria-hidden="true" /><span class="fn">{f.name}</span></a
						>
					{:else}
						<a class="file" href={f.url} download={f.name} title={f.name} data-cell-file={f.at}
							><Icon size={13} aria-hidden="true" /><span class="fn">{f.name}</span></a
						>
					{/if}
				{/each}
			</span>
		{/if}
		{#if uploading.length > 0 && owner !== undefined}
			<span class="pills"><FileUploadMarks list={uploading} uploads={owner.uploads} compact /></span>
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
	{:else if field.type === 'row_number'}
		<span class="num faint">{text}</span>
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

	.blocked {
		flex: none;
		display: inline-flex;
		margin-left: 5px;
		color: var(--danger);
		cursor: help;
		vertical-align: -1px;
	}

	.ic {
		display: inline-flex;
		margin-right: 6px;
	}

	/* An emoji is text and stands on the title's line; a drawn mark is a box with no line of its own. */
	.ic:has(:global(.icon-mark)) {
		vertical-align: -3px;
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

	/* offidia's `.db-file` (db-prop-types.css): a file as a quiet chip, a picture as its thumbnail of the line's
	 * height. */
	a.file,
	span.file {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		flex: none;
		max-width: 180px;
		border-radius: 3px;
		padding: 0 5px;
		line-height: 20px;
		font-size: 13px;
		background: var(--hover);
		color: var(--fg);
		text-decoration: none;
		white-space: nowrap;
	}

	a.file:hover {
		background: var(--press);
	}

	.fn {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	a.file.pic {
		padding: 0;
		background: none;
	}

	a.file.pic img {
		display: block;
		height: 22px;
		max-width: 60px;
		object-fit: cover;
		border-radius: 3px;
		box-shadow: 0 0 0 1px var(--line);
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
