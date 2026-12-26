<!--
  The question a button's press asks before going on (D-071): its words, its two answers. Shut by Escape or past it,
  it is answered no, so what follows the question is left undone.
-->
<script lang="ts">
	import {
		AlertDialog,
		AlertDialogBackdrop,
		AlertDialogClose,
		AlertDialogContent,
		AlertDialogDescription,
		AlertDialogTitle
	} from '@ui-sdk/svelte/alert-dialog';
	import * as m from '#lib/paraglide/messages.js';
	import type { PressQuestion } from './button-context';

	let { question }: { question: PressQuestion } = $props();
	let open = $state(true);
</script>

<AlertDialog
	bind:open
	onOpenChange={(now, details) => {
		if (!now) question.answer(details.returnValue === 'confirm');
	}}
>
	<AlertDialogBackdrop class="db-btn-ask-backdrop" />
	<AlertDialogContent class="db-btn-ask" data-db-button-ask>
		<AlertDialogTitle class="db-btn-ask-title">{question.title}</AlertDialogTitle>
		<AlertDialogDescription class="db-btn-ask-body">{question.text}</AlertDialogDescription>
		<div class="db-btn-ask-bar">
			<AlertDialogClose class="db-btn-ask-b">{question.cancel === '' ? m.db_btn_cancel() : question.cancel}</AlertDialogClose>
			<AlertDialogClose class="db-btn-ask-b primary" value="confirm">{question.ok === '' ? m.db_btn_ok() : question.ok}</AlertDialogClose>
		</div>
	</AlertDialogContent>
</AlertDialog>

<style>
	:global(.db-btn-ask-backdrop) {
		position: fixed;
		inset: 0;
		z-index: 60;
		background: rgba(15, 15, 15, 0.35);
	}
	:global(.db-btn-ask) {
		position: fixed;
		z-index: 61;
		top: 30vh;
		left: 50%;
		translate: -50% 0;
		width: min(420px, calc(100% - 40px));
		padding: 18px 20px 16px;
		background: var(--bg);
		color: var(--fg);
		border-radius: 12px;
		box-shadow: var(--glass-shadow);
		font-family: var(--font);
	}
	:global(.db-btn-ask-title) {
		margin: 0 0 8px;
		font-size: 16px;
		font-weight: 600;
	}
	:global(.db-btn-ask-body) {
		margin: 0 0 14px;
		font-size: 14px;
		line-height: 1.5;
		color: var(--muted);
		white-space: pre-wrap;
	}
	:global(.db-btn-ask-bar) {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	:global(.db-btn-ask-b) {
		padding: 5px 12px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: transparent;
		color: var(--fg);
		font: inherit;
		font-size: 14px;
		cursor: pointer;
	}
	:global(.db-btn-ask-b.primary) {
		border-color: transparent;
		background: var(--accent);
		color: var(--accent-fg, #fff);
	}
</style>
