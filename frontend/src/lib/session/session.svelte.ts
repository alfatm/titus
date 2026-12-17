/**
 * The caller's own session: the `whoami` query the gate asks with, and the two readers of the member the gate hands
 * down through context to everything it renders.
 */

import { getContext, setContext } from 'svelte';
import { api } from '#lib/api';
import { RpcError, type Member } from '#lib/api/generated';

const MEMBER_KEY = Symbol('titus:session-member');

/** The `whoami` query's options. The app's default retry stands: an `RpcError`, `unauthorized` included, is an
 * answer and is not asked again; one dropped connection is, so a blip at load does not paint the failure line. */
export function whoamiOptions() {
	return api.sessionservice.whoami.queryOptions();
}

/** The one whoami failure worth naming, out of everything the call can throw. */
export function noSession(error: unknown): RpcError | null {
	return error instanceof RpcError && error.is('unauthorized') ? error : null;
}

/** What the gate hands down: an accessor, not a snapshot — see `provideMember`. */
export interface MemberContext {
	/** The member the gate's latest answer names. None only in the moment the cache is cleared at sign-out, as
	 * the gate takes its children down. */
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

/**
 * The gate's member, for a component under the gate: read `.member` where it renders (or in a `$derived`), so a
 * refetched name or picture shows. Called while the component initialises; outside a gate it is a bug, not a state.
 */
export function useMember(): MemberContext {
	const context = getContext<MemberContext | undefined>(MEMBER_KEY);
	if (context === undefined) {
		throw new Error('useMember() was called outside the session gate');
	}
	return context;
}
