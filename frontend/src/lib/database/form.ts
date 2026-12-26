// A form (D-067): a view of kind `form` asks the same questions each time, and each set of answers becomes a row. What
// it asks is kept in the view under `form` as a map: its `title`, its `desc`, and `qs`, a map of questions by the
// property they ask (`title` for the row's title), each its own map (`pos`, `label`, `desc`, `required`, `deleted` when
// taken off), so two members wording two questions, or one moving a question while another words it, both stand, as a
// view's columns do. A form with no question stored asks every property a member may fill, in the properties' order,
// the title required; the first change of its questions writes them all. A question whose property is gone, retyped to
// one nobody fills or worked out is not asked, and stays stored, so it is asked again once the property is back.
//
// What it is answered with is `form-answers.ts`: every reader of a database reads this file, and few need the answers.

import * as Y from 'yjs';

import { liveEntries } from './read';
import { NAME_MAX, TITLE, fieldMap, isComputed, validId } from './types';
import type { Database, Field } from './types';

/** The longest description of a form or of a question, in characters. */
export const FORM_DESC_MAX = 2000;

/** A question as the view stores it: the property it asks, its own words (empty: the property's name), its note, and
 * whether an answer is required. */
export interface StoredQuestion {
	prop: string;
	label: string;
	desc: string;
	required: boolean;
}

/** A form as the view stores it; `questions` null when none is stored, the default asking every property a member may
 * fill. */
export interface StoredForm {
	title: string;
	desc: string;
	questions: StoredQuestion[] | null;
}

/** A question as a form asks it now: its field, the title included. */
export interface Question {
	field: Field;
	label: string;
	desc: string;
	required: boolean;
}

/** A form as it asks now: its words and its questions in order; `stored`, its questions were written once. */
export interface FormShape {
	title: string;
	desc: string;
	questions: Question[];
	stored: boolean;
}

function textOf(map: Y.Map<unknown>, key: string, max: number): string {
	const v = map.get(key);
	return typeof v === 'string' ? v.slice(0, max) : '';
}

/** The `form` map of a view read tolerantly: anything that is no map is no form; a question that is no map or under an
 * id in no shape is skipped; taken off is not asked, though it makes the questions stored. */
export function readForm(raw: unknown): StoredForm | undefined {
	if (!(raw instanceof Y.Map)) return undefined;
	const map = raw as Y.Map<unknown>;
	const qs = map.get('qs');
	const any = qs instanceof Y.Map && [...(qs as Y.Map<unknown>).entries()].some(([id, q]) => validId(id) && q instanceof Y.Map);
	const questions = any
		? liveEntries(qs).map(({ id, map: q }) => ({ prop: id, label: textOf(q, 'label', NAME_MAX), desc: textOf(q, 'desc', FORM_DESC_MAX), required: q.get('required') === true }))
		: null;
	return { title: textOf(map, 'title', NAME_MAX), desc: textOf(map, 'desc', FORM_DESC_MAX), questions };
}

/** Whether `field` may be asked: the title and every property a member writes; never one worked out (a formula, a
 * rollup, the times, the makers, the ID) nor the other side of a relation, which holds nothing of its own (D-055). */
export function askable(field: Field): boolean {
	return field.type === 'title' || (!isComputed(field) && field.mirror === undefined);
}

/** What the form `stored` asks of `database` now. */
export function formOf(stored: StoredForm | undefined, database: Database): FormShape {
	const fields = fieldMap(database);
	const title = stored?.title ?? '';
	const desc = stored?.desc ?? '';
	if (stored?.questions === null || stored?.questions === undefined) {
		const all = [fields.get(TITLE), ...database.properties].filter((f): f is Field => f !== undefined && askable(f));
		return { title, desc, stored: false, questions: all.map((field) => ({ field, label: '', desc: '', required: field.id === TITLE })) };
	}
	const questions: Question[] = [];
	for (const q of stored.questions) {
		const field = fields.get(q.prop);
		if (field === undefined || !askable(field)) continue;
		questions.push({ field, label: q.label, desc: q.desc, required: q.required });
	}
	return { title, desc, stored: true, questions };
}

/** The properties a form may ask beside what it asks: every one a member writes, in their order, the title first. */
export function notAsked(shape: FormShape, database: Database): Field[] {
	const asked = new Set(shape.questions.map((q) => q.field.id));
	const fields = [...fieldMap(database).values()];
	return fields.filter((f) => askable(f) && !asked.has(f.id));
}
