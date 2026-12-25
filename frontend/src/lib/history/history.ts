/**
 * The history panel's seam to the API and the pure helpers that label versions. The history itself is
 * the server's (D-019, D-020): `list` answers a page's versions newest first, with a cursor for the
 * older ones. What is shown of a version — its day heading, its time, its authors, its restore note —
 * is made here from the version alone, so the panel renders without testing any of it against a wire.
 * Times read the browser's time zone and are written in the interface language.
 */

import { api } from '#lib/api';
import type { CollabStatus } from '#lib/collab/provider';
import type {
	PageVersion,
	PageVersionDocument,
	PageVersionGetInput,
	PageVersionListInput,
	PageVersionRestored,
	PageVersionRestoreInput,
	PageVersions,
	PageVersionSetNameInput,
	RpcCallOptions
} from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';

/** The four history calls the panel makes; tests hand in a fake. */
export interface HistoryApi {
	list(input: PageVersionListInput, options?: RpcCallOptions): Promise<PageVersions>;
	get(input: PageVersionGetInput, options?: RpcCallOptions): Promise<PageVersionDocument>;
	setName(input: PageVersionSetNameInput): Promise<PageVersion>;
	restore(input: PageVersionRestoreInput): Promise<PageVersionRestored>;
}

/** The real calls, through the app's one API client. */
export const historyApi: HistoryApi = {
	list: (input, options) => api.historyservice.list.call(input, options),
	get: (input, options) => api.historyservice.get.call(input, options),
	setName: (input) => api.historyservice.setName.call(input),
	restore: (input) => api.historyservice.restore.call(input)
};

/** Why naming and restoring are off for a page in this status, or null when they are on: the trash
 * (`gone`), or a tab that cannot reach the server (`offline`, `signed-out`), named by the page's own
 * status text. `before` is the last status that was no reconnect attempt: a `connecting` after `offline` or
 * `signed-out` still reads as that stop until the page is joined again, so the note and the write buttons do
 * not flicker with each attempt; the first `connecting` of a page just opened blocks nothing. Reading, the
 * list and the preview stay on whatever the answer. */
export function writeBlocked(status: CollabStatus, before: CollabStatus | null = null): string | null {
	if (status.kind === 'connecting' && (before?.kind === 'offline' || before?.kind === 'signed-out')) {
		return writeBlocked(before);
	}
	switch (status.kind) {
		case 'gone':
			return m.history_blocked_trashed();
		case 'offline':
			return m.page_status_offline();
		case 'signed-out':
			return m.page_status_signed_out();
		default:
			return null;
	}
}

/** The edit a version is compared with: the last edit before its first, which closes the version before it (a
 * version is a run of consecutive edits, D-019); null for the page's first version, which has nothing before it. */
export function baseSeq(version: PageVersion): number | null {
	return version.first_seq > 1 ? version.first_seq - 1 : null;
}

/** A loaded version and its place in the loaded list (what the selection indexes). */
export interface VersionRow {
	version: PageVersion;
	index: number;
}

/** One day's heading and its versions, newest first. */
export interface VersionDay {
	/** The local calendar day, `YYYY-MM-DD`: the key the list is drawn by. */
	key: string;
	label: string;
	rows: VersionRow[];
}

/** The local calendar day of `date`, `YYYY-MM-DD` (month and day zero-padded). */
export function dayKey(date: Date): string {
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `${date.getFullYear()}-${month}-${day}`;
}

/** The versions (newest first, as `list` answers) cut by the local day of their last edit, in order.
 * The label is *Today*, *Yesterday*, else the day and month in `locale`, with the year added when it
 * is not `now`'s. */
export function groupByDay(versions: readonly PageVersion[], now: Date, locale: string): VersionDay[] {
	const days: VersionDay[] = [];
	const today = dayKey(now);
	const yesterday = dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
	let current: VersionDay | null = null;
	for (const [index, version] of versions.entries()) {
		const key = dayKey(new Date(version.ended_at));
		if (current === null || current.key !== key) {
			const date = new Date(version.ended_at);
			const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
			if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
			let label: string;
			if (key === today) label = m.history_today();
			else if (key === yesterday) label = m.history_yesterday();
			else label = new Intl.DateTimeFormat(locale, options).format(date);
			current = { key, label, rows: [] };
			days.push(current);
		}
		current.rows.push({ version, index });
	}
	return days;
}

/** The time of `iso` in `locale`. */
export function versionTime(iso: string, locale: string): string {
	const options: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
	return new Intl.DateTimeFormat(locale, options).format(new Date(iso));
}

/** The day and time of `iso` in `locale`, with the year added when it is not `now`'s. */
export function versionStamp(iso: string, now: Date, locale: string): string {
	const date = new Date(iso);
	const options: Intl.DateTimeFormatOptions = {
		day: 'numeric',
		month: 'long',
		hour: '2-digit',
		minute: '2-digit'
	};
	if (date.getFullYear() !== now.getFullYear()) options.year = 'numeric';
	return new Intl.DateTimeFormat(locale, options).format(date);
}

/** The authors' names in the order the server gives them, joined by `, `. */
export function authorsLine(version: PageVersion): string {
	return version.authors
		.map((author) => author.name)
		.join(', ');
}

/** For a restore, what it restored: the full note when one of `loaded` holds `restored_from`, else the
 * blunter one, whose reader has not loaded that version yet. `who` is the restore's one author. Null
 * for a version that is no restore. */
export function restoreNote(
	version: PageVersion,
	loaded: readonly PageVersion[],
	now: Date,
	locale: string
): string | null {
	const from = version.restored_from;
	if (from === undefined || from === null) return null;
	const who = version.authors[0]?.name ?? '';
	for (const one of loaded) {
		if (one.first_seq <= from && from <= one.seq) {
			const when = versionStamp(one.ended_at, now, locale);
			return m.history_restored_from({ who, when });
		}
	}
	return m.history_restored_earlier({ who });
}

/** The two lines under one time function: the name (or the time itself) above, and the time, the note
 * or the authors, for a named version. `time` reads `ended_at` as the row or the header wants it. */
function twoLines(
	version: PageVersion,
	loaded: readonly PageVersion[],
	now: Date,
	locale: string,
	time: (iso: string) => string
): { main: string; sub: string } {
	const name = version.name ?? '';
	const note = restoreNote(version, loaded, now, locale);
	const rest = note ?? authorsLine(version);
	const stamp = time(version.ended_at);
	if (name === '') return { main: stamp, sub: rest };
	return { main: name, sub: `${stamp} · ${rest}` };
}

/** A row's two lines, timed to the minute. */
export function rowLines(
	version: PageVersion,
	loaded: readonly PageVersion[],
	now: Date,
	locale: string
): { main: string; sub: string } {
	return twoLines(version, loaded, now, locale, (iso) => versionTime(iso, locale));
}

/** The preview header's two lines: as `rowLines`, with the day in the time. */
export function headLines(
	version: PageVersion,
	loaded: readonly PageVersion[],
	now: Date,
	locale: string
): { main: string; sub: string } {
	return twoLines(version, loaded, now, locale, (iso) => versionStamp(iso, now, locale));
}
