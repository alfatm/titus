import { describe, expect, it, vi } from 'vitest';
import { createRawSnippet, mount, tick, unmount } from 'svelte';
import type { Component } from 'svelte';
import { setQueryClientContext } from '@tanstack/svelte-query';
import { testQueryClient } from '#lib/test-support/QueryClientWrapper.svelte';
import { provideMember } from '#lib/session/session.svelte';
import Shell from '#lib/shell/Shell.svelte';
import { caretOffset, setCaret } from './caret';
import { setup, shape } from './editor-test-utils';
import '../../app.css';

vi.mock('$app/state', () => ({ page: { params: {} } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
// The shell the composition test mounts asks for its lists through the real client over this stub, so no
// request reaches the dev proxy.
vi.mock('#lib/api', async () => {
	const generated = await import('#lib/api/generated');
	const fetch = async (url: unknown): Promise<Response> => ({
		ok: true, status: 200, json: async () => ({ data: String(url).endsWith('/pages/inbox') ? { unread: 0, entries: [] } : [] })
	}) as Response;
	return { api: generated.createApi(new generated.RpcClient({ fetch })) };
});

describe('remaining keyboard and caret rows', () => {
	it('scrolls a code caret near the bottom after Enter', async () => {
		// Mutation caught: the code-insert bottom-edge scroll removed or its 48px margin changed.
		let id = '';
		const ed = setup((model) => { [id] = model.insert({}, [{ type: 'code', text: 'abc', indent: 0 }]); });
		await tick();
		const scroller = document.createElement('div');
		scroller.style.overflowY = 'auto';
		document.body.append(scroller);
		scroller.append(ed.container);
		Object.defineProperty(scroller, 'scrollTop', { value: 0, writable: true });
		const rect = vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 100));
		const ranges = vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([new DOMRect(10, 80, 1, 20)] as unknown as DOMRectList);
		const scroll = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
		try {
			const el = ed.txt(id);
			setCaret(el, 3);
			el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
			expect(scroller.scrollTop).toBe(48);
		} finally {
			rect.mockRestore();
			ranges.mockRestore();
			scroll.mockRestore();
			scroller.remove();
		}
	});

	it('moves down from the title last visual line at the same x', async () => {
		// Mutation caught: requiring the title text end or always focusing block offset zero.
		let id = '';
		const ed = setup((model) => {
			model.setTitle('long title words '.repeat(8));
			[id] = model.insert({}, [{ type: 'p', html: 'abcdefghijklmnopqrstuvwxyz', indent: 0 }]);
		});
		await tick();
		const title = ed.title();
		title.style.width = '300px';
		const text = title.textContent ?? '';
		let chosen = -1;
		for (let i = 1; i < text.length - 1; i++) {
			setCaret(title, i);
			const caret = document.getSelection()!.getRangeAt(0).getBoundingClientRect();
			const all = document.createRange();
			all.selectNodeContents(title);
			const rects = all.getClientRects();
			if (rects.length > 1 && rects[rects.length - 1].bottom - caret.bottom < 20 && caret.left > title.getBoundingClientRect().left + 40) {
				chosen = i;
				break;
			}
		}
		expect(chosen).toBeGreaterThan(0);
		title.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
		expect(document.activeElement).toBe(ed.txt(id));
		expect(caretOffset(ed.txt(id))).toBeGreaterThan(0);
	});

	it('starts a block selection at both text edges', async () => {
		// Mutation caught: dropping the Shift+arrow selection branch or choosing the wrong neighbour.
		let a = '', b = '', c = '';
		const ed = setup((model) => { [a, b, c] = model.insert({}, [
			{ type: 'p', html: 'one', indent: 0 }, { type: 'p', html: 'two', indent: 0 }, { type: 'p', html: 'three', indent: 0 }
		]); });
		await tick();
		setCaret(ed.txt(b), 0);
		ed.txt(b).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true, cancelable: true }));
		await tick();
		expect([...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.dataset.id)).toEqual([a, b]);
		expect(document.activeElement?.classList.contains('sel-sink')).toBe(true);
		setCaret(ed.txt(b), 3);
		ed.txt(b).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }));
		await tick();
		expect([...ed.container.querySelectorAll<HTMLElement>('.blk[data-selected]')].map((el) => el.dataset.id)).toEqual([b, c]);
	});

	it('scrolls setCaret only at a scroller edge', async () => {
		// Mutation caught: always scrolling, never scrolling, or changing the 40px edge.
		let id = '';
		const ed = setup((model) => { [id] = model.insert({}, [{ type: 'p', html: 'abc', indent: 0 }]); });
		await tick();
		const scroller = document.createElement('div');
		scroller.style.overflowY = 'auto';
		document.body.append(scroller);
		scroller.append(ed.container);
		const el = ed.txt(id);
		const box = vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300));
		const rect = vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 100, 20));
		const scroll = vi.spyOn(el, 'scrollIntoView').mockImplementation(() => {});
		try {
			setCaret(el, 1);
			expect(scroll).not.toHaveBeenCalled();
			rect.mockReturnValue(new DOMRect(0, 39, 100, 20));
			setCaret(el, 1);
			expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
		} finally {
			box.mockRestore();
			rect.mockRestore();
			scroll.mockRestore();
			scroller.remove();
		}
	});

	it('starts the gutter plus band at four pixels', async () => {
		// Mutation caught: retaining the old five-pixel threshold for the plus button.
		let id = '';
		const ed = setup((model) => { [id] = model.insert({}, [{ type: 'p', html: 'one', indent: 0 }]); });
		await tick();
		const row = ed.txt(id).closest<HTMLElement>('.blk')!;
		const r = row.getBoundingClientRect();
		ed.container.querySelector('.page')!.dispatchEvent(new PointerEvent('pointermove', {
			bubbles: true, clientX: r.left + 10, clientY: r.top + 10
		}));
		await tick();
		const plus = ed.container.querySelector<HTMLElement>('.gutter .add')!;
		plus.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: r.left, clientY: r.top + 10 }));
		window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: r.left + 4, clientY: r.top + 10 }));
		expect(document.querySelector('.rubber')).not.toBeNull();
		window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
	});

	it('blurs a composing editable before navigating back', async () => {
		// Mutation caught: navigating before committing the active composition.
		const frame = ((anchor: unknown) => {
			setQueryClientContext(testQueryClient());
			provideMember(() => undefined);
			const render = Shell as unknown as (anchor: unknown, props: Record<string, unknown>) => void;
			render(anchor, { children: createRawSnippet(() => ({ render: () => '<div contenteditable="true" id="ime"></div>' })) });
		}) as unknown as Component;
		const container = document.createElement('div');
		document.body.append(container);
		const app = mount(frame, { target: container });
		let editable: HTMLElement | null = null;
		const back = vi.spyOn(history, 'back').mockImplementation(() => {
			expect(document.activeElement).not.toBe(editable);
		});
		try {
			await tick();
			editable = container.querySelector<HTMLElement>('#ime')!;
			editable.focus();
			editable.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
			editable.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', ctrlKey: true, bubbles: true, cancelable: true }));
			expect(back).toHaveBeenCalledOnce();
		} finally {
			back.mockRestore();
			await unmount(app);
			container.remove();
		}
	});
});
