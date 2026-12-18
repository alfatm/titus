<!--
	@component
	The left column, as offidia's sidebar: its own tone edged by a hairline, a head row at the top that stands where the
	fixed sidebar button of `Shell.svelte` sits, a scrolling middle that holds the page tree, and the workspace name
	at the bottom, over a hairline of its own.

	The middle is the page tree: the *Pages* head and its rows, in `PageTree`. The buttons at the foot are the
	trash door, the member's sign-out and the appearance flip, offidia's theme switch; the ⋯ menu that carries
	them in offidia waits for the actions it would offer. The workspace name shows the server's version as a
	hover tip once the query answers; while the answer is unknown or failed it carries none — a missing version
	is not worth a broken corner.

	The member row above the workspace belongs to the session gate: the sidebar under it shows who is signed in,
	and a sign-out POST ends that session at the server. The row follows the gate's latest answer, and drops out
	for the moment sign-out clears the cache while the gate takes the page down.

	The Search item under the head row opens the search dialog, offidia's `side-btn`; its key hint is the
	shell's Ctrl+P.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { LogOut, Moon, Search, Sun, Trash2 } from '@lucide/svelte';
	import { Button } from '@ui-sdk/svelte/button';
	import type { ComponentProps } from 'svelte';
	import type { TooltipTrigger } from '@ui-sdk/svelte/tooltip';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { openSearch } from '#lib/search/search-dialog.svelte';
	import { useMember } from '#lib/session/session.svelte';
	import { anyUnsaved } from '#lib/session/unsaved';
	import { theme } from '#lib/theme/theme.svelte';
	import { isApplePlatform, shortcutLabel } from '#lib/ui/menu';
	import Tip from '#lib/ui/Tip.svelte';
	import PageTree from './PageTree.svelte';
	import { openTrash } from './trash-dialog.svelte';

	/** The trigger props `Tip` hands its snippet; the workspace name spreads them onto its own `<span>`. */
	type TipTriggerProps = Parameters<NonNullable<ComponentProps<typeof TooltipTrigger>['render']>>[0]['props'];

	let { hidden = false }: { hidden?: boolean } = $props();

	let dark = $derived(theme.current === 'dark');
	let switchLabel = $derived(dark ? m.shell_theme_switch_light() : m.shell_theme_switch_dark());

	// The context is only readable while the component initialises; its `member` is read where it renders, so a
	// refetched name or picture shows.
	const session = useMember();
	let member = $derived(session.member);
	// The first character, a whole emoji included; a blank name still shows a mark rather than an empty circle.
	let initial = $derived(Array.from(member?.name.trim() ?? '')[0]?.toUpperCase() ?? '?');
	// A picture that fails to load gives way to the initial, not a broken image; a new address gets its own try.
	let failedPicture = $state<string | null | undefined>();

	// The public answer of the instance this shell runs against; a failed query leaves `data` unset, which is the
	// same look as "not answered yet": no tip.
	const instance = createQuery(() => api.instanceservice.info.queryOptions());
	let versionTitle = $derived(
		instance.data ? m.shell_workspace_version({ version: instance.data.version }) : undefined
	);

	const queryClient = useQueryClient();

	/**
	 * End the session at the server, forget everything it answered, and stand at the sign-in page. The bare
	 * `fetch` is the one the page is on: same origin, credentials default — the session cookie rides along, and
	 * that is what lets the server delete the session this browser belongs to.
	 *
	 * Sign-out is a teardown the page cannot survive with an unsaved edit, so when the tab holds one it asks
	 * first and stays put on a "no". A failed sign-out says nothing and changes nothing: the session is
	 * probably still live, the member is who they were, and the button is where they left it — trying again
	 * needs no explaining.
	 */
	async function signOut(): Promise<void> {
		const unsaved = anyUnsaved();
		if (unsaved) {
			const leave = confirm(m.signout_unsaved_confirm());
			if (!leave) return;
		}
		try {
			const response = await fetch('/v1/auth/sign-out', { method: 'POST' });
			if (!response.ok) {
				// Nothing for the member to act on, but a trace for whoever looks: a 403 here usually means the
				// page's origin is not the one the server is configured with.
				console.warn(`sign-out refused: ${response.status}`);
				return;
			}
		} catch {
			return;
		}
		queryClient.clear();
		void goto('/sign-in');
	}
</script>

<aside class="sidebar" class:hidden aria-label={m.shell_sidebar_label()}>
	<div class="side-header"></div>
	<button type="button" class="side-btn" onclick={() => openSearch()}>
		<span class="si" aria-hidden="true"><Search size={17} /></span>
		<span class="sl">{m.search_open()}</span>
		<span class="sk">{shortcutLabel('Ctrl+P', isApplePlatform())}</span>
	</button>
	<div class="side-scroll">
		<PageTree />
	</div>
	{#if member}
		<div class="member">
			{#if member.picture_url && member.picture_url !== failedPicture}
				<img
					class="avatar"
					src={member.picture_url}
					alt=""
					referrerpolicy="no-referrer"
					onerror={() => (failedPicture = member?.picture_url)}
				/>
			{:else}
				<span class="avatar initial" aria-hidden="true">{initial}</span>
			{/if}
			<span class="member-name">{member.name}</span>
			<div class="ws-actions">
				<Button
					class="grid h-7 w-[26px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--muted)] hover:bg-[color:var(--hover)]"
					onclick={() => void signOut()}
					title={m.shell_sign_out()}
					aria-label={m.shell_sign_out()}
				>
					<LogOut size={16} />
				</Button>
			</div>
		</div>
	{/if}
	<div class="ws">
		{#if versionTitle !== undefined}
			<Tip text={versionTitle} trigger={wsName} />
		{:else}
			<span class="ws-name">{m.shell_workspace_name()}</span>
		{/if}
		<div class="ws-actions">
			<Button
				class="grid h-7 w-[26px] cursor-pointer place-items-center rounded-[5px] p-0 text-[color:var(--muted)] hover:bg-[color:var(--hover)]"
				onclick={() => openTrash()}
				title={m.trash_open()}
				aria-label={m.trash_open()}
			>
				<Trash2 size={16} />
			</Button>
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

{#snippet wsName(props: TipTriggerProps)}
	<span {...props} class="ws-name">{m.shell_workspace_name()}</span>
{/snippet}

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

	/* The Search item under the head row (offidia sidebar.css:37-38,83): a bare row, its key hint at the
	   right edge; the icon box is icons.css:27. */
	.side-btn {
		display: flex;
		align-items: center;
		gap: 8px;
		margin: 0 6px;
		padding: 5px 8px;
		border: 0;
		background: none;
		border-radius: 5px;
		cursor: pointer;
		color: var(--muted);
		text-align: left;
		width: calc(100% - 12px);
		font: inherit;
		flex: none;
	}

	.side-btn:hover {
		background: var(--hover);
	}

	.si {
		width: 18px;
		height: 18px;
		display: grid;
		place-items: center;
		flex: none;
	}

	.sk {
		margin-left: auto;
		font-size: 12px;
		color: var(--faint);
	}

	/* The section list and the tree, inside one scroll box. A row picks the text off the left edge, as a tree row does. */
	.side-scroll {
		flex: 1;
		min-height: 0;
		overflow: auto;
		padding: 0 6px 12px;
		user-select: none;
	}

	/* The member above the workspace: their face or initial, their name, and the door out. */
	.member {
		display: flex;
		align-items: center;
		gap: 6px;
		flex: none;
		padding: 6px 8px 6px 12px;
		border-top: 1px solid var(--line);
	}

	/* 20px round, offidia's avatar size: the photo the provider sent, or the initial over its hover tone. */
	.avatar {
		width: 20px;
		height: 20px;
		border-radius: 50%;
		flex: none;
		object-fit: cover;
	}

	.initial {
		display: grid;
		place-items: center;
		background: var(--hover);
		color: var(--muted);
		font-size: 11px;
		font-weight: 600;
	}

	.member-name {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 6px 2px;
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
