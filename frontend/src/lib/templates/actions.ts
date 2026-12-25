// What a member does with templates (D-050), each one call or a few to the server, then the lists read again and the
// outcome said in a toast: save a page as a template, make an empty one, make a page from one or from a built-in, write
// one into a blank page, copy a built-in to edit, send a template to the trash with *Undo*. A refusal is said in the
// member's words; an ended session is the session gate's to answer.

import { goto } from '$app/navigation';
import type { QueryClient } from '@tanstack/svelte-query';
import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { Page, PageCreateInput } from '#lib/api/generated';
import { openWithTitleSelect } from '#lib/collab/title-select';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { noSession } from '#lib/session/session.svelte';
import { lastChildId } from '#lib/shell/page-tree';
import { folds } from '#lib/shell/page-tree-folds.svelte';
import { toast } from '#lib/ui/toast.svelte';
import type { BuiltinTemplate } from './builtin';
import { openTemplates } from './templates-dialog.svelte';
import type { PageNow } from './templates-dialog.svelte';
import { treePagesOf } from './templates';

/** The `templates` query: every template that stands and every page under one. */
export function templatesOptions(): ReturnType<typeof api.pagesservice.templates.queryOptions> {
	return api.pagesservice.templates.queryOptions();
}

/** A change of templates: the templates, the tree and the trash are read again. */
export function refreshTemplates(client: QueryClient): void {
	void client.invalidateQueries({ queryKey: api.pagesservice.templates.queryKey() });
	void client.invalidateQueries({ queryKey: api.pagesservice.tree.queryKey() });
	void client.invalidateQueries({ queryKey: api.pagesservice.trash.queryKey() });
}

/** A refused call, said: `words` unless the refusal has words of its own. */
function sayRefused(error: unknown, words: string): void {
	if (noSession(error) !== null) return;
	console.warn('a template call was refused', error);
	const rpc = error instanceof RpcError ? error : null;
	if (rpc?.is('copy_too_large') === true) toast(m.tpl_too_large());
	else if (rpc?.is('page_not_empty') === true) toast(m.tpl_not_empty());
	else if (rpc?.is('page_locked') === true) toast(m.tpl_locked());
	else if (rpc !== null && (rpc.is('not_found') || rpc.is('page_trashed'))) toast(m.tree_page_gone());
	else toast(words);
}

/** The title of `page` to say, the placeholder while untitled. */
function nameOf(page: Page): string {
	return page.title === '' ? m.tpl_untitled() : page.title;
}

/** Where a new page goes: last under `parentId` — a page of the tree or of a template — or last at the top level. */
async function placeUnder(parentId: string | null): Promise<PageCreateInput> {
	if (parentId === null) {
		const after = lastChildId(treePagesOf(await api.pagesservice.tree.call()), null);
		return after === null ? {} : { after_id: after };
	}
	const [tree, templates] = await Promise.all([api.pagesservice.tree.call(), api.pagesservice.templates.call()]);
	const pages = tree.some((one) => one.id === parentId) ? tree : templates;
	const after = lastChildId(treePagesOf(pages), parentId);
	return after === null ? { parent_id: parentId } : { parent_id: parentId, after_id: after };
}

/** Open the page just made from a template: its parent unfolded in the tree. */
function openMade(id: string, parentId: string | null): void {
	if (parentId !== null) folds.openAll([parentId]);
	void goto(`/p/${id}`);
}

/** *Save as template*: a copy of the page with what stands under it, as a template; the toast's *Show* opens the dialog. */
export async function saveAsTemplate(client: QueryClient, pageId: string): Promise<Page | null> {
	let made: Page;
	try {
		made = await api.pagesservice.createTemplate.call({ from: pageId });
	} catch (error) {
		sayRefused(error, m.tpl_save_failed());
		return null;
	}
	refreshTemplates(client);
	toast(m.tpl_saved({ name: nameOf(made) }), { action: { label: m.tpl_show(), run: () => openTemplates() } });
	return made;
}

/** *New template*: an empty template, opened with its title selected. */
export async function newTemplate(client: QueryClient): Promise<void> {
	let made: Page;
	try {
		made = await api.pagesservice.createTemplate.call({});
	} catch (error) {
		sayRefused(error, m.tpl_create_failed());
		return;
	}
	refreshTemplates(client);
	void openWithTitleSelect(made.id);
}

/** A new page from template `templateId`, under `parentId` or at the top level, opened. */
export async function pageFromTemplate(client: QueryClient, templateId: string, parentId: string | null): Promise<void> {
	let made: Page;
	try {
		const place = await placeUnder(parentId);
		made = await api.pagesservice.createFromTemplate.call({ id: templateId, ...place });
	} catch (error) {
		sayRefused(error, m.tree_create_failed());
		return;
	}
	refreshTemplates(client);
	openMade(made.id, parentId);
}

/** A new page from the built-in `builtin`, made with its content in one request, opened. */
export async function pageFromBuiltin(client: QueryClient, builtin: BuiltinTemplate, parentId: string | null): Promise<void> {
	const today = new Date();
	const locale = getLocale();
	let made: Page;
	try {
		const place = await placeUnder(parentId);
		made = await api.pagesservice.createFilled.call({
			id: crypto.randomUUID(),
			...place,
			title: builtin.title(today, locale),
			icon: builtin.icon,
			blocks: builtin.blocks(today, locale)
		});
	} catch (error) {
		sayRefused(error, m.tree_create_failed());
		return;
	}
	refreshTemplates(client);
	openMade(made.id, parentId);
}

/** Template `templateId` written into the blank page `pageId`; false when refused, said in a toast. */
export async function fillWithTemplate(client: QueryClient, pageId: string, templateId: string): Promise<boolean> {
	try {
		await api.pagesservice.fillFromTemplate.call({ id: pageId, template_id: templateId });
	} catch (error) {
		sayRefused(error, m.tpl_fill_failed());
		// a refused write may have sent copies of the template's sub-pages to the trash
		refreshTemplates(client);
		return false;
	}
	refreshTemplates(client);
	return true;
}

/** The built-in `builtin` written into the blank page `pageId`: its blocks, its title while the page has none, its
 * icon where it has none. The server appends blocks to any page, so a page that is `now` locked or no longer blank is
 * refused here (D-050). False when refused, said in a toast. */
export async function fillWithBuiltin(
	client: QueryClient,
	pageId: string,
	builtin: BuiltinTemplate,
	now: PageNow
): Promise<boolean> {
	if (now.locked || !now.blank) {
		toast(now.locked ? m.tpl_locked() : m.tpl_not_empty());
		return false;
	}
	const today = new Date();
	const locale = getLocale();
	try {
		await api.pagesservice.createBlocks.call({ id: pageId, title: builtin.title(today, locale), blocks: builtin.blocks(today, locale) });
		if (!now.hasIcon) await api.pagesservice.setHeader.call({ id: pageId, icon: builtin.icon });
	} catch (error) {
		sayRefused(error, m.tpl_fill_failed());
		return false;
	}
	refreshTemplates(client);
	return true;
}

/** *Copy and edit*: the built-in made one of our templates, then opened to be edited. */
export async function copyBuiltin(client: QueryClient, builtin: BuiltinTemplate): Promise<void> {
	const today = new Date();
	const locale = getLocale();
	let made: Page;
	try {
		made = await api.pagesservice.createTemplate.call({ title: builtin.name() });
	} catch (error) {
		sayRefused(error, m.tpl_create_failed());
		return;
	}
	try {
		await api.pagesservice.createBlocks.call({ id: made.id, blocks: builtin.blocks(today, locale) });
		await api.pagesservice.setHeader.call({ id: made.id, icon: builtin.icon });
	} catch (error) {
		// the template stands, named: what did not come is said, and it opens all the same
		sayRefused(error, m.tpl_fill_failed());
	}
	refreshTemplates(client);
	void goto(`/p/${made.id}`);
}

/**
 * *Delete*: the template, with the `under` pages beneath it, to the trash; the toast's *Undo* brings it back. The page
 * open among `held` goes home.
 */
export async function trashTemplate(client: QueryClient, template: Page, held: ReadonlySet<string>): Promise<void> {
	try {
		await api.pagesservice.delete.call({ id: template.id });
	} catch (error) {
		sayRefused(error, m.tree_trash_failed());
		return;
	}
	refreshTemplates(client);
	const title = nameOf(template);
	const under = held.size - 1;
	toast(under > 0 ? m.toast_trashed_more({ title, n: under }) : m.toast_trashed_one({ title }), {
		action: { label: m.toast_undo(), run: () => void restoreTemplate(client, template.id) }
	});
	const open = /^\/p\/([^/]+)$/.exec(location.pathname)?.[1] ?? null;
	if (open !== null && held.has(open)) void goto('/');
}

/** The toast's *Undo*: the template back from the trash. */
async function restoreTemplate(client: QueryClient, id: string): Promise<void> {
	try {
		await api.pagesservice.restore.call({ id });
	} catch (error) {
		sayRefused(error, m.toast_restore_failed());
		return;
	}
	refreshTemplates(client);
}
