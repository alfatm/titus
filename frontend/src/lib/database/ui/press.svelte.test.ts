/**
 * A button's press shared by every owner (D-071): after a question the rest is worked out again from the row as it
 * stands once answered, and a fault found then stops the press with what was written before the question standing.
 * Each test names the mutation it catches.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';

import * as m from '#lib/paraglide/messages.js';
import { ButtonEdit } from '../buttons';
import type { PressWrite } from '../buttons';
import { DatabaseEdit } from '../edit';
import { readDatabase } from '../read';
import { ALICE, row, words } from '../test-rows';
import type { Row } from '../types';
import { faultWords } from './button-words';
import { ButtonPresses } from './press.svelte';

const toastStub = vi.hoisted(() => vi.fn());
vi.mock('#lib/ui/toast.svelte', () => ({ toast: toastStub }));

const OWN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const R1 = '11111111-0000-4000-8000-000000000001';

/** A database with a number, a multi-select and a button, the row `R1` holding `num` 1; an owner whose writes land in
 * the row at once, as a page's document takes them. */
function fixture() {
	const doc = new Y.Doc();
	const edit = new DatabaseEdit(doc);
	const num = edit.addProperty({ type: 'number', name: 'Num' }) as string;
	const tags = edit.addProperty({ type: 'multi_select', name: 'Tags' }) as string;
	const urgent = edit.addOption(tags, 'Urgent') as string;
	const prop = edit.addProperty({ type: 'button', name: 'Go' }) as string;
	const buttons = new ButtonEdit(doc);
	let pressed: Row = row(R1, { [num]: { number: 1 } });
	const written: PressWrite[][] = [];
	const presses = new ButtonPresses({
		id: OWN,
		button: (p) => {
			const button = readDatabase(doc).properties.find((one) => one.id === p)?.button;
			return button === undefined ? undefined : { button, name: 'Go' };
		},
		off: () => undefined,
		need: async () => {},
		world: () => {
			const database = readDatabase(doc);
			return {
				id: OWN,
				database,
				seen: database,
				other: () => 'gone',
				row: pressed,
				rows: (db) => (db === OWN ? [pressed] : undefined),
				automations: [],
				acted: { actor: ALICE, today: '2026-12-26', now: '2026-12-26T14:30' },
				words: words()
			};
		},
		fault: (fault) => faultWords(fault, undefined, { database: readDatabase(doc), id: OWN, other: () => undefined, title: () => '', words: words() }),
		write: (writes) => {
			written.push([...writes]);
			const values = new Map(pressed.values);
			for (const w of writes) {
				if (w.value === null) values.delete(w.field.id);
				else values.set(w.field.id, w.value);
			}
			pressed = { ...pressed, values };
		},
		store: () => null,
		open: () => {}
	});
	const colleague = (values: Row['values']): void => {
		pressed = { ...pressed, values };
	};
	return { edit, buttons, prop, num, tags, urgent, presses, written, colleague, now: () => pressed };
}

afterEach(() => {
	toastStub.mockReset();
});

describe('a press after a question', () => {
	// Mutation: the steps after a question written as worked out before it (the plan made once at the press), so the
	// colleague's 10 is overwritten with 3; or the part after the question written though it was answered no.
	it('is worked out again from the row as it stands once answered', async () => {
		const f = fixture();
		for (const kind of ['edit', 'ask', 'edit'] as const) {
			const step = f.buttons.addStep(f.prop, { kind }) as string;
			if (kind === 'edit') f.buttons.setStepSet(f.prop, step, f.num, { plus: 1 });
		}
		const done = f.presses.press(R1, f.prop);
		await vi.waitFor(() => expect(f.presses.question).not.toBeNull());
		expect(f.written.map((one) => one.map((w) => w.value))).toEqual([[{ number: 2 }]]);
		expect(f.presses.off(R1, f.prop)).toBe(m.db_btn_off_running());
		// a colleague writes while the question stands
		f.colleague(new Map([[f.num, { number: 10 }]]));
		f.presses.question?.answer(true);
		await done;
		expect(f.written.map((one) => one.map((w) => w.value))).toEqual([[{ number: 2 }], [{ number: 11 }]]);
		expect(f.presses.off(R1, f.prop)).toBeUndefined();

		// answered no, nothing after the question is written
		const again = f.presses.press(R1, f.prop);
		await vi.waitFor(() => expect(f.presses.question).not.toBeNull());
		f.presses.question?.answer(false);
		await again;
		expect(f.written.map((one) => one.map((w) => w.value))).toEqual([[{ number: 2 }], [{ number: 11 }], [{ number: 12 }]]);
	});

	// Mutation: a fault that comes about while the question stands not looked for (the step writing an option that is
	// gone), not said with its step's place, or what stood before the question taken back.
	it('stops at a fault found then, says which step, and leaves what came before', async () => {
		const f = fixture();
		const first = f.buttons.addStep(f.prop, { kind: 'edit' }) as string;
		f.buttons.setStepSet(f.prop, first, f.num, { plus: 1 });
		f.buttons.addStep(f.prop, { kind: 'ask' });
		const third = f.buttons.addStep(f.prop, { kind: 'edit' }) as string;
		f.buttons.setStepSet(f.prop, third, f.tags, { value: { options: [f.urgent] } });
		const done = f.presses.press(R1, f.prop);
		await vi.waitFor(() => expect(f.presses.question).not.toBeNull());
		f.edit.deleteOption(f.tags, f.urgent);
		f.presses.question?.answer(true);
		await done;
		expect(f.written).toHaveLength(1);
		expect(f.now().values.get(f.num)).toEqual({ number: 2 });
		expect(toastStub).toHaveBeenCalledTimes(1);
		expect(String(toastStub.mock.calls[0][0])).toContain(m.db_btn_refused({ n: 3, why: '' }).trim());
	});
});
