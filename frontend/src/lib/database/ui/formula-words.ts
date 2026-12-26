// The words of formulas (D-057): why a formula cannot be worked out, its types, and the help of its functions, in the
// reader's language. The model says what is wrong as a code with what its sentence needs; only this file words it,
// naming a property by its name, a function by its own, and the types by the reader's words.

import * as m from '#lib/paraglide/messages.js';
import { fieldsOf } from '../formula/columns';
import type { ResultColumn } from '../formula/columns';
import { FUNCTIONS } from '../formula/functions';
import type { Arg, FormulaFunction } from '../formula/functions';
import type { FormulaFault } from '../formula/parse';
import type { FormulaType } from '../formula/value';
import type { Database, Field, Words } from '../types';
import { fieldName } from './labels';
import { rollupFaultText } from './rollup-words';

/** The language a word is said in: the reader's own when absent. */
export type Said = { locale?: 'en' | 'ru' };

const TYPE_WORDS: Readonly<Record<FormulaType, (o: Said) => string>> = {
	empty: (o) => m.db_fx_type_empty({}, o),
	number: (o) => m.db_fx_type_number({}, o),
	text: (o) => m.db_fx_type_text({}, o),
	check: (o) => m.db_fx_type_check({}, o),
	date: (o) => m.db_fx_type_date({}, o),
	list: (o) => m.db_fx_type_list({}, o)
};

/** A formula's type in words. */
export function formulaTypeLabel(type: FormulaType, said: Said = {}): string {
	return TYPE_WORDS[type](said);
}

/** `items` joined as alternatives: `a number or a date`. */
function either(items: readonly string[], said: Said): string {
	return new Intl.ListFormat(said.locale, { type: 'disjunction' }).format(items);
}

/** The name of property `id` among `fields`; a property that no longer stands is said so. */
function named(id: string, fields: readonly Field[], said: Said): string {
	const field = fields.find((f) => f.id === id);
	return field === undefined ? m.db_fx_gone_prop({}, said) : fieldName(field);
}

/** Why a formula cannot be read, checked or worked out, in one sentence. `fields` are the database's, the title's
 * included, by which a property the formula names is said by its name. */
export function faultText(fault: FormulaFault, fields: readonly Field[], said: Said = {}): string {
	switch (fault.code) {
		case 'long':
			return m.db_fx_fault_long({ max: fault.max }, said);
		case 'deep':
			return m.db_fx_fault_deep({ max: fault.max }, said);
		case 'unclosed':
			return m.db_fx_fault_unclosed({ quote: fault.quote }, said);
		case 'char':
			return m.db_fx_fault_char({ char: fault.char }, said);
		case 'equals':
			return m.db_fx_fault_equals({}, said);
		case 'unexpected':
			return m.db_fx_fault_unexpected({ token: fault.token }, said);
		case 'end':
			return m.db_fx_fault_end({}, said);
		case 'expected':
			return m.db_fx_fault_expected({ token: fault.token }, said);
		case 'prop':
			return m.db_fx_fault_prop({}, said);
		case 'unknown':
			return m.db_fx_fault_unknown({ name: fault.name }, said);
		case 'missing':
			return fault.ref.startsWith('#')
				? m.db_fx_fault_missing_id({ name: named(fault.ref.slice(1), fields, said) }, said)
				: m.db_fx_fault_missing({ name: fault.ref }, said);
		case 'ambiguous':
			return m.db_fx_fault_ambiguous({ name: fault.name }, said);
		case 'function':
			return m.db_fx_fault_function({ name: fault.name }, said);
		case 'arguments': {
			const { name, min, max } = fault;
			if (max === null) return m.db_fx_fault_arguments_least({ name, min }, said);
			if (min === max) return m.db_fx_fault_arguments_exactly({ name, n: min }, said);
			return m.db_fx_fault_arguments_between({ name, min, max }, said);
		}
		case 'type': {
			const wanted = either(
				fault.wanted.map((t) => formulaTypeLabel(t, said)),
				said
			);
			const found = formulaTypeLabel(fault.found, said);
			return fault.use === undefined
				? m.db_fx_fault_type({ wanted, found }, said)
				: m.db_fx_fault_type_use({ wanted, found, use: fault.use }, said);
		}
		case 'unit': {
			const units = either(
				fault.units.map((u) => `"${u}"`),
				said
			);
			return fault.unit === null ? m.db_fx_fault_unit_literal({ units }, said) : m.db_fx_fault_unit({ unit: fault.unit, units }, said);
		}
		case 'cycle':
			return m.db_fx_fault_cycle({ name: named(fault.id, fields, said) }, said);
		case 'broken':
			return m.db_fx_fault_broken({ name: named(fault.id, fields, said) }, said);
	}
}

/** `words` saying why each formula or rollup of `columns` that cannot be worked out shows nothing (`Words.fault`);
 * the very `words` when none is faulty. */
export function withFaults<W extends Words>(words: W, columns: ReadonlyMap<string, ResultColumn>, database: Database): W {
	if (![...columns.values()].some((c) => 'fault' in c)) return words;
	const fields = fieldsOf(database);
	return {
		...words,
		fault: (field: Field) => {
			const column = columns.get(field.id);
			if (column === undefined || !('fault' in column)) return undefined;
			// a rollup's fault is a word of its own, a formula's says where it stands
			return typeof column.fault === 'string' ? rollupFaultText(column.fault) : faultText(column.fault, fields);
		}
	};
}

/** The groups the help lists the functions in, in its order. */
export type FunctionGroup = 'logic' | 'text' | 'lists' | 'numbers' | 'dates';

const GROUP_WORDS: Readonly<Record<FunctionGroup, () => string>> = {
	logic: m.db_fx_group_logic,
	text: m.db_fx_group_text,
	lists: m.db_fx_group_lists,
	numbers: m.db_fx_group_numbers,
	dates: m.db_fx_group_dates
};

export function groupLabel(group: FunctionGroup): string {
	return GROUP_WORDS[group]();
}

/** Each function's group and what it does, in one sentence; one entry a function of the table. */
export const FUNCTION_HELP: Readonly<Record<string, { group: FunctionGroup; does: (said?: Said) => string }>> = {
	if: { group: 'logic', does: (o) => m.db_fx_does_if({}, o) },
	ifs: { group: 'logic', does: (o) => m.db_fx_does_ifs({}, o) },
	and: { group: 'logic', does: (o) => m.db_fx_does_and({}, o) },
	or: { group: 'logic', does: (o) => m.db_fx_does_or({}, o) },
	not: { group: 'logic', does: (o) => m.db_fx_does_not({}, o) },
	empty: { group: 'logic', does: (o) => m.db_fx_does_empty({}, o) },
	concat: { group: 'text', does: (o) => m.db_fx_does_concat({}, o) },
	join: { group: 'text', does: (o) => m.db_fx_does_join({}, o) },
	format: { group: 'text', does: (o) => m.db_fx_does_format({}, o) },
	length: { group: 'text', does: (o) => m.db_fx_does_length({}, o) },
	contains: { group: 'text', does: (o) => m.db_fx_does_contains({}, o) },
	startsWith: { group: 'text', does: (o) => m.db_fx_does_startswith({}, o) },
	endsWith: { group: 'text', does: (o) => m.db_fx_does_endswith({}, o) },
	replace: { group: 'text', does: (o) => m.db_fx_does_replace({}, o) },
	replaceAll: { group: 'text', does: (o) => m.db_fx_does_replaceall({}, o) },
	lower: { group: 'text', does: (o) => m.db_fx_does_lower({}, o) },
	upper: { group: 'text', does: (o) => m.db_fx_does_upper({}, o) },
	trim: { group: 'text', does: (o) => m.db_fx_does_trim({}, o) },
	repeat: { group: 'text', does: (o) => m.db_fx_does_repeat({}, o) },
	substring: { group: 'text', does: (o) => m.db_fx_does_substring({}, o) },
	slice: { group: 'text', does: (o) => m.db_fx_does_slice({}, o) },
	first: { group: 'lists', does: (o) => m.db_fx_does_first({}, o) },
	last: { group: 'lists', does: (o) => m.db_fx_does_last({}, o) },
	at: { group: 'lists', does: (o) => m.db_fx_does_at({}, o) },
	unique: { group: 'lists', does: (o) => m.db_fx_does_unique({}, o) },
	toNumber: { group: 'numbers', does: (o) => m.db_fx_does_tonumber({}, o) },
	abs: { group: 'numbers', does: (o) => m.db_fx_does_abs({}, o) },
	ceil: { group: 'numbers', does: (o) => m.db_fx_does_ceil({}, o) },
	floor: { group: 'numbers', does: (o) => m.db_fx_does_floor({}, o) },
	round: { group: 'numbers', does: (o) => m.db_fx_does_round({}, o) },
	sqrt: { group: 'numbers', does: (o) => m.db_fx_does_sqrt({}, o) },
	cbrt: { group: 'numbers', does: (o) => m.db_fx_does_cbrt({}, o) },
	pow: { group: 'numbers', does: (o) => m.db_fx_does_pow({}, o) },
	exp: { group: 'numbers', does: (o) => m.db_fx_does_exp({}, o) },
	ln: { group: 'numbers', does: (o) => m.db_fx_does_ln({}, o) },
	log10: { group: 'numbers', does: (o) => m.db_fx_does_log10({}, o) },
	log2: { group: 'numbers', does: (o) => m.db_fx_does_log2({}, o) },
	sign: { group: 'numbers', does: (o) => m.db_fx_does_sign({}, o) },
	mod: { group: 'numbers', does: (o) => m.db_fx_does_mod({}, o) },
	min: { group: 'numbers', does: (o) => m.db_fx_does_min({}, o) },
	max: { group: 'numbers', does: (o) => m.db_fx_does_max({}, o) },
	sum: { group: 'numbers', does: (o) => m.db_fx_does_sum({}, o) },
	mean: { group: 'numbers', does: (o) => m.db_fx_does_mean({}, o) },
	average: { group: 'numbers', does: (o) => m.db_fx_does_average({}, o) },
	median: { group: 'numbers', does: (o) => m.db_fx_does_median({}, o) },
	pi: { group: 'numbers', does: (o) => m.db_fx_does_pi({}, o) },
	e: { group: 'numbers', does: (o) => m.db_fx_does_e({}, o) },
	now: { group: 'dates', does: (o) => m.db_fx_does_now({}, o) },
	today: { group: 'dates', does: (o) => m.db_fx_does_today({}, o) },
	dateAdd: { group: 'dates', does: (o) => m.db_fx_does_dateadd({}, o) },
	dateSubtract: { group: 'dates', does: (o) => m.db_fx_does_datesubtract({}, o) },
	dateBetween: { group: 'dates', does: (o) => m.db_fx_does_datebetween({}, o) },
	formatDate: { group: 'dates', does: (o) => m.db_fx_does_formatdate({}, o) },
	parseDate: { group: 'dates', does: (o) => m.db_fx_does_parsedate({}, o) },
	dateStart: { group: 'dates', does: (o) => m.db_fx_does_datestart({}, o) },
	dateEnd: { group: 'dates', does: (o) => m.db_fx_does_dateend({}, o) },
	dateRange: { group: 'dates', does: (o) => m.db_fx_does_daterange({}, o) },
	year: { group: 'dates', does: (o) => m.db_fx_does_year({}, o) },
	month: { group: 'dates', does: (o) => m.db_fx_does_month({}, o) },
	date: { group: 'dates', does: (o) => m.db_fx_does_date({}, o) },
	day: { group: 'dates', does: (o) => m.db_fx_does_day({}, o) },
	hour: { group: 'dates', does: (o) => m.db_fx_does_hour({}, o) },
	minute: { group: 'dates', does: (o) => m.db_fx_does_minute({}, o) }
};

/** What an argument takes, in words. */
function argWord(arg: Arg): string {
	if (arg.of === 'any') return m.db_fx_arg_value();
	if (arg.of === 'unit') return m.db_fx_arg_unit();
	return arg.of.map((t) => formulaTypeLabel(t)).join(' | ');
}

/** A function as the help writes it: `round(number, [number])`, `sum(number, …)`. */
export function signature(fn: FormulaFunction): string {
	const parts = fn.args.map((arg) => {
		const word = argWord(arg);
		if (arg.repeat === true) return `${word}, …`;
		return arg.optional === true ? `[${word}]` : word;
	});
	return `${fn.name}(${parts.join(', ')})`;
}

/** The functions of the table in the help's groups, each group in the table's order. */
export function functionsByGroup(): Array<{ group: FunctionGroup; functions: FormulaFunction[] }> {
	const order: FunctionGroup[] = ['logic', 'text', 'lists', 'numbers', 'dates'];
	return order.map((group) => ({ group, functions: FUNCTIONS.filter((fn) => FUNCTION_HELP[fn.name]?.group === group) }));
}
