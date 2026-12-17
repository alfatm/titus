<!--
	@component
	The left column, as offidia's sidebar: its own tone edged by a hairline, a head row at the top that stands where the
	fixed sidebar button of `Shell.svelte` sits, a scrolling middle that will hold the page tree, and the workspace name
	at the bottom, over a hairline of its own.

	Today the middle holds one empty-state line: the page tree arrives with the API. The button at the workspace name is
	the appearance flip, offidia's theme switch; the ⋯ menu that carries it in offidia waits for the actions it would
	offer. The name carries the server's version in its `title` once the query answers; while the answer is unknown or
	failed, it carries none — a missing version is not worth a broken corner.
-->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { Moon, Sun } from '@lucide/svelte';
	import { Button } from '@ui-sdk/svelte/button';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { theme } from '#lib/theme/theme.svelte';

	let { hidden = false }: { hidden?: boolean } = $props();

	let dark = $derived(theme.current === 'dark');
	let switchLabel = $derived(dark ? m.shell_theme_switch_light() : m.shell_theme_switch_dark());

	// The public answer of the instance this shell runs against; a failed query leaves `data` unset, which is the
	// same look as "not answered yet": no title.
	const instance = createQuery(() => api.instanceservice.info.queryOptions());
	let versionTitle = $derived(
		instance.data ? m.shell_workspace_version({ version: instance.data.version }) : undefined
	);
</script>

<aside class="sidebar" class:hidden aria-label={m.shell_sidebar_label()}>
	<div class="side-header"></div>
	<div class="side-scroll">
		<p class="side-empty">{m.shell_pages_empty()}</p>
	</div>
	<div class="ws">
		<span class="ws-name" title={versionTitle}>{m.shell_workspace_name()}</span>
		<div class="ws-actions">
			<Button
				class="grid h-7 w-[26px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--muted)] hover:bg-[color:var(--hover)]"
				onclick={() => theme.toggle()}
				title={switchLabel}
				aria-label={switchLabel}
			>
				{#if dark}
					<Sun size={16} />
				{:else}
					<Moon size={16} />
				{/if}
			</Button>
		</div>
	</div>
</aside>

<style>
	/* offidia's css/sidebar.css, the rules this column lives by. */
	.sidebar {
		position: relative;
		width: var(--side-w, 250px);
		flex: none;
		background: var(--side);
		border-right: 1px solid var(--line);
		display: flex;
		flex-direction: column;
		min-height: 0;
		font-size: 14px;
		user-select: none;
	}

	.sidebar.hidden {
		display: none;
	}

	@media (max-width: 760px) {
		.sidebar {
			position: absolute;
			z-index: 40;
			height: 100%;
			max-width: calc(100vw - 48px);
			box-shadow: var(--shadow);
		}
	}

	@media print {
		.sidebar {
			display: none;
		}
	}

	/* The head row: 46px, with the left 46px kept clear for the sidebar button that floats over it. */
	.side-header {
		height: 46px;
		flex: none;
		padding: 0 8px 0 46px;
	}

	/* The section list and the tree, inside one scroll box. A row picks the text off the left edge, as a tree row does. */
	.side-scroll {
		flex: 1;
		min-height: 0;
		overflow: auto;
		padding: 0 6px 12px;
		user-select: none;
	}

	/* An empty section, in the tone offidia gives a line that names nothing to click. (Its margin is already gone with
	   Tailwind's preflight.) */
	.side-empty {
		padding: 8px;
		color: var(--faint);
	}

	/* The workspace at the foot: its name, and the actions beside it. */
	.ws {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: none;
		padding: 6px 8px 6px 14px;
		border-top: 1px solid var(--line);
		font-weight: 600;
	}

	.ws-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 6px 2px;
	}

	.ws-actions {
		display: flex;
		flex: none;
		gap: 2px;
		margin-left: auto;
	}
</style>
