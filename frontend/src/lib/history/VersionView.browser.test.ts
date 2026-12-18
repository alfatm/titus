/**
 * The version view in real Chromium (see `vitest.config.ts`): the settle delay before the fetch, the
 * abort and the teardown when the selection is left, and the three states. Plain `mount` with a fake
 * `HistoryApi` whose `get` is a `vi.fn`; real timers, with `vi.waitFor` and `expect.poll` watching
 * them. Each test names the mutation it catches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import * as Y from 'yjs';
import { mount, unmount } from 'svelte';

import '../../app.css';
import type { PageVersionDocument } from '#lib/api/generated';
import { PageModel } from '#lib/editor/model/page';
import * as m from '#lib/paraglide/messages.js';
import type { HistoryApi } from './history';
import VersionView from './VersionView.svelte';

/** A version's update, base64 as `get` sends it: a page titled `title` with one paragraph. */
function versionUpdate(title: string): string {
	const doc = new Y.Doc();
	const model = new PageModel(doc);
	model.setTitle(title);
	model.insert({}, [{ type: 'p', html: 'Before', indent: 0 }]);
	const state = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	let raw = '';
	for (const byte of state) raw += String.fromCharCode(byte);
	return btoa(raw);
}

function fakeApi(get: HistoryApi['get']): HistoryApi {
	return { list: vi.fn(), get, setName: vi.fn(), restore: vi.fn() };
}

let app: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;

/** Mounts the view, unmounting (and not just dropping) whatever the previous open left behind. */
function openView(get: HistoryApi['get'], seq = 7): void {
	closeView();
	container = document.createElement('div');
	document.body.append(container);
	app = mount(VersionView, { target: container, props: { id: 'p1', seq, api: fakeApi(get) } });
}

function closeView(): void {
	if (app !== null) void unmount(app);
	app = null;
	container?.remove();
	container = null;
}

afterEach(() => {
	closeView();
});

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const box = (): HTMLElement | null => container?.querySelector<HTMLElement>('[data-version-view]') ?? null;
const boxText = (): string => box()?.textContent ?? '';
const titleEl = (): HTMLElement | null => container?.querySelector<HTMLElement>('[data-edit="title"]') ?? null;
const editorEl = (): Element | null => container?.querySelector('.page') ?? null;
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
	container === null
		? undefined
		: [...container.querySelectorAll<HTMLButtonElement>('button')].find(
				(one) => one.textContent?.trim() === name
			);

describe('the version view', () => {
	it('waits for the selection to settle, then draws the version read-only', async () => {
		// Catches: no settle delay; the editor drawn editable.
		const get = vi.fn().mockResolvedValue({ seq: 7, update: versionUpdate('Old') } satisfies PageVersionDocument);
		openView(get);
		expect(boxText()).toContain(m.history_loading());
		expect(get).not.toHaveBeenCalled();
		await wait(100);
		expect(get).not.toHaveBeenCalled();
		await expect.poll(() => get.mock.calls.length).toBe(1);
		expect(get.mock.calls[0]?.[0]).toEqual({ id: 'p1', seq: 7 });
		expect(get.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
		await expect.poll(() => editorEl() !== null).toBe(true);
		await expect.poll(() => titleEl()?.textContent).toBe('Old');
		expect(box()?.contains(titleEl())).toBe(true);
		expect(titleEl()?.getAttribute('contenteditable')).toBe('false');
		expect(boxText()).toContain('Before');
		await wait(250);
		expect(get).toHaveBeenCalledTimes(1); // one settled selection, one fetch
	});

	it('leaving the selection clears the timer and aborts the fetch', async () => {
		// Catches: the timer not cleared; the fetch not aborted.
		const get = vi.fn().mockResolvedValue({ seq: 7, update: versionUpdate('Old') } satisfies PageVersionDocument);
		openView(get);
		await wait(50); // inside the settle
		closeView();
		await wait(250);
		expect(get).not.toHaveBeenCalled();

		let signal: AbortSignal | undefined;
		let settle!: (answer: PageVersionDocument) => void;
		const pendingGet = vi.fn((_input: unknown, options?: { signal?: AbortSignal }) => {
			signal = options?.signal;
			return new Promise<PageVersionDocument>((resolve) => {
				settle = resolve;
			});
		});
		openView(pendingGet);
		await expect.poll(() => signal !== undefined).toBe(true);
		if (app !== null) void unmount(app); // the container stays, so a late render could still be seen
		app = null;
		expect(signal?.aborted).toBe(true);
		settle({ seq: 7, update: versionUpdate('Old') });
		await wait(250);
		expect(container?.querySelector('.page')).toBeNull(); // a late answer renders into nothing
	});

	it('a failed fetch or an undecodable answer shows the failure, and Try again fetches at once', async () => {
		// Catches: a failure left on *Loading…*; a retry waiting out the settle again.
		const get = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'));
		openView(get);
		await expect.poll(() => boxText()).toContain(m.history_version_failed());
		expect(boxText()).not.toContain(m.history_loading());
		const retry = buttonNamed(m.history_retry());
		expect(retry).not.toBeUndefined();
		get.mockResolvedValueOnce({ seq: 7, update: versionUpdate('Old') } satisfies PageVersionDocument);
		await userEvent.click(retry!);
		expect(get).toHaveBeenCalledTimes(2); // at once: no settle wait on a deliberate retry
		await expect.poll(() => titleEl()?.textContent).toBe('Old');

		openView(vi.fn().mockResolvedValue({ seq: 7, update: 'not base64!' } satisfies PageVersionDocument));
		await expect.poll(() => boxText()).toContain(m.history_version_failed());
	});
});
