// The ways a web address becomes a bookmark, an embed, a video or an audio block (D-043): the slash menu's *Web bookmark*
// and *Embed* ask for it in a small field under the block (offidia's `openMediaDialog`, block-media.js:600-640, as the
// app's filter field), where Enter makes the block and Escape leaves the text as typed; and one bare web address pasted
// into a text lands as a link with a menu at the caret (offidia's `mediaPaste` / `openUrlMenu`, block-media.js:690-725):
// *Keep as a link* (the default: Enter, Escape, typing on), *Bookmark*, *Embed*, and *Video* / *Audio* for an address of
// such a file, each replacing the link in one undo step while it still stands. An address of this install, and an
// address pasted over selected words, keep the plain paste.

import { Bookmark, Globe, Link2, Music, Video } from '@lucide/svelte';
import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { openFilterMenu } from '#lib/ui/menu-filter';
import { closeMenu, menuState, openMenu } from '#lib/ui/menu-state.svelte';

import { caretRect } from '../arrows';
import { rangeOf } from '../assist';
import type { AssistCtx } from '../assist';
import { caretOffset } from '../caret';
import type { PageModel } from '../model/page';
import type { BlockType, NewBlock } from '../model/schema';
import { TEXT_TYPES } from '../model/schema';
import type { PageUndo, Restore } from '../model/undo';
import { fillBookmark } from './bookmark';
import { embedInfo, hostOf, ownAddress, webAddress } from './embed-url';
import { playedKindOfName } from './files';

/** The kinds a web address can be placed as. */
export type LinkKind = 'bookmark' | 'embed' | 'video' | 'audio';

/** The row a field's address makes: the kind's word, the site or service under it. */
function makeRow(kind: 'bookmark' | 'embed', url: string, pick: (url: string) => void): MenuItemData {
	const info = embedInfo(url);
	const service = info !== undefined && info.kind !== 'iframe' && info.kind !== 'link' ? info.label : hostOf(url);
	return {
		label: kind === 'bookmark' ? m.link_make_bookmark() : m.link_make_embed(),
		hint: service,
		icon: kind === 'bookmark' ? Bookmark : Globe,
		action: () => pick(url)
	};
}

/** The field's entries for `query`: one row making the block of `kind` when the text is a web address (or, for an
 * embed, `<iframe …>` code carrying one), else one disabled row saying what to type. */
export function addressEntries(kind: 'bookmark' | 'embed', query: string, pick: (url: string) => void): MenuEntry[] {
	const url = webAddress(query);
	if (url !== undefined) return [makeRow(kind, url, pick)];
	const empty = query.trim() === '';
	return [{ label: empty ? m.link_field_hint() : m.link_field_invalid(), disabled: true }];
}

/** Opens the address field under block `id`'s row: `kind`'s placeholder, `value` in it at first; a picked address goes
 * to `pick`. `onClose` runs whatever ends it. */
export function openAddressField(
	id: string,
	kind: 'bookmark' | 'embed',
	pick: (url: string) => void,
	options: { value?: string; onClose?: () => void } = {}
): void {
	const row = document.querySelector<HTMLElement>(`.blk[data-id="${CSS.escape(id)}"]`);
	if (row === null) return;
	openFilterMenu({
		under: row.getBoundingClientRect(),
		placeholder: kind === 'bookmark' ? m.link_field_placeholder() : m.link_field_placeholder_embed(),
		label: kind === 'bookmark' ? m.slash_bookmark() : m.slash_embed(),
		value: options.value,
		entries: (q) => addressEntries(kind, q, pick),
		onClose: options.onClose
	});
}

/** The fields block `kind` takes from web address `url`: its `src`, and a video's or an audio's file name. */
function linkFields(kind: LinkKind, url: string): Pick<NewBlock, 'src' | 'name'> {
	if (kind === 'bookmark' || kind === 'embed') return { src: url };
	return { src: url, name: fileNameOf(url) };
}

/** The last part of `url`'s path, as written, '' when there is none. */
function fileNameOf(url: string): string {
	try {
		const last = new URL(url).pathname.split('/').pop() ?? '';
		return decodeURIComponent(last);
	} catch {
		return '';
	}
}

/**
 * The one step that places a block of `kind` for `url` in place of the text `cut` at `start` of `ctx`'s block: while
 * the block still stands and that text still reads `cut`, it is cut; the block, empty after it, becomes the new block,
 * else the new one goes after it; a text block follows the new block when nothing does, and takes the caret. With
 * `intactOnly` nothing at all happens when the text no longer reads `cut` (the pasted link); without it the block goes
 * after the block anyway (the slash's `/query`, as `placePageBlock` does). A bookmark then asks the server about its
 * page. Answers the new block's id, or null when nothing was placed.
 */
export function placeLink(ctx: AssistCtx, start: number, cut: string, kind: LinkKind, url: string, intactOnly: boolean): string | null {
	const { model, undo, nav, id, el } = ctx;
	const view = model.block(id);
	if (view === undefined) return null;
	const end = start + cut.length;
	const intact = el.isConnected && (el.textContent ?? '').slice(start, end) === cut;
	if (intactOnly && !intact) return null;
	let placed = '';
	let after = '';
	const fields = linkFields(kind, url);
	undo.structural({ caret: { id, offset: end } }, () => {
		if (intact) {
			rangeOf(el, start, end).deleteContents();
			model.setText(id, el.innerHTML);
		}
		const empty = intact && (el.textContent ?? '').trim() === '';
		if (empty) {
			model.convert(id, kind);
			model.set(id, fields);
			placed = id;
		} else {
			placed = model.insert({ after: id }, [{ type: kind, indent: view.indent, ...fields }])[0] ?? '';
		}
		if (placed === '') return;
		after = nextTextBlock(model, placed, view.indent);
	});
	if (placed === '') return null;
	if (after !== '') nav.focus(after, 0);
	if (kind === 'bookmark') void fillBookmark(model, placed);
	return placed;
}

/** The text block right after `id`, made (at `indent`) when the page ends there; '' when another kind follows. */
function nextTextBlock(model: PageModel, id: string, indent: number): string {
	const order = model.blocks();
	const at = order.findIndex((b) => b.id === id);
	const next = order[at + 1];
	if (next === undefined) return model.insert({ after: id }, [{ type: 'p', indent }])[0] ?? '';
	return TEXT_TYPES.has(next.type) ? next.id : '';
}

/** The slash menu's *Web bookmark* or *Embed* (`slash.ts`): the address field under the block; a picked address
 * places the block in place of `/query` (`placeLink`); Escape, or a field closed without one, leaves the text as typed
 * and the caret after it. */
export function openLinkField(ctx: AssistCtx, start: number, query: string, kind: 'bookmark' | 'embed'): void {
	const cut = '/' + query;
	let picked = false;
	openAddressField(
		ctx.id,
		kind,
		(url) => {
			picked = true;
			placeLink(ctx, start, cut, kind, url, false);
		},
		{
			onClose: () => {
				// a pick's action runs after the close: the caret goes back only when none is coming
				queueMicrotask(() => {
					if (!picked && ctx.el.isConnected) ctx.nav.focus(ctx.id, start + cut.length);
				});
			}
		}
	);
}

/** An empty bookmark's or embed's own offer, and an embed's *Change address*: the field under block `id`, `value` in
 * it; a picked address becomes the block's, one step restoring `before` — a bookmark's card emptied for the new page
 * and asked about it, an embed's height back to its default. */
export function changeAddress(
	ctx: { model: PageModel; undo: PageUndo },
	id: string,
	kind: 'bookmark' | 'embed',
	before: Restore
): void {
	const view = ctx.model.block(id);
	if (view === undefined) return;
	openAddressField(id, kind, (url) => {
		const now = ctx.model.block(id);
		if (now === undefined || now.type !== kind || now.src === url) return;
		ctx.undo.structural(before, () =>
			ctx.model.set(
				id,
				kind === 'bookmark'
					? { src: url, name: undefined, desc: undefined, thumb: undefined, icon: undefined }
					: { src: url, height: undefined }
			)
		);
		if (kind === 'bookmark') void fillBookmark(ctx.model, id);
	}, { value: view.src ?? '' });
}

// ---- a pasted address ----------------------------------------------------------------------------------------------

/** The video or audio file `url` names by its extension, when a player reads it from there (`https`); else undefined. */
export function playedOfAddress(url: string): 'video' | 'audio' | undefined {
	if (!url.toLowerCase().startsWith('https:')) return undefined;
	const played = playedKindOfName(fileNameOf(url));
	return played === 'video' || played === 'audio' ? played : undefined;
}

/** The menu's rows for pasted `url`: *Keep as a link*, *Bookmark*, *Embed* (the service it frames, if one), and *Video*
 * / *Audio* for an address of such a file; `make` runs for a kind. */
export function pasteMenuEntries(url: string, make: (kind: LinkKind) => void): MenuEntry[] {
	const info = embedInfo(url);
	const service = info !== undefined && info.kind !== 'iframe' && info.kind !== 'link' ? info.label : m.link_embed_hint();
	const played = playedOfAddress(url);
	const rows: MenuItemData[] = [
		{ label: m.link_keep(), icon: Link2, hint: 'Esc', action: () => {} },
		{ label: m.link_as_bookmark(), icon: Bookmark, hint: m.link_bookmark_hint(), action: () => make('bookmark') },
		{ label: m.link_as_embed(), icon: Globe, hint: service, action: () => make('embed') }
	];
	if (played === 'video') rows.push({ label: m.slash_video(), icon: Video, action: () => make('video') });
	if (played === 'audio') rows.push({ label: m.slash_audio(), icon: Music, action: () => make('audio') });
	return rows;
}

/** The pasted text as one bare web address, as `webAddress` reads it: the clipboard holds no file, its plain text is
 * one `http(s)` address and nothing else, and its HTML, if any, says nothing but that address. Undefined otherwise. */
export function pastedAddress(dt: DataTransfer): { text: string; url: string } | undefined {
	if (dt.files.length > 0) return undefined;
	const text = dt.getData('text/plain').trim();
	if (!/^https?:\/\/[^\s<>"']+$/i.test(text)) return undefined;
	const html = dt.getData('text/html');
	if (html !== '') {
		const doc = new DOMParser().parseFromString(html, 'text/html');
		for (const junk of doc.querySelectorAll('style, script, title')) junk.remove();
		if ((doc.body.textContent ?? '').trim() !== text) return undefined;
	}
	const url = webAddress(text);
	return url === undefined ? undefined : { text, url };
}

/** The escapes of a text or an attribute value. */
function esc(s: string): string {
	return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
}

/**
 * A paste into the rich text of `ctx` (a text block's own, never a caption, a cell or code: the caller asks) whose
 * clipboard is one bare web address (`pastedAddress`), at a collapsed caret, not of this install: the address is typed
 * at the caret as a link through `type` (the block's own paste path), then the menu opens at the caret. True when it
 * took the paste (the event is prevented); false leaves the event untouched.
 */
export function pasteAddress(ctx: AssistCtx, event: ClipboardEvent, type: (html: string) => void): boolean {
	const dt = event.clipboardData;
	if (dt === null) return false;
	const view = ctx.model.block(ctx.id);
	if (view === undefined || !TEXT_TYPES.has(view.type as BlockType)) return false;
	const sel = document.getSelection();
	if (sel === null || !sel.isCollapsed || sel.anchorNode === null || !ctx.el.contains(sel.anchorNode)) return false;
	const pasted = pastedAddress(dt);
	if (pasted === undefined || ownAddress(pasted.url, location.href)) return false;
	event.preventDefault();
	const start = caretOffset(ctx.el);
	type(`<a href="${esc(pasted.url)}">${esc(pasted.text)}</a>`);
	openPasteMenu(ctx, start, pasted.text, pasted.url);
	return true;
}

/** The menu after a pasted address, at the caret: any input into the block closes it, the link staying. */
function openPasteMenu(ctx: AssistCtx, start: number, text: string, url: string): void {
	const anchor = caretRect() ?? ctx.el.getBoundingClientRect();
	const el = ctx.el;
	let generation = 0;
	const onType = (): void => {
		if (menuState.generation === generation) closeMenu();
	};
	openMenu(
		anchor,
		pasteMenuEntries(url, (kind) => {
			placeLink(ctx, start, text, kind, url, true);
		}),
		{ keyboard: true, cls: 'menu-slash', onClose: () => el.removeEventListener('input', onType) }
	);
	generation = menuState.generation;
	el.addEventListener('input', onType);
}
