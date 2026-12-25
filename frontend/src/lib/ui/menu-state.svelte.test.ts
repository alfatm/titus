/**
 * The client project (see `vitest.config.ts`): the menu store's keyboard mode with no host mounted —
 * the store is what an editor's keydown meets, so these tests call `menuKeydown` directly and assert
 * the store it moves. Each test names in a comment the mutation it catches.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { closeMenu, fillMenu, menuKeydown, menuOpenChanged, menuState, openMenu } from './menu-state.svelte';
import type { MenuEntry } from './menu';

const anchor = { x: 10, y: 20 };

/** One keydown at the editor: what it returned (the editor's claim) and whether the menu prevented it. */
function press(key: string): { taken: boolean; prevented: boolean } {
	const event = new KeyboardEvent('keydown', { key, cancelable: true });
	const taken = menuKeydown(event);
	return { taken, prevented: event.defaultPrevented };
}

describe('the keyboard mode', () => {
	afterEach(() => {
		closeMenu();
	});

	it('arrows wrap over the rows, and only a keyboard menu takes them', () => {
		// Mutation caught: no wrap — ArrowDown past the last row and ArrowUp below the first stay put
		// instead of going round; the `keysLive` gate removed — a pointer menu answers the editor's
		// arrows too.
		const entries: MenuEntry[] = [{ label: 'a' }, { label: 'b' }, { label: 'c' }];
		openMenu(anchor, entries, { keyboard: true });

		expect(press('ArrowDown')).toEqual({ taken: true, prevented: true });
		expect(menuState.active).toBe(1);
		expect(press('ArrowDown')).toEqual({ taken: true, prevented: true });
		expect(menuState.active).toBe(2);
		expect(press('ArrowDown')).toEqual({ taken: true, prevented: true });
		expect(menuState.active).toBe(0); // wrapped to the first
		expect(press('ArrowUp')).toEqual({ taken: true, prevented: true });
		expect(menuState.active).toBe(2); // wrapped back to the last

		openMenu(anchor, entries); // a menu opened without `keyboard`
		const before = menuState.active;
		expect(press('ArrowDown')).toEqual({ taken: false, prevented: false });
		expect(menuState.active).toBe(before);
	});

	it('Enter and Tab pick the active row: onClose first, the action after', async () => {
		// Mutation caught: the action run before `onClose`; Tab not picking; a disabled row picked.
		const ran: string[] = [];
		const entries: MenuEntry[] = [
			{ label: 'a', action: () => ran.push('a') },
			{ label: 'b', action: () => ran.push('b') }
		];
		openMenu(anchor, entries, { keyboard: true, onClose: () => ran.push('close1') });
		const closes = menuState.closes;
		expect(press('Enter')).toEqual({ taken: true, prevented: true });
		expect(ran).toEqual(['close1']); // the close ran first; the action waits for the microtask
		expect(menuState.closes).toBe(closes + 1);
		await Promise.resolve();
		expect(ran).toEqual(['close1', 'a']); // the active row's action ran once, after it

		openMenu(anchor, entries, { keyboard: true, onClose: () => ran.push('close2') });
		expect(press('Tab')).toEqual({ taken: true, prevented: true });
		await Promise.resolve();
		expect(ran).toEqual(['close1', 'a', 'close2', 'a']);

		const quiet: MenuEntry[] = [{ label: 'off', disabled: true, action: () => ran.push('off') }];
		openMenu(anchor, quiet, { keyboard: true, onClose: () => ran.push('close3') });
		const held = menuState.closes;
		expect(press('Enter')).toEqual({ taken: true, prevented: true });
		await Promise.resolve();
		expect(ran).toEqual(['close1', 'a', 'close2', 'a']); // a disabled row picks nothing
		expect(menuState.closes).toBe(held);
	});

	it('Enter on a menu with no rows leaves the key to the editor', () => {
		// Mutation caught: Enter swallowed on an empty menu — the editor's own Enter would be lost
		// with it.
		let closed = 0;
		const onClose = (): void => {
			closed += 1;
		};

		openMenu(anchor, [], { keyboard: true, onClose });
		expect(press('Enter')).toEqual({ taken: false, prevented: false });
		expect(closed).toBe(1);

		openMenu(anchor, [{ section: 'S' }], { keyboard: true, onClose });
		expect(press('Enter')).toEqual({ taken: false, prevented: false });
		expect(closed).toBe(2);
	});

	it('the arrows and Enter skip a note: only rows are walked and picked', async () => {
		// Mutation caught: notes counted among the rows — the arrows stop on one, Enter picks nothing there, or a menu of
		// notes alone swallows the editor's Enter.
		const ran: string[] = [];
		const entries: MenuEntry[] = [{ note: 'first' }, { label: 'a', action: () => ran.push('a') }, { note: 'between' }, { label: 'b', action: () => ran.push('b') }];
		openMenu(anchor, entries, { keyboard: true });
		press('ArrowDown');
		expect(menuState.active).toBe(1);
		press('ArrowDown');
		expect(menuState.active).toBe(0);
		press('ArrowUp');
		expect(press('Enter')).toEqual({ taken: true, prevented: true });
		await Promise.resolve();
		expect(ran).toEqual(['b']);

		openMenu(anchor, [{ note: 'only' }], { keyboard: true });
		expect(press('Enter')).toEqual({ taken: false, prevented: false });
	});

	it('Escape closes, and the keys stop afterwards', () => {
		// Mutation caught: keys still live after a close — a second Escape would answer to a menu
		// that is already gone.
		let closed = 0;
		openMenu(anchor, [{ label: 'a' }], {
			keyboard: true,
			onClose: () => {
				closed += 1;
			}
		});
		expect(press('Escape')).toEqual({ taken: true, prevented: true });
		expect(closed).toBe(1);
		expect(press('Escape')).toEqual({ taken: false, prevented: false });
		expect(closed).toBe(1);
	});

	it('fillMenu refills in place: the entries, active back to 0, fills up, generation alone', () => {
		// Mutation caught: `fillMenu` bumping `generation` — the host would re-open the menu with the
		// opening stagger instead of showing the refill at once.
		openMenu(anchor, [{ label: 'a' }, { label: 'b' }], { keyboard: true });
		const generation = menuState.generation;
		const fills = menuState.fills;
		expect(press('ArrowDown').taken).toBe(true);
		expect(menuState.active).toBe(1);

		fillMenu([{ label: 'x' }, { label: 'y' }, { label: 'z' }]);
		expect(menuState.entries).toHaveLength(3);
		expect(menuState.active).toBe(0);
		expect(menuState.fills).toBe(fills + 1);
		expect(menuState.generation).toBe(generation);
	});

	it('onClose runs once per menu, however it ends', () => {
		// Mutation caught: `onClose` not cleared after it ran — a second close would run it again;
		// a replacing open not running the menu it replaces; `menuOpenChanged` not running it.
		const ran: string[] = [];
		openMenu(anchor, [{ label: 'one' }], { keyboard: true, onClose: () => ran.push('first') });
		openMenu(anchor, [{ label: 'two' }], { keyboard: true, onClose: () => ran.push('second') });
		expect(ran).toEqual(['first']); // the replacing open ran the first's, not the second's

		closeMenu();
		expect(ran).toEqual(['first', 'second']);
		closeMenu();
		expect(ran).toEqual(['first', 'second']); // and never twice

		openMenu(anchor, [{ label: 'three' }], { keyboard: true, onClose: () => ran.push('third') });
		menuOpenChanged(false); // the SDK closed it: an outside press, an Escape of its own
		expect(ran).toEqual(['first', 'second', 'third']);
		expect(press('ArrowDown').taken).toBe(false); // the keys are gone with it
	});
});
