/**
 * The jsdom project (see `vitest.config.ts`): offidia's `copyText` — the clipboard API where the
 * window has one, the hidden `textarea` and `execCommand` where it has not (or where the API
 * refuses), and the toast that ends either road. `#lib/ui/toast.svelte` is mocked: this is the
 * copy path, not the queue. `window.isSecureContext` and `navigator.clipboard` are redefined per
 * test and restored after each. Each test names in a comment the mutation it catches.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

import { copyText } from './clipboard';

/** What `Object.defineProperty` overwrote, so `afterEach` can put it back. */
const overwritten: Array<{ owner: object; prop: string; desc: PropertyDescriptor | undefined }> = [];

function redefine(owner: object, prop: string, value: unknown): void {
	if (!overwritten.some((one) => one.owner === owner && one.prop === prop)) {
		overwritten.push({ owner, prop, desc: Object.getOwnPropertyDescriptor(owner, prop) });
	}
	Object.defineProperty(owner, prop, { value, configurable: true, writable: true });
}

function setClipboard(value: unknown): void {
	redefine(navigator, 'clipboard', value);
}

function setExecCommand(value: ((command: string) => boolean) | undefined): void {
	redefine(document, 'execCommand', value);
}

describe('copyText', () => {
	beforeEach(() => {
		toastStub.mockReset();
		redefine(window, 'isSecureContext', true);
		setExecCommand(() => true); // jsdom knows no `execCommand`; the copy path expects one
	});

	afterEach(() => {
		for (const one of overwritten.splice(0).reverse()) {
			if (one.desc === undefined) delete (one.owner as Record<string, unknown>)[one.prop];
			else Object.defineProperty(one.owner, one.prop, one.desc);
		}
		for (const stray of document.querySelectorAll('textarea')) stray.remove();
	});

	it('copies through the clipboard API and says the done word', async () => {
		// Mutation caught: the fallback taken over the API (no `writeText` on the wire), the text
		// mangled on the way, or the done word never toasted.
		const writeText = vi.fn(async (_text: string) => undefined);
		setClipboard({ writeText });

		await copyText('https://example.test/p/t1', 'Copied link to page.');

		expect(writeText).toHaveBeenCalledTimes(1);
		expect(writeText.mock.calls[0]?.[0]).toBe('https://example.test/p/t1');
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(toastStub).toHaveBeenCalledWith('Copied link to page.');
	});

	it('a refusing clipboard falls back to the textarea copy, and still says the done word', async () => {
		// Mutation caught: the fallback skipped on a rejection (a plain-HTTP install on a LAN never
		// copies); the done word swapped for the failure one; the `textarea` left behind.
		const writeText = vi.fn(async () => {
			throw new Error('NotAllowedError');
		});
		setClipboard({ writeText });
		const execCommand = vi.fn((_command: string) => true);
		setExecCommand(execCommand);

		await copyText('http://192.168.1.10/p/t1', 'Copied link to page.');

		expect(execCommand).toHaveBeenCalledTimes(1);
		expect(execCommand).toHaveBeenCalledWith('copy');
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(toastStub).toHaveBeenCalledWith('Copied link to page.');
		expect(document.querySelector('textarea')).toBeNull();
	});

	it('no clipboard and a throwing execCommand says it could not, and leaves no textarea', async () => {
		// Mutation caught: the try/around the copy missing (the throw escapes `copyText`); the
		// failure word missing; the `finally` gone — the hidden `textarea` piles up one per
		// failed copy.
		setClipboard(undefined);
		setExecCommand(() => {
			throw new Error('execCommand is gone');
		});

		await copyText('anything', 'Copied link to page.');

		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(toastStub).toHaveBeenCalledWith("Couldn't copy.");
		expect(document.querySelector('textarea')).toBeNull();
	});

	it('answers whether it copied, and a command that answers false says it could not', async () => {
		// Mutation caught: the command's answer dropped (a refused copy says the done word); the outcome not answered.
		setClipboard(undefined);
		expect(await copyText('anything', 'Copied.')).toBe(true);
		setExecCommand(() => false);
		expect(await copyText('anything', 'Copied.')).toBe(false);
		expect(toastStub.mock.calls).toEqual([['Copied.'], ["Couldn't copy."]]);
	});

	it('an unsafe window goes straight to the fallback, not through a missing API', async () => {
		// Mutation caught: the `isSecureContext` test dropped — a browser that hands out
		// `navigator.clipboard` on plain HTTP has its `writeText` called, where the copy is refused
		// there instead of riding the textarea path offidia takes.
		const writeText = vi.fn(async (_text: string) => {
			throw new Error('the clipboard is closed to an unsafe window');
		});
		redefine(window, 'isSecureContext', false);
		setClipboard({ writeText });
		const execCommand = vi.fn((_command: string) => true);
		setExecCommand(execCommand);

		await copyText('http://titus.lan/p/t1', 'Copied.');

		expect(writeText).not.toHaveBeenCalled();
		expect(execCommand).toHaveBeenCalledWith('copy');
		expect(toastStub).toHaveBeenCalledWith('Copied.');
	});
});
