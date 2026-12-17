<!--
	@component
	The left column, as offidia's sidebar: its own tone edged by a hairline, a head row at the top that stands where the
	fixed sidebar button of `Shell.svelte` sits, a scrolling middle that will hold the page tree, and the workspace name
	at the bottom, over a hairline of its own.

	Today the middle holds one empty-state line: the page tree arrives with the API. The buttons at the foot are the
	member's sign-out and the appearance flip, offidia's theme switch; the ⋯ menu that carries them in offidia waits
	for the actions it would offer. The name carries the server's version in its `title` once the query answers;
	while the answer is unknown or failed, it carries none — a missing version is not worth a broken corner.

	The member row above the workspace belongs to the session gate: the sidebar under it shows who is signed in,
	and a sign-out POST ends that session at the server. The row renders only where a member is known — a sidebar
	standing over no gate has none to show, a state this build reaches only from tests.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { LogOut, Moon, Sun } from '@lucide/svelte';
	import { Button } from '@ui-sdk/svelte/button';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { useMember } from '#lib/session/session.svelte';
	import { theme } from '#lib/theme/theme.svelte';

	let { hidden = false }: { hidden?: boolean } = $props();

	let dark = $derived(theme.current === 'dark');
	let switchLabel = $derived(dark ? m.shell_theme_switch_light() : m.shell_theme_switch_dark());

	// Read once, while the component initialises (context is only readable then): the gate mounts its children
	// only with the answer in hand, so the member is the whole story from here on.
	const member = useMember();
	const initial = member ? member.name.slice(0, 1).toUpperCase() : '';

	// The public answer of the instance this shell runs against; a failed query leaves `data` unset, which is the
	// same look as "not answered yet": no title.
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
	 * A failed sign-out says nothing and changes nothing: the session is probably still live, the member is who
	 * they were, and the button is where they left it — trying again needs no explaining.
	 */
	async function signOut(): Promise<void> {
		try {
			const response = await fetch('/v1/auth/sign-out', { method: 'POST' });
			if (!response.ok) return;
		} catch {
			return;
		}
		queryClient.clear();
		void goto('/sign-in');
	}
</script>

<aside class="sidebar" class:hidden aria-label={m.shell_sidebar_label()}>
	<div class="side-header"></div>
	<div class="side-scroll">
		<p class="side-empty">{m.shell_pages_empty()}</p>
	</div>
	{#if member}
		<div class="member">
			{#if member.picture_url}
				<img class="avatar" src={member.picture_url} alt="" referrerpolicy="no-referrer" />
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
