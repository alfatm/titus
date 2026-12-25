<!--
	@component
	The door every page under `(app)` comes through: the gate asks the server once who this browser belongs to
	(`whoami`) and renders nothing until the answer lands, so the shell never flashes in front of a stranger.

	- The member arrives: it goes down through context (`session.svelte.ts`) and the children render.
	- `unauthorized` arrives: no session stands behind this browser, so it is sent to the sign-in page, with the
	  address it came to the gate on kept in `return_to` for the way back — unless a page open under the gate
	  holds an unsaved edit: then the gate holds instead (below).
	- Anything else arrives: that is the server failing, not the session, and signing in again would not move it.
	  A line in offidia's empty-state tone says so, and the button under it asks the same question again.

	Once a member has arrived, a later failed refetch (a dropped connection, a 503) keeps the children up with the
	member they had: taking the page down over a blip would throw away whatever is open in it. Only an
	`unauthorized` answer, to `whoami` or to any other call, ends the page — any other call answering
	`unauthorized` makes the gate ask `whoami` again, so a session that expired mid-use reaches the sign-in page.

	An `unauthorized` answer with an unsaved edit in the tab holds the page instead of ending it: an edit the
	server has not stored lives only in this tab, and unmounting would throw it away with no warning. The
	children stay up with the member they had, under a banner that asks the person to sign in in a new tab; the
	banner's button asks `whoami` again, and the held edits are sent only when the member who made them answers.
	A different member answering keeps the hold — the banner names the member the edits belong to and asks to
	sign in as them. Another `unauthorized` while held keeps holding — the sign-in in the other tab may still be
	on its way.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery, hashKey, useQueryClient } from '@tanstack/svelte-query';
	import { Button } from '@ui-sdk/svelte/button';
	import type { Snippet } from 'svelte';
	import * as m from '#lib/paraglide/messages.js';
	import type { Member } from '#lib/api/generated';
	import { anyUnsaved, onAskAgain, signedInAgain } from './unsaved';
	import { noSession, provideMember, whoamiOptions } from './session.svelte';

	let { children }: { children: Snippet } = $props();

	const whoami = createQuery(() => whoamiOptions());
	const queryClient = useQueryClient();

	/** The member whose unsaved edits the gate holds the page for; null while it holds nothing. */
	let heldBy = $state<Member | null>(null);

	// The gate hands its member down before the answer exists: children mount only once it is there, and the
	// getter reads whatever the query holds at the moment someone asks. While the gate holds, the children keep
	// the member whose edits it protects, whoever the tab's current answer names.
	provideMember(() => heldBy ?? whoami.data);

	// A failure is the session's own story only when it says `unauthorized`; anything else — `internal_error`,
	// a transport fault — is a line the sign-in page has no power over.
	let refused = $derived(noSession(whoami.error));
	let signedIn = $derived(whoami.data !== undefined && refused === null);
	let unreachable = $derived(whoami.data === undefined && whoami.status === 'error' && refused === null);

	// The way the sign-in link and the redirect take this very address for the return.
	const returnTo = $derived(
		`/sign-in?return_to=${encodeURIComponent(page.url.pathname + page.url.search)}`
	);

	// The hold, decided the moment an `unauthorized` answer lands: `$derived`, not an effect that acts after
	// the render, so a page with unsaved edits never unmounts for a tick in between. The held member is sticky
	// while the gate holds: a page that lets go of its edit mid-hold keeps the page up until the right member
	// answers — and while the answer is someone else's with an edit still unsaved, the hold stands on `other`.
	let other = $derived(
		heldBy !== null && whoami.data !== undefined && refused === null && whoami.data.id !== heldBy.id
	);
	let holding = $derived(
		(refused !== null && whoami.data !== undefined && (heldBy !== null || anyUnsaved())) || other
	);
	// The banner's text: while a different member's session stands in the tab, it names whose edits they are.
	let heldMessage = $derived(
		other && heldBy !== null ? m.session_held_other({ name: heldBy.name }) : m.session_ended_held()
	);
	$effect(() => {
		// TanStack keeps the last member in `data` when a refetch fails, so this is the member whose session
		// ended — the one the held edits are the tab's for.
		if (holding && heldBy === null && whoami.data !== undefined) heldBy = whoami.data;
	});

	// The answer lands while the gate holds: only the member whose edits they are lifts the hold and is told
	// to send them. Someone else answering with an edit still unsaved keeps the holding — the banner names
	// the held member. With nothing unsaved there is nothing of the first member's left to send: a different
	// member answering lifts the hold and the pages hear about it like anyone's answer.
	$effect(() => {
		const now = whoami.data;
		if (heldBy === null || now === undefined || refused !== null) return;
		if (now.id !== heldBy.id && anyUnsaved()) return; // someone else: keep holding, the banner names who
		heldBy = null;
		signedInAgain();
	});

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

	/** A page's Reconnect, or the banner's button: ask `whoami` again, and send the held edits only to their author.
	 * While the gate holds, the resolve effect decides on the answer. Otherwise the page's socket may have died
	 * without the gate knowing (its cached member is stale): only a fresh answer counts, and another member's
	 * answer with an unsaved edit in the tab starts the hold for the member the gate had. An ask that comes while
	 * another is on its way (two pages' Reconnect) joins it: one question, one answer, one decision — two would each
	 * decide on an answer of their own, one telling the pages to send while the other holds. */
	function ask(): Promise<void> {
		if (heldBy !== null) {
			void whoami.refetch();
			return Promise.resolve();
		}
		if (asking === null) asking = askOnce().finally(() => (asking = null));
		return asking;
	}

	/** The ask on its way, which a second ask joins; null when none is. */
	let asking: Promise<void> | null = null;

	async function askOnce(): Promise<void> {
		const before = whoami.data;
		const answer = await whoami.refetch();
		if (answer.status !== 'success') return; // refused or failed: the gate's other paths hold or redirect
		const someoneElse = before !== undefined && answer.data.id !== before.id;
		if (someoneElse && anyUnsaved()) {
			heldBy = before;
			return;
		}
		signedInAgain();
	}

	// A page's Reconnect goes through the gate: it answers the registry's ask with the check above, and lets
	// go when the gate is destroyed.
	const releaseAsk = onAskAgain(() => void ask());
	$effect(() => () => releaseAsk());

	// No session, and nothing unsaved to keep: off to the sign-in page, with this very address for the way
	// back. `replaceState` — the gate was never a place anyone could return to. While the browser travels, the
	// gate renders nothing. While the tab holds an unsaved edit the banner stands in its place instead.
	$effect(() => {
		if (refused && !holding) void goto(returnTo, { replaceState: true });
	});
</script>

{#if holding}
	<p class="held" role="alert">
		{heldMessage}
		<a class="again-link" href={returnTo} target="_blank" rel="noopener">{m.signin_button()}</a>
		<button class="again" type="button" onclick={() => void ask()}>{m.session_signed_in_again()}</button>
	</p>
{/if}

{#if signedIn || holding}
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

	/* A strip floating at the foot of the window, over the page it holds: the app frame is exactly the
	   viewport high, so anything in the flow would push it past the bottom; the top-left corner is the
	   sidebar toggle's. */
	.held {
		position: fixed;
		bottom: 16px;
		left: 50%;
		z-index: 50;
		transform: translateX(-50%);
		max-width: min(640px, calc(100vw - 32px));
		margin: 0;
		padding: 8px 14px;
		color: var(--fg);
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		font-size: 13.5px;
		text-align: center;
		line-height: 1.6;
	}

	.again-link {
		margin-inline-start: 8px;
		color: inherit;
		text-decoration: underline;
	}

	.again {
		margin-inline-start: 8px;
		padding: 2px 10px;
		font: inherit;
		color: var(--fg);
		background: var(--hover);
		border: none;
		border-radius: 5px;
		cursor: pointer;
	}
</style>
