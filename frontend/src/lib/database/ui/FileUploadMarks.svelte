<!--
	The uploads into one cell of a row's files, running or refused in this tab (D-059): a running one a turning mark, its
	name and *Cancel*; a refused one why, *Try again* and ×. In a cell (`compact`) only the marks and the buttons show,
	the words told to a screen reader and on hover.
-->
<script lang="ts">
	import { CircleAlert, Loader, RotateCw, X } from '@lucide/svelte';

	import { fmtBytes } from '#lib/editor/media/files';
	import * as m from '#lib/paraglide/messages.js';
	import type { FileUpload, FileUploads } from '../file-uploads.svelte';

	let { list, uploads, compact = false }: { list: readonly FileUpload[]; uploads: FileUploads; compact?: boolean } = $props();
</script>

{#each list as one (one.id)}
	{#if one.phase === 'uploading'}
		{@const said = m.media_uploading({ name: one.name, size: fmtBytes(one.size) })}
		<span class="up" class:compact role="status" title={said} data-file-uploading>
			<span class="spin" aria-hidden="true"><Loader size={13} /></span>
			<span class={compact ? 'sr-only' : 'nm'}>{said}</span>
			<button type="button" class="b" aria-label={m.db_file_cancel_named({ name: one.name })} title={m.db_file_cancel()} onclick={() => uploads.cancel(one.id)}
				>{#if compact}<X size={12} />{:else}{m.db_file_cancel()}{/if}</button
			>
		</span>
	{:else}
		{@const said = m.media_upload_failed({ name: one.name, reason: one.reason })}
		<span class="up failed" class:compact role="alert" title={said} data-file-failed>
			<CircleAlert size={13} aria-hidden="true" />
			<span class={compact ? 'sr-only' : 'nm'}>{said}</span>
			<button type="button" class="b" aria-label={m.db_file_retry_named({ name: one.name })} title={m.db_cell_retry()} onclick={() => void uploads.retry(one.id)}
				>{#if compact}<RotateCw size={12} />{:else}{m.db_cell_retry()}{/if}</button
			>
			<button type="button" class="b" aria-label={m.db_file_dismiss_named({ name: one.name })} title={m.media_dismiss()} onclick={() => uploads.dismiss(one.id)}
				><X size={12} /></button
			>
		</span>
	{/if}
{/each}

<style>
	.up {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-width: 0;
		max-width: 100%;
		color: var(--muted);
		font-size: 12.5px;
		line-height: 20px;
		white-space: nowrap;
	}

	.up:not(.compact) {
		display: flex;
		padding: 2px 4px;
	}

	.up.failed {
		color: var(--danger);
	}

	.nm {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		color: var(--muted);
	}

	.spin {
		display: inline-flex;
		animation: spin 1s linear infinite;
	}

	.b {
		display: inline-grid;
		place-items: center;
		min-width: 18px;
		height: 18px;
		padding: 0 4px;
		border: 0;
		border-radius: 3px;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 12px;
		cursor: pointer;
	}

	.b:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
