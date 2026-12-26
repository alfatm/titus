// A database (D-052, D-053) as the client reads it: the shape its page's document and its rows' documents store, and
// the limits every reader and writer keeps. The database's document holds `props` and `views`; a row's document holds
// `values`, each value saying its own kind, so a property may change its type without a write into any row. The
// title is the row page's title and never a value; the entry under the id `title` in `props` only renames its column.

import type { Button } from './buttons';
import type { ChartStored } from './chart';
import type { DepShift } from './dependencies';
import type { GroupSettings } from './group';
import type { StoredForm } from './form';
import type { Role, SubMode } from './sub-items';

/** The types of a property: the first wave's, a relation to another database (D-055), files (D-059), a formula (D-057)
 * and a rollup over a relation (D-061). */
export type PropertyType =
	| 'text'
	| 'number'
	| 'checkbox'
	| 'select'
	| 'multi_select'
	| 'status'
	| 'date'
	| 'person'
	| 'url'
	| 'email'
	| 'phone'
	| 'created_at'
	| 'created_by'
	| 'edited_at'
	| 'edited_by'
	| 'row_number'
	| 'relation'
	| 'files'
	| 'formula'
	| 'rollup'
	| 'button';

export const PROPERTY_TYPES: readonly PropertyType[] = [
	'text',
	'number',
	'checkbox',
	'select',
	'multi_select',
	'status',
	'date',
	'person',
	'url',
	'email',
	'phone',
	'created_at',
	'created_by',
	'edited_at',
	'edited_by',
	'row_number',
	'relation',
	'files',
	'formula',
	'rollup',
	'button'
];

/** The types a menu offers to make or change a property into: every one but a relation, which needs the database it
 * points at and is made by `DatabaseEdit.addRelation` (D-055). */
export const MENU_TYPES: readonly PropertyType[] = PROPERTY_TYPES.filter((type) => type !== 'relation');

/** The types whose values are the row page's own facts, never written by a member: when and by whom it was made and
 * last edited, and its number in the database, which the server gives it (D-058). */
const OWN_FACTS: ReadonlySet<PropertyType | 'title'> = new Set(['created_at', 'created_by', 'edited_at', 'edited_by', 'row_number']);

/** Whether `field`'s values are worked out rather than written: the row page's own facts, a formula (D-057) and a
 * rollup (D-061), which their readers see under their result's type with `computed`. Whatever asks whether a value may
 * be written asks this. */
export function isComputed(field: Pick<Field, 'type' | 'computed'>): boolean {
	return field.computed === true || field.type === 'formula' || field.type === 'rollup' || OWN_FACTS.has(field.type) || holdsNothing(field);
}

/** Whether `field` is a relation of its database, its other side too, and not a rollup showing a relation's rows, which
 * its readers see under that type (D-061): what a rollup may read through, a button's step name, a role be given to. */
export function isRelation(field: Pick<Field, 'type' | 'computed'>): boolean {
	return field.type === 'relation' && field.computed !== true;
}

// A button (D-071) holds no value in a row: nothing is written into it, nor read from it by a filter, a sort, a group,
// a calculation, a CSV, a paste, a formula or a rollup.
/** Whether `field` holds no value at all: a button. */
export function holdsNothing(field: Pick<Field, 'type'>): boolean {
	return field.type === 'button';
}

/** The types a worked-out column's readers may see it under: a formula's results (D-057). */
export const RESULT_TYPES: readonly PropertyType[] = ['number', 'text', 'checkbox', 'date'];

/** The types a rollup's readers may see it under (D-061): a count or a figure, a date, the related options as a
 * multi-select's, people, files, a text. */
export const ROLLUP_TYPES: readonly PropertyType[] = ['number', 'date', 'text', 'multi_select', 'person', 'files'];

/** `field` as each type its readers may see it under: a formula or a rollup, whose result's type is known only once it
 * is worked out, as each of its result types; anything else as itself. What cleans a stored view before the results
 * are known keeps what fits any of them, so nothing of theirs is dropped for the word `formula` or `rollup`. */
export function asSeen(field: Field): Field[] {
	// a button is seen as no type at all: nothing filters, groups, calculates or lays days by it (D-071)
	if (field.type === 'button') return [];
	if (field.type === 'formula') return RESULT_TYPES.map((type) => ({ ...field, type }));
	return field.type === 'rollup' ? ROLLUP_TYPES.map((type) => ({ ...field, type })) : [field];
}

/** The types that keep options. */
export const OPTION_TYPES: ReadonlySet<PropertyType> = new Set(['select', 'multi_select', 'status']);

export type ViewKind = 'table' | 'board' | 'list' | 'calendar' | 'gallery' | 'timeline' | 'chart' | 'form' | 'feed';
export const VIEW_KINDS: readonly ViewKind[] = ['table', 'board', 'list', 'calendar', 'gallery', 'timeline', 'chart', 'form', 'feed'];

/** A timeline's scale, as its view stores it (D-063); absent: month. */
export type TimelineScale = 'day' | 'week' | 'quarter' | 'year';
export const TIMELINE_SCALES: readonly TimelineScale[] = ['day', 'week', 'quarter', 'year'];

/** A gallery's card size (D-062); absent: medium. */
export type CardSize = 'small' | 'large';
export const CARD_SIZES: readonly CardSize[] = ['small', 'large'];

/** A gallery's cards shown without a preview (D-062). */
export const NO_COVER = 'none';

/** The currencies a number may be shown in, each stored as its ISO code in lower case, in the menu's order (D-053). */
export const CURRENCIES = ['rub', 'usd', 'eur', 'gbp', 'jpy', 'cny', 'krw', 'kzt', 'try', 'inr', 'chf'] as const;
export type Currency = (typeof CURRENCIES)[number];

/** A number's format; absent: plain. */
export type NumberFormat = 'comma' | 'percent' | Currency;
export const NUMBER_FORMATS: readonly NumberFormat[] = ['comma', 'percent', ...CURRENCIES];

/** The group of a status option; anything else stored reads `todo`. */
export type StatusGroup = 'todo' | 'doing' | 'done';
export const STATUS_GROUPS: readonly StatusGroup[] = ['todo', 'doing', 'done'];

/** The calculations of a column, offidia's (db-calc.js). */
export type Calc =
	| 'count_all'
	| 'count_values'
	| 'unique'
	| 'empty'
	| 'not_empty'
	| 'percent_empty'
	| 'percent_not_empty'
	| 'sum'
	| 'average'
	| 'median'
	| 'min'
	| 'max'
	| 'range'
	| 'earliest'
	| 'latest'
	| 'date_range'
	| 'checked'
	| 'unchecked'
	| 'percent_checked'
	| 'percent_unchecked';

export const CALCS: readonly Calc[] = [
	'count_all',
	'count_values',
	'unique',
	'empty',
	'not_empty',
	'percent_empty',
	'percent_not_empty',
	'sum',
	'average',
	'median',
	'min',
	'max',
	'range',
	'earliest',
	'latest',
	'date_range',
	'checked',
	'unchecked',
	'percent_checked',
	'percent_unchecked'
];

/** What a rollup works out over the related rows (D-061): their values shown (`show`), shown once each
 * (`show_unique`), a column's calculation, or the share of them done (`percent_done`: a status in its *done* group, a
 * ticked checkbox). */
export type RollupCalc = 'show' | 'show_unique' | Calc | 'percent_done';

export const ROLLUP_CALCS: readonly RollupCalc[] = ['show', 'show_unique', ...CALCS, 'percent_done'];

/** One condition of a filter: the property (or `title`), the operator, the value it compares with. A status may be
 * compared with its group as `g:todo`, `g:doing`, `g:done`; a date with a relative word (`DATE_RELATIVE`). */
export interface Condition {
	prop: string;
	is: string;
	value?: string | number;
}

/** A filter: conditions and nested filters joined by `and` or `or`, at most `FILTER_DEPTH` deep and
 * `FILTER_CONDITIONS_MAX` conditions in all. */
export interface Filter {
	op: 'and' | 'or';
	items: Array<Condition | Filter>;
}

export interface Sort {
	prop: string;
	desc?: true;
}

/** A row's value: each says its own kind. An empty value is no entry. */
export type Value =
	| { text: string }
	| { number: number }
	| { check: true }
	| { options: string[] }
	| { date: string; end?: string }
	| { people: string[] }
	| { rows: string[] }
	| { files: FileRef[] };

/** One file of a files value (D-059): an upload (`asset:` and its 64 hex digits, with the type the server answered and
 * its size) or a link to a file elsewhere (an `http(s)` address, neither type nor size); its name one line, never
 * blank. Its keys stand in this order, so two equal files spell one JSON. */
export interface FileRef {
	src: string;
	name: string;
	type?: string;
	size?: number;
}

export interface Option {
	id: string;
	name: string;
	/** A name of the editor's colours without `_bg`; absent: default. */
	color?: string;
	group?: StatusGroup;
}

/** A live property, its live options in order. A relation names the database it points at (`target`, its page id);
 * with `mirror` it is the other side of that database's relation `mirror`, read backwards from its rows, and holds no
 * value of its own (D-055). A row number may have a `prefix` it is shown after (D-058). A formula keeps its text
 * (`expr`, as stored: `prop("#<id>")`, empty for none), and its readers see it under its result's type with `computed`
 * (D-057). A rollup names a relation of this database (`relation`), a property of the related database or its title
 * (`of`), and what it works out (`rollup`, `show` when none is stored); its readers see it as a formula is seen
 * (D-061). */
export interface Property {
	id: string;
	name: string;
	type: PropertyType;
	format?: NumberFormat;
	prefix?: string;
	options: Option[];
	target?: string;
	mirror?: string;
	expr?: string;
	relation?: string;
	of?: string;
	rollup?: RollupCalc;
	computed?: true;
	/** What a relation to its own database says of a row (D-064): `parent`, the row it stands under; `blocked_by`, the
	 * rows it waits for (D-065). */
	role?: Role;
	// The plan's settings, beside the role `blocked_by` (D-065): how what waits moves (absent: `overlap`), whether
	// weekends are skipped, and the date property it moves (absent: automatic).
	shift?: Exclude<DepShift, 'overlap'>;
	weekends?: true;
	dates?: string;
	/** A button's label, colour and steps (D-071). */
	button?: Button;
}

/** The id of the title's column: the row page's title. */
export const TITLE = 'title';

/** What a column shows: a property, or the title (`type: 'title'`, no options). */
export interface Field {
	id: string;
	name: string;
	type: PropertyType | 'title';
	format?: NumberFormat;
	prefix?: string;
	options: Option[];
	target?: string;
	mirror?: string;
	expr?: string;
	relation?: string;
	of?: string;
	rollup?: RollupCalc;
	computed?: true;
	role?: Role;
	/** A button's label, colour and steps (D-071). */
	button?: Button;
}

/** A column of a view: every live property and the title, in the view's order, the title first unless moved. */
export interface Column {
	prop: string;
	hidden: boolean;
	width?: number;
	wrap: boolean;
	calc?: Calc;
	/** A timeline's table at the left has a column for it (D-063); the title always has. */
	side?: true;
}

export interface View {
	id: string;
	/** Empty: the caller shows the kind's name. */
	name: string;
	kind: ViewKind;
	columns: Column[];
	/** The property grouped by, live and of a type grouped by; a board falls back to the first status, then select. */
	group?: string;
	/** How the groups are made (D-072), each setting kept under a key of its own beside `group`; absent: the defaults. */
	grouping?: GroupSettings;
	/** The property grouped by within each group (D-072): live, of a type grouped by, not `group`'s; read only beside a
	 * `group`. Kept on every kind, drawn by a table, a list, a gallery and a board. */
	subgroup?: string;
	/** How the groups within groups are made, under keys of their own as `grouping`. */
	subgrouping?: GroupSettings;
	hideEmpty: boolean;
	filter: Filter | null;
	sorts: Sort[];
	/** The date property a calendar lays its days by: its own when it stands and is a date, else the first date. */
	date?: string;
	/** What a gallery's cards preview (D-062): absent, each row's page; a files property's id, its first picture;
	 * `NO_COVER`, nothing. A property gone or no longer files reads as absent. */
	cover?: string;
	/** A gallery's card size; absent: medium. */
	card?: CardSize;
	/** A timeline's second date property, where a bar ends when its date holds no end of its own (D-063): live, a
	 * date, and not `date`; absent: none. */
	dateEnd?: string;
	/** A timeline's scale for everyone (D-063); absent: month. */
	scale?: TimelineScale;
	/** A timeline shows no table at the left. */
	noSide?: true;
	/** A chart's settings as stored (D-066), each key absent for its default; read against the database by `chartOf`. */
	chart?: ChartStored;
	/** The place the view belongs to (D-056): the `set` of the block in another page that shows it; absent, the
	 * database's own, shown on its page and by a block without a `set`. */
	set?: string;
	/** How the view shows sub-items (D-064): absent, nested; `parents`, rows without a parent alone; `flat`, every row. */
	sub?: SubMode;
	/** A timeline draws no arrows of dependencies (D-065). */
	noDeps?: true;
	/** What a form asks (D-067), kept whatever kind the view is turned into; absent: nothing stored. */
	form?: StoredForm;
	/** A feed's cards without their pages' text (D-068). */
	noBody?: true;
}

/** A row as the server answers it, its values by property id. */
export interface Row {
	id: string;
	title: string;
	icon: string | null;
	position: string;
	createdBy: string;
	createdAt: string;
	editedBy: string;
	editedAt: string;
	/** Its number in the database (D-058); null for a row made here that the server has not answered yet. */
	number: number | null;
	values: ReadonlyMap<string, Value>;
}

export interface Database {
	/** The title column's name; empty: the caller's word. */
	titleName: string;
	properties: Property[];
	/** The views of every place, each saying its `set`; `viewsOf` chooses one place's. */
	views: View[];
	/** Every id the views are kept under, deleted ones too: a place showing no view of its own reads its table under
	 * the id its first change writes. */
	viewIds?: ReadonlySet<string>;
}

/** Where a related database stands: being read, read, refused (cannot be read now), deleted, in the trash. */
export type RelatedState = 'reading' | 'ready' | 'refused' | 'gone' | 'trashed';

/** What a relation's cell can show: where its database stands, or, for an other side, that the relation it reads is
 * deleted (`unlinked`). */
export type RelatedShow = RelatedState | 'unlinked';

/** What the pure functions ask of the world. */
export interface Words {
	member(id: string): string;
	/** What is known of a related row: null, none stands out of the trash; undefined, its database is not read yet. */
	row(target: string, id: string): { title: string; icon: string | null } | null | undefined;
	/** What the relation `field` can show now; absent: its rows as `row` knows them. */
	related?(field: Field): RelatedShow;
	/** Why the worked-out column `field` shows no values, in words; absent or undefined: it shows them. */
	fault?(field: Field): string | undefined;
	/** The titles of the rows `row` still waits for (D-065); absent or empty: it waits for nothing. */
	blockers?(row: Row): readonly string[];
	now: Date;
	locale: string;
	untitled: string;
}

/** What reading typed or pasted text asks of the world beside `Words`: the member a name stands for, and the row of a
 * related database `target` a title stands for (whole, case aside; a title two rows bear stands for none; undefined
 * too while that database is not read). */
export interface ReadWords extends Words {
	memberNamed(name: string): string | undefined;
	rowNamed(target: string, title: string): string | undefined;
}

// The limits of the stored shape (D-052).
export const TEXT_MAX = 20_000;
export const VALUE_OPTIONS_MAX = 100;
export const PEOPLE_MAX = 100;
/** The most rows one relation's value names (D-055). */
export const ROWS_MAX = 500;
/** The most files one value names (D-059). */
export const FILES_MAX = 100;
/** The longest name of a file, in characters. */
export const FILE_NAME_MAX = 200;
/** The longest media type of an uploaded file, in characters. */
export const FILE_TYPE_MAX = 100;
/** The longest address of a linked file, in characters. */
export const FILE_LINK_MAX = 2_000;
export const VALUES_MAX = 200;
export const PROPERTIES_MAX = 100;
/** The views of one place: the database's own, or one block's (D-056). */
export const VIEWS_MAX = 50;
/** The views of a database, every place's together. */
export const VIEWS_ALL_MAX = 500;
export const OPTIONS_MAX = 500;
export const NAME_MAX = 200;
/** The longest prefix of a row number, in characters (D-058). */
export const PREFIX_MAX = 20;
export const FILTER_DEPTH = 3;
export const FILTER_CONDITIONS_MAX = 50;
export const SORTS_MAX = 10;
export const WIDTH_MIN = 60;
export const WIDTH_MAX = 1200;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `id` may name a property, an option or a view. */
export function validId(id: unknown): id is string {
	return typeof id === 'string' && ID_RE.test(id);
}

const ID_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A fresh id: 12 base62 characters from the CSPRNG. */
export function newId(): string {
	const bytes = new Uint8Array(12);
	crypto.getRandomValues(bytes);
	return Array.from(bytes, (b) => ID_CHARS.charAt(b % ID_CHARS.length)).join('');
}

/** Whether `node` is a nested filter rather than a condition. */
export function isFilter(node: Condition | Filter): node is Filter {
	return Array.isArray((node as Filter).items);
}

/** The field `id` names in `database`: the title or a live property. */
export function fieldOf(database: Database, id: string): Field | undefined {
	if (id === TITLE) return { id: TITLE, name: database.titleName, type: 'title', options: [] };
	return database.properties.find((p) => p.id === id);
}

/** Every field of `database` by id, the title included. */
export function fieldMap(database: Database): Map<string, Field> {
	const out = new Map<string, Field>([[TITLE, { id: TITLE, name: database.titleName, type: 'title', options: [] }]]);
	for (const p of database.properties) out.set(p.id, p);
	return out;
}
