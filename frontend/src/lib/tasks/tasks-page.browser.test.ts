/**
 * The Chromium project (see `vitest.config.ts`): the Tasks page (D-046) over the real `RpcClient` on a stand-in
 * `fetch`, with the app's one `ToastHost` beside it to speak the refusals. The clock is a fixed local moment, Friday
 * 25 December 2026 at noon, so nothing reads today or the machine's time zone. Each test names in a comment the
 * mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { mount, tick, unmount } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import type { QueryClient } from '@tanstack/svelte-query';
import type { Component } from 'svelte';
import { goto } from '$app/navigation';
import type { Task, TaskList, TasksListInput } from '#lib/api/generated';
import { blockJump } from '#lib/editor/block-jump.svelte';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import ToastHost from '#lib/ui/ToastHost.svelte';
import '../../app.css';
import TasksPage from './TasksPage.svelte';
import { tasksView } from './tasks.svelte';

const fetchStub = vi.hoisted(() => vi.fn());

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	return { api: generated.createApi(new generated.RpcClient({ fetch: fetchStub })) };
});

const NOW = new Date(2026, 11, 25, 12, 0);

function envelope(body: unknown): Response {
	return { ok: true, status: 200, json: async () => body } as Response;
}

function task(block: string, text: string, due: string | null = null, extra: Partial<Task> = {}): Task {
	return { page_id: 'p1', page_title: 'Plan', page_icon: null, block_id: block, text, done: false, due, people: [], ...extra };
}

/** What the stand-in server lists, by whether the ticked ones are asked; the total is the whole list's length unless
 * set. */
let open: Task[] = [];
let ticked: Task[] = [];
let totalOver: number | null = null;
/** How a tick is answered: null answers it done, else the refusal's code. */
let refuse: string | null = null;
/** A tick held back until the test lets it through. */
let holdTick: Promise<void> | null = null;
/** A list read already and held back on its way until the test lets it through. */
let holdList: Promise<void> | null = null;

let app: ReturnType<typeof mount> | null = null;
let toastApp: ReturnType<typeof mount> | null = null;
let container: HTMLElement | null = null;
let client: QueryClient | null = null;

/** The inputs `path` was sent, in order. */
function sent<T>(path: string): T[] {
	return fetchStub.mock.calls
		.filter((call) => String(call[0]).endsWith(path))
		.map((call) => JSON.parse(String((call[1] as RequestInit).body)) as T);
}

function mountPage(): void {
	const made = testQueryClient();
	// Mounted as the app's provider mounts it, so a tab looked at again reaches its queries.
	made.mount();
	client = made;
	const frame = ((anchor: unknown) => {
		setQueryClientContext(made);
		const render = TasksPage as unknown as (anchor: unknown, props: Record<string, unknown>) => void;
		render(anchor, {});
	}) as unknown as Component;
	container = document.createElement('div');
	document.body.append(container);
	app = mount(frame, { target: container });
	toastApp = mount(ToastHost, { target: container });
}

const sections = (): string[] => [...(container?.querySelectorAll('.tk-sh') ?? [])].map((h) => h.textContent ?? '');
const links = (): HTMLAnchorElement[] => [...(container?.querySelectorAll<HTMLAnchorElement>('a.tk-open') ?? [])];
const rowOf = (text: string): HTMLElement | null =>
	[...(container?.querySelectorAll<HTMLElement>('.tk-row') ?? [])].find((row) => row.querySelector('.tk-text')?.textContent === text) ?? null;
const boxOf = (text: string): HTMLInputElement | null => rowOf(text)?.querySelector<HTMLInputElement>('.tk-box') ?? null;
const toastText = (): string => (document.querySelector('[data-slot="toast"]')?.textContent ?? '').trim();
const button = (name: string): HTMLButtonElement | null =>
	[...(container?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((one) => one.textContent?.trim() === name) ?? null;
/** Every space a language writes (a narrow no-break one in `3:00 PM`) as a plain one. */
const plain = (s: string | null | undefined): string => (s ?? '').replace(/\s/gu, ' ');

describe('the Tasks page', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(NOW);
		localStorage.clear();
		tasksView.setMine(false);
		blockJump.pending = null;
		vi.mocked(goto).mockClear();
		open = [];
		ticked = [];
		totalOver = null;
		refuse = null;
		holdTick = null;
		holdList = null;
		fetchStub.mockReset();
		fetchStub.mockImplementation(async (url: unknown, init: RequestInit) => {
			const path = String(url);
			if (path.endsWith('/api/tasks')) {
				const input = JSON.parse(String(init.body)) as TasksListInput;
				const all = input.done ? ticked : open;
				const answer: TaskList = { total: totalOver ?? all.length, tasks: all.slice(0, input.limit) };
				if (holdList !== null) await holdList;
				return envelope({ data: answer });
			}
			if (path.endsWith('/api/tasks/done/set')) {
				if (holdTick !== null) await holdTick;
				if (refuse !== null) return envelope({ errors: [{ code: refuse, message: 'refused' }] });
				return envelope({ data: JSON.parse(String(init.body)) as unknown });
			}
			return envelope({ data: [] });
		});
	});

	afterEach(async () => {
		vi.useRealTimers();
		if (app !== null) await unmount(app);
		if (toastApp !== null) await unmount(toastApp);
		app = null;
		toastApp = null;
		container?.remove();
		container = null;
		client?.unmount();
		client = null;
		blockJump.pending = null;
	});

	it('puts the open ones under their sections, each row with its day in words apart from its text', async () => {
		// Mutation caught: an empty section drawn; the sections out of order; the day said in the text as well; a day gone
		// by not in the danger colour, or one to come in it; the people or the page left out; an untitled page with no
		// word.
		open = [
			task('b1', 'Send the report 2026-12-23', '2026-12-23'),
			task('b2', 'Call @Ann 2026-12-26 15:00', '2026-12-26T15:00', { people: [{ id: 'm2', name: 'Ann' }] }),
			task('b3', 'Someday', null, { page_title: '' })
		];
		mountPage();
		await expect.poll(() => sections()).toEqual(['Overdue', 'Next 7 days', 'No date']);
		const overdue = rowOf('Send the report');
		expect(overdue?.querySelector('.tk-day')?.textContent).toBe('December 23');
		// The light theme's `--danger`.
		expect(getComputedStyle(overdue?.querySelector('.tk-day') as Element).color).toBe('rgb(224, 62, 62)');
		const call = rowOf('Call @Ann');
		expect(plain(call?.querySelector('.tk-day')?.textContent)).toBe('Tomorrow 3:00 PM');
		expect(call?.querySelector('.tk-day')?.classList.contains('past')).toBe(false);
		expect(call?.querySelector('.tk-people')?.textContent).toBe('Ann');
		expect(call?.querySelector('.tk-title')?.textContent).toBe('Plan');
		expect(rowOf('Someday')?.querySelector('.tk-title')?.textContent).toBe(m.editor_ph_title());
		expect(sent<TasksListInput>('/api/tasks')[0]).toEqual({ done: false, mine: false, limit: 100 });
	});

	it('ticks at once, keeps the row struck in place, and takes the tick back on a second click', async () => {
		// Mutation caught: the tick waiting for the answer; the row dropped from the list at once; the second click not
		// sent or sent as a tick again; the writes sent out of order.
		open = [task('b1', 'Write the plan'), task('b2', 'Read it')];
		mountPage();
		await expect.poll(() => boxOf('Write the plan')).not.toBeNull();
		let letThrough!: () => void;
		holdTick = new Promise((done) => (letThrough = done));
		await userEvent.click(boxOf('Write the plan') as HTMLInputElement);
		expect(boxOf('Write the plan')?.checked).toBe(true);
		expect(rowOf('Write the plan')?.classList.contains('done')).toBe(true);
		await userEvent.click(boxOf('Write the plan') as HTMLInputElement);
		expect(boxOf('Write the plan')?.checked).toBe(false);
		letThrough();
		await expect.poll(() => sent<{ done: boolean }>('/api/tasks/done/set').map((one) => one.done)).toEqual([true, false]);
		expect(sent('/api/tasks/done/set')[0]).toEqual({ page_id: 'p1', block_id: 'b1', done: true });
		expect(links().map((link) => link.querySelector('.tk-text')?.textContent)).toEqual(['Write the plan', 'Read it']);
	});

	it('keeps a tick over a list that was read before it, and gives way to the next one', async () => {
		// Mutation caught: every answered list dropping the ticks given meanwhile (the row reads unticked for half a
		// minute); a tick kept for ever over what the list says.
		open = [task('b1', 'Write the plan')];
		mountPage();
		await expect.poll(() => boxOf('Write the plan')).not.toBeNull();
		let letThrough!: () => void;
		holdList = new Promise((done) => (letThrough = done));
		open = [task('b1', 'Write the plan'), task('b2', 'New one')];
		window.dispatchEvent(new Event('visibilitychange'));
		await expect.poll(() => sent('/api/tasks').length).toBe(2);
		await userEvent.click(boxOf('Write the plan') as HTMLInputElement);
		await expect.poll(() => sent('/api/tasks/done/set').length).toBe(1);
		await new Promise((done) => setTimeout(done, 50));
		letThrough();
		await expect.poll(() => rowOf('New one')).not.toBeNull();
		expect(boxOf('Write the plan')?.checked).toBe(true);
		holdList = null;
		open = [task('b1', 'Write the plan'), task('b3', 'Newer one')];
		// The clock is a fixed one: two answers of one moment would read as one.
		vi.setSystemTime(new Date(NOW.getTime() + 60_000));
		window.dispatchEvent(new Event('visibilitychange'));
		await expect.poll(() => rowOf('Newer one')).not.toBeNull();
		await expect.poll(() => boxOf('Write the plan')?.checked).toBe(false);
	});

	it('puts a refused tick back and says why', async () => {
		// Mutation caught: a refused tick left showing; no word, or one word for every refusal; the lock not named.
		open = [task('b1', 'Locked one'), task('b2', 'Gone one')];
		mountPage();
		await expect.poll(() => boxOf('Locked one')).not.toBeNull();
		refuse = 'page_locked';
		await userEvent.click(boxOf('Locked one') as HTMLInputElement);
		await expect.poll(() => toastText()).toBe(m.toast_page_locked());
		await expect.poll(() => boxOf('Locked one')?.checked).toBe(false);
		refuse = 'not_found';
		await userEvent.click(boxOf('Gone one') as HTMLInputElement);
		await expect.poll(() => toastText()).toBe(m.tasks_gone());
		await expect.poll(() => rowOf('Gone one')?.classList.contains('done')).toBe(false);
	});

	it('lists the ticked ones as one list, and asks for the member own once *Mine* is chosen, which is remembered', async () => {
		// Mutation caught: the ticked ones cut into sections; *Mine* not sent; the choice forgotten by this browser, or
		// *Mine* the first choice.
		ticked = [task('b1', 'Done one 2026-12-20', '2026-12-20', { done: true })];
		mountPage();
		await expect.poll(() => button('All')?.getAttribute('aria-pressed')).toBe('true');
		await userEvent.click(button('Done') as HTMLButtonElement);
		await expect.poll(() => rowOf('Done one')).not.toBeNull();
		expect(sections()).toEqual([]);
		expect(rowOf('Done one')?.querySelector('.tk-day')?.classList.contains('past')).toBe(false);
		await userEvent.click(button('Mine') as HTMLButtonElement);
		await expect.poll(() => sent<TasksListInput>('/api/tasks').at(-1)).toEqual({ done: true, mine: true, limit: 100 });
		expect(localStorage.getItem('titus:tasks')).toBe('mine');
	});

	it('shows how many there are in all, and *Show more* asks for more', async () => {
		// Mutation caught: the total not said; *Show more* missing, asking for the same number, or not the next step.
		open = Array.from({ length: 150 }, (_, i) => task(`b${i}`, `Task ${i}`));
		mountPage();
		await expect.poll(() => links().length).toBe(100);
		expect(container?.querySelector('.tk-count')?.textContent).toBe('100 of 150');
		await userEvent.click(button('Show more') as HTMLButtonElement);
		await expect.poll(() => links().length).toBe(150);
		expect(sent<TasksListInput>('/api/tasks').at(-1)?.limit).toBe(500);
		expect(button('Show more')).toBeNull();
	});

	it('steps *Show more* up to the 5 000 a list answers, then says only the first are shown', async () => {
		// Mutation caught: a step past the server's 5 000 (refused); *Show more* left standing at the end, asking the
		// same list again; the end of the steps saying nothing, so the rest look like none.
		open = [task('b1', 'One'), task('b2', 'Two')];
		totalOver = 6000;
		mountPage();
		await expect.poll(() => links().length).toBe(2);
		for (const limit of [500, 2000, 5000]) {
			await userEvent.click(button('Show more') as HTMLButtonElement);
			await expect.poll(() => sent<TasksListInput>('/api/tasks').at(-1)?.limit).toBe(limit);
		}
		await expect.poll(() => button('Show more')).toBeNull();
		const capped = container?.querySelector('[data-tasks-capped]')?.textContent;
		expect(capped).toBe(m.tasks_capped({ max: (5000).toLocaleString(getLocale()) }));
	});

	it('says how a task is made when there are none', async () => {
		// Mutation caught: an empty page with no word, or the word shown while the answer is on its way.
		mountPage();
		await expect.poll(() => container?.querySelector('.empty')?.textContent).toBe(m.tasks_empty());
	});

	it('walks the rows by the arrows, ticks by Space, and opens the block by Enter or a click', async () => {
		// Mutation caught: the arrows not moving the focus or leaving the list; Space scrolling instead of ticking; Enter
		// or a click going to the page without its block; a click with Ctrl taken from the browser.
		open = [task('b1', 'One', '2026-12-26'), task('b2', 'Two'), task('b3', 'Three')];
		mountPage();
		await expect.poll(() => links().length).toBe(3);
		expect(links().map((link) => link.tabIndex)).toEqual([0, -1, -1]);
		// A press gives the frame the keys; it opens the first row, which this test does not look at.
		await userEvent.click(links()[0] as HTMLAnchorElement);
		expect(document.activeElement).toBe(links()[0]);
		await userEvent.keyboard('{ArrowDown}');
		expect(document.activeElement?.querySelector('.tk-text')?.textContent).toBe('Two');
		await userEvent.keyboard('{End}');
		expect(document.activeElement?.querySelector('.tk-text')?.textContent).toBe('Three');
		await userEvent.keyboard('{ArrowUp}');
		await userEvent.keyboard(' ');
		expect(boxOf('Two')?.checked).toBe(true);
		await userEvent.keyboard('{Enter}');
		expect(goto).toHaveBeenLastCalledWith('/p/p1#b2');
		expect(blockJump.pending).toMatchObject({ pageId: 'p1', blockId: 'b2' });
		vi.mocked(goto).mockClear();
		// A Ctrl+click is the browser's, a new tab: the page does not take it. The container stops the browser here.
		let leftToBrowser = false;
		container?.addEventListener('click', (event) => {
			leftToBrowser = !event.defaultPrevented;
			event.preventDefault();
		}, { once: true });
		links()[2]?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true, button: 0 }));
		expect(leftToBrowser).toBe(true);
		expect(goto).not.toHaveBeenCalled();
		await userEvent.click(links()[2] as HTMLAnchorElement);
		expect(goto).toHaveBeenLastCalledWith('/p/p1#b3');
	});

	it('asks again every 30 s and when the tab is looked at, and moves the sections when the day changes', async () => {
		// Mutation caught: no refresh while the page stands; the sections read against the moment it opened.
		vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
		vi.setSystemTime(new Date(2026, 11, 25, 23, 59, 50));
		open = [task('b1', 'Tomorrow one', '2026-12-26')];
		mountPage();
		await expect.poll(() => sections()).toEqual(['Next 7 days']);
		const asked = (): number => sent('/api/tasks').length;
		const before = asked();
		vi.advanceTimersByTime(30_000);
		await expect.poll(() => asked()).toBe(before + 1);
		await expect.poll(() => sections()).toEqual(['Today']);
		window.dispatchEvent(new Event('visibilitychange'));
		await expect.poll(() => asked()).toBe(before + 2);
		await tick();
	});
});
