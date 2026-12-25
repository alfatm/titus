// The member's Inbox (D-036): one query answers both the sidebar's number and its list, and every write answers the
// whole Inbox after it, which replaces the cached one as it comes. Nothing here throws.

import type { QueryClient } from '@tanstack/svelte-query';

import { api } from '#lib/api';
import type { Inbox, InboxEntry, InboxReminder, QueryOptionsResult } from '#lib/api/generated';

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

/** The caller's reminders still to come (D-045), the soonest first; asked each time the Inbox's list opens. */
export function upcomingOptions(): QueryOptionsResult<InboxReminder[]> & { staleTime: 0; enabled: false } {
	return { ...api.inboxservice.upcoming.queryOptions(), staleTime: 0, enabled: false };
}

/** Which entries of reminders are news to this tab (D-045): unread, and not in any answer it saw before. The first
 * answer is what stood when the app opened, so it tells nothing, and nor does an older entry that comes up later: the
 * list holds the newest only, and one falls into it as another goes. An entry is news once, however often it comes. */
export class ReminderNews {
	/** Every reminder's entry seen so far; null before the first answer. */
	private seen: Set<string> | null = null;
	/** When the newest entry of the first answer was told, in milliseconds. */
	private since = -Infinity;

	/** The reminders' entries of `entries` that are news now. */
	arrived(entries: readonly InboxEntry[]): InboxEntry[] {
		const reminders = entries.filter((entry) => (entry.remind_date ?? null) !== null);
		const seen = this.seen;
		this.seen = new Set([...(seen ?? []), ...reminders.map((entry) => entry.id)]);
		if (seen === null) {
			this.since = Math.max(-Infinity, ...entries.map((entry) => Date.parse(entry.told_at)));
			return [];
		}
		return reminders.filter(
			(entry) => !entry.read && !seen.has(entry.id) && Date.parse(entry.told_at) >= this.since
		);
	}
}

/** The `localStorage` key of the reminders' entries a tab of this browser has said, the newest last. */
const SAID_KEY = 'titus:inbox-said';
/** How many said entries the key keeps: far more than one answer of the Inbox holds. */
const SAID_KEPT = 200;

/** Which of `entries` no tab of this browser has said yet; those are marked said by this one, so of several open tabs
 * the first to say an entry is the only one. Without the storage (blocked, full) every one is said: a toast said
 * twice is better than one lost. */
export function claimSaying(entries: readonly InboxEntry[]): InboxEntry[] {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(SAID_KEY) ?? '[]');
		const said = Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
		const fresh = entries.filter((entry) => !said.includes(entry.id));
		const kept = [...said, ...fresh.map((entry) => entry.id)].slice(-SAID_KEPT);
		localStorage.setItem(SAID_KEY, JSON.stringify(kept));
		return fresh;
	} catch {
		return [...entries];
	}
}
