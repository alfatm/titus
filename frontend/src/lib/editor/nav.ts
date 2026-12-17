// What a block's keys need from the editor around it: who is rendered next to it, and how to put the
// caret somewhere once the DOM has caught up with the model. `PageEditor` answers both; a block asks once
// while it initialises (`getEditorNav`) and never walks the page or the DOM order itself.

import { getContext, setContext } from 'svelte';

export interface EditorNav {
	/** The block rendered just before (`-1`) or after (`1`) `id`, skipping blocks hidden under a closed
	 * toggle; undefined at either end of the page. */
	neighbor(id: string, dir: -1 | 1): string | undefined;
	/** Put the caret into the editable keyed `key` (`'title'` or a block id) at a plain-text offset, or at
	 * its end, once the DOM has caught up with the model. Does nothing if there is no such editable. */
	focus(key: string, at: number | 'end'): void;
}

/** The context key. A private symbol: nothing outside this module can read or shadow an editor's nav. */
const NAV = Symbol('titus.editor-nav');

export function setEditorNav(nav: EditorNav): void {
	setContext(NAV, nav);
}

/** The editor's nav; throws when this component does not sit under a `PageEditor`. */
export function getEditorNav(): EditorNav {
	const nav = getContext<EditorNav | undefined>(NAV);
	if (nav === undefined) throw new Error('getEditorNav: no PageEditor around this component');
	return nav;
}
