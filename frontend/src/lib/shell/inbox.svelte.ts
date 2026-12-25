// The member's Inbox (D-036): one query answers both the sidebar's number and its list, and every write answers the
// whole Inbox after it, which replaces the cached one as it comes. Nothing here throws.

import type { QueryClient } from '@tanstack/svelte-query';

import { api } from '#lib/api';
import type { Inbox, InboxEntry, QueryOptionsResult } from '#lib/api/generated';

/** The caller's Inbox: the number and the list are one answer. Asked again when the tab is looked at, since a tab with
 * no page open hears nothing (D-036). */
export function inboxOptions(): QueryOptionsResult<Inbox> & { staleTime: 0; refetchOnWindowFocus: true } {
	return { ...api.inboxservice.list.queryOptions(), staleTime: 0, refetchOnWindowFocus: true };
}

class InboxPanelState {
	open = $state(false);
}

/** Whether the list stands open; the sidebar's peek waits for it. */
export const inboxPanel: { open: boolean } = new InboxPanelState();

/** Read every entry of `threadId`; the answer goes into `client`'s cache. Failed: a warning, and they stay unread. */
export function readThread(client: QueryClient, threadId: string): Promise<void> {
	return markRead(client, 'the thread', () => api.inboxservice.setThreadRead.call({ thread_id: threadId }));
}

/** Read the entry about the text of `blockId` of `pageId`; the answer goes into `client`'s cache. Failed: a warning, and
 * it stays unread. */
export function readBlock(client: QueryClient, pageId: string, blockId: string): Promise<void> {
	return markRead(client, 'the block', () =>
		api.inboxservice.setBlockRead.call({ page_id: pageId, block_id: blockId })
	);
}

/** Send `write`, a read that answers the Inbox after it, and put the answer into `client`'s cache; failed, warn of
 * `what`. */
async function markRead(client: QueryClient, what: string, write: () => Promise<Inbox>): Promise<void> {
	try {
		const inbox = await write();
		client.setQueryData(inboxOptions().queryKey, inbox);
	} catch (error) {
		console.warn(`${what} could not be marked read`, error);
	}
}

/** Read every entry up to `entries`' newest; false when it failed. The newest is the one told last, read or not: the
 * unread stand first, so the first row need not be it. Nothing to read answers true. */
export async function readAll(client: QueryClient, entries: readonly InboxEntry[]): Promise<boolean> {
	let newest: InboxEntry | undefined;
	for (const entry of entries) {
		if (newest === undefined || Date.parse(entry.told_at) > Date.parse(newest.told_at)) newest = entry;
	}
	if (newest === undefined) return true;
	try {
		const inbox = await api.inboxservice.setRead.call({ through: newest.id });
		client.setQueryData(inboxOptions().queryKey, inbox);
		return true;
	} catch {
		return false;
	}
}
