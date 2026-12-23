// The slash menu's *Pages* section (offidia's `ui-slash.js:20-25` and its picks `:95-103`): *Sub-page*
// makes a new page under the open one, links it here as a `page` block and opens it; *Link to page*
// picks a standing page through a filter menu (G3C) and puts a row to it in place of the `/query`.
// Both place the block as one `undo.structural` step anchored as `applyMedia` anchors it: while the
// block still stands and its text still reads `/` + query, the `/query` is cut, and the empty block
// converts or a fresh page block follows. A page once made stays in the tree whatever happens after
// (D-022's table), and an editor destroyed before an answer came back answers to nothing.

import { FileText } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry } from '#lib/ui/menu';
import { openFilterMenu } from '#lib/ui/menu-filter';
import { toast } from '#lib/ui/toast.svelte';
import { rangeOf } from './assist';
import type { AssistCtx } from './assist';
import { openHref } from './link';
import type { PageTarget } from './page-ops';

/** The picker's entries for `query` over `targets`, the same shape as `moveToEntries`' entries: the
 * targets whose title (or *Untitled*) holds the typed text, case ignored, at most 30, each the page's
 * mark or the `FileText` icon and its title, the parent's title as its hint; none → one disabled
 * *No pages* row. */
export function pageLinkEntries(
	targets: readonly PageTarget[],
	query: string,
	pick: (target: PageTarget) => void
): MenuEntry[] {
	const q = query.trim().toLowerCase();
	const found = targets
		.filter((target) => (target.title || m.editor_ph_title()).toLowerCase().includes(q))
		.slice(0, 30);
	const section: MenuEntry = { section: m.slash_section_pages() };
	if (found.length === 0) return [section, { label: m.page_link_none(), disabled: true }];
	return [
		section,
		...found.map((target) => ({
			label: target.title || m.editor_ph_title(),
			icon: target.icon ?? FileText,
			hint: target.parentTitle || undefined,
			action: () => pick(target)
		}))
	];
}

/** The one `undo.structural` step both page picks share, anchored as `applyMedia` anchors: while the
 * block still stands and its text at `start` still reads `/` + `query`, the `/query` is cut; then the
 * block, empty after the cut, becomes the page block for `pageId`, else a page block is inserted
 * after it. When `/query` is no longer intact nothing is cut and the page block goes after the block;
 * when the block is gone no block is made. */
function placePageBlock(ctx: AssistCtx, start: number, query: string, pageId: string): void {
	const { model, undo, id, el } = ctx;
	const view = model.block(id);
	const end = start + 1 + query.length;
	const intact =
		view !== undefined && el.isConnected && (el.textContent ?? '').slice(start, end) === '/' + query;
	undo.structural({ caret: { id, offset: end } }, () => {
		if (view === undefined) return;
		if (intact) {
			rangeOf(el, start, end).deleteContents();
			model.setText(id, el.innerHTML);
			if ((el.textContent ?? '').trim() === '') {
				model.convert(id, 'page');
				model.set(id, { page: pageId });
				return;
			}
		}
		model.insert({ after: id }, [{ type: 'page', indent: view.indent, page: pageId }]);
	});
}

/** The *Sub-page* pick: a new page under the open one, its block placed as `placePageBlock` describes,
 * then the new page opens (offidia does; Notion does). The editor gone when `createChild` answers does
 * nothing at all; a null answer only says so — the `/query` stays as typed. */
export async function subPageAt(ctx: AssistCtx, start: number, query: string): Promise<void> {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const pageId = await ops.createChild();
	if (!ctx.nav.alive()) return; // the editor is gone: no block, no toast, no navigation
	if (pageId === null) {
		toast(m.toast_subpage_failed());
		return;
	}
	placePageBlock(ctx, start, query, pageId);
	openHref('#p/' + pageId);
}

/** The *Link to page* pick: the picker under the block's row over every standing page but the open
 * one, exactly as *Move to* picks (G3C). A pick cuts `/query` and places the page block for the
 * picked id as *Sub-page* does, and navigates nowhere; closing the picker leaves the text as typed.
 * A `targets()` that rejects opens no menu and does nothing else. */
export function openPageLink(ctx: AssistCtx, start: number, query: string): void {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const row = document.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(ctx.id)}"]`);
	if (row === null) return;
	void ops.targets().then(
		(targets) => {
			openFilterMenu({
				under: row.getBoundingClientRect(),
				placeholder: m.page_link_placeholder(),
				label: m.slash_page_link(),
				entries: (q) => pageLinkEntries(targets, q, (target) => placePageBlock(ctx, start, query, target.id))
			});
		},
		() => undefined
	);
}
