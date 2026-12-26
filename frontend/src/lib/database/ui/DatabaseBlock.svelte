<!--
	A database shown inside a page (D-056): its icon and name, a link to its page and, where the database takes edits,
	its name typed in place; then its view, the views of the block's place (`set`, the database's own without one). The
	database is joined through the page's `PageDatabases` only once the block comes near the window, and left as the
	block goes or the page closes; until its rows are read its place keeps a height, so the page does not jump. What it
	holds and is not stored holds the page. A database just made from the slash menu takes the focus into its name.

	The view is a world of its own in the page (`data-inner-view`): its keys, typing, clipboard, selection and drags are
	its alone, and its Ctrl+Z its own undo, while the page's editor sees the block as one. A database gone to the trash
	or deleted, one the server refuses, a block naming none, and a database named on its own page say so in words, with
	its link. Without the page's databases (the history, the trash) the block shows the name and a line with the link.
-->
<script lang="ts">
	import { Database as DatabaseIcon } from '@lucide/svelte';
	import { onDestroy, onMount, untrack } from 'svelte';

	import type { ShownDatabase } from '#lib/collab/page-databases.svelte';
	import { openHref } from '#lib/editor/link';
	import { getEditorNav } from '#lib/editor/nav';
	import { lookupOf, pageNamed } from '#lib/editor/page-ops';
	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import DatabaseView from './DatabaseView.svelte';
	import { takeNaming } from './name-on-show';

	let { page, set }: { page: string | undefined; set: string | undefined } = $props();

	/** How far from the window a block starts joining its database. */
	const NEAR = '600px';
	/** The height kept for a database not read yet, when none of its blocks stood before. */
	const KEPT_HEIGHT = 240;

	const nav = getEditorNav();
	const shelf = nav.databases;

	// Bound to the initial database: the editor remakes this block for another one.
	// svelte-ignore state_referenced_locally
	const id = page;
	/** A block on the database's own page would show it inside itself. */
	const itself = id !== undefined && id === nav.pageId;

	let box = $state<HTMLElement | undefined>();
	let shown = $state.raw<ShownDatabase | null>(null);
	let view = $state<DatabaseView | undefined>();
	const today = new Date();

	/** The database as the tree or `places` knows it, for its name before it is joined and where it is never joined. */
	let pagesTick = $state(0);
	const known = $derived.by(() => {
		void pagesTick;
		if (id === undefined) return null;
		return pageNamed(nav.ops?.pages(), id, lookupOf(nav.ops));
	});
	const stopPages = nav.ops?.watchPages?.(() => (pagesTick += 1));

	function join(): void {
		if (shelf === undefined || id === undefined || itself || shown !== null) return;
		shown = shelf.join(id);
	}

	onMount(() => {
		if (shelf === undefined || id === undefined || itself) return;
		// joined already for another block, or for this one before the editor was made afresh: shown at once
		if (shelf.has(id) || box === undefined) {
			join();
			return;
		}
		const watch = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				watch.disconnect();
				join();
			},
			{ rootMargin: NEAR }
		);
		watch.observe(box);
		return () => watch.disconnect();
	});

	// The view answers the page what an open editor of a cell holds while it stands.
	$effect(() => {
		const one = shown;
		const drawn = view;
		if (one === null || drawn === undefined || drawn === null) return;
		const answer = { settle: () => drawn.settle(), editing: () => drawn.editing() };
		one.views.add(answer);
		return () => one.views.delete(answer);
	});

	const live = $derived(shown?.live ?? null);
	const status = $derived(live?.status.kind ?? 'connecting');
	const gone = $derived(status === 'gone');
	const refused = $derived(live !== null && live.status.kind === 'refused' ? live.status.code : null);
	const ready = $derived(live !== null && live.ready && !gone && refused === null);
	const loaded = $derived(ready && shown !== null && shown.rows.store.loaded);
	/** The database takes edits of its name and its views: it is here, not locked, not gone. */
	const shaping = $derived(ready && live !== null && live.look.locked !== true);

	/** The lock as drawn. The view is made afresh for a lock and for an unlock: what its open editor holds is written
	 * first, and one holding what is no value stays, the lock drawn once it closes. */
	let drawnLocked = $state(false);
	$effect.pre(() => {
		const next = live !== null && live.look.locked === true;
		if (next === drawnLocked) return;
		const editing = view?.editing() === true;
		const written = untrack(() => view?.settle() !== false);
		if (editing && !written) return;
		drawnLocked = next;
	});

	const name = $derived(live !== null && live.ready ? live.title : (known?.title ?? ''));
	const icon = $derived(live !== null && live.ready ? live.icon : (known?.icon ?? null));
	const kept = $derived(shown !== null && shown.height > 0 ? shown.height : KEPT_HEIGHT);

	// A database just made here takes the focus into its name once it can be named.
	let nameField = $state<HTMLInputElement | undefined>();
	$effect(() => {
		const field = nameField;
		if (!shaping || field === undefined || id === undefined) return;
		const asked = takeNaming(id);
		if (!asked) return;
		field.focus();
		field.select();
	});

	function onName(event: Event): void {
		const input = event.currentTarget as HTMLInputElement;
		if (shaping && live !== null) live.model.setTitle(input.value);
	}

	function onNameKey(event: KeyboardEvent): void {
		if (event.isComposing || event.key !== 'Enter') return;
		event.preventDefault();
		view?.focusFirst();
	}

	/** A plain left click opens the database's page here; a chord or a middle click is the browser's. */
	function onOpen(event: MouseEvent): void {
		if (id === undefined || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		openHref('#p/' + id);
	}

	// A press in the view takes the page's selection away.
	function onPress(): void {
		nav.selection?.clear();
	}

	onDestroy(() => {
		stopPages?.();
		const one = shown;
		if (one === null || id === undefined || shelf === undefined) return;
		if (loaded && box !== undefined && box.offsetHeight > 0) one.height = box.offsetHeight;
		shelf.leave(id);
	});
</script>

{#snippet title()}
	<span class="dbb-icon" aria-hidden="true">
		{#if drawableIcon(icon) !== null}<IconMark value={icon} size={20} />{:else}<DatabaseIcon size={20} />{/if}
	</span>
	{#if shaping}
		<input class="dbb-name" type="text" bind:this={nameField} value={name} placeholder={m.editor_ph_title()} aria-label={m.db_block_name()} oninput={onName} onkeydown={onNameKey} />
		<a class="dbb-open" href={'/p/' + id} onclick={onOpen} aria-label={name === '' ? m.editor_ph_title() : name}>↗</a>
	{:else}
		<a class="dbb-link" href={id === undefined ? undefined : '/p/' + id} onclick={onOpen}>{name === '' ? m.editor_ph_title() : name}</a>
	{/if}
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions: a press anywhere in the view takes the page's selection away;
     every control inside keeps its own keys. -->
<div
	class="dbb"
	bind:this={box}
	contenteditable="false"
	data-database-block={id}
	data-inner-view
	onpointerdown={onPress}
	onfocusin={onPress}
	style:min-height={shelf !== undefined && !itself && id !== undefined && !gone && refused === null && !loaded ? `${kept}px` : undefined}
>
	<div class="dbb-head">{@render title()}</div>
	{#if id === undefined}
		<p class="dbb-line" data-db-block-none>{m.db_block_none()}</p>
	{:else if itself}
		<p class="dbb-line" data-db-block-itself>{m.db_block_itself()}</p>
	{:else if shelf === undefined}
		<p class="dbb-line" data-db-block-elsewhere>{m.db_block_elsewhere()}</p>
	{:else if gone}
		<p class="dbb-line" role="status" data-db-block-gone>{m.db_block_gone()}</p>
	{:else if refused !== null}
		<p class="dbb-line" role="status" data-db-block-refused>{m.db_block_refused({ code: refused })}</p>
	{:else if ready && shown !== null && live !== null}
		{#key drawnLocked}
			<DatabaseView bind:this={view} doc={live.doc} {id} rows={shown.rows} related={shown.related} locked={drawnLocked} {today} host={nav.pageId} {set} panel={shelf.panel} />
		{/key}
	{:else}
		<div class="dbb-quiet" aria-busy="true" data-db-block-reading><span class="sr">{m.db_block_reading()}</span></div>
	{/if}
</div>

<style>
	/* The block stands as wide as the text; the table scrolls inside it, and a page at full width gives it the width. */
	.dbb {
		width: 100%;
		min-width: 0;
		user-select: text;
	}

	.dbb-head {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 6px 0 2px;
		font-size: 20px;
		font-weight: 600;
	}

	.dbb-icon {
		display: grid;
		flex: none;
		place-items: center;
		color: var(--muted);
	}

	.dbb-name {
		flex: 1;
		min-width: 0;
		padding: 2px 4px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--fg);
		font: inherit;
		outline: none;
	}

	.dbb-name:hover,
	.dbb-name:focus-visible {
		background: var(--hover);
	}

	.dbb-open,
	.dbb-link {
		color: var(--fg);
		text-decoration: none;
	}

	.dbb-open {
		flex: none;
		padding: 0 6px;
		border-radius: 4px;
		color: var(--muted);
		font-size: 15px;
	}

	.dbb-open:hover,
	.dbb-link:hover {
		background: var(--hover);
	}

	.dbb-link {
		border-bottom: 1px solid var(--line);
	}

	.dbb-line {
		margin: 6px 0;
		color: var(--muted);
		font-size: 14px;
	}

	.dbb-quiet {
		height: 100%;
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
