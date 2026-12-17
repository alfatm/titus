/**
 * The caller's own session: the `whoami` query the gate asks with, and the two readers of the member the gate hands
 * down through context to everything it renders.
 */

import { getContext, setContext } from 'svelte';
import { api } from '#lib/api';
import { RpcError, type Member } from '#lib/api/generated';

const MEMBER_KEY = Symbol('titus:session-member');

/** Why the gate stopped at `unauthorized`: a typed answer, so the gate tests `error.is('unauthorized')`. */
export const NO_SESSION_MESSAGE = 'No live session stands behind this browser.';

/** The `whoami` query's options: the generated key and fetcher, asked once — `retry: false`. */
export function whoamiOptions() {
	return {
		...api.sessionservice.whoami.queryOptions(),
		// One question, one answer: every code, `unauthorized` included, is an answer, and asking the server
		// again would not move it. Where a re-ask is wanted, the person makes it with the gate's own button.
		retry: false
	};
}

/** The one whoami failure worth naming, out of everything the call can throw. */
export function noSession(error: unknown): RpcError | null {
	return error instanceof RpcError && error.is('unauthorized') ? error : null;
}

/** What the gate hands down: an accessor, not a snapshot — see `provideMember`. */
export interface MemberContext {
	/** The member the gate's query answered with — none while it has not answered, or where no gate stands above. */
	readonly member: Member | undefined;
}

/**
 * The gate's side, called while it initialises: it hands down a getter, because the gate provides before its
 * answer has arrived, and the member is only there to read once it has.
 */
export function provideMember(read: () => Member | undefined): void {
	setContext(MEMBER_KEY, {
		get member() {
			return read();
		}
	} satisfies MemberContext);
}

/** The member the gate above this component answers with, or none where no gate stands above. */
export function useMember(): Member | undefined {
	return getContext<MemberContext | undefined>(MEMBER_KEY)?.member;
}

/** The current member, for code that only ever renders under the gate; called outside it is a bug, not a state. */
export function getMember(): Member {
	const member = useMember();
	if (member === undefined) {
		throw new Error('getMember() was called outside the session gate');
	}
	return member;
}
