<!--
	A feed card's page text (D-068, offidia's `.fd-wrap`): drawn read only by the page editor the history's preview uses,
	over the feed's own copy of the page, its head (cover, icon, title, tags) left out; cut at offidia's height with a fade
	when it holds more. Until it is read it keeps the height it last took, or a short one, so the cards around do not
	jump; a page that cannot be read says so with *Try again*; a page with no text draws nothing.

	Inside, nothing takes the focus but a link, and the blocks' ids are renamed (`data-fid`), so the page around a feed
	shown in a block finds none of them in its search, its comments or its selection. A press on a link follows it; a
	press anywhere else is the card's.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import { openHref } from '#lib/editor/link';
	import PageEditor from '#lib/editor/PageEditor.svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { FeedBody } from '../../feed-bodies.svelte';

	let {
		row,
		body,
		height,
		onretry,
		onmeasure
	}: {
		row: string;
		/** Undefined until the card was near the window. */
		body: FeedBody | undefined;
		/** The height it last took, px; undefined when never drawn. */
		height: number | undefined;
		onretry: () => void;
		onmeasure: (px: number) => void;
	} = $props();

	/** offidia's `.fd-wrap` height. */
	const MAX = 420;
	/** What an unread body keeps when it never took a height. */
	const GUESS = 120;

	let wrap = $state<HTMLElement | undefined>(undefined);
	let tall = $state(false);
	let resizer: ResizeObserver | null = null;

	/** Keep the page drawn inside quiet: links alone take the focus, and no block answers to a block id. */
	function quiet(node: HTMLElement): { destroy(): void } {
		const settle = (): void => {
			for (const el of node.querySelectorAll<HTMLElement>('[data-id]')) {
				el.setAttribute('data-fid', el.getAttribute('data-id') ?? '');
				el.removeAttribute('data-id');
			}
			for (const el of node.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex], [contenteditable="true"], iframe, video, audio')) {
				if (el.getAttribute('tabindex') !== '-1') el.setAttribute('tabindex', '-1');
			}
		};
		settle();
		const watch = new MutationObserver(settle);
		watch.observe(node, { childList: true, subtree: true });
		return { destroy: () => watch.disconnect() };
	}

	/** A press on a link inside follows it here: the editor drawing the text leaves a press inside a database's view to
	 * the view, and the card would take it for its own. */
	function onLink(event: MouseEvent): void {
		const a = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[href]');
		if (a == null || event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const href = a.getAttribute('href') ?? '';
		if (href !== '') openHref(href, { newTab: event.ctrlKey || event.metaKey });
	}

	$effect(() => {
		const el = wrap;
		if (el === undefined || el === null) return;
		resizer = new ResizeObserver(() => {
			const inner = el.firstElementChild as HTMLElement | null;
			const full = inner?.scrollHeight ?? 0;
			tall = full > MAX;
			onmeasure(Math.min(full, MAX));
		});
		const inner = el.firstElementChild;
		if (inner !== null) resizer.observe(inner);
		return () => {
			resizer?.disconnect();
			resizer = null;
		};
	});

	onDestroy(() => resizer?.disconnect());
</script>

{#if body === undefined || body.state === 'reading'}
	<div class="fd-wait" style:height={`${height ?? GUESS}px`} aria-busy="true" data-feed-reading>
		<span class="sr-only">{m.db_feed_reading()}</span>
	</div>
{:else if body.state === 'failed'}
	<div class="fd-fail" data-feed-failed>
		<span>{m.db_feed_failed()}</span>
		<button type="button" class="fd-retry" onclick={(event) => (event.stopPropagation(), onretry())} data-feed-retry>{m.db_feed_retry()}</button>
	</div>
{:else if body.state === 'ready'}
	<div class="fd-wrap" class:more={tall || body.cut} bind:this={wrap} data-feed-body={row}>
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions: a link inside keeps its own
		     Enter; only its press is followed here -->
		<div class="fd-page" use:quiet onclickcapture={onLink}>
			{#key body}
				<PageEditor model={body.model} undo={body.undo} pageId={row} readonly />
			{/key}
		</div>
	</div>
{/if}

<style>
	/* offidia's `.fd-wrap` (db-view-feed.css): the text cut at 420px, a fade over its last 72px when it holds more. */
	.fd-wrap {
		position: relative;
		max-height: 420px;
		overflow: hidden;
		margin-top: 8px;
		padding-top: 6px;
		border-top: 1px solid var(--line);
	}

	.fd-wrap.more::after {
		content: '';
		position: absolute;
		inset: auto 0 0 0;
		height: 72px;
		background: linear-gradient(to bottom, transparent, var(--bg));
		pointer-events: none;
	}

	/* The page drawn as text alone: no head, no column of its own, the wide look's margins included. */
	.fd-page :global(.page.page.page) {
		max-width: none;
		margin: 0;
		padding: 0;
	}

	.fd-page :global(.page-head),
	.fd-page :global(.page-cover) {
		display: none;
	}

	.fd-wait {
		margin-top: 6px;
		border-radius: 4px;
		background: var(--side);
		opacity: 0.6;
	}

	.fd-fail {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 6px;
		font-size: 13px;
		color: var(--muted);
	}

	.fd-retry {
		padding: 2px 8px;
		border: 1px solid var(--line);
		border-radius: 4px;
		background: var(--bg);
		color: var(--fg);
		font: inherit;
		cursor: pointer;
	}

	.fd-retry:focus-visible {
		outline: 2px solid var(--accent);
	}

	@media print {
		.fd-wrap {
			max-height: none;
		}

		.fd-wrap.more::after {
			display: none;
		}
	}
</style>
