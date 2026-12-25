/**
 * The jsdom project (see `vitest.config.ts`): the pure helpers that label versions. Dates are built
 * local (`new Date(2026, 11, 18, 14, 5)`), so every expectation holds in any time zone; the interface
 * is English. Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import type { PageVersion } from '#lib/api/generated';
import * as m from '#lib/paraglide/messages.js';
import {
	authorsLine,
	baseSeq,
	dayKey,
	groupByDay,
	headLines,
	restoreNote,
	rowLines,
	versionStamp,
	versionTime,
	writeBlocked
} from './history';

/** A version as `list` answers it: `started_at` one minute before `ended`, one author unless told. */
function version(
	seq: number,
	firstSeq: number,
	ended: Date,
	extra: Partial<PageVersion> = {}
): PageVersion {
	return {
		seq,
		first_seq: firstSeq,
		started_at: new Date(ended.getTime() - 60_000).toISOString(),
		ended_at: ended.toISOString(),
		authors: [{ id: 'a', name: 'Ada' }],
		...extra
	};
}

describe('the version labels', () => {
	it('names the local calendar day, padded', () => {
		// Catches: month or day not padded; UTC used instead of local.
		expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
	});

	it('cuts the list by the local day of the last edit', () => {
		// Catches: grouping by `started_at` (the 00:03 row would go to Yesterday); the year always or
		// never shown; indexes restarted per day.
		const now = new Date(2026, 11, 18, 15, 0);
		const versions = [
			version(10, 10, new Date(2026, 11, 18, 14, 5)),
			version(9, 9, new Date(2026, 11, 18, 0, 3), {
				started_at: new Date(2026, 11, 17, 23, 58).toISOString()
			}),
			version(8, 8, new Date(2026, 11, 17, 10, 0)),
			version(7, 7, new Date(2026, 11, 15, 9, 0)),
			version(6, 6, new Date(2025, 11, 30, 12, 0))
		];
		const days = groupByDay(versions, now, 'en');
		expect(days.map((day) => day.label)).toEqual([
			'Today',
			'Yesterday',
			'December 15',
			'December 30, 2025'
		]);
		expect(days[0]?.rows.map((row) => row.index)).toEqual([0, 1]);
		expect(days.map((day) => day.rows.length)).toEqual([2, 1, 1, 1]);
		for (const day of days) {
			for (const row of day.rows) expect(row.version).toBe(versions[row.index]);
		}
	});

	it('times a version in the interface language and the local zone', () => {
		// Catches: the date included; `ended_at` read as UTC text.
		expect(versionTime('2026-12-18T14:05:00', 'ru')).toBe('14:05');
		const ended = new Date(2026, 11, 18, 14, 5);
		expect(versionTime(ended.toISOString(), 'ru')).toBe(
			ended.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
		);
	});

	it('reads a restore against the loaded list', () => {
		// Catches: the containing version matched on `seq === restored_from` only; the restore's own
		// stamp used.
		const now = new Date(2026, 11, 18, 15, 0);
		const holder = version(8, 5, new Date(2026, 11, 17, 9, 0));
		const restore = version(9, 9, new Date(2026, 11, 18, 10, 0), {
			restored_from: 7,
			authors: [{ id: 'b', name: 'Bob' }]
		});
		const loaded = [version(10, 10, new Date(2026, 11, 18, 12, 0)), holder];
		const when = versionStamp(holder.ended_at, now, 'en');
		expect(restoreNote(restore, loaded, now, 'en')).toBe(
			m.history_restored_from({ who: 'Bob', when })
		);
		const blind = [version(10, 10, new Date(2026, 11, 18, 12, 0))];
		expect(restoreNote(restore, blind, now, 'en')).toBe(m.history_restored_earlier({ who: 'Bob' }));
		const plain = version(11, 11, new Date(2026, 11, 18, 13, 0));
		expect(restoreNote(plain, loaded, now, 'en')).toBeNull();
	});

	it('writes the two lines of a row and of the header', () => {
		// Catches: authors sorted; the time dropped for a named version; the note not replacing the
		// authors.
		const now = new Date(2026, 11, 18, 15, 0);
		const ended = new Date(2026, 11, 18, 14, 5);
		// Server order kept, not sorted: `Bob` came first and stays first.
		const two = version(3, 3, ended, {
			authors: [
				{ id: 'b', name: 'Bob' },
				{ id: 'a', name: 'Ada' }
			]
		});
		const time = versionTime(ended.toISOString(), 'en');
		expect(rowLines(two, [two], now, 'en')).toEqual({ main: time, sub: 'Bob, Ada' });
		expect(authorsLine(two)).toBe('Bob, Ada');
		const named = version(4, 4, ended, { name: 'Draft' });
		expect(rowLines(named, [named], now, 'en')).toEqual({
			main: 'Draft',
			sub: `${time} · Ada`
		});
		const restorer = version(5, 5, ended, {
			name: 'Draft',
			restored_from: 7,
			authors: [{ id: 'b', name: 'Bob' }]
		});
		const note = m.history_restored_earlier({ who: 'Bob' });
		expect(rowLines(restorer, [], now, 'en')).toEqual({ main: 'Draft', sub: `${time} · ${note}` });
		const head = headLines(named, [named], now, 'en');
		expect(head.main).toBe('Draft');
		expect(head.sub.startsWith(versionStamp(ended.toISOString(), now, 'en'))).toBe(true);
	});

	it('gives the edit a version is compared with', () => {
		// Catches: `seq - 1` (an edit inside the version itself); 0 sent for the first version.
		expect(baseSeq(version(1, 1, new Date(2026, 11, 18, 9, 0)))).toBeNull();
		expect(baseSeq(version(12, 8, new Date(2026, 11, 18, 10, 0)))).toBe(7);
	});

	it('says when naming and restoring are off', () => {
		// Catches: a status blocked that should not be; the trash not blocked.
		expect(writeBlocked({ kind: 'gone' })).toBe(m.history_blocked_trashed());
		expect(writeBlocked({ kind: 'offline', retryInMs: 1000 })).toBe(m.page_status_offline());
		expect(writeBlocked({ kind: 'signed-out' })).toBe(m.page_status_signed_out());
		expect(writeBlocked({ kind: 'synced' })).toBeNull();
		expect(writeBlocked({ kind: 'saving' })).toBeNull();
		expect(writeBlocked({ kind: 'connecting' })).toBeNull();
		expect(writeBlocked({ kind: 'refused', code: 1009 })).toBeNull();
	});

	it('reads a reconnect attempt after a stop as that stop', () => {
		// Catches: `connecting` read alone after `offline` (the note and the write buttons flicker with each
		// attempt); the carry applied after a joined page or the trash (an attempt after `synced` blocked, a
		// restored page still called trashed while it rejoins).
		expect(writeBlocked({ kind: 'connecting' }, { kind: 'offline', retryInMs: 1000 })).toBe(m.page_status_offline());
		expect(writeBlocked({ kind: 'connecting' }, { kind: 'signed-out' })).toBe(m.page_status_signed_out());
		expect(writeBlocked({ kind: 'connecting' }, { kind: 'synced' })).toBeNull();
		expect(writeBlocked({ kind: 'connecting' }, { kind: 'gone' })).toBeNull();
		expect(writeBlocked({ kind: 'connecting' }, null)).toBeNull();
		expect(writeBlocked({ kind: 'synced' }, { kind: 'offline', retryInMs: 1000 })).toBeNull();
	});
});
