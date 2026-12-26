// Every word and mark the database model is shown with (D-053), offidia's words (db-core.js, db-filter-sort.js,
// db-calc.js) in the member's language. The model keeps keys (a type, an operator, a calculation); only this file turns
// them into words, so a menu, a chip and a footer say one thing the same way.

import type { LucideIcon } from '@lucide/svelte';
import {
	ArrowUpRight,
	AtSign,
	Calendar,
	CalendarDays,
	ChartColumn,
	ChartGantt,
	CircleChevronDown,
	CircleDotDashed,
	ClipboardList,
	Clock,
	FingerprintPattern,
	ClockArrowUp,
	Hash,
	LayoutGrid,
	Link,
	MousePointerClick,
	List,
	Newspaper,
	Paperclip,
	Phone,
	Search,
	Sigma,
	SquareCheck,
	SquareKanban,
	Table,
	TextAlignStart,
	Type,
	User,
	UserPen,
	Users
} from '@lucide/svelte';

import type { Page } from '#lib/api/generated';
import type { PageTarget } from '#lib/editor/page-ops';
import * as m from '#lib/paraglide/messages.js';
import { pathOf } from '#lib/search/search';
import { opKind } from '../filter';
import type { Calc, Currency, Field, NumberFormat, PropertyType, ReadWords, StatusGroup, ViewKind } from '../types';
import { currencySign } from '../values';
import type { RelatedTarget } from './cell-ask';

const TYPE_WORDS: Readonly<Record<PropertyType | 'title', () => string>> = {
	title: m.db_type_title,
	text: m.db_type_text,
	number: m.db_type_number,
	checkbox: m.db_type_checkbox,
	select: m.db_type_select,
	multi_select: m.db_type_multi_select,
	status: m.db_type_status,
	date: m.db_type_date,
	person: m.db_type_person,
	url: m.db_type_url,
	email: m.db_type_email,
	phone: m.db_type_phone,
	created_at: m.db_type_created_at,
	created_by: m.db_type_created_by,
	edited_at: m.db_type_edited_at,
	edited_by: m.db_type_edited_by,
	row_number: m.db_type_row_number,
	relation: m.db_type_relation,
	files: m.db_type_files,
	formula: m.db_type_formula,
	rollup: m.db_type_rollup,
	button: m.db_type_button
};

/** offidia's icons of the types (`DB_TYPES`). */
const TYPE_ICONS: Readonly<Record<PropertyType | 'title', LucideIcon>> = {
	title: Type,
	text: TextAlignStart,
	number: Hash,
	checkbox: SquareCheck,
	select: CircleChevronDown,
	multi_select: List,
	status: CircleDotDashed,
	date: Calendar,
	person: Users,
	url: Link,
	email: AtSign,
	phone: Phone,
	created_at: Clock,
	created_by: User,
	edited_at: ClockArrowUp,
	edited_by: UserPen,
	row_number: FingerprintPattern,
	relation: ArrowUpRight,
	files: Paperclip,
	formula: Sigma,
	rollup: Search,
	button: MousePointerClick
};

/** The name of a type, the title's included. */
export function typeLabel(type: PropertyType | 'title'): string {
	return TYPE_WORDS[type]();
}

/** The mark of a type, the title's included. */
export function typeIcon(type: PropertyType | 'title'): LucideIcon {
	return TYPE_ICONS[type];
}

/** The type `field` was made as: a formula's or a rollup's own, though its readers see it under its result's
 * (`withResults`). What shows or changes the property itself (its mark, its menu, the list of types) says this one. */
export function madeAs(field: Field): PropertyType | 'title' {
	if (field.expr !== undefined) return 'formula';
	return field.rollup !== undefined ? 'rollup' : field.type;
}

const KIND_WORDS: Readonly<Record<ViewKind, () => string>> = {
	table: m.db_kind_table,
	board: m.db_kind_board,
	list: m.db_kind_list,
	calendar: m.db_kind_calendar,
	gallery: m.db_kind_gallery,
	timeline: m.db_kind_timeline,
	chart: m.db_kind_chart,
	form: m.db_kind_form,
	feed: m.db_kind_feed
};

/** offidia's icons of the views (`VIEW_TYPES`). */
const KIND_ICONS: Readonly<Record<ViewKind, LucideIcon>> = {
	table: Table,
	board: SquareKanban,
	list: List,
	calendar: CalendarDays,
	gallery: LayoutGrid,
	timeline: ChartGantt,
	chart: ChartColumn,
	form: ClipboardList,
	feed: Newspaper
};

/** The name of a kind of view: what a view with no name of its own shows. */
export function kindLabel(kind: ViewKind): string {
	return KIND_WORDS[kind]();
}

export function kindIcon(kind: ViewKind): LucideIcon {
	return KIND_ICONS[kind];
}

/** The words of the operators that are words; a number's are marks, as offidia writes them. */
const OPERATOR_WORDS: Readonly<Record<string, () => string>> = {
	contains: m.db_op_contains,
	not_contains: m.db_op_not_contains,
	is: m.db_op_is,
	is_not: m.db_op_is_not,
	starts: m.db_op_starts,
	empty: m.db_op_empty,
	not_empty: m.db_op_not_empty,
	has: m.db_op_contains,
	has_not: m.db_op_not_contains,
	before: m.db_op_before,
	after: m.db_op_after,
	on_before: m.db_op_on_before,
	on_after: m.db_op_on_after,
	checked: m.db_op_checked,
	unchecked: m.db_op_unchecked
};

const NUMBER_MARKS: Readonly<Record<string, string>> = { eq: '=', ne: '≠', gt: '>', lt: '<', ge: '≥', le: '≤' };

/** Operator `is` as the family of `field`'s type words it; an operator the family has no word for, as stored. */
export function operatorLabel(field: Field, is: string): string {
	if (opKind(field.type) === 'number') {
		const mark = NUMBER_MARKS[is];
		if (mark !== undefined) return mark;
	}
	const word = OPERATOR_WORDS[is];
	return word === undefined ? is : word();
}

const RELATIVE_WORDS: Readonly<Record<string, () => string>> = {
	today: m.db_rel_today,
	yesterday: m.db_rel_yesterday,
	tomorrow: m.db_rel_tomorrow,
	one_week_ago: m.db_rel_one_week_ago,
	one_week_from_now: m.db_rel_one_week_from_now,
	one_month_ago: m.db_rel_one_month_ago,
	one_month_from_now: m.db_rel_one_month_from_now,
	one_year_ago: m.db_rel_one_year_ago,
	one_year_from_now: m.db_rel_one_year_from_now
};

/** A relative day of a date condition (`DATE_RELATIVE`) in words; any other word as it is. */
export function relativeLabel(word: string): string {
	const said = Object.hasOwn(RELATIVE_WORDS, word) ? RELATIVE_WORDS[word] : undefined;
	return said === undefined ? word : said();
}

/** offidia's words of a calculation: the menu's, and the footer's short one beside the figure. */
const CALC_WORDS: Readonly<Record<Calc, readonly [() => string, () => string]>> = {
	count_all: [m.db_calc_count_all, m.db_calc_count_all_short],
	count_values: [m.db_calc_count_values, m.db_calc_count_values_short],
	unique: [m.db_calc_unique, m.db_calc_unique_short],
	empty: [m.db_calc_empty, m.db_calc_empty_short],
	not_empty: [m.db_calc_not_empty, m.db_calc_not_empty_short],
	percent_empty: [m.db_calc_percent_empty, m.db_calc_empty_short],
	percent_not_empty: [m.db_calc_percent_not_empty, m.db_calc_not_empty_short],
	sum: [m.db_calc_sum, m.db_calc_sum],
	average: [m.db_calc_average, m.db_calc_average],
	median: [m.db_calc_median, m.db_calc_median],
	min: [m.db_calc_min, m.db_calc_min],
	max: [m.db_calc_max, m.db_calc_max],
	range: [m.db_calc_range, m.db_calc_range],
	earliest: [m.db_calc_earliest, m.db_calc_earliest_short],
	latest: [m.db_calc_latest, m.db_calc_latest_short],
	date_range: [m.db_calc_date_range, m.db_calc_date_range_short],
	checked: [m.db_calc_checked, m.db_calc_checked_short],
	unchecked: [m.db_calc_unchecked, m.db_calc_unchecked_short],
	percent_checked: [m.db_calc_percent_checked, m.db_calc_checked_short],
	percent_unchecked: [m.db_calc_percent_unchecked, m.db_calc_unchecked_short]
};

export function calcLabel(calc: Calc): { full: string; short: string } {
	const [full, short] = CALC_WORDS[calc];
	return { full: full(), short: short() };
}

const GROUP_WORDS: Readonly<Record<StatusGroup, () => string>> = {
	todo: m.db_group_todo,
	doing: m.db_group_doing,
	done: m.db_group_done
};

/** The name of a status's group. */
const FORMAT_WORDS: Readonly<Record<NumberFormat | 'plain', () => string>> = {
	plain: m.db_format_plain,
	comma: m.db_format_comma,
	percent: m.db_format_percent,
	rub: m.db_currency_rub,
	usd: m.db_currency_usd,
	eur: m.db_currency_eur,
	gbp: m.db_currency_gbp,
	jpy: m.db_currency_jpy,
	cny: m.db_currency_cny,
	krw: m.db_currency_krw,
	kzt: m.db_currency_kzt,
	try: m.db_currency_try,
	inr: m.db_currency_inr,
	chf: m.db_currency_chf
};

/** A number's format in words; a currency by its name and the sign `locale` writes it with (`Dollar ($)`). */
export function formatLabel(format: NumberFormat | 'plain', locale: string): string {
	const name = FORMAT_WORDS[format]();
	return format === 'plain' || format === 'comma' || format === 'percent' ? name : `${name} (${currencySign(format as Currency, locale)})`;
}

export function statusGroupLabel(group: StatusGroup): string {
	return GROUP_WORDS[group]();
}

/** What a field is called: its name; the title's word, or the type's, when it has none. */
export function fieldName(field: Field): string {
	return field.name.trim() === '' ? typeLabel(field.type) : field.name;
}

/** Words and names for the model. `memberNamed` finds a name whole, case aside; a name two members bear finds nobody. */
export function wordsOf(members: readonly { id: string; name: string }[], now: Date, locale: string): ReadWords {
	const names = new Map(members.map((one) => [one.id, one.name]));
	const byName = new Map<string, string | null>();
	for (const one of members) {
		const key = one.name.trim().toLocaleLowerCase(locale);
		if (key === '') continue;
		byName.set(key, byName.has(key) ? null : one.id);
	}
	return {
		member: (id) => {
			const name = names.get(id);
			return name === undefined || name.trim() === '' ? m.db_member_unknown() : name;
		},
		memberNamed: (name) => byName.get(name.trim().toLocaleLowerCase(locale)) ?? undefined,
		// no related database is read here: every related row is unknown, so none is shown and none is dropped (D-055);
		// the owner who reads them says them (`withRows`)
		row: () => undefined,
		rowNamed: () => undefined,
		now,
		locale,
		untitled: m.editor_ph_title()
	};
}

/** The databases of `tree` a relation may name (D-055): the database `self` first (one the tree leaves out, under the
 * words *This database*), then the others in the tree's order, each with the titles above it. */
/** Every page of the tree as the app's page picker lists one: its title, its icon, its parent's title. */
export function pageTargets(tree: readonly Page[]): PageTarget[] {
	const titles = new Map(tree.map((page) => [page.id, page.title]));
	return tree.map((page) => ({ id: page.id, title: page.title, icon: page.icon ?? null, parentTitle: page.parent_id == null ? '' : (titles.get(page.parent_id) ?? '') }));
}

export function relatedTargets(tree: readonly Page[], self: string, untitled: string): RelatedTarget[] {
	const out: RelatedTarget[] = [];
	for (const page of tree) {
		if (!page.database) continue;
		const one = { id: page.id, title: page.title === '' ? untitled : page.title, icon: page.icon ?? null, path: pathOf(tree, page.id, untitled) };
		if (page.id === self) out.unshift(one);
		else out.push(one);
	}
	if (!out.some((one) => one.id === self)) out.unshift({ id: self, title: m.db_relation_this(), icon: null, path: '' });
	return out;
}
