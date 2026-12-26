// A view that keeps its own keys, input, clipboard, selection and drags inside a block: a database shown in the page
// (D-056). The page's editor sees such a block as one, like a picture: the arrows pass it, Backspace beside it selects
// it, a block selection over it copies it; what happens inside it is the view's alone, and its Ctrl+Z the view's undo.

/** The attribute that marks the view's box. */
export const INNER_VIEW = 'data-inner-view';

/** Whether `target` stands inside such a view. */
export function insideView(target: EventTarget | null): boolean {
	return target instanceof Element && target.closest(`[${INNER_VIEW}]`) !== null;
}
