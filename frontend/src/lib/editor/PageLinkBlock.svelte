<!--
	The row a `page` block draws (offidia's `view-page.js:255-261`): the linked page's icon and current
	title as a link that opens the page. While the page is not known yet (no `ops`, no cached tree answer, a row of a
	database not answered yet) it reads muted *Loading…*; a page that no longer stands (trashed or deleted) reads muted
	and struck through — its address stays, since D-028 shows a trashed page's banner. A plain left click
	opens the page in this tab (`openHref`); any modified or middle click is left to the browser, so it
	opens a new one.
-->
<script lang="ts">
	import { FileText } from '@lucide/svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { openHref } from './link';
	import type { MentionPage } from './page-ops';

	/** `page`: the linked page as the tree or `ops.page` knows it (`pageNamed`); null once it is known not to stand,
	 * undefined while not known. */
	let { pageId, page }: { pageId: string | undefined; page: MentionPage | null | undefined } = $props();

	/** A plain left click opens the page in this tab (offidia's `location.hash`); a chord or a middle
	 * click is the browser's (a new tab). Without an id there is nothing to open. */
	function onClick(event: MouseEvent): void {
		if (pageId === undefined) return;
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		event.preventDefault();
		openHref('#p/' + pageId);
	}
</script>

{#if page === undefined}
	<span class="plink loading"><FileText />{m.page_block_loading()}</span>
{:else if page !== null}
	<a class="plink" href={'/p/' + pageId} onclick={onClick}>
		{#if drawableIcon(page.icon) !== null}<span class="icon"><IconMark value={page.icon} size={18} /></span>{:else}<FileText />{/if}
		<span class="label">{page.title === '' ? m.editor_ph_title() : page.title}</span>
	</a>
{:else}
	<a class="plink missing" href={pageId === undefined ? undefined : '/p/' + pageId} onclick={onClick}>
		{m.mention_missing()}
	</a>
{/if}

<style>
	/* offidia's gutter-select.css:65-67: the row as an inline pill — icon, underlined title, a ground
	   on hover. The muted states are Titus's: no tree answer yet, and a page the tree no longer holds. */
	.plink {
		display: inline-flex;
		gap: 6px;
		align-items: center;
		padding: 3px 4px;
		border-radius: 4px;
		color: var(--fg);
		text-decoration: none;
		font-weight: 500;
		cursor: pointer;
		width: fit-content;
		user-select: none;
	}

	.plink:hover {
		background: var(--hover);
	}

	/* offidia underlines the title with the row's own last line (`span:last-child`). */
	.label {
		border-bottom: 1px solid var(--line);
	}

	.plink :global(svg) {
		width: 18px;
		height: 18px;
		color: var(--muted);
	}

	.plink.loading {
		color: var(--muted);
		font-weight: 400;
		cursor: default;
	}

	.plink.loading:hover {
		background: none;
	}

	.plink.missing {
		color: var(--faint);
		font-weight: 400;
		text-decoration: line-through;
	}
</style>
