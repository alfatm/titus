import type { PageModel } from '#lib/editor/model/page';
/** The page open in the editor and its live model, for searching inside it; both null while none is shown. */
export const openDocument: { id: string | null; model: PageModel | null } = $state({ id: null, model: null });
