// What a form (D-067) is answered with. The answers a member gives are their own draft, kept by this browser for the form
// until it is submitted or cleared: what a line holds as typed, what a picker gave as a value. Files are not kept in it:
// the page holds them until the row is made, and the draft only counts them, so a reload that dropped some can say so.

import { filesOf } from './files';
import type { FormShape } from './form';
import { typedCell } from './ui/cell-ask';
import { readValue, valueFor } from './values';
import { TITLE, validId } from './types';
import type { Field, ReadWords, Value } from './types';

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
