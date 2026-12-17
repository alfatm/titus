/**
 * A registry of the pages open in this tab, kept outside any component: the session gate and the sign-out button
 * must be able to ask "does this tab hold an edit the server has not stored?" while the pages themselves stay
 * exactly as they are, and the pages must hear when the member is signed in again. Plain TypeScript, no runes:
 * the two `Set`s are the tab's, not one component's state.
 */

const holders = new Set<() => boolean>();
const signedInCallbacks = new Set<() => void>();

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
	for (const read of holders) {
		if (read()) return true;
	}
	return false;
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
