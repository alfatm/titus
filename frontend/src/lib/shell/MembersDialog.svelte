<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import { api } from '#lib/api';
	import * as m from '#lib/paraglide/messages.js';
	import { useMember } from '#lib/session/session.svelte';
	import { closeMembers, membersDialog } from './members-dialog.svelte';

	const session = useMember();
	const members = createQuery(() => ({
		...api.membersservice.list.queryOptions(),
		enabled: membersDialog.open,
		staleTime: 0
	}));
	let failedPictures = $state<Record<string, string>>({});
</script>

<Dialog bind:open={membersDialog.open} modal>
	<DialogBackdrop class="members-back" />
	<DialogContent class="members-dialog" aria-label={m.members_title({ n: members.data?.length ?? 0 })}>
		<h2>{m.members_title({ n: members.data?.length ?? 0 })}</h2>
		{#if members.isPending}
			<p>{m.members_loading()}</p>
		{:else if members.isError}
			<p>{m.members_failed()}</p>
		{:else}
			<ul>
				{#each members.data as member (member.id)}
					<li>
						{#if member.picture_url && failedPictures[member.id] !== member.picture_url}
							<img class="avatar" src={member.picture_url} alt="" referrerpolicy="no-referrer"
								onerror={() => (failedPictures[member.id] = member.picture_url ?? '')} />
						{:else}
							<span class="avatar initial" aria-hidden="true">{Array.from(member.name.trim())[0]?.toUpperCase() ?? '?'}</span>
						{/if}
						<div>
							<div>{member.name}{#if member.id === session.member?.id}{' '}<span class="muted">({m.members_you()})</span>{/if}</div>
							{#if member.email}<div class="muted">{member.email}</div>{/if}
						</div>
					</li>
				{/each}
			</ul>
		{/if}
		<button type="button" onclick={closeMembers}>{m.members_close()}</button>
	</DialogContent>
</Dialog>

<style>
	:global(.members-back[data-slot='dialog-backdrop']) {
		position: fixed; inset: 0; z-index: 80; background: rgba(15, 15, 15, 0.45);
	}
	:global(.members-dialog[data-slot='dialog-content']) {
		position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 81;
		width: min(680px, calc(100% - 48px)); max-height: 84vh; overflow: auto;
		background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow);
		padding: 18px 24px; font-size: 14px;
	}
	:global(.members-dialog h2) { font-size: 18px; font-weight: 600; }
	:global(.members-dialog ul) { list-style: none; margin: 12px 0 0; padding: 0; }
	:global(.members-dialog li) { display: flex; align-items: center; gap: 10px; padding: 6px 0; }
	:global(.members-dialog .avatar) { width: 32px; height: 32px; border-radius: 50%; object-fit: cover; flex: none; }
	:global(.members-dialog .initial) { display: grid; place-items: center; background: var(--hover); color: var(--muted); font-weight: 600; }
	:global(.members-dialog .muted) { color: var(--muted); }
	:global(.members-dialog button) {
		margin-top: 16px; padding: 5px 12px; border: 0; border-radius: 5px;
		background: var(--hover); color: var(--fg); cursor: pointer;
	}
</style>
