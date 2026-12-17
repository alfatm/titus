<!--
	@component
	The door every page under `(app)` comes through: the gate asks the server once who this browser belongs to
	(`whoami`) and renders nothing until the answer lands, so the shell never flashes in front of a stranger.

	- The member arrives: it goes down through context (`session.svelte.ts`) and the children render.
	- `unauthorized` arrives: no session stands behind this browser, so it is sent to the sign-in page, with the
	  address it came to the gate on kept in `return_to` for the way back.
	- Anything else arrives: that is the server failing, not the session, and signing in again would not move it.
	  A line in offidia's empty-state tone says so, and the button under it asks the same question again.

	Once a member has arrived, a later failed refetch (a dropped connection, a 503) keeps the children up with the
	member they had: taking the page down over a blip would throw away whatever is open in it. Only an
	`unauthorized` answer, to `whoami` or to any other call, ends the page — any other call answering
	`unauthorized` makes the gate ask `whoami` again, so a session that expired mid-use reaches the sign-in page.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery, hashKey, useQueryClient } from '@tanstack/svelte-query';
	import { Button } from '@ui-sdk/svelte/button';
	import type { Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import { noSession, provideMember, whoamiOptions } from './session.svelte';

	let { children }: { children: Snippet } = $props();

	const whoami = createQuery(() => whoamiOptions());
	const queryClient = useQueryClient();

	// The gate hands its member down before the answer exists: children mount only once it is there, and the
	// getter reads whatever the query holds at the moment someone asks.
	provideMember(() => whoami.data);

	// A failure is the session's own story only when it says `unauthorized`; anything else — `internal_error`,
	// a transport fault — is a line the sign-in page has no power over.
	let refused = $derived(noSession(whoami.error));
	let signedIn = $derived(whoami.data !== undefined && refused === null);
	let unreachable = $derived(whoami.data === undefined && whoami.status === 'error' && refused === null);

	// Any other call answering `unauthorized` means the session may have died: ask `whoami`, whose answer decides.
	// `whoami`'s own failures are left out — they are already the gate's to read, and re-asking would loop.
	$effect(() => {
		const own = hashKey(whoamiOptions().queryKey);
		const recheck = (error: unknown): void => {
			if (noSession(error) !== null) void whoami.refetch();
		};
		const offQueries = queryClient.getQueryCache().subscribe((event) => {
			if (event.type === 'updated' && event.action.type === 'error' && event.query.queryHash !== own) {
				recheck(event.action.error);
			}
		});
		const offMutations = queryClient.getMutationCache().subscribe((event) => {
			if (event.type === 'updated' && event.action.type === 'error') recheck(event.action.error);
		});
		return () => {
			offQueries();
			offMutations();
		};
	});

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

{#if signedIn}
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
