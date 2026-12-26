// The words and marks of a chart's settings (D-066), offidia's English and their Russian.

import type { LucideIcon } from '@lucide/svelte';
import { ChartBar, ChartColumn, ChartLine, ChartPie } from '@lucide/svelte';

import * as m from '#lib/paraglide/messages.js';
import type { ChartHeight, ChartKind, ChartSort } from '../../chart';
import type { DateUnit } from '../../group';

const KIND_WORDS: Readonly<Record<ChartKind, () => string>> = {
	bar: m.db_chart_kind_bar,
	hbar: m.db_chart_kind_hbar,
	line: m.db_chart_kind_line,
	donut: m.db_chart_kind_donut
};
const KIND_ICONS: Readonly<Record<ChartKind, LucideIcon>> = { bar: ChartColumn, hbar: ChartBar, line: ChartLine, donut: ChartPie };
const UNIT_WORDS: Readonly<Record<DateUnit, () => string>> = {
	day: m.db_chart_unit_day,
	week: m.db_chart_unit_week,
	month: m.db_chart_unit_month,
	year: m.db_chart_unit_year
};
const SORT_WORDS: Readonly<Record<ChartSort, () => string>> = {
	natural: m.db_chart_sort_natural,
	value_desc: m.db_chart_sort_value_desc,
	value_asc: m.db_chart_sort_value_asc,
	name_asc: m.db_chart_sort_name_asc,
	name_desc: m.db_chart_sort_name_desc
};
const HEIGHT_WORDS: Readonly<Record<ChartHeight, () => string>> = {
	small: m.db_chart_height_small,
	medium: m.db_chart_height_medium,
	large: m.db_chart_height_large
};

export function chartKindLabel(kind: ChartKind): string {
	return KIND_WORDS[kind]();
}

export function chartKindIcon(kind: ChartKind): LucideIcon {
	return KIND_ICONS[kind];
}

export function unitLabel(unit: DateUnit): string {
	return UNIT_WORDS[unit]();
}

export function chartSortLabel(sort: ChartSort): string {
	return SORT_WORDS[sort]();
}

export function heightLabel(height: ChartHeight): string {
	return HEIGHT_WORDS[height]();
}
