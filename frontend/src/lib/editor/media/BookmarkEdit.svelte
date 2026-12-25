<!--
	*Edit bookmark* (offidia's `editBookmark`, block-media.js:552-598): the address, the title, the description and the
	picture — one uploaded here, or none — written on *Save* as one undo step. An address that is no `http(s)` one is
	refused where it is typed, the dialog staying open. Only what was changed here is written: a preview or a person who
	filled another field meanwhile keeps it. A new address drops the old site's icon, and the server is then
	asked about the new page, filling only what was left empty. A picture is uploaded at once and kept only on *Save*.
-->
<script lang="ts">
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { untrack } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';

	import type { PageModel } from '../model/page';
	import { BLOCK_DESC_MAX } from '../model/schema';
	import type { PageUndo } from '../model/undo';
	import { fillBookmark } from './bookmark';
	import { bookmarkEditing, closeBookmarkEdit } from './bookmark-edit.svelte';
	import { webAddress } from './embed-url';
	import { ACCEPT } from './files';
	import { pickFile } from './pick';
	import { assetIdOf, mediaUrl } from './src';
	import { uploadAsset, uploadLimit } from './upload';

	let { model, undo, id }: { model: PageModel; undo: PageUndo; id: string } = $props();

	/** The longest title kept, as offidia's. */
	const TITLE_MAX = 500;

	const start = untrack(() => model.block(id));
	let address = $state(start?.src ?? '');
	let title = $state(start?.name ?? '');
	let desc = $state(start?.desc ?? '');
	let thumb = $state<string | undefined>(start?.thumb);
	let error = $state('');
	let uploading = $state(false);

	let open = $state(true);
	$effect(() => {
		if (!open) closeBookmarkEdit();
	});

	const thumbUrl = $derived(assetIdOf(thumb) === undefined ? undefined : mediaUrl(thumb));

	async function upload(): Promise<void> {
		const file = await pickFile(ACCEPT.image);
		if (file === null) return;
		error = '';
		uploading = true;
		try {
			const limit = await uploadLimit();
			if (file.size > limit) {
				error = m.bookmark_picture_failed();
				return;
			}
			const asset = await uploadAsset(file);
			if (!asset.mediaType.startsWith('image/')) {
				error = m.bookmark_picture_not_image();
				return;
			}
			thumb = asset.src;
		} catch {
			error = m.bookmark_picture_failed();
		} finally {
			uploading = false;
		}
	}

	function save(): void {
		const url = webAddress(address);
		if (url === undefined) {
			error = m.bookmark_address_invalid();
			return;
		}
		const now = model.block(id);
		if (now === undefined || now.type !== 'bookmark') {
			closeBookmarkEdit();
			return;
		}
		const moved = address.trim() !== (start?.src ?? '') && url !== now.src;
		const fields: Parameters<PageModel['set']>[1] = {};
		if (moved) {
			fields.src = url;
			fields.icon = undefined;
		}
		if (title !== (start?.name ?? '')) fields.name = title.trim().slice(0, TITLE_MAX);
		if (desc !== (start?.desc ?? '')) fields.desc = desc.trim().replace(/\s+/g, ' ').slice(0, BLOCK_DESC_MAX);
		if (thumb !== start?.thumb) fields.thumb = thumb;
		const before = bookmarkEditing.before;
		if (Object.keys(fields).length > 0) undo.structural(before, () => model.set(id, fields));
		closeBookmarkEdit();
		if (moved) void fillBookmark(model, id);
	}

	function onAddressKey(event: KeyboardEvent): void {
		if (event.key !== 'Enter' || event.isComposing) return;
		event.preventDefault();
		save();
	}
</script>

<Dialog bind:open modal>
	<DialogBackdrop class="bm-edit-back" />
	<DialogContent class="bm-edit" aria-label={m.bookmark_edit()}>
		<h2>{m.bookmark_edit()}</h2>
		<label>
			<span>{m.bookmark_address()}</span>
			<!-- svelte-ignore a11y_autofocus: the dialog opens to type the address. -->
			<input type="text" name="bm-address" spellcheck="false" placeholder="https://…" bind:value={address} onkeydown={onAddressKey} autofocus />
		</label>
		<label>
			<span>{m.bookmark_title()}</span>
			<input type="text" name="bm-title" bind:value={title} maxlength={TITLE_MAX} />
		</label>
		<label>
			<span>{m.bookmark_desc()}</span>
			<textarea name="bm-desc" rows="3" bind:value={desc} maxlength={BLOCK_DESC_MAX}></textarea>
		</label>
		<div class="pic">
			<span class="pic-name">{m.bookmark_picture()}</span>
			<div class="row">
				<div class="thumb">
					{#if thumbUrl !== undefined}
						<img src={thumbUrl} alt="" />
					{:else}
						<span>{m.bookmark_picture_none()}</span>
					{/if}
				</div>
				<button type="button" disabled={uploading} onclick={() => void upload()}
					>{uploading ? m.bookmark_uploading() : m.bookmark_picture_upload()}</button
				>
				<button type="button" disabled={thumb === undefined || uploading} onclick={() => (thumb = undefined)}
					>{m.bookmark_picture_remove()}</button
				>
			</div>
		</div>
		{#if error !== ''}
			<p class="err" role="alert">{error}</p>
		{/if}
		<div class="buttons">
			<button type="button" onclick={closeBookmarkEdit}>{m.bookmark_cancel()}</button>
			<button type="button" class="save" disabled={uploading} onclick={save}>{m.bookmark_save()}</button>
		</div>
	</DialogContent>
</Dialog>

<style>
	:global(.bm-edit-back[data-slot='dialog-backdrop']) {
		position: fixed; inset: 0; z-index: 80; background: rgba(15, 15, 15, 0.45);
	}
	:global(.bm-edit[data-slot='dialog-content']) {
		position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 81;
		width: min(480px, calc(100% - 32px)); max-height: 84vh; overflow: auto;
		background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow);
		padding: 18px 24px; font-size: 14px; display: flex; flex-direction: column; gap: 10px;
	}
	:global(.bm-edit h2) { font-size: 18px; font-weight: 600; margin: 0; }
	:global(.bm-edit label), :global(.bm-edit .pic) { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--muted); }
	:global(.bm-edit input), :global(.bm-edit textarea) {
		font: inherit; font-size: 14px; width: 100%; box-sizing: border-box; padding: 6px 8px;
		border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--fg); resize: vertical;
	}
	:global(.bm-edit input:focus), :global(.bm-edit textarea:focus) { outline: 2px solid var(--accent); outline-offset: -1px; }
	:global(.bm-edit .row) { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
	:global(.bm-edit .thumb) {
		width: 96px; height: 54px; flex: none; border: 1px solid var(--line); border-radius: 4px; overflow: hidden;
		display: grid; place-items: center; font-size: 11px; color: var(--faint);
	}
	:global(.bm-edit .thumb img) { width: 100%; height: 100%; object-fit: cover; }
	:global(.bm-edit .err) { margin: 0; color: var(--danger, #d44c47); }
	:global(.bm-edit .buttons) { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
	:global(.bm-edit button) { padding: 5px 12px; border: 0; border-radius: 5px; background: var(--hover); color: var(--fg); cursor: pointer; }
	:global(.bm-edit button:disabled) { cursor: default; opacity: 0.6; }
</style>
