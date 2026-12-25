// A bookmark's card filled from what the server reads of its page (D-042, D-043): the answer of `LinksService.preview`
// fills the title, the description, the picture and the icon still empty, outside undo, while the address is the one
// asked; *Refresh* writes the answer over them as a step of its own. A refusal (`link_refused`, `link_unreadable`) or
// no answer leaves the card as it is.

import { api } from '#lib/api';
import * as m from '#lib/paraglide/messages.js';
import { toast } from '#lib/ui/toast.svelte';

import type { PageModel } from '../model/page';
import type { PageUndo, Restore } from '../model/undo';

/** What the server read of a page, each part absent when it said nothing. */
export interface PagePreview {
	name?: string;
	desc?: string;
	thumb?: string;
	icon?: string;
}

/** The generated `api.linksservice.preview.call({ url })`, its nulls read as absent; rejects on a refusal or no
 * answer. */
export async function readPreview(url: string): Promise<PagePreview> {
	const answer = await api.linksservice.preview.call({ url });
	const out: PagePreview = {};
	if (answer.title) out.name = answer.title;
	if (answer.description) out.desc = answer.description;
	if (answer.thumb) out.thumb = answer.thumb;
	if (answer.icon) out.icon = answer.icon;
	return out;
}

/** Asks the server about bookmark `id`'s address and fills the fields still empty (`PageModel.fillPreview`), no undo
 * step; a refusal, no answer, or an address changed meanwhile writes nothing and says nothing. */
export async function fillBookmark(model: PageModel, id: string): Promise<void> {
	const view = model.block(id);
	const src = view?.type === 'bookmark' ? view.src : undefined;
	if (src === undefined) return;
	let read: PagePreview;
	try {
		read = await readPreview(src);
	} catch {
		return; // the card stays with its address
	}
	model.fillPreview(id, src, read);
}

/** *Refresh*: asks again and writes each part the answer has over the card's, one undo step restoring `before`, while
 * the block is still a bookmark of the same address; a refusal or no answer says so and changes nothing. */
export async function refreshBookmark(ctx: { model: PageModel; undo: PageUndo }, id: string, before: Restore): Promise<void> {
	const view = ctx.model.block(id);
	const src = view?.type === 'bookmark' ? view.src : undefined;
	if (src === undefined) return;
	let read: PagePreview;
	try {
		read = await readPreview(src);
	} catch {
		toast(m.bookmark_refresh_failed());
		return;
	}
	const now = ctx.model.block(id);
	if (now?.type !== 'bookmark' || now.src !== src) return;
	const fields: PagePreview = {};
	if (read.name !== undefined && read.name !== now.name) fields.name = read.name;
	if (read.desc !== undefined && read.desc !== now.desc) fields.desc = read.desc;
	if (read.thumb !== undefined && read.thumb !== now.thumb) fields.thumb = read.thumb;
	if (read.icon !== undefined && read.icon !== now.icon) fields.icon = read.icon;
	if (Object.keys(fields).length === 0) return;
	ctx.undo.structural(before, () => ctx.model.set(id, fields));
}
