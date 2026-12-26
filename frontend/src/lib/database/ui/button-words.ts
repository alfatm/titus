// A button in words (D-071): each step as a sentence, what each set writes, why a step does nothing, and the tooltip
// listing the steps.

import * as m from '#lib/paraglide/messages.js';
import { templateToTyped } from '../buttons';
import type { Button, ButtonSet, Step, StepFault, Target } from '../buttons';
import { fieldsOf } from '../formula/columns';
import { toTyped } from '../formula/names';
import { fieldOf } from '../types';
import type { Database, Field, Words } from '../types';
import { setWords as automationSet, valueWords } from './automation-words';
import { fieldName } from './labels';

/** What the words of a button read: this database, the others by id (undefined while not read), their titles. */
export interface ButtonWords {
	database: Database;
	id: string;
	other(db: string): Database | undefined;
	/** A database's title, the untitled word for none; null: this one. */
	title(db: string | null): string;
	words: Words;
}

/** The name of a step's kind. */
export function kindWords(kind: Step['kind']): string {
	switch (kind) {
		case 'edit':
			return m.db_btn_step_edit();
		case 'add':
			return m.db_btn_step_add();
		case 'open':
			return m.db_btn_step_open();
		case 'ask':
			return m.db_btn_step_ask();
		default:
			return m.db_btn_step_icon();
	}
}

/** The number of step `id` among `steps`, `?` for none. */
function numberOf(steps: readonly Step[], id: string): string {
	const at = steps.findIndex((s) => s.id === id);
	return at < 0 ? '?' : String(at + 1);
}

/** Whose rows a target names, in words. */
export function targetWords(target: Target, steps: readonly Step[], bw: ButtonWords): string {
	if (target.of === 'this') return m.db_btn_t_this();
	if (target.of === 'made') return m.db_btn_t_made({ n: numberOf(steps, target.step) });
	if (target.of === 'rel') {
		const rel = fieldOf(bw.database, target.prop);
		return m.db_btn_t_rel({ prop: rel === undefined ? m.db_auto_gone_prop() : fieldName(rel) });
	}
	const db = bw.title(target.db);
	return target.filter === null ? m.db_btn_t_db({ db }) : m.db_btn_t_db_filtered({ db });
}

/** The database a step's sets are of: its properties, or undefined while not read. */
export function setsDatabase(step: Step, steps: readonly Step[], bw: ButtonWords): Database | undefined {
	const of = (db: string | null): Database | undefined => (db === null || db === bw.id ? bw.database : bw.other(db));
	if (step.kind === 'add') return of(step.db);
	if (step.kind !== 'edit') return undefined;
	const target = step.target;
	if (target.of === 'this') return bw.database;
	if (target.of === 'db') return of(target.db);
	if (target.of === 'rel') {
		const rel = fieldOf(bw.database, target.prop);
		return rel?.target === undefined ? undefined : of(rel.target);
	}
	const made = steps.find((s) => s.id === target.step);
	return made?.kind === 'add' ? of(made.db) : undefined;
}

/** What `to` writes into `field`, in words. */
export function buttonSetWords(field: Field, to: ButtonSet, steps: readonly Step[], bw: ButtonWords): string {
	if ('now' in to) return m.db_btn_v_now();
	if ('flip' in to) return m.db_btn_v_flip();
	if ('plus' in to) return to.plus < 0 ? `−${-to.plus}` : `+${to.plus}`;
	if ('self' in to) return m.db_btn_t_this();
	if ('made' in to) return m.db_btn_t_made({ n: numberOf(steps, to.made) });
	if ('copy' in to) {
		const source = fieldOf(bw.database, to.copy);
		return m.db_btn_v_copy({ prop: source === undefined ? m.db_auto_gone_prop() : fieldName(source) });
	}
	if ('formula' in to) return `∑ ${toTyped(to.formula, fieldsOf(bw.database))}`;
	if ('value' in to && 'text' in to.value) return templateToTyped(to.value.text, fieldsOf(bw.database));
	if ('value' in to) return valueWords(field, to.value, bw.words);
	return automationSet(field, to, bw.words);
}

/** One set as `Name → value`, `+`, `−` or `⇄` for a list changed by its mode. */
function setLine(field: Field, to: ButtonSet, steps: readonly Step[], bw: ButtonWords): string {
	const mode = 'mode' in to ? to.mode : undefined;
	const arrow = mode === 'add' ? '+' : mode === 'remove' ? '−' : mode === 'toggle' ? '⇄' : '→';
	return `${fieldName(field)} ${arrow} ${buttonSetWords(field, to, steps, bw)}`;
}

/** Step `i` of `steps` as a sentence. */
export function stepWords(steps: readonly Step[], i: number, bw: ButtonWords): string {
	const step = steps[i];
	if (step === undefined) return '';
	if (step.kind === 'ask') return m.db_btn_w_ask({ text: step.text === '' ? m.db_btn_ask_default() : step.text });
	if (step.kind === 'open') {
		const target = step.target;
		let what: string;
		if (target.of === 'url') what = target.url === '' ? m.db_btn_url() : templateToTyped(target.url, fieldsOf(bw.database));
		else if (target.of === 'page') what = m.db_btn_t_page();
		else if (target.of === 'made') what = m.db_btn_t_made({ n: numberOf(steps, target.step) });
		else what = m.db_btn_t_this();
		return m.db_btn_w_open({ target: what });
	}
	if (step.kind === 'icon') {
		const target = targetWords(step.target, steps, bw);
		return step.icon === '' ? m.db_btn_w_icon_clear({ target }) : m.db_btn_w_icon({ icon: step.icon, target });
	}
	const into = setsDatabase(step, steps, bw);
	const sets = step.sets.flatMap(({ prop, to }) => {
		const field = into === undefined ? undefined : fieldOf(into, prop);
		return field === undefined || to === undefined ? [] : [setLine(field, to, steps, bw)];
	});
	const then = sets.length === 0 ? m.db_btn_w_nothing() : sets.join(', ');
	if (step.kind === 'add') return `${m.db_btn_w_add({ db: bw.title(step.db) })}: ${then}`;
	return `${targetWords(step.target, steps, bw)}: ${then}`;
}

/** The tooltip of a button: its steps, one a line, numbered; a sentence when it has none. */
export function buttonHint(button: Button | undefined, bw: ButtonWords): string {
	if (button === undefined || button.steps.length === 0) return m.db_btn_empty();
	return button.steps.map((_, i) => `${i + 1}. ${stepWords(button.steps, i, bw)}`).join('\n');
}

/** Why a step does nothing, in words; `into` names the properties it sets. */
export function faultWords(fault: StepFault, into: Database | undefined, bw: ButtonWords): string {
	const name = (prop: string): string => {
		const field = (into === undefined ? undefined : fieldOf(into, prop)) ?? fieldOf(bw.database, prop);
		return field === undefined ? m.db_auto_gone_prop() : fieldName(field);
	};
	switch (fault.why) {
		case 'gone':
			return m.db_btn_f_gone();
		case 'retyped':
			return m.db_btn_f_retyped({ name: name(fault.prop) });
		case 'computed':
			return m.db_btn_f_computed({ name: name(fault.prop) });
		case 'option':
			return m.db_btn_f_option({ name: name(fault.prop) });
		case 'database':
			return m.db_btn_f_database();
		case 'trashed':
			return m.db_btn_f_trashed();
		case 'step':
			return m.db_btn_f_step();
		case 'relation':
			return m.db_btn_f_relation();
		case 'formula':
			return m.db_btn_f_formula();
		case 'url':
			return m.db_btn_f_url();
		case 'page':
			return m.db_btn_f_page();
		default:
			return m.db_btn_f_unread();
	}
}
