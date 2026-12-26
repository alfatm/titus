// What a button's cell reaches beside its row (D-071): whether it may be pressed now and why not, the press itself, and
// its steps in words. The owner (a database's view, a row's page) sets it for everything it draws, so a button presses
// alike in every layout; where none was given, a button is drawn turned off.

import { getContext, setContext } from 'svelte';

export interface RowButtons {
	/** Why `row`'s button `prop` cannot be pressed now, in words; undefined: it can. */
	off(row: string, prop: string): string | undefined;
	/** Press `row`'s button `prop`: its steps from the top. */
	press(row: string, prop: string): void;
	/** The steps of button `prop` in words, one a line: its tooltip. */
	hint(prop: string): string;
}

const KEY = Symbol('row-buttons');

/** Give what the owner draws its buttons' presses. Call it while the owner is made. */
export function setRowButtons(buttons: RowButtons): void {
	setContext(KEY, buttons);
}

/** The owner's presses; undefined where none was given. */
export function rowButtons(): RowButtons | undefined {
	return getContext<RowButtons | undefined>(KEY);
}

/** A question a press asks before going on: its words and the two answers' (an empty `cancel` says *Cancel*); `answer`
 * takes true for its yes, false for its no or for the question shut. */
export interface PressQuestion {
	title: string;
	text: string;
	ok: string;
	cancel: string;
	answer(yes: boolean): void;
}
