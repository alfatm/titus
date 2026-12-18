// Which captions the live editor shows (D-026). The state lives in a module rather than in a block, so a
// later lane's block menu (M13) opens a caption exactly as the picture's or the card's own button does. A
// block id is drawn per block, so two editors open in one tab never share one.

import { SvelteSet } from 'svelte/reactivity';

import type { EditorNav } from '../nav';

/** The captions asked for in the live editor and not yet left empty, by block id (D-026). */
export const openCaptions = new SvelteSet<string>();

/** Show block `id`'s caption and put the caret at its end once it is drawn. */
export function openCaption(nav: EditorNav, id: string): void {
	openCaptions.add(id);
	// `EditorNav.focus` flushes first, so the caption this very call brings on screen is the one found.
	nav.focus(id, 'end');
}

/** Stop showing block `id`'s caption. What its editable holds is the block's shared text either way. */
export function closeCaption(id: string): void {
	openCaptions.delete(id);
}
