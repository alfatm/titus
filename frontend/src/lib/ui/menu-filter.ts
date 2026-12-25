// offidia's filter input over a keyboard menu (ui-block-command.js:38-50): a small glass input that takes
// the focus, with a keyboard menu anchored under it, refilled on every typed character. For the menus a key
// opens away from a caret: Ctrl+/ (the block command) here, the *Move to* page picker later.

import { closeMenu, fillMenu, menuKeydown, openMenu } from './menu-state.svelte';
import type { MenuEntry } from './menu';

/** What a filter menu shows and does. */
export interface FilterMenuOptions {
	/** The box the input opens under (a block's row), clamped into the viewport. */
	under: DOMRectReadOnly;
	placeholder: string;
	/** The input's accessible name. */
	label: string;
	/** The text the input opens with, selected; absent: empty. */
	value?: string;
	/** The menu's entries for the typed text (`''` at open). */
	entries: (query: string) => MenuEntry[];
	/** A keydown in the input that closes the menu: the chord that opened it. */
	closeKey?: (event: KeyboardEvent) => boolean;
	/** Runs once when the menu closes, after the input is gone and before a picked row's action. */
	onClose?: () => void;
}

/** Open a filter menu: an input under `options.under` holding the focus, and a keyboard menu under the input. */
export function openFilterMenu(options: FilterMenuOptions): void {
	const input = document.createElement('input');
	input.className = 'menu-filter';
	input.placeholder = options.placeholder;
	input.setAttribute('aria-label', options.label);
	input.spellcheck = false;
	input.autocomplete = 'off';
	input.value = options.value ?? '';
	// offidia ui-block-command.js:41-42: under the box, clamped so the 240px bar and the input's row
	// always stand whole in the window.
	input.style.left = `${Math.max(8, Math.min(options.under.left, window.innerWidth - 256))}px`;
	input.style.top = `${Math.max(8, Math.min(options.under.bottom + 4, window.innerHeight - 48))}px`;
	document.body.append(input);
	let open = true;
	openMenu(input, options.entries(input.value), {
		keyboard: true,
		onClose: () => {
			open = false;
			input.remove();
			options.onClose?.();
		}
	});
	// The input's own keys go to the menu (↑↓, Enter, Tab, Escape) — the composition's keys do not; the
	// chord that opened the command closes it again (offidia's `openBlockCmd` :12).
	input.addEventListener('keydown', (event) => {
		if (event.isComposing) return;
		const closing = options.closeKey?.(event) === true;
		if (closing) {
			event.preventDefault();
			closeMenu();
			return;
		}
		menuKeydown(event);
	});
	// Typed text refills the menu (offidia's `input` listener :53-57).
	input.addEventListener('input', () => {
		if (open) fillMenu(options.entries(input.value));
	});
	// The input losing the focus closes the command — unless the focus came back by the time the
	// blur has run its turn (offidia's blur check :58).
	input.addEventListener('blur', () => {
		setTimeout(() => {
			if (open && document.activeElement !== input) closeMenu();
		}, 0);
	});
	input.focus({ preventScroll: true });
	input.select();
}
