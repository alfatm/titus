/**
 * The page open in the editor and its title as typed, for the tree to show before the server's copy catches
 * up. `id` is null while no page is open.
 *
 * `LivePageView.svelte` owns it: it names its page on mount, keeps the title equal to the live document's,
 * and lets the id go when it is destroyed — only if the id is still its own, so a remounting view (a new id
 * is a new page) is never erased by the view it replaces.
 */
export const openTitle: { id: string | null; title: string } = $state({ id: null, title: '' });
