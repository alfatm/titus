<!--
	A Mermaid diagram's drawing under (or instead of) its code (D-048): the code drawn by `drawDiagram` a quarter of a second
	after the last change, at once when the box first shows and again when the theme changes. The drawing reaches the page
	only as the address of an `<img>` (a `blob:` one, freed when replaced), at its natural size and never wider than the
	block, its `alt` the diagram's own title or *Diagram*. Code that does not draw leaves the last drawing that did, faint,
	with the reason under it as text in the danger colour; an empty code shows one short example instead. While a drawing is
	on its way the box keeps its height, so typing never makes the page jump.
-->
<script lang="ts">
	import { onDestroy } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { theme } from '#lib/theme/theme.svelte';
	import { diagramTitle, drawDiagram } from './mermaid';

	let { code, under = false }: { code: string; under?: boolean } = $props();

	/** How long the box waits after the last change before it draws, ms. */
	const PAUSE = 250;

	/** The last drawing that drew: its image address and natural size. */
	let shown = $state<{ src: string; width: number; height: number } | null>(null);
	/** Why the last code did not draw; null when it did. */
	let failed = $state<string | null>(null);
	/** The box's height kept while a drawing is on its way, px; 0: none kept. */
	let held = $state(0);
	let box = $state<HTMLDivElement | null>(null);

	const dark = $derived(theme.current === 'dark');
	const empty = $derived(code.trim() === '');
	const alt = $derived(diagramTitle(code) || m.mermaid_alt());

	let first = true;
	$effect(() => {
		const text = code;
		const inDark = dark;
		if (text.trim() === '') {
			failed = null;
			held = 0;
			return;
		}
		const stop = new AbortController();
		const wait = first ? 0 : PAUSE;
		first = false;
		held = box?.offsetHeight ?? 0;
		const timer = setTimeout(() => {
			drawDiagram(text, inDark, stop.signal).then(
				(answer) => {
					if (stop.signal.aborted) return;
					held = 0;
					if ('error' in answer) {
						failed = answer.error;
						return;
					}
					const src = URL.createObjectURL(new Blob([answer.svg], { type: 'image/svg+xml' }));
					if (shown !== null) URL.revokeObjectURL(shown.src);
					shown = { src, width: answer.width, height: answer.height };
					failed = null;
				},
				() => {
					// skipped: a newer code or theme asked for its own drawing
				}
			);
		}, wait);
		return () => {
			clearTimeout(timer);
			stop.abort();
		};
	});

	onDestroy(() => {
		if (shown !== null) URL.revokeObjectURL(shown.src);
	});
</script>

<div class="mmd" class:under bind:this={box} style:min-height={held > 0 ? `${held}px` : undefined} contenteditable="false">
	{#if empty}
		<p class="mmd-msg">{m.mermaid_example()}</p>
	{:else}
		{#if shown !== null}
			<img
				src={shown.src}
				{alt}
				width={Math.round(shown.width)}
				height={Math.round(shown.height)}
				class:faint={failed !== null}
				draggable="false"
			/>
		{/if}
		{#if failed !== null}
			<p class="mmd-msg err">{failed}</p>
		{/if}
	{/if}
</div>

<style>
	/* offidia's `.mmd-view` and `.mmd-msg` (block-button-synced-mermaid.css:64-72), the diagram under the code. */
	.mmd {
		overflow-x: auto;
		padding: 34px 18px 16px;
		min-width: 0;
		text-align: center;
	}

	.mmd.under {
		padding-top: 12px;
		border-top: 1px solid var(--line);
	}

	img {
		max-width: 100%;
		height: auto;
		vertical-align: top;
	}

	img.faint {
		opacity: 0.35;
	}

	.mmd-msg {
		margin: 0;
		color: var(--muted);
		font-size: 13px;
		text-align: left;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}

	.mmd-msg.err {
		color: var(--danger);
	}

	img + .mmd-msg {
		margin-top: 8px;
	}
</style>
