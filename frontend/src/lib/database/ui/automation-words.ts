// An automation in words (D-069): its sentence *When … then …*, what each set writes, and why one at fault does nothing.

import * as m from '#lib/paraglide/messages.js';
import type { Automation, AutomationFault, SetTo } from '../automations';
import { fieldOf } from '../types';
import type { Database, Field, Row, Value, Words } from '../types';
import { shown } from '../values';
import { fieldName } from './labels';

/** A row holding `value` alone under `field`: what `shown` words a value from. */
function rowOf(field: Field, value: Value): Row {
	return {
		id: '',
		title: field.type === 'title' && 'text' in value ? value.text : '',
		icon: null,
		position: '',
		createdBy: '',
		createdAt: '',
		editedBy: '',
		editedAt: '',
		number: null,
		values: new Map([[field.id, value]])
	};
}

/** `value` as `field` shows it in a cell; the empty word for nothing it reads. */
export function valueWords(field: Field, value: Value, words: Words): string {
	if (field.type === 'checkbox') return 'check' in value ? m.db_auto_checked() : m.db_auto_unchecked();
	const text = shown(field, rowOf(field, value), words);
	return text === '' ? m.db_value_empty() : text;
}

/** What `to` writes into `field`, in words. */
export function setWords(field: Field, to: SetTo, words: Words): string {
	if ('today' in to) return m.db_auto_w_today();
	if ('actor' in to) return m.db_auto_w_actor();
	if ('clear' in to) return field.type === 'checkbox' ? m.db_auto_unchecked() : m.db_auto_w_empty();
	return valueWords(field, to.value, words);
}

/** The name of the property `prop` of `database`, the title's among them; a word for one gone. */
export function propName(database: Database, prop: string): string {
	const field = fieldOf(database, prop);
	return field === undefined ? m.db_auto_gone_prop() : fieldName(field);
}

/** *When … then …*: what sets it off and what it sets. */
export function sentence(a: Automation, database: Database, words: Words): string {
	const sets = a.sets.map(({ prop, to }) => {
		const field = fieldOf(database, prop);
		const value = field === undefined ? '' : setWords(field, to, words);
		return m.db_auto_s_set({ prop: propName(database, prop), value });
	});
	const then = sets.length === 0 ? m.db_auto_s_nothing() : sets.join(', ');
	if (a.on === null) return m.db_auto_s_added({ sets: then });
	const prop = propName(database, a.on.prop);
	if (a.on.to === undefined) return m.db_auto_s_edited({ prop, sets: then });
	const field = fieldOf(database, a.on.prop);
	let value: string;
	if (typeof a.on.to === 'boolean') value = a.on.to ? m.db_auto_checked() : m.db_auto_unchecked();
	else value = field?.options.find((o) => o.id === a.on?.to)?.name ?? m.db_auto_gone_option();
	return m.db_auto_s_edited_to({ prop, value, sets: then });
}

/** Why an automation at fault does nothing, in words. */
export function faultWords(fault: AutomationFault, database: Database): string {
	if (fault.why === 'gone') return m.db_auto_fault_gone();
	const name = propName(database, fault.prop);
	if (fault.why === 'computed') return m.db_auto_fault_computed({ name });
	if (fault.why === 'option') return m.db_auto_fault_option({ name });
	return m.db_auto_fault_retyped({ name });
}
