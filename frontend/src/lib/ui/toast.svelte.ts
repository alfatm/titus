/**
 * The app's one toast: offidia's single `toastEl` (ui-dialog.js:22-31) on the SDK's queue. Every
 * message rides the same id, so a new one replaces the text — and the action — of the toast on
 * screen, restarts its timer and bumps it, as offidia's `moBump` does. The host that shows this
 * queue is `ToastHost.svelte`; `toast` is what the rest of the app calls.
 */
import { createToaster } from '@ui-sdk/svelte/toast';

/** offidia's toast durations (ui-dialog.js:23, trash-template-history-common.js:200). */
export const TOAST_MS = 2800;
export const TOAST_ACTION_MS = 7000;

/** The one id every toast rides: there is always at most the one toast, offidia's single `toastEl`. */
const TOAST_ID = 'titus-toast';

/** The queue the host shows: one toast at a time, under one id. */
export const toaster: ReturnType<typeof createToaster> = createToaster();

class ToastBumps {
	/** Bumped each time a toast replaces the one on screen; the host plays the bump on each. */
	count = $state(0);
}

export const toastBumps: ToastBumps = new ToastBumps();

export interface ToastAction {
	label: string;
	run: () => void;
}

/** Show `message`, replacing the toast on screen if there is one. */
export function toast(message: string, options?: { action?: ToastAction; duration?: number }): void {
	const action = options?.action;
	// offidia: 2800ms for a plain word, 7000ms while an action waits for a hand.
	const duration = options?.duration ?? (action === undefined ? TOAST_MS : TOAST_ACTION_MS);
	const data = {
		id: TOAST_ID,
		title: message,
		duration,
		// Always the key, `undefined` with no action: an update keeps what an option list leaves out,
		// and a plain word after an action would otherwise keep offering its *Undo*.
		action:
			action === undefined
				? undefined
				: { label: action.label, onAction: (): void => { action.run(); } }
	};
	// Update first: the SDK rides the toast's version, and a version change restarts the countdown.
	const replaced = toaster.update(TOAST_ID, data);
	if (replaced) {
		toastBumps.count += 1; // offidia's `moBump`: a word over a live toast bounces it again
		return;
	}
	toaster(data);
}
