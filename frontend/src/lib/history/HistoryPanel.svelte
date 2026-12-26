<!--
	@component
	offidia's history panel (`openHistory`) as a modal dialog: the version list at the right (Notion and
	Google Docs, where offidia puts it left), grouped by day, paged with `next`; the preview box at the
	left draws the selected version read-only (lane H11c); the list's keys are the menu kit's (D-016).
	Naming (D-019) and restoring (D-020) ride the preview header: a name field over the chosen version,
	*Name current version* at the head of the list and on Ctrl+Alt+S (the newest page read again, so the
	version named is the newest then), and a restore asked first in an alert dialog and sent once this tab's
	own edits are stored. Both are off, with the reason under the header, while the page is in the trash or the tab
	cannot reach the server. A restore is off too while the page is locked (D-039), the button's title saying to unlock it
	first.
	Mounted only while shown: each opening loads the list afresh; it calls `onClose` once its closing has
	finished.
-->
<script lang="ts">
	import { X } from '@lucide/svelte';
	import {
		AlertDialog,
		AlertDialogBackdrop,
		AlertDialogClose,
		AlertDialogContent,
		AlertDialogDescription,
		AlertDialogTitle
	} from '@ui-sdk/svelte/alert-dialog';
	import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogTitle } from '@ui-sdk/svelte/dialog';
	import { onMount, tick } from 'svelte';
	import { RpcError } from '#lib/api/generated';
	import type { PageVersion, PageVersions } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { baseSeq, groupByDay, headLines, historyApi, rowLines, versionStamp } from './history';
	import type { HistoryApi } from './history';
	import { toast } from '#lib/ui/toast.svelte';
	import VersionView from './VersionView.svelte';

	let {
		id,
		title,
		api = historyApi,
		blocked = null,
		restoreLocked = false,
		nameOnOpen = false,
		saved = () => Promise.resolve(true),
		row = null,
		database = false,
		onClose
	}: {
		/** The page's id. */
		id: string;
		/** The page's title as the tab shows it (the placeholder when untitled). */
		title: string;
		api?: HistoryApi;
		/** Why naming and restoring are off (`writeBlocked`); null or absent when they are on. */
		blocked?: string | null;
		/** The page is locked (D-039): no restore until it is unlocked. */
		restoreLocked?: boolean;
		/** Open the newest version's name field once the list has loaded (Ctrl+Alt+S from the page). */
		nameOnOpen?: boolean;
		/** Whether this tab's own edits are stored, once they are (`LivePage.saved`); absent: none to wait on. */
		saved?: () => Promise<boolean>;
		/** The database the page is a row of (its versions show its properties, D-073); null: none. */
		row?: string | null;
		/** The page is a database (its versions show its properties and views, D-073). */
		database?: boolean;
		/** Runs once the dialog has finished closing; the owner unmounts the panel then. */
		onClose: () => void;
	} = $props();

	let shown = $state(true);
	let versions = $state.raw<PageVersion[]>([]);
	let next = $state<number | null>(null);
	let phase = $state<'loading' | 'ready' | 'failed'>('loading');
	let loadingOlder = $state(false);
	let selected = $state(0);
	let trashed = $state(false);
	let editing = $state(false);
	let draft = $state('');
	let saving = $state(false);
	let confirming = $state(false);
	let restoring = $state(false);
	let rereading = $state(false);
	let pending = $state.raw<PageVersion | null>(null);
	// On the first successful load only: Ctrl+Alt+S from the page asks to name the newest version.
	let namedOnOpen = false;

	const uid = $props.id();
	const locale = getLocale();
	// The labels are fixed for the panel's life: a day heading must not change under a reading eye.
	const now = new Date();

	const days = $derived(groupByDay(versions, now, locale));
	const chosen = $derived(versions[selected]);
	// Why writes are off: a `page_trashed` answer wins over the owner's word, then the owner's own `blocked`.
	const stop = $derived(trashed ? m.history_blocked_trashed() : blocked);
	// The version the confirmation asks about, timed for its body.
	const when = $derived(pending === null ? '' : versionStamp(pending.ended_at, now, locale));

	async function loadFirst(): Promise<void> {
		const first = !namedOnOpen;
		phase = 'loading';
		try {
			const answer = await api.list({ id });
			versions = answer.versions;
			next = answer.next ?? null;
			selected = 0;
			phase = 'ready';
			if (first) {
				namedOnOpen = true;
				// The list was read this very moment: its newest is the newest now.
				if (nameOnOpen) void nameNewest(false);
			}
		} catch (error) {
			console.warn('could not load the history', error);
			phase = 'failed';
		}
	}

	async function loadOlder(): Promise<void> {
		if (next === null || loadingOlder) return;
		loadingOlder = true;
		try {
			const answer = await api.list({ id, before: next });
			versions = [...versions, ...answer.versions];
			next = answer.next ?? null;
		} catch (error) {
			console.warn('could not load the older history', error);
			toast(m.history_load_failed());
		} finally {
			loadingOlder = false;
		}
	}

	async function select(index: number): Promise<void> {
		selected = index;
		editing = false; // a name half-typed belongs to the version it started on
		await tick();
		const row = document.getElementById(optionId(index));
		if (row !== null) row.scrollIntoView({ block: 'nearest' });
	}

	/** Open the chosen version's name field, prefilled with its name or its stamp (Google Docs). */
	function startNaming(): void {
		if (stop !== null) {
			toast(stop);
			return;
		}
		const version = chosen;
		if (version === undefined) return;
		draft = version.name ?? versionStamp(version.ended_at, now, locale);
		editing = true;
	}

	/**
	 * The list's newest page read again, so the version named is the newest now (a pause may have closed
	 * the one loaded at open). The older pages already loaded stay where they still join on — the loaded
	 * list reaches the fresh page's oldest version, so it holds every one older than it down to its cursor;
	 * a loaded list wholly newer than that (many versions made since) is dropped with its cursor. When the
	 * fresh page reaches the first edit, it is the whole list. False when the read failed, said in a toast;
	 * the list stays as it was.
	 */
	async function rereadNewest(): Promise<boolean> {
		let answer: PageVersions;
		try {
			answer = await api.list({ id });
		} catch (error) {
			console.warn('could not read the newest versions again', error);
			toast(m.history_load_failed());
			return false;
		}
		const fresh = answer.versions;
		const freshNext = answer.next ?? null;
		const oldest = fresh.at(-1);
		// A version is known by its first edit: its last one grows while it is the newest.
		const joins =
			freshNext !== null && oldest !== undefined && versions.some((one) => one.first_seq >= oldest.first_seq);
		const tail = joins && oldest !== undefined ? versions.filter((one) => one.first_seq < oldest.first_seq) : [];
		versions = [...fresh, ...tail];
		next = tail.length > 0 ? next : freshNext;
		return true;
	}

	/** *Name current version*: the newest version's name field (offidia's *Save version now*). The reason
	 * naming is off comes first; then the newest page is read again (`reread`) and its newest is named. */
	async function nameNewest(reread = true): Promise<void> {
		if (stop !== null) {
			toast(stop);
			return;
		}
		if (rereading) return;
		if (reread) {
			rereading = true;
			const read = await rereadNewest();
			rereading = false;
			if (!read) return;
		}
		if (versions.length === 0) {
			toast(m.history_nothing_to_name());
			return;
		}
		void select(0);
		startNaming();
	}

	/** Enter in the field: name the version, or clear its name on a blank; nothing for nothing. */
	async function saveName(): Promise<void> {
		if (saving) return;
		const version = chosen;
		if (version === undefined) return;
		const name = draft.trim();
		if (name === (version.name ?? '')) {
			editing = false;
			return;
		}
		saving = true;
		try {
			let answer: PageVersion;
			if (name === '') {
				answer = await api.setName({ id, seq: version.seq });
				toast(m.history_name_cleared());
			} else {
				answer = await api.setName({ id, seq: version.seq, name });
				// The server may fold the name to blank and clear it: then its answer says so.
				const named = answer.name ?? null;
				if (named === null) {
					toast(m.history_name_cleared());
				} else {
					toast(m.history_named({ name: named }));
				}
			}
			// The answer stands for the row: its `seq` may have grown since the list loaded.
			versions = versions.map((one) => (one.first_seq === version.first_seq ? answer : one));
			void closeNameField(); // the list takes the focus the field leaves
		} catch (error) {
			refused(error, m.history_name_failed());
		} finally {
			saving = false;
		}
	}

	// A lock arriving while the question stands closes it, saying why, as its confirm would have.
	$effect(() => {
		if (!restoreLocked || !confirming) return;
		confirming = false;
		toast(m.history_restore_locked());
	});

	/** *Restore this version*: ask first — a rewrite lands on everyone reading the page (D-020). */
	function askRestore(): void {
		pending = chosen ?? null;
		confirming = true;
	}

	/** The restore, once this tab's own edits are stored: sent before, they would merge on top of the
	 * version. Edits that cannot be stored stop it, said in a toast; the button stands disabled meanwhile. */
	async function restore(target: PageVersion): Promise<void> {
		if (restoring) return;
		if (restoreLocked) {
			toast(m.history_restore_locked());
			return;
		}
		restoring = true;
		try {
			const stored = await saved();
			if (!stored) {
				toast(m.history_restore_unsaved());
				return;
			}
			const answer = await api.restore({ id, seq: target.seq });
			if (answer.changed) {
				const restamped = versionStamp(target.ended_at, now, locale);
				toast(m.history_restored({ when: restamped }));
				shown = false; // offidia's `P.close()`: the page reads as the version now
			} else {
				toast(m.history_restore_same());
			}
		} catch (error) {
			refused(error, m.history_restore_failed());
		} finally {
			restoring = false;
		}
	}

	/** What a refused call means: the trash closes writes for good, a long name keeps its field
	 * open, anything else is the caller's own word. */
	function refused(error: unknown, fallback: string): void {
		const trashedNow = error instanceof RpcError && error.is('page_trashed');
		const tooLong = error instanceof RpcError && error.is('version_name_too_long');
		if (trashedNow) {
			trashed = true;
			void closeNameField(); // the list takes the focus the field leaves
			toast(m.history_blocked_trashed());
		} else if (tooLong) {
			toast(m.history_name_too_long());
		} else {
			console.warn('a history call failed', error);
			toast(fallback);
		}
	}

	/** The name field closes by itself; Escape never takes the panel with it. */
	async function closeNameField(): Promise<void> {
		editing = false;
		await tick();
		const list = document.querySelector<HTMLElement>('[data-hist-list]');
		if (list !== null) list.focus();
	}

	function onNameKeydown(event: KeyboardEvent): void {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			void saveName();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			void closeNameField();
		}
	}

	// Ctrl+Alt+S (Cmd+Alt+S on a Mac), the page's *Name current version* carried into the panel; the
	// field's own typing and the open confirmation keep it silent.
	function onPanelKeydown(event: KeyboardEvent): void {
		if (event.isComposing || editing || confirming) return;
		const mod = event.ctrlKey || event.metaKey;
		if (!mod || !event.altKey || event.shiftKey) return;
		if ((event.key ?? '').toLowerCase() !== 's') return;
		event.preventDefault();
		void nameNewest();
	}

	/** The name field opens focused, its text selected: the writer types over it at once. */
	function focusSelect(node: HTMLInputElement): void {
		node.focus();
		node.select();
	}

	// The menu kit's keys (D-016): the arrows move the selection and wrap, Home and End stand at the
	// ends of the loaded list. Escape is the dialog's own; every other key rides on untouched.
	function onListKeydown(event: KeyboardEvent): void {
		const count = versions.length;
		if (count === 0) return;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			void select((selected + 1) % count);
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			void select((selected - 1 + count) % count);
		} else if (event.key === 'Home') {
			event.preventDefault();
			void select(0);
		} else if (event.key === 'End') {
			event.preventDefault();
			void select(count - 1);
		}
	}

	// The kit's rows are not focusable (the listbox answers for them through `aria-activedescendant`),
	// so the audit's keyboard pair is not theirs to carry: the click rides the listbox itself, which
	// holds the keydown, and finds the row under the pointer. The rows stay plain `role="option"` divs.
	function onListClick(event: MouseEvent): void {
		const target = event.target;
		if (!(target instanceof Element)) return;
		const item = target.closest('[data-seq]');
		if (item === null) return;
		const seq = Number(item.getAttribute('data-seq'));
		const index = versions.findIndex((one) => one.seq === seq);
		if (index !== -1) void select(index);
	}

	function optionId(index: number): string {
		return `${uid}-v${index}`;
	}

	onMount(() => {
		void loadFirst();
	});
</script>

<Dialog
	bind:open={shown}
	onOpenChange={(open, details) => {
		// Escape typed inside the field is stopped by the field's own handler; this covers the field
		// open while focus sits elsewhere — Escape then reaches the dialog, and the panel stays open.
		if (!open && details.reason === 'escape-key' && editing) {
			details.cancel();
			void closeNameField();
		}
	}}
	onOpenChangeComplete={(open) => {
		if (!open) onClose();
	}}
>
	<DialogBackdrop class="hist-backdrop" />
	<DialogContent class="hist-panel" initialFocus="[data-hist-list]" data-history-panel onkeydown={onPanelKeydown}>
		<div class="hist-top">
			<DialogTitle class="hist-title">{m.history_title({ title })}</DialogTitle>
			<DialogClose class="hist-x" aria-label={m.history_close()} title={m.history_close()}
				><X size={16} /></DialogClose
			>
		</div>
		<div class="hist">
			<div class="hist-view">
				{#if chosen !== undefined}
					{@const head = headLines(chosen, versions, now, locale)}
					<div class="hist-head" data-hist-head>
						<div class="hist-lines">
							{#if editing}
								<input
									class="hist-name-in"
									data-hist-name
									maxlength="100"
									bind:value={draft}
									aria-label={m.history_name_label()}
									placeholder={m.history_name_placeholder()}
									onkeydown={onNameKeydown}
									use:focusSelect
								/>
							{:else}
								<b>{head.main}</b>
							{/if}
							<small>{head.sub}</small>
						</div>
						<button
							type="button"
							class="xb"
							data-hist-name-btn
							disabled={stop !== null || saving}
							onclick={startNaming}
							>{chosen.name ? m.history_rename() : m.history_name()}</button
						>
						{#if selected !== 0}
							<button
								type="button"
								class="xb primary"
								data-hist-restore
								disabled={stop !== null || restoring || restoreLocked}
								title={restoreLocked ? m.history_restore_locked() : undefined}
								onclick={askRestore}
								>{m.history_restore()}</button
							>
						{/if}
					</div>
					<div class="hist-prev" data-hist-prev>
						{#key chosen.seq}
							<VersionView {id} seq={chosen.seq} base={baseSeq(chosen)} {api} {row} {database} />
						{/key}
					</div>
				{/if}
				{#if stop !== null}
					<p class="hist-note" data-hist-blocked>{stop}</p>
				{/if}
			</div>
			<div class="hist-side">
				<button
					type="button"
					class="xb hist-name-now"
					data-hist-name-now
					disabled={stop !== null || phase !== 'ready' || rereading}
					onclick={() => void nameNewest()}
					>{m.history_menu_name()}</button
				>
				<div
					class="hist-list"
					data-hist-list
					role="listbox"
					tabindex="0"
					aria-label={m.history_list_label()}
					aria-activedescendant={chosen === undefined ? undefined : optionId(selected)}
					onkeydown={onListKeydown}
					onclick={onListClick}
				>
					{#each days as day (day.key)}
						<div role="group" aria-labelledby="{uid}-d{day.key}">
							<div class="hist-day" id="{uid}-d{day.key}">{day.label}</div>
							{#each day.rows as row (row.version.first_seq)}
								{@const lines = rowLines(row.version, versions, now, locale)}
								<div
									id={optionId(row.index)}
									class="hist-item"
									class:on={row.index === selected}
									role="option"
									tabindex="-1"
									aria-selected={row.index === selected}
									data-seq={row.version.seq}
								>
									<b>{lines.main}</b
									>{#if row.index === 0}<span class="hist-current"
											>{m.history_current()}</span
										>{/if}
									<small>{lines.sub}</small>
								</div>
							{/each}
						</div>
					{/each}
				</div>
				{#if phase === 'loading'}
					<p class="hist-empty">{m.history_loading()}</p>
				{:else if phase === 'failed'}
					<p class="hist-empty">{m.history_load_failed()}</p>
					<button type="button" class="xb" onclick={() => void loadFirst()}>{m.history_retry()}</button>
				{:else if versions.length === 0}
					<p class="hist-empty">{m.history_empty()}</p>
				{/if}
				{#if next !== null}
					<button
						type="button"
						class="xb hist-older"
						disabled={loadingOlder}
						onclick={() => void loadOlder()}
					>
						{loadingOlder ? m.history_loading() : m.history_load_older()}
					</button>
				{/if}
			</div>
		</div>
		<AlertDialog
			bind:open={confirming}
			onOpenChange={(open, details) => {
				if (!open && details.returnValue === 'confirm' && pending !== null) void restore(pending);
			}}
		>
			<AlertDialogBackdrop class="hist-confirm-backdrop" />
			<AlertDialogContent class="hist-confirm" data-hist-confirm finalFocus="[data-hist-list]">
				<AlertDialogTitle class="hist-confirm-title">{m.history_restore_title()}</AlertDialogTitle>
				<AlertDialogDescription class="hist-confirm-body">{m.history_restore_body({ when })}</AlertDialogDescription>
				<div class="hist-confirm-bar">
					<AlertDialogClose class="xb">{m.history_cancel()}</AlertDialogClose>
					<AlertDialogClose class="xb primary" value="confirm">{m.history_restore_confirm()}</AlertDialogClose>
				</div>
			</AlertDialogContent>
		</AlertDialog>
	</DialogContent>
</Dialog>
