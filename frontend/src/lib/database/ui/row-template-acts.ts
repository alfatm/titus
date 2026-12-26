// What a member does with a database's row templates (D-060), each one call to the server, then the list read again (nobody
// is told of a change, so this tab reads it after each act of its own) and the outcome said in a toast: a template made
// empty or from a row, duplicated, sent to the trash with *Undo*. A template's id is drawn here, so *Try again* after an
// answer that never came makes one template. A refusal is said in the member's words; an ended session is the session
// gate's to answer.

import type { QueryClient } from '@tanstack/svelte-query';

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import type { Page } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import { noSession } from '#lib/session/session.svelte';
import { toast } from '#lib/ui/toast.svelte';

/** The list of the database's templates, and the trash, read again. */
export function refreshRowTemplates(client: QueryClient, database: string): void {
	void client.invalidateQueries({ queryKey: api.databasesservice.rowTemplates.queryKey({ database_id: database }) });
	void client.invalidateQueries({ queryKey: api.pagesservice.trash.queryKey() });
}

/** A template's name to say, the untitled word for none. */
export function templateName(page: Pick<Page, 'title'>): string {
	return page.title === '' ? m.tpl_untitled() : page.title;
}

/** A refused call, said: `words` unless the refusal has words of its own; `again`, when given, is offered. */
function sayRefused(error: unknown, words: string, again?: () => void): void {
	if (noSession(error) !== null) return;
	console.warn('a row template call was refused', error);
	const rpc = error instanceof RpcError ? error : null;
	let said = words;
	if (rpc?.is('copy_too_large') === true) said = m.tpl_too_large();
	else if (rpc?.is('page_locked') === true) said = m.db_tpl_locked();
	else if (rpc !== null && (rpc.is('not_found') || rpc.is('page_trashed'))) said = m.tree_page_gone();
	// an answer of the server's is its word; only an answer that never came is worth asking again
	toast(said, rpc === null && again !== undefined ? { action: { label: m.db_cell_retry(), run: again } } : undefined);
}

/** A new template of `database`: empty, or a copy of its row `from` titled as the row; answers it, null when refused. Sent
 * again from the toast under the same id, so a call whose answer was lost makes one template. */
export async function makeRowTemplate(client: QueryClient, database: string, from?: string, id: string = crypto.randomUUID()): Promise<Page | null> {
	let made: Page;
	try {
		made = await api.databasesservice.createRowTemplate.call({ id, database_id: database, from: from ?? undefined });
	} catch (error) {
		sayRefused(error, m.tpl_create_failed(), () => void makeRowTemplate(client, database, from, id));
		return null;
	}
	refreshRowTemplates(client, database);
	return made;
}

/** *Duplicate*: a copy of the template beside it, titled as the member's language writes a copy; a template of the same
 * database (D-030). */
export async function duplicateRowTemplate(client: QueryClient, database: string, template: Page): Promise<void> {
	try {
		await api.pagesservice.createCopy.call({ id: template.id, title: m.tree_copy_title({ title: templateName(template) }) });
	} catch (error) {
		sayRefused(error, m.tree_duplicate_failed());
		return;
	}
	refreshRowTemplates(client, database);
}

/** *Move to trash*: the template and the pages under it; the toast's *Undo* brings it back, a template of its database. */
export async function trashRowTemplate(client: QueryClient, database: string, template: Page): Promise<void> {
	try {
		await api.pagesservice.delete.call({ id: template.id });
	} catch (error) {
		sayRefused(error, m.tree_trash_failed());
		return;
	}
	refreshRowTemplates(client, database);
	toast(m.toast_trashed_one({ title: templateName(template) }), {
		action: { label: m.toast_undo(), run: () => void restoreRowTemplate(client, database, template.id) }
	});
}

/** The toast's *Undo*: the template back from the trash. */
async function restoreRowTemplate(client: QueryClient, database: string, id: string): Promise<void> {
	try {
		await api.pagesservice.restore.call({ id });
	} catch (error) {
		sayRefused(error, m.toast_restore_failed());
		return;
	}
	refreshRowTemplates(client, database);
}
