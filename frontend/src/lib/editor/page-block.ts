// The slash menu's *Pages* section (offidia's `ui-slash.js:20-25` and its picks `:95-103`): *Sub-page*
// makes a new page under the open one, links it here as a `page` block and opens it; *Link to page*
// picks a standing page through a filter menu (G3C) and puts a row to it in place of the `/query`.
// Both place the block as one `undo.structural` step anchored as `applyMedia` anchors it: while the
// block still stands and its text still reads `/` + query, the `/query` is cut, and the empty block
// converts or a fresh page block follows. A page once made stays in the tree whatever happens after
// (D-022's table), and an editor destroyed before an answer came back answers to nothing.
//
// Its *Database* section (offidia's `createDbFromSlash` and `linkedFromSlash`, D-056) places a `database` block the
// same way: a new database under the open page, shown here with its name to type, or a standing one picked, shown
// with views of the block's own (`set`), none of them written until one is changed. No text turns into a database
// block, so an empty block gives way to it instead of converting.

import { Database } from '@lucide/svelte';
import { openWithTitleSelect } from '#lib/collab/title-select';
import type { NewDatabaseKind } from '#lib/database/create';
import { newId } from '#lib/database/types';
import { nameOnShow } from '#lib/database/ui/name-on-show';
import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry } from '#lib/ui/menu';
import { openFilterMenu } from '#lib/ui/menu-filter';
import { fillMenu } from '#lib/ui/menu-state.svelte';
import { drawableIcon } from '#lib/ui/page-icon';
import { toast } from '#lib/ui/toast.svelte';
import { rangeOf } from './assist';
import type { AssistCtx } from './assist';
import { pageEntries } from './move-to';
import type { MentionPage, PageTarget } from './page-ops';

/** The picker's entries for `query` over `targets`: `pageEntries` under the *Pages* title, *No pages* when none
 * match. */
export function pageLinkEntries(
	targets: readonly PageTarget[],
	query: string,
	pick: (target: PageTarget) => void
): MenuEntry[] {
	return pageEntries(targets, query, pick, m.slash_section_pages(), m.page_link_none());
}

/** The one `undo.structural` step both page picks share, anchored as `applyMedia` anchors: while the
 * block still stands and its text at `start` still reads `/` + `query`, the `/query` is cut; then the
 * block, empty after the cut, becomes the page block for `pageId`, else a page block is inserted
 * after it. When `/query` is no longer intact nothing is cut and the page block goes after the block;
 * when the block is gone nothing happens, not even an empty undo step. */
function placePageBlock(ctx: AssistCtx, start: number, query: string, pageId: string): void {
	const { model, undo, id, el } = ctx;
	const view = model.block(id);
	const end = start + 1 + query.length;
	if (view === undefined) return;
	const intact = el.isConnected && (el.textContent ?? '').slice(start, end) === '/' + query;
	undo.structural({ caret: { id, offset: end } }, () => {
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
 * then the new page opens with its title selected (offidia does; Notion does). The editor gone when `createChild`
 * answers does nothing at all; a null answer only says so — the `/query` stays as typed. */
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
	void openWithTitleSelect(pageId);
}

/** The *Link to page* pick: the picker under the block's row over every standing page but the open
 * one, exactly as *Move to* picks (G3C). A pick cuts `/query` and places the page block for the
 * picked id as *Sub-page* does, and navigates nowhere; closing the picker leaves the text as typed.
 * A `targets()` that rejects, or answers after the editor is gone, opens no menu and does nothing else. */
export function openPageLink(ctx: AssistCtx, start: number, query: string): void {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const row = document.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(ctx.id)}"]`);
	if (row === null) return;
	void ops.targets().then(
		(targets) => {
			if (!ctx.nav.alive()) return;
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

/** The one `undo.structural` step of the *Database* picks, anchored as `placePageBlock`'s: while the block stands and
 * its text at `start` still reads `/` + `query`, the `/query` is cut; a database block for `pageId` (with `set`, the
 * views of its own place) goes after the block, and the block, empty after the cut and with nothing under it, goes.
 * When the block is gone nothing happens, not even an empty undo step. */
function placeDatabaseBlock(ctx: AssistCtx, start: number, query: string, pageId: string, set?: string): void {
	const { model, undo, id, el } = ctx;
	const view = model.block(id);
	const end = start + 1 + query.length;
	if (view === undefined) return;
	const intact = el.isConnected && (el.textContent ?? '').slice(start, end) === '/' + query;
	undo.structural({ caret: { id, offset: end } }, () => {
		let empty = false;
		if (intact) {
			rangeOf(el, start, end).deleteContents();
			model.setText(id, el.innerHTML);
			empty = (el.textContent ?? '').trim() === '';
		}
		const alone = model.subtreeEnd(id) === model.index(id) + 1;
		model.insert({ after: id }, [{ type: 'database', indent: view.indent, page: pageId, ...(set === undefined ? {} : { set }) }]);
		if (empty && alone) model.remove([id]);
	});
}

/** A *Database* row of `kind`: a new database under the open page in a new database's first shape, its block placed as
 * `placeDatabaseBlock` describes, the focus then in its name in the block; nothing navigates. The editor gone when
 * `createDatabase` answers does nothing at all; a null answer only says so, the `/query` left as typed. */
export async function databaseAt(ctx: AssistCtx, start: number, query: string, kind: NewDatabaseKind): Promise<void> {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const pageId = await ops.createDatabase(kind);
	if (!ctx.nav.alive()) return;
	if (pageId === null) {
		toast(m.toast_database_failed());
		return;
	}
	nameOnShow(pageId);
	placeDatabaseBlock(ctx, start, query, pageId);
}

/** The linked view's picker entries for `query` over `pages`: the databases among them whose title (or *Untitled*)
 * holds the typed text, case ignored, at most 30, each its mark and title with its path as the hint, under the row's
 * title; none, one disabled row saying so. */
export function databaseLinkEntries(
	pages: readonly MentionPage[],
	query: string,
	pick: (page: MentionPage) => void
): MenuEntry[] {
	const q = query.trim().toLowerCase();
	const found = pages
		.filter((page) => page.database === true && (page.title || m.editor_ph_title()).toLowerCase().includes(q))
		.slice(0, 30);
	const head: MenuEntry = { section: m.slash_db_linked() };
	if (found.length === 0) return [head, { label: m.slash_db_linked_none(), disabled: true }];
	return [
		head,
		...found.map((page) => ({
			label: page.title || m.editor_ph_title(),
			icon: drawableIcon(page.icon) ?? Database,
			hint: page.path || undefined,
			action: () => pick(page)
		}))
	];
}

/** *Linked view of a database*: the picker under the block's row over every standing database, refilled as the tree's
 * answer comes or changes. A pick cuts `/query` and places a database block with a fresh `set`, so the place shows a
 * table of its own until one of its views is first changed, and writes nothing into the database; closing the picker
 * leaves the text as typed. */
export function openDatabaseLink(ctx: AssistCtx, start: number, query: string): void {
	const ops = ctx.nav.ops;
	if (ops === null) return;
	const row = document.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(ctx.id)}"]`);
	if (row === null) return;
	let typed = '';
	const entries = (q: string): MenuEntry[] => {
		typed = q;
		return databaseLinkEntries(ops.pages() ?? [], q, (page) => placeDatabaseBlock(ctx, start, query, page.id, newId()));
	};
	let open = true;
	const stop = ops.watchPages(() => {
		if (open) fillMenu(entries(typed));
	});
	openFilterMenu({
		under: row.getBoundingClientRect(),
		placeholder: m.slash_db_linked_placeholder(),
		label: m.slash_db_linked(),
		entries,
		onClose: () => {
			open = false;
			stop();
		}
	});
}
