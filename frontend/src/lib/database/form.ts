// A form (D-067): a view of kind `form` asks the same questions each time, and each set of answers becomes a row. What
// it asks is kept in the view under `form` as a map: its `title`, its `desc`, and `qs`, a map of questions by the
// property they ask (`title` for the row's title), each its own map (`pos`, `label`, `desc`, `required`, `deleted` when
// taken off), so two members wording two questions, or one moving a question while another words it, both stand, as a
// view's columns do. A form with no question stored asks every property a member may fill, in the properties' order,
// the title required; the first change of its questions writes them all. A question whose property is gone, retyped to
// one nobody fills or worked out is not asked, and stays stored, so it is asked again once the property is back.
//
// The answers a member gives are their own draft, kept by this browser for the form until it is submitted or cleared:
// what a line holds as typed, what a picker gave as a value. Files are not kept in it: the page holds them until the row
// is made, and the draft only counts them, so a reload that dropped some can say so.

import * as Y from 'yjs';

import { liveEntries } from './read';
import { typedCell } from './ui/cell-ask';
import { filesOf } from './files';
import { readValue, valueFor } from './values';
import { NAME_MAX, TITLE, fieldMap, isComputed, validId } from './types';
import type { Database, Field, ReadWords, Value } from './types';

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

// ---- Answers ----

/** What a question was answered so far: a line as typed (the title, a text, a URL, an e-mail, a phone, a number), or a
 * value a picker gave (options, a checkbox, a date, people, related rows, linked files). */
export type Answer = { typed: string } | { value: Value };

/** Whether `field` is answered on a line. */
export function asLine(field: Field): boolean {
	return ['title', 'text', 'url', 'email', 'phone', 'number'].includes(field.type);
}

/** Why an answer cannot be taken: missing while required, a checkbox not ticked while required, a number that is none,
 * a text past its limit. */
export type AnswerFault = 'required' | 'tick' | 'number' | 'long';

/** What `answer` gives `field`: a value (null: nothing), or why it cannot. A line is read as a cell typed into is; a
 * value is what the property's type reads of it, so an option or a related row gone meanwhile is left out. */
export function answerValue(field: Field, answer: Answer | undefined, words: ReadWords): { value: Value | null } | { wrong: 'number' | 'long' } {
	if (answer === undefined) return { value: null };
	if ('typed' in answer) {
		if (!asLine(field)) return { value: null };
		const typed = typedCell(field, answer.typed, words);
		return 'wrong' in typed ? { wrong: typed.wrong } : typed;
	}
	if (asLine(field)) return { value: null };
	return { value: valueFor(field, answer.value) ?? null };
}

/** A form's answers checked at *Submit*: the row's title and values, the files held to upload into it, and each question
 * that cannot be taken with why, in the form's order. A file question is answered by its links or the files held. */
export interface Checked {
	title: string;
	values: Map<string, Value>;
	faults: Map<string, AnswerFault>;
}

/** Check `answers` against `shape`; `held` counts the files the page holds for each question. */
export function checkAnswers(shape: FormShape, answers: ReadonlyMap<string, Answer>, held: ReadonlyMap<string, number>, words: ReadWords): Checked {
	const out: Checked = { title: '', values: new Map(), faults: new Map() };
	for (const q of shape.questions) {
		const read = answerValue(q.field, answers.get(q.field.id), words);
		if ('wrong' in read) {
			out.faults.set(q.field.id, read.wrong);
			continue;
		}
		const value = read.value;
		const files = q.field.type === 'files' ? (held.get(q.field.id) ?? 0) : 0;
		if (value === null && files === 0) {
			if (q.required) out.faults.set(q.field.id, q.field.type === 'checkbox' ? 'tick' : 'required');
			continue;
		}
		if (value === null) continue;
		if (q.field.id === TITLE) out.title = 'text' in value ? value.text : '';
		else out.values.set(q.field.id, value);
	}
	return out;
}

// ---- The draft ----

/** A member's answers kept by this browser: the answers by property, and how many files each file question held. */
export interface Draft {
	answers: ReadonlyMap<string, Answer>;
	files: ReadonlyMap<string, number>;
}

export const NO_DRAFT: Draft = { answers: new Map(), files: new Map() };

/** Where this browser keeps a member's draft of one form. */
export function draftKey(member: string, database: string, view: string): string {
	return `titus:db-form:${member}:${database}:${view}`;
}

/** A draft as this browser kept it, read tolerantly: an answer in no shape is left out, so a draft never refuses to
 * load. */
export function readDraft(text: string | null): Draft {
	if (text === null) return NO_DRAFT;
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return NO_DRAFT;
	}
	if (typeof raw !== 'object' || raw === null) return NO_DRAFT;
	const { a, f } = raw as { a?: unknown; f?: unknown };
	const answers = new Map<string, Answer>();
	if (typeof a === 'object' && a !== null) {
		for (const [prop, one] of Object.entries(a as Record<string, unknown>)) {
			if (!validId(prop) || typeof one !== 'object' || one === null) continue;
			const { t, v } = one as { t?: unknown; v?: unknown };
			if (typeof t === 'string') answers.set(prop, { typed: t });
			const value = readValue(v);
			if (t === undefined && value !== undefined) answers.set(prop, { value });
		}
	}
	const files = new Map<string, number>();
	if (typeof f === 'object' && f !== null) {
		for (const [prop, n] of Object.entries(f as Record<string, unknown>)) {
			if (validId(prop) && typeof n === 'number' && Number.isInteger(n) && n > 0) files.set(prop, n);
		}
	}
	return { answers, files };
}

/** A draft as this browser keeps it; null when it holds nothing, and nothing is kept. */
export function writeDraft(draft: Draft): string | null {
	const a: Record<string, { t: string } | { v: Value }> = {};
	for (const [prop, answer] of draft.answers) {
		if ('typed' in answer) {
			if (answer.typed !== '') a[prop] = { t: answer.typed };
		} else a[prop] = { v: answer.value };
	}
	const f: Record<string, number> = {};
	for (const [prop, n] of draft.files) if (n > 0) f[prop] = n;
	if (Object.keys(a).length === 0 && Object.keys(f).length === 0) return null;
	return JSON.stringify({ a, f });
}

/** `draft` with `prop` answered `answer` (undefined: unanswered). */
export function withAnswer(draft: Draft, prop: string, answer: Answer | undefined): Draft {
	const answers = new Map(draft.answers);
	if (answer === undefined || ('typed' in answer && answer.typed === '')) answers.delete(prop);
	else answers.set(prop, answer);
	return { ...draft, answers };
}

/** The links a file question was answered with. */
export function linksOf(answer: Answer | undefined): Value | undefined {
	if (answer === undefined || 'typed' in answer) return undefined;
	return filesOf(answer.value).length === 0 ? undefined : answer.value;
}
