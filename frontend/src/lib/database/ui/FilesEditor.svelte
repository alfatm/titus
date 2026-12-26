<!--
	The editor of a row's files (D-059, offidia's files popover, made as `RelationPicker` stands at its cell): the files in
	order, each with its mark or thumbnail, its name changed in place, *Open* and ×; a file moved by its grip or by Alt+↑
	and Alt+↓. *Upload files* takes many at once, and files dropped here are uploaded alike; *Add as link* takes an address
	and names it by its path or host. The uploads into the cell show here as in the cell, with *Cancel* and *Try again*.
	Each press starts from the value as it stands then, so what another member did meanwhile stays. Escape or a press
	outside closes.
-->
<script lang="ts">
	import { File as FileMark, GripVertical, Link, SquareArrowOutUpRight, Upload, X } from '@lucide/svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import { pickFiles } from '#lib/editor/media/pick';
	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/ui/toast.svelte';
	import { filesIn, filesOf, filesShown, movedFile, renamedFile, typedLink, withFiles, withoutFile } from '../files';
	import { FILES_MAX } from '../types';
	import type { Value } from '../types';
	import type { CellAsk } from './cell-ask';
	import FileUploadMarks from './FileUploadMarks.svelte';
	import { rowFiles } from './files-context';
	import { fieldName } from './labels';

	let { ask, anchor }: { ask: CellAsk; anchor: HTMLElement } = $props();

	/** The drag of a file within the list: its place, carried under this type. */
	const MOVE = 'application/x-titus-file-at';

	const owner = rowFiles();
	const files = $derived(filesOf(ask.value));
	const shown = $derived(filesShown(files));
	const row = $derived(ask.row);
	const uploading = $derived(owner !== undefined && row !== undefined ? owner.uploads.of(row, ask.field.id) : []);
	/** Where files may be uploaded into this cell: the owner's, for one row; undefined for many rows at once. */
	const into = $derived(owner !== undefined && row !== undefined ? owner : undefined);

	let address = $state('');
	let wrong = $state(false);
	let linkField = $state<HTMLInputElement | null>(null);
	let list = $state<HTMLElement | null>(null);
	/** The place a dragged file would land at. */
	let over = $state<number | null>(null);
	let closed = false;

	// The address takes the focus once it is drawn: the kit's initial focus finds no field while it is still being drawn.
	let focused = false;
	$effect(() => {
		const el = linkField;
		if (el === null || focused) return;
		focused = true;
		el.focus();
	});

	function shut(): void {
		if (closed) return;
		closed = true;
		ask.close('stay');
	}

	/** Hand `next` on; one past the limit is said. */
	function put(next: Value | null | 'full'): void {
		if (next === 'full') {
			toast(m.db_files_full_plain({ max: FILES_MAX }));
			return;
		}
		ask.set(next);
	}

	function addLink(): void {
		const link = typedLink(address);
		if (link === undefined) {
			wrong = true;
			return;
		}
		const next = withFiles(ask.value, [link]);
		put(next);
		if (next !== 'full') address = '';
	}

	function upload(chosen: readonly File[]): void {
		if (into === undefined || row === undefined || chosen.length === 0) return;
		if (filesOf(ask.value).length + chosen.length > FILES_MAX) {
			toast(m.db_files_full_plain({ max: FILES_MAX }));
			return;
		}
		into.add(row, ask.field.id, chosen);
	}

	async function choose(): Promise<void> {
		const chosen = await pickFiles('');
		upload(chosen);
	}

	function rename(at: number, input: HTMLInputElement): void {
		const next = renamedFile(filesOf(ask.value), at, input.value);
		if (next === null) {
			input.value = filesOf(ask.value)[at]?.name ?? input.value;
			return;
		}
		ask.set(next);
	}

	/** Move the file at `from` to `to`, the focus going with it. */
	function move(from: number, to: number): void {
		const next = movedFile(filesOf(ask.value), from, to);
		if (next === null) return;
		ask.set(next);
		queueMicrotask(() => list?.querySelector<HTMLInputElement>(`[data-file-line="${to}"] input`)?.focus());
	}

	function onLineKey(event: KeyboardEvent, at: number): void {
		if (event.isComposing) return;
		if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
			event.preventDefault();
			move(at, at + (event.key === 'ArrowUp' ? -1 : 1));
		} else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
			event.preventDefault();
			event.target.blur();
		}
	}

	function onDragOver(event: DragEvent, at?: number): void {
		const dt = event.dataTransfer;
		if (dt === null) return;
		if (dt.types.includes(MOVE) && at !== undefined) {
			event.preventDefault();
			dt.dropEffect = 'move';
			over = at;
			return;
		}
		if (dt.types.includes('Files')) {
			event.preventDefault();
			dt.dropEffect = into === undefined ? 'none' : 'copy';
		}
	}

	function onDrop(event: DragEvent, at?: number): void {
		const dt = event.dataTransfer;
		over = null;
		if (dt === null) return;
		if (dt.types.includes(MOVE)) {
			event.preventDefault();
			const from = Number(dt.getData(MOVE));
			if (at !== undefined && Number.isInteger(from)) move(from, at);
			return;
		}
		const dropped = filesIn(dt);
		if (dropped.length === 0) return;
		event.preventDefault();
		event.stopPropagation();
		upload(dropped);
	}
</script>

<Popover
	bind:open={() => true, () => {}}
	onOpenChange={(next) => {
		if (!next) shut();
	}}
>
	<PopoverContent class="db-picker" {anchor} side="bottom" align="start" sideOffset={4} initialFocus={() => linkField} aria-label={fieldName(ask.field)}>
		<!-- svelte-ignore a11y_no_static_element_interactions: a drop of files is offered beside *Upload files* -->
		<div class="fe" data-files-editor ondragover={(event) => onDragOver(event)} ondrop={(event) => onDrop(event)}>
			{#if shown.length === 0 && uploading.length === 0}
				<div class="pad">{m.db_files_none()}</div>
			{/if}
			<ul class="fl" bind:this={list}>
				{#each shown as f (f.at)}
					<li
						class="ln"
						class:over={over === f.at}
						data-file-line={f.at}
						ondragover={(event) => onDragOver(event, f.at)}
						ondragleave={() => (over = null)}
						ondrop={(event) => onDrop(event, f.at)}
					>
						<span
							class="grip"
							draggable="true"
							role="img"
							aria-label={m.db_file_move()}
							title={m.db_file_move()}
							ondragstart={(event) => {
								event.dataTransfer?.setData(MOVE, String(f.at));
								if (event.dataTransfer !== null) event.dataTransfer.effectAllowed = 'move';
								const line = event.currentTarget.closest('li');
								if (line !== null) event.dataTransfer?.setDragImage(line, 8, 8);
							}}
							ondragend={() => (over = null)}><GripVertical size={14} /></span
						>
						{#if f.picture && f.url !== undefined}
							<img class="th" src={f.url} alt="" loading="lazy" referrerpolicy="no-referrer" draggable="false" />
						{:else if f.link}
							<Link size={15} aria-hidden="true" />
						{:else}
							<FileMark size={15} aria-hidden="true" />
						{/if}
						<input
							class="nm"
							type="text"
							value={f.name}
							spellcheck="false"
							aria-label={m.db_file_name()}
							onchange={(event) => rename(f.at, event.currentTarget)}
							onkeydown={(event) => onLineKey(event, f.at)}
						/>
						{#if f.url !== undefined}
							<a
								class="b"
								href={f.url}
								target="_blank"
								rel="noopener noreferrer"
								download={f.link ? undefined : f.name}
								title={m.media_open()}
								aria-label={m.db_file_open_named({ name: f.name })}><SquareArrowOutUpRight size={14} /></a
							>
						{/if}
						<button type="button" class="b" title={m.db_file_remove()} aria-label={m.db_file_remove_named({ name: f.name })} onclick={() => put(withoutFile(filesOf(ask.value), f.at))}
							><X size={14} /></button
						>
					</li>
				{/each}
			</ul>
			{#if into !== undefined && uploading.length > 0}
				<div class="ups"><FileUploadMarks list={uploading} uploads={into.uploads} /></div>
			{/if}
			<div class="acts">
				{#if into !== undefined}
					<button type="button" class="act" onclick={() => void choose()}><Upload size={14} aria-hidden="true" />{m.db_files_upload()}</button>
				{/if}
				<form
					class="lk"
					novalidate
					onsubmit={(event) => {
						event.preventDefault();
						addLink();
					}}
				>
					<input
						bind:this={linkField}
						bind:value={address}
						class="nm"
						type="url"
						spellcheck="false"
						placeholder={m.db_files_link_placeholder()}
						aria-label={m.db_files_link_placeholder()}
						aria-invalid={wrong}
						oninput={() => (wrong = false)}
					/>
					<button type="submit" class="act">{m.db_files_add_link()}</button>
				</form>
				{#if wrong}<div class="wrong" role="alert">{m.db_files_link_wrong()}</div>{/if}
			</div>
		</div>
	</PopoverContent>
</Popover>

<style>
	.fe {
		width: min(360px, calc(100vw - 16px));
		max-height: min(70vh, 460px);
		display: flex;
		flex-direction: column;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 6px;
		font-size: 14px;
		color: var(--fg);
	}

	.fl {
		margin: 0;
		padding: 0;
		list-style: none;
		min-height: 0;
		overflow: auto;
	}

	.ln {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 32px;
		padding: 2px 4px;
		border-radius: 5px;
		color: var(--muted);
	}

	.ln:hover {
		background: var(--hover);
	}

	.ln.over {
		box-shadow: inset 0 2px 0 var(--accent);
	}

	.grip {
		display: inline-grid;
		place-items: center;
		cursor: grab;
		color: var(--faint);
	}

	.th {
		height: 24px;
		width: 32px;
		object-fit: cover;
		border-radius: 3px;
		box-shadow: 0 0 0 1px var(--line);
	}

	.nm {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 14px;
		padding: 3px 6px;
		border: 1px solid transparent;
		border-radius: 5px;
		background: none;
		color: var(--fg);
		outline: none;
	}

	.nm:hover,
	.nm:focus-visible {
		border-color: var(--line);
		background: var(--bg);
	}

	.b {
		display: inline-grid;
		place-items: center;
		width: 24px;
		height: 24px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.b:hover {
		background: var(--press);
		color: var(--fg);
	}

	.ups {
		padding: 2px 0;
	}

	.acts {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin-top: 6px;
		padding-top: 6px;
		border-top: 1px solid var(--line);
	}

	.lk {
		display: flex;
		gap: 6px;
	}

	.lk .nm {
		border-color: var(--line);
	}

	.act {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 4px 8px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--fg);
		font: inherit;
		font-size: 13.5px;
		cursor: pointer;
		white-space: nowrap;
	}

	.act:hover {
		background: var(--hover);
	}

	.wrong {
		color: var(--danger);
		font-size: 12.5px;
		padding: 0 6px;
	}

	.pad {
		padding: 5px 8px;
		color: var(--faint);
	}
</style>
