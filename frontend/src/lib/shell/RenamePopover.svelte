<!--
	@component
	*Rename* from the page row menu, offidia's `openRenamePop` (ui-page-menu.js:56-82): a popover at the
	row — or where the menu stood, when the tree shows no row for the page — holding one row: the icon
	button, which opens the emoji picker, the title field with all its text selected, and ✕ *Remove icon*
	while the page has an icon. A picked or removed icon is written at once and the popover stays open
	showing it. The title is written when the popover closes — Enter, a press outside, the focus leaving —
	and never after Esc; an unchanged title writes nothing.

	Every write is one `setHeader`: the page's room writes the title or the icon into the page's document
	as one edit by the member (D-014), so a tab holding the page sees it as a peer's typing, and the tree
	refetches; the copy `places` keeps of a page the tree leaves out (a row of a database, D-052) is the answer at once. A failure says so in a toast — a title's toast names the typed title, so it is not lost, and
	offers *Try again* — since the popover has already closed.
-->
<script lang="ts">
	import { createMutation, useQueryClient } from '@tanstack/svelte-query';
	import { FileText, X } from '@lucide/svelte';
	import { Popover, PopoverContent, PopoverTrigger } from '@ui-sdk/svelte/popover';
	import { api } from '#lib/api';
	import type { Page, PageHeaderSetInput } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import EmojiPicker from '#lib/ui/EmojiPicker.svelte';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import type { SdkAnchor } from '#lib/ui/menu';
	import { toast } from '#lib/ui/toast.svelte';
	import { places } from './places.svelte';

	/** The page being renamed, where the popover stands, and the title the field starts from; null: closed. */
	let {
		target,
		onclose
	}: {
		target: { id: string; title: string; icon: string | null; anchor: SdkAnchor } | null;
		onclose: () => void;
	} = $props();

	const setHeader = createMutation(() => api.pagesservice.setHeader.mutationOptions());
	const queryClient = useQueryClient();

	let field: HTMLInputElement | undefined = $state(undefined);
	/** Whether the nested emoji picker stands open. */
	let pickerOpen = $state(false);
	/** The icon the server answered for this target's last icon write; another target reads its own. */
	let written = $state.raw<{ for: typeof target; icon: string | null } | null>(null);
	const icon = $derived(written !== null && written.for === target ? written.icon : (target?.icon ?? null));
	/** The last target opened: the content keeps its anchor while it closes, after the host let the target go. */
	let last: NonNullable<typeof target> | null = null;
	const shown = $derived.by(() => {
		if (target !== null) last = target;
		return last;
	});

	// On open the field takes the start title, the focus, and all of its text selected.
	$effect(() => {
		const el = field;
		const held = target;
		if (el === undefined || held === null) return;
		el.value = held.title;
		el.focus();
		el.select();
	});

	/** One `setHeader`, then the tree refetches; the answer, or null when the call failed — said by `failed`'s toast. */
	async function write(input: PageHeaderSetInput, failed: () => void): Promise<Page | null> {
		try {
			const page = await setHeader.mutateAsync(input);
			places.put(page);
			void queryClient.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
			return page;
		} catch (error) {
			console.warn('could not rename a page', error);
			failed();
			return null;
		}
	}

	/** An icon write that failed: the popover is still open on the old icon, so the toast only says so. */
	function iconFailed(): void {
		toast(m.toast_icon_failed());
	}

	/** The title write, after the popover closed: a failure's toast names the typed title and offers it again. */
	function writeTitle(id: string, title: string): void {
		const failed = (): void =>
			toast(m.toast_rename_failed({ title }), {
				action: { label: m.session_try_again(), run: () => writeTitle(id, title) }
			});
		void write({ id, title }, failed);
	}

	/** A picked icon: the picker closes and the icon is written at once; the popover stays. */
	async function pickIcon(emoji: string): Promise<void> {
		pickerOpen = false;
		const held = target;
		if (held === null) return;
		const page = await write({ id: held.id, icon: emoji }, iconFailed);
		if (page !== null) written = { for: held, icon: page.icon ?? null };
	}

	/** ✕: the icon is taken off at once; the popover stays. */
	async function removeIcon(): Promise<void> {
		const held = target;
		if (held === null) return;
		const page = await write({ id: held.id, icon: '' }, iconFailed);
		if (page !== null) written = { for: held, icon: page.icon ?? null };
	}

	/** The close: anything but Esc writes the field's text, each line break a space, when it differs from
	 * the start title; then the host lets the target go. */
	function close(apply: boolean): void {
		const held = target;
		// The host lets the target go at once, so the kit's own close that follows Enter's finds none.
		if (held === null) return;
		const title = (field?.value ?? held.title).replace(/\r\n|\r|\n/g, ' ');
		if (apply && title !== held.title) writeTitle(held.id, title);
		onclose();
	}

	/** Enter closes, applying; an IME composition's Enter is the IME's. Esc is the kit's dismissal. */
	function onFieldKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			close(true);
		}
	}
</script>

<!-- The open state is the host's alone: a getter binding, so the kit's own close never leaves the prop
     overridden here and the next target opens it again. -->
<Popover
	bind:open={() => target !== null, () => {}}
	onOpenChange={(next, details) => {
		if (!next) close(details.reason !== 'escape-key');
	}}
>
	{#if shown !== null}
		<PopoverContent
			class="rename-pop"
			anchor={shown.anchor}
			side="bottom"
			align="start"
			sideOffset={4}
			initialFocus={() => field}
		>
			<div class="rn">
				<Popover bind:open={pickerOpen}>
					<PopoverTrigger class="rn-b" aria-label={m.page_icon_change()} title={m.page_icon_change()}>
						{#if drawableIcon(icon) !== null}
							<IconMark value={icon} />
						{:else}
							<FileText size={16} />
						{/if}
					</PopoverTrigger>
					<PopoverContent side="bottom" align="start" sideOffset={4}>
						<EmojiPicker onPick={(emoji) => void pickIcon(emoji)} icons />
					</PopoverContent>
				</Popover>
				<input
					bind:this={field}
					class="rn-name"
					type="text"
					aria-label={m.rename_title_label()}
					placeholder={m.editor_ph_title()}
					spellcheck="false"
					maxlength="500"
					onkeydown={onFieldKeydown}
				/>
				{#if icon !== null}
					<button
						class="rn-b"
						type="button"
						aria-label={m.rename_icon_remove()}
						title={m.rename_icon_remove()}
						onclick={() => void removeIcon()}
					>
						<X size={16} />
					</button>
				{/if}
			</div>
		</PopoverContent>
	{/if}
</Popover>

<style>
	/* offidia's `.dbpop` box and its `.rn` row (sidebar-favorites.css:4-6). The content and the trigger
	   are the kit's elements, so their classes are reached globally, under the box's own. */
	:global(.rename-pop[data-slot='popover-content']) {
		z-index: 55;
		min-width: 240px;
		max-width: 340px;
		background: var(--bg);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 8px;
	}

	.rn {
		display: flex;
		gap: 6px;
		align-items: center;
	}

	.rn :global(.rn-b) {
		display: grid;
		place-items: center;
		flex: none;
		width: 32px;
		height: 30px;
		padding: 0;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.rn :global(.rn-b:hover) {
		background: var(--hover);
	}

	.rn-name {
		flex: 1;
		min-width: 0;
		margin: 0;
		font: inherit;
		font-size: 14px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}
</style>
