<!--
	What a block says while its upload runs or after it failed (offidia's `.img-missing` box, gutter-select.css:71,
	and its `.img-remote button`, lines 68-70): the uploading row a status, the failed row an alert with Retry,
	Choose another file (only with `onchoose`) and Dismiss.
-->
<script lang="ts">
	import { CircleAlert, Loader } from '@lucide/svelte';
	import * as m from '#lib/paraglide/messages.js';

	import { fmtBytes } from './files';
	import type { UploadPhase } from './uploads.svelte';

	let { phase, onretry, ondismiss, onchoose }: {
		phase: UploadPhase;
		onretry: () => void;
		ondismiss: () => void;
		onchoose?: () => void;
	} = $props();
</script>

{#if phase.phase === 'uploading'}
	<div class="note" role="status">
		<span class="spin"><Loader size={14} /></span>
		<span>{m.media_uploading({ name: phase.name, size: fmtBytes(phase.size) })}</span>
	</div>
{:else}
	<div class="note" role="alert">
		<CircleAlert size={14} />
		<span>{m.media_upload_failed({ name: phase.name, reason: phase.reason })}</span>
		<span class="buttons">
			<button type="button" onclick={onretry}>{m.media_retry()}</button>
			{#if onchoose}
				<button type="button" onclick={onchoose}>{m.media_choose_another()}</button>
			{/if}
			<button type="button" onclick={ondismiss}>{m.media_dismiss()}</button>
		</span>
	</div>
{/if}

<style>
	.note {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		background: var(--callout);
		border-radius: 6px;
		padding: 10px 14px;
		color: var(--muted);
		font-size: 14px;
	}

	.spin {
		animation: spin 1s linear infinite;
	}

	.buttons {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}

	.buttons button {
		border: 1px solid var(--line);
		background: var(--bg);
		border-radius: 4px;
		padding: 1px 8px;
		cursor: pointer;
		font-size: 12px;
		color: var(--fg);
	}

	.buttons button:hover {
		background: var(--hover);
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>