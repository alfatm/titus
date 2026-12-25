/**
 * Copy to the clipboard and say so in a toast — offidia's `copyText` (ui-dialog.js:40-49): the
 * async API where the browser has one, a hidden `textarea` and `execCommand` where it has not.
 * A plain-HTTP install on a LAN has no `navigator.clipboard`, so the fallback is not a formality.
 */
import * as m from '#lib/paraglide/messages.js';
import { toast } from './toast.svelte';

/** Copy `text` and say `done` in a toast, or say that it could not; whether it was copied. */
export async function copyText(text: string, done: string): Promise<boolean> {
	const hasClipboard = navigator.clipboard !== undefined && window.isSecureContext;
	if (hasClipboard) {
		try {
			await navigator.clipboard.writeText(text);
			toast(done);
			return true;
		} catch {
			// refused (no permission, a headless window): offidia answers the rejection with the
			// same fallback a missing API takes
		}
	}
	return copyThroughTextarea(text, done);
}

/** offidia's `fallback`: select the text in a hidden box and let the old command copy it; whether it did. */
function copyThroughTextarea(text: string, done: string): boolean {
	const area = document.createElement('textarea');
	area.style.cssText = 'position:fixed;opacity:0';
	area.value = text;
	document.body.append(area);
	area.select();
	try {
		// the command says no by its answer, or throws
		const copied = document.execCommand('copy');
		toast(copied ? done : m.toast_copy_failed());
		return copied;
	} catch {
		toast(m.toast_copy_failed());
		return false;
	} finally {
		area.remove();
	}
}
