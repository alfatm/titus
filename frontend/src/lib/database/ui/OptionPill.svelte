<!--
	An option as a coloured pill (offidia's `.pill`, db-base.css): its ground the option's colour mixed into the page's
	ground, so the dark theme needs nothing of its own; a colour that is none of the editor's reads as the default one.
	With `group` it is a status's: rounder, a dot before the name, ✓ in place of the dot once done, and the group said in
	words to a screen reader, so neither the colour nor the mark alone tells it. An option with no name keeps a space's
	width. `children` stands after the name (a `×`). The page's tags (`TagPill`) wear this pill too: its colours live here.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	import { COLOR_NAMES } from '#lib/editor/model/schema';
	import type { StatusGroup } from '../types';
	import { statusGroupLabel } from './labels';

	let {
		name,
		color,
		group,
		small = false,
		children,
		...rest
	}: {
		name: string;
		/** A name of the editor's colours; absent or unknown: the default one. */
		color?: string;
		/** A status's group: the pill is then a status's. */
		group?: StatusGroup;
		small?: boolean;
		children?: Snippet;
	} & Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'color'> = $props();

	const c = $derived(color !== undefined && COLOR_NAMES.includes(color) ? color : undefined);
</script>

<span
	{...rest}
	class="pill"
	class:small
	class:st={group !== undefined}
	class:done={group === 'done'}
	data-c={c}
	data-option-pill
	>{name === '' ? ' ' : name}{#if group !== undefined}<span class="sr">, {statusGroupLabel(group)}</span
		>{/if}{@render children?.()}</span
>

<style>
	.pill {
		--pc: var(--faint);
		display: inline-flex;
		align-items: center;
		border-radius: 3px;
		padding: 0 6px;
		font-size: 14px;
		line-height: 22px;
		white-space: nowrap;
		max-width: 100%;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		vertical-align: middle;
		color: var(--fg);
		background: color-mix(in srgb, var(--pc) 24%, var(--bg));
	}

	.pill.small {
		font-size: 12px;
		line-height: 18px;
	}

	/* A status: rounder, a dot of its colour before the name; done: ✓ in its place. */
	.pill.st {
		border-radius: 10px;
		padding: 0 8px 0 7px;
	}

	.pill.st::before {
		content: '';
		flex: none;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--pc);
		margin-right: 5px;
	}

	.pill.st.done::before {
		content: '✓';
		width: auto;
		height: auto;
		background: none;
		border-radius: 0;
		color: var(--pc);
		font-size: 11px;
		font-weight: 700;
		margin-right: 4px;
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.pill[data-c='gray'] {
		--pc: var(--t-gray);
	}
	.pill[data-c='brown'] {
		--pc: var(--t-brown);
	}
	.pill[data-c='orange'] {
		--pc: var(--t-orange);
	}
	.pill[data-c='yellow'] {
		--pc: var(--t-yellow);
	}
	.pill[data-c='green'] {
		--pc: var(--t-green);
	}
	.pill[data-c='blue'] {
		--pc: var(--t-blue);
	}
	.pill[data-c='purple'] {
		--pc: var(--t-purple);
	}
	.pill[data-c='pink'] {
		--pc: var(--t-pink);
	}
	.pill[data-c='red'] {
		--pc: var(--t-red);
	}
</style>
