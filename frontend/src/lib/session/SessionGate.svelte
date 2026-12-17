<!--
	@component
	The door every page under `(app)` comes through: the gate asks the server once who this browser belongs to
	(`whoami`) and renders nothing until the answer lands, so the shell never flashes in front of a stranger.

	- The member arrives: it goes down through context (`session.svelte.ts`) and the children render.
	- `unauthorized` arrives: no session stands behind this browser, so it is sent to the sign-in page, with the
	  address it came to the gate on kept in `return_to` for the way back.
	- Anything else arrives: that is the server failing, not the session, and signing in again would not move it.
	  A line in offidia's empty-state tone says so, and the button under it asks the same question again.

	The branches read the query's own status, and the failure branch re-reads its error code while it shows: a
	session that died between one answer and the next must send the browser to the sign-in page, and an
	`unauthorized` answer says nothing even where a line about it could be read as the server's refusal.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@ui-sdk/svelte/button';
	import type { Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { noSession, provideMember, whoamiOptions } from './session.svelte';

	let { children }: { children: Snippet } = $props();

	// One query, mounted here, asked once: its options carry `retry: false`, so nobody asks behind the gate's back.
	const whoami = createQuery(() => whoamiOptions());

	// The gate hands its member down before the answer exists: children mount only once it is there, and the
	// getter reads whatever the query holds at the moment someone asks.
	provideMember(() => whoami.data);

	// A failure is the session's own story only when it says `unauthorized`; anything else — `internal_error`,
	// a transport fault — is a line the sign-in page has no power over.
	let refused = $derived(noSession(whoami.error));
	let unreachable = $derived(whoami.status === 'error' && refused === null);

	// No session: off to the sign-in page, with this very address for the way back. `replaceState` — the gate
	// was never a place anyone could return to. While the browser travels, the gate renders nothing.
	$effect(() => {
		if (refused) {
			void goto(`/sign-in?return_to=${encodeURIComponent(page.url.pathname + page.url.search)}`, {
				replaceState: true
			});
		}
	});
</script>

{#if whoami.status === 'success'}
	{@render children()}
{:else if unreachable}
	<div class="unreachable">
		<p class="line">{m.session_server_unreachable()}</p>
		<Button
			class="cursor-pointer rounded-[5px] bg-[color:var(--hover)] px-[14px] py-[5px] text-[13.5px] text-[color:var(--fg)] hover:bg-[color:var(--press)]"
			onclick={() => void whoami.refetch()}
		>
			{m.session_try_again()}
		</Button>
	</div>
{/if}

<style>
	/* The whole frame, centred: the shell is not mounted here, so this line stands alone. */
	.unreachable {
		min-height: 100vh;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
	}

	/* offidia's empty state: the tone of a line that names nothing to click. */
	.line {
		margin: 0;
		color: var(--faint);
		font-size: 13.5px;
		text-align: center;
		line-height: 1.6;
	}
</style>
