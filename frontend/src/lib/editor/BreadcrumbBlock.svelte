<!--
	The path a `breadcrumb` block draws (offidia's `view-breadcrumb`, `block-toc-breadcrumb.css`): the page's
	ancestors root down, then the page itself, `/` between them. The block stores only its type; the path is read
	when it is drawn: the ancestors from the tree query's answer (`trail`, which a fresh answer redraws, so a parent
	renamed or moved by anyone shows with it), the page's own crumb from its document, so its title shows as it is
	typed. While there is no tree answer, for a top-level page and for a page in the trash, the page's own crumb stands
	alone; there is no *Loading…*. In a version of the history the ancestors are today's, the page's own crumb that
	version's. Moved to another page, the block shows that page's path.

	An ancestor is a link: a plain click is SvelteKit's navigation to it, a chord or a middle click the browser's.
	The page itself is plain text marked `aria-current="page"`. Each crumb is cut at 240px with its full title in its
	tooltip; the row wraps.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { drawableIcon } from '#lib/ui/page-icon';
	import { crumbsOf } from './breadcrumb';
	import type { PageModel } from './model/page';
	import type { MentionPage } from './page-ops';

	let { model, pageId, trail }: { model: PageModel; pageId: string; trail: MentionPage[] | undefined } = $props();

	// The page's own title and icon, watched as `Title.svelte` watches the title: from the moment this block comes
	// into being. Bound to the initial `model`: a block is drawn under one page.
	// svelte-ignore state_referenced_locally
	const titleText = model.doc.getText('title');
	// svelte-ignore state_referenced_locally
	let title = $state(model.title());
	// svelte-ignore state_referenced_locally
	let icon = $state(model.icon());
	const onTitle = (): void => {
		title = titleText.toString();
	};
	titleText.observe(onTitle);
	onDestroy(() => titleText.unobserve(onTitle));
	// svelte-ignore state_referenced_locally
	onDestroy(model.observeIcon(() => (icon = model.icon())));

	const crumbs = $derived(crumbsOf(trail, pageId, title, icon));

	/** A crumb's title as drawn: *Untitled* while it has none. */
	function named(crumb: MentionPage): string {
		return crumb.title === '' ? m.editor_ph_title() : crumb.title;
	}
</script>

<nav class="bcrumb" aria-label={m.breadcrumb_label()}>
	{#each crumbs as crumb, index (crumb.id)}
		{#if index > 0}<span class="sep" aria-hidden="true">/</span>{/if}
		{#if index === crumbs.length - 1}
			<span class="crumb cur" aria-current="page" title={named(crumb)}>{@render inner(crumb)}</span>
		{:else}
			<a class="crumb" href={'/p/' + crumb.id} title={named(crumb)}>{@render inner(crumb)}</a>
		{/if}
	{/each}
</nav>

{#snippet inner(crumb: MentionPage)}
	{#if drawableIcon(crumb.icon) !== null}<span class="ci"><IconMark value={crumb.icon} size={14} /></span>{/if}
	<span class="ct">{named(crumb)}</span>
{/snippet}

<style>
	/* offidia's block-toc-breadcrumb.css: muted crumbs that wrap, a ground on hover, the page itself in the text
	   colour, each cut at 240px with an ellipsis. */
	.bcrumb {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		padding: 2px 0;
		font-size: 14px;
		color: var(--muted);
	}

	.crumb {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 240px;
		min-width: 0;
		padding: 1px 6px;
		border-radius: 4px;
		color: inherit;
		text-decoration: none;
	}

	a.crumb:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.cur {
		color: var(--fg);
	}

	/* A block that wears a colour: its crumbs wear it too. */
	:global(.blk[data-fg]) .bcrumb,
	:global(.blk[data-fg]) .cur {
		color: inherit;
	}

	.ci {
		flex: none;
		display: inline-flex;
	}

	.ct {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.sep {
		color: var(--faint);
	}
</style>
