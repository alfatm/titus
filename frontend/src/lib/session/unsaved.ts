/**
 * A registry of the pages open in this tab, kept outside any component: the session gate and the sign-out button
 * must be able to ask "does this tab hold an edit the server has not stored?" while the pages themselves stay
 * exactly as they are, the pages must hear when the member is signed in again, and a page must be able to ask the
 * gate to check the session before anything is resent. Plain TypeScript, no runes: the three `Set`s are the tab's,
 * not one component's state.
 */

const holders = new Set<() => boolean>();
const signedInCallbacks = new Set<() => void>();
const askers = new Set<() => void>();

/** Registers one open page's answer to "does this tab hold an edit the server has not stored?";
 * returns the release. */
export function holdUnsaved(read: () => boolean): () => void {
	holders.add(read);
	return () => {
		holders.delete(read);
	};
}

/** Whether any registered page holds an unsaved edit now. */
export function anyUnsaved(): boolean {
	return [...holders].some((read) => read());
}

/** Registers a callback for "the member is signed in again"; returns the release. */
export function onSignedInAgain(run: () => void): () => void {
	signedInCallbacks.add(run);
	return () => {
		signedInCallbacks.delete(run);
	};
}

/** Calls every registered callback once, in registration order. */
export function signedInAgain(): void {
	for (const run of [...signedInCallbacks]) {
		run();
	}
}

/** Registers the gate's answer to "the person says they signed in: check, and resend if it is the same member";
 * returns the release. */
export function onAskAgain(run: () => void): () => void {
	askers.add(run);
	return () => {
		askers.delete(run);
	};
}

/** A page's own Reconnect: asks every registered gate to check the session. With no gate registered it does
 * nothing — a page never resends past the gate. */
export function askAgain(): void {
	for (const run of [...askers]) {
		run();
	}
}
