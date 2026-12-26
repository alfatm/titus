// A row's values (D-052): what a stored value is, what a property's type reads of it, the cell as plain text, and
// typed or pasted text read back into a value. A value says its own kind, so a property whose type changed reads
// what its new type can (text and its kin, a whole number in a text, a number as text, options by id) and shows
// anything else as empty while the row keeps it. Dates are wall clocks (D-044) and stay text; a row's created and
// edited moments are moments, said in the reader's day. A relation's value names rows of another database (D-055):
// it is said by their titles, which the world (`Words.row`) knows once that database is read. A files value (D-059)
// names uploads and links, said by an upload's name and a link's address, so that nothing of a link is lost in text.

import { dateLabel, parseDate } from '#lib/editor/date-words';
import { validDate } from '#lib/editor/model/date';
import {
	CURRENCIES,
	FILES_MAX,
	FILE_LINK_MAX,
	FILE_NAME_MAX,
	FILE_TYPE_MAX,
	OPTION_TYPES,
	PEOPLE_MAX,
	PREFIX_MAX,
	ROWS_MAX,
	TEXT_MAX,
	VALUE_OPTIONS_MAX,
	isComputed,
	validId
} from './types';
import type { Currency, Field, FileRef, NumberFormat, Property, PropertyType, ReadWords, Row, Value, Words } from './types';

/** A member's or a page's id as the server writes one; it reads no other spelling (`model::values`). */
const MEMBER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether `id` is a page's id as the server writes one: what a relation names. */
export function validPageId(id: unknown): id is string {
	return typeof id === 'string' && MEMBER_ID.test(id);
}
const NUMBER_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/** The kinds of value, by the key that names each. */
export type ValueKind = 'text' | 'number' | 'check' | 'options' | 'date' | 'people' | 'rows' | 'files';

/** The kind a type writes; undefined for the row's own facts (created, edited). */
export function kindOf(type: PropertyType | 'title'): ValueKind | undefined {
	switch (type) {
		case 'text':
		case 'url':
		case 'email':
		case 'phone':
			return 'text';
		case 'number':
			return 'number';
		case 'checkbox':
			return 'check';
		case 'select':
		case 'multi_select':
		case 'status':
			return 'options';
		case 'date':
			return 'date';
		case 'person':
			return 'people';
		case 'relation':
			return 'rows';
		case 'files':
			return 'files';
		default:
			return undefined;
	}
}

/** An uploaded file's `src`: `asset:` and 64 lower-case hex digits (`editor/media/src.ts`). */
const ASSET_SRC = /^asset:[0-9a-f]{64}$/;
/** A control character (Unicode `Cc`): never in a file's name, type or address. */
const CONTROL = /\p{Cc}/u;
/** A blank or a control character: never in a link's address. */
const BLANK = /[\s\p{Cc}]/u;
/** The largest size a files value says, the largest whole number a browser's number holds exactly. */
const SIZE_MAX = Number.MAX_SAFE_INTEGER;

/** The number of characters of `text`, as the server counts them. */
function chars(text: string): number {
	return [...text].length;
}

/** Whether `src` is an upload's (`asset:` and 64 lower-case hex digits). */
export function isUploadSrc(src: string): boolean {
	return ASSET_SRC.test(src);
}

/** Whether `src` is a link a files value may hold (`model::values::is_file_link`): `http://` or `https://`, something
 * after it, at most `FILE_LINK_MAX` characters, no blank and no control character. */
export function isFileLink(src: string): boolean {
	const rest = src.startsWith('https://') ? src.slice(8) : src.startsWith('http://') ? src.slice(7) : undefined;
	return rest !== undefined && rest !== '' && chars(src) <= FILE_LINK_MAX && !BLANK.test(src);
}

/** Whether `name` may name a file: 1 to `FILE_NAME_MAX` characters, no control character, never blank. */
export function isFileName(name: string): boolean {
	const n = chars(name);
	return n >= 1 && n <= FILE_NAME_MAX && !CONTROL.test(name) && name.trim() !== '';
}

/** A file's name as typed or as a file came: each run of control characters one space (a title's rule), the ends'
 * blanks left out, cut to `FILE_NAME_MAX` characters and its end's blanks again; empty when nothing is left. */
export function cleanFileName(text: string): string {
	const line = text.replace(/\p{Cc}+/gu, ' ').trim();
	return [...line].slice(0, FILE_NAME_MAX).join('').trimEnd();
}

/** One stored file as the shape allows it (`model::values::read_file`); undefined for anything else. Its keys are
 * written in `FileRef`'s order. */
function readFile(raw: unknown): FileRef | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	const o = raw as Record<string, unknown>;
	if (!Object.keys(o).every((k) => k === 'src' || k === 'name' || k === 'type' || k === 'size')) return undefined;
	const { src, name, type, size } = o;
	if (typeof src !== 'string' || typeof name !== 'string') return undefined;
	const upload = isUploadSrc(src);
	if (!(upload || isFileLink(src)) || !isFileName(name)) return undefined;
	const file: FileRef = { src, name };
	if (type !== undefined) {
		if (!upload || typeof type !== 'string' || type === '' || chars(type) > FILE_TYPE_MAX || CONTROL.test(type)) return undefined;
		file.type = type;
	}
	if (size !== undefined) {
		if (!upload || typeof size !== 'number' || !Number.isInteger(size) || size < 0 || size > SIZE_MAX) return undefined;
		file.size = size;
	}
	return file;
}

/** A files value's list: 1 to `FILES_MAX` files, each as `readFile` reads it; undefined for anything else. */
function readFiles(raw: unknown): FileRef[] | undefined {
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > FILES_MAX) return undefined;
	const out: FileRef[] = [];
	for (const one of raw) {
		const file = readFile(one);
		if (file === undefined) return undefined;
		out.push(file);
	}
	return out;
}

/** An array of 1 to `max` distinct strings each passing `ok`; undefined otherwise. */
function idList(raw: unknown, max: number, ok: (s: string) => boolean): string[] | undefined {
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) return undefined;
	if (!raw.every((x): x is string => typeof x === 'string' && ok(x))) return undefined;
	return new Set(raw).size === raw.length ? [...raw] : undefined;
}

/** Whether a text is within `TEXT_MAX`, counted in characters as the server counts them, not in UTF-16 units. */
function textFits(text: string): boolean {
	return text.length <= TEXT_MAX || (text.length <= 2 * TEXT_MAX && [...text].length <= TEXT_MAX);
}

/** A stored value as the shape allows it (one kind's keys, within the limits, not empty); undefined for anything else. */
export function readValue(raw: unknown): Value | undefined {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
	const o = raw as Record<string, unknown>;
	const keys = Object.keys(o);
	if (keys.length === 1) {
		const [key] = keys;
		const v = o[key];
		switch (key) {
			case 'text':
				return typeof v === 'string' && v !== '' && textFits(v) ? { text: v } : undefined;
			case 'number':
				return typeof v === 'number' && Number.isFinite(v) ? { number: v } : undefined;
			case 'check':
				return v === true ? { check: true } : undefined;
			case 'options': {
				const ids = idList(v, VALUE_OPTIONS_MAX, validId);
				return ids === undefined ? undefined : { options: ids };
			}
			case 'people': {
				const ids = idList(v, PEOPLE_MAX, (s) => MEMBER_ID.test(s));
				return ids === undefined ? undefined : { people: ids };
			}
			case 'rows': {
				const ids = idList(v, ROWS_MAX, validPageId);
				return ids === undefined ? undefined : { rows: ids };
			}
			case 'files': {
				const files = readFiles(v);
				return files === undefined ? undefined : { files };
			}
		}
	}
	if (keys.includes('date') && keys.every((k) => k === 'date' || k === 'end')) {
		const date = validDate(o.date);
		if (date === undefined) return undefined;
		if (!keys.includes('end')) return { date };
		const end = validDate(o.end);
		return end === undefined ? undefined : { date, end };
	}
	return undefined;
}

/** Whether two values are the same (absent counts as one value). */
export function sameValue(a: Value | undefined, b: Value | undefined): boolean {
	if (a === undefined || b === undefined) return a === b;
	return canonical(a) === canonical(b);
}

function canonical(v: Value): string {
	if ('date' in v) return JSON.stringify([v.date, v.end ?? null]);
	return JSON.stringify(v);
}

/** `text` as a number when the whole of it is one (no thousands marks, no units); undefined otherwise. */
export function numberIn(text: string): number | undefined {
	const s = text.trim();
	if (!NUMBER_RE.test(s)) return undefined;
	const n = Number(s);
	return Number.isFinite(n) ? n : undefined;
}

/**
 * What `property`'s type reads of `value`: text, url, e-mail and phone read one another; a number reads a text that
 * is wholly one number; a text reads a number; select, multi-select and status read options by id, those of this
 * property that stand (a select or a status the first of them); a relation reads rows whole, those in the trash
 * among them (D-055), and so does its other side what `withRelated` put in; files read files alone, no text taken
 * for an address (D-059); anything else reads as nothing.
 */
export function valueFor(property: Field, value: Value | undefined): Value | undefined {
	if (value === undefined) return undefined;
	switch (kindOf(property.type)) {
		case 'text':
			if ('text' in value) return value;
			if ('number' in value) return { text: String(value.number) };
			return undefined;
		case 'number':
			if ('number' in value) return value;
			if ('text' in value) {
				const n = numberIn(value.text);
				return n === undefined ? undefined : { number: n };
			}
			return undefined;
		case 'check':
			return 'check' in value ? value : undefined;
		case 'options': {
			if (!('options' in value)) return undefined;
			const live = new Set(property.options.map((o) => o.id));
			const ids = value.options.filter((id) => live.has(id));
			if (ids.length === 0) return undefined;
			return { options: property.type === 'multi_select' ? ids : [ids[0]] };
		}
		case 'date':
			return 'date' in value ? value : undefined;
		case 'people':
			return 'people' in value ? value : undefined;
		case 'rows':
			return 'rows' in value ? value : undefined;
		case 'files':
			return 'files' in value ? value : undefined;
		default:
			return undefined;
	}
}

/**
 * What to store when an editor hands `next` for a cell whose row holds `stored`: an editor is given only what the type
 * reads, so the ids of a multi-select's deleted options, which the row keeps unseen (D-052), are put back after the
 * chosen ones, as many as fit; an undo of the option's deletion then finds them. A relation's rows that `related` does
 * not know to stand (one in the trash, D-055, or of a database not read yet) are kept so too, every one of them, since
 * the editor could not show them: the chosen rows are what gives way past `ROWS_MAX`, and the picker refuses those
 * before (`unseenRows`). Anything else is stored as handed.
 */
export function toStore(property: Field, stored: Value | undefined, next: Value | null, related: Words['row']): Value | null {
	if (property.type === 'relation') return relationToStore(property, stored, next, related);
	if (property.type !== 'multi_select' || stored === undefined || !('options' in stored)) return next;
	if (next !== null && !('options' in next)) return next;
	const live = new Set(property.options.map((o) => o.id));
	const chosen = next === null ? [] : next.options;
	const unseen = stored.options.filter((id) => !live.has(id) && !chosen.includes(id));
	const options = [...chosen, ...unseen].slice(0, VALUE_OPTIONS_MAX);
	return options.length === 0 ? null : { options };
}

/** The rows of a relation's `stored` value that `related` does not know to stand: in the trash or moved out (null), or
 * of a database not read yet (undefined). An editor cannot show them, and they are kept whole. */
export function unseenRows(property: Field, stored: Value | undefined, related: Words['row']): string[] {
	if (stored === undefined || !('rows' in stored)) return [];
	const target = property.target ?? '';
	return stored.rows.filter((id) => !known(related(target, id)));
}

/** `toStore` of a relation: the chosen rows, as many as leave room for those of `stored` not known to stand, then those. */
function relationToStore(property: Field, stored: Value | undefined, next: Value | null, related: Words['row']): Value | null {
	if (stored === undefined || !('rows' in stored)) return next;
	if (next !== null && !('rows' in next)) return next;
	const picked = next === null ? [] : next.rows;
	const unseen = unseenRows(property, stored, related).filter((id) => !picked.includes(id));
	const chosen = picked.slice(0, Math.max(0, ROWS_MAX - unseen.length));
	const rows = [...chosen, ...unseen];
	return rows.length === 0 ? null : { rows };
}

/** Whether what `Words.row` answered is a row that stands. */
function known(row: { title: string; icon: string | null } | null | undefined): row is { title: string; icon: string | null } {
	return row !== null && row !== undefined;
}

/** The titles of the related rows `ids` of `field` that stand, in the value's order, the untitled word for one with
 * none; a row in the trash, or of a database not read yet, is left out. */
export function relatedTitles(field: Field, ids: readonly string[], words: Words): string[] {
	const target = field.target ?? '';
	const out: string[] = [];
	for (const id of ids) {
		const row = words.row(target, id);
		if (known(row)) out.push(row.title === '' ? words.untitled : row.title);
	}
	return out;
}

/** What `field` holds for `row`: the title as a text, the creator or last editor as people, a stored value as its
 * type reads it. The created and edited moments are no value: `momentOf`. */
export function rowValue(field: Field, row: Row): Value | undefined {
	switch (field.type) {
		case 'title':
			return row.title === '' ? undefined : { text: row.title };
		case 'created_by':
			return row.createdBy === '' ? undefined : { people: [row.createdBy] };
		case 'edited_by':
			return row.editedBy === '' ? undefined : { people: [row.editedBy] };
		case 'created_at':
		case 'edited_at':
			return undefined;
		case 'row_number':
			return row.number === null ? undefined : { number: row.number };
		default:
			return valueFor(field, row.values.get(field.id));
	}
}

/** A row's number as its property shows it (D-058): after the prefix and a hyphen (`TASK-12`), or alone (`12`). */
export function rowNumberLabel(field: Pick<Field, 'prefix'>, n: number): string {
	return field.prefix === undefined || field.prefix === '' ? String(n) : `${field.prefix}-${n}`;
}

/** A row number's prefix as typed (D-058): its ends' blanks and its control characters left out, cut to `PREFIX_MAX`
 * characters, then its ends' blanks again; empty for none. */
export function cleanPrefix(text: string): string {
	const plain = text.replace(/\p{Cc}/gu, '').trim();
	return [...plain].slice(0, PREFIX_MAX).join('').trim();
}

/** A stored prefix as the shape allows it: one `cleanPrefix` leaves as it is and not empty; undefined for anything else. */
export function readPrefix(raw: unknown): string | undefined {
	return typeof raw === 'string' && raw !== '' && cleanPrefix(raw) === raw ? raw : undefined;
}

/** A row's number as typed (`12`, `TASK-12`, `#12`): the digits at its end after any prefix and a hyphen, whatever
 * the prefix, so a filter outlives a prefix renamed; undefined for anything else. */
export function typedRowNumber(text: string): number | undefined {
	const found = /^(?:#|.*-)?\s*(\d{1,15})$/.exec(text.trim());
	return found === null ? undefined : Number(found[1]);
}

/** The moment `field` holds for `row` (created or edited), as the server sent it; undefined for other fields. */
export function momentOf(field: Field, row: Row): string | undefined {
	if (field.type === 'created_at') return row.createdAt === '' ? undefined : row.createdAt;
	if (field.type === 'edited_at') return row.editedAt === '' ? undefined : row.editedAt;
	return undefined;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** The reader's own day (`YYYY-MM-DD`) of a moment, in this browser's time zone; undefined for no moment. */
export function momentDay(moment: string): string | undefined {
	const at = new Date(moment);
	if (Number.isNaN(at.getTime())) return undefined;
	return `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}`;
}

// ---- Money -----------------------------------------------------------------------------------------------------------

/** What each currency is written with besides its code: the signs `Intl` writes for it (narrow and plain, English and
 * Russian). `¥` alone is the yen's: a yuan is written `CN¥`. */
const CURRENCY_SIGNS: Readonly<Record<Currency, readonly string[]>> = {
	rub: ['₽'],
	usd: ['US$', '$'],
	eur: ['€'],
	gbp: ['£'],
	jpy: ['¥'],
	cny: ['CN¥'],
	krw: ['₩'],
	kzt: ['₸'],
	try: ['₺'],
	inr: ['₹'],
	chf: []
};

/** The currencies whose amounts carry no decimals. */
const WHOLE_CURRENCIES: ReadonlySet<Currency> = new Set(['jpy', 'krw']);

const escaped = (t: string): string => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Every sign and code, longest first, so that `US$` is taken before `$`, each with what finds it before a number
 * (after its minus, if any) or after it; codes in any case. */
const MONEY_MARKS: ReadonlyArray<{ mark: string; currency: Currency; at: RegExp }> = CURRENCIES.flatMap((currency) =>
	[...CURRENCY_SIGNS[currency], currency.toUpperCase()].map((mark) => ({
		mark,
		currency,
		at: new RegExp(`^[-+]?\\s*${escaped(mark)}\\s*[-+]?[\\d.,]|[\\d.,]\\s*${escaped(mark)}$`, 'i')
	}))
).sort((a, b) => b.mark.length - a.mark.length);
const MARKS = MONEY_MARKS.map((m) => escaped(m.mark)).join('|');
/** A mark before the number (after its minus, if any) or after it. */
const MONEY_RE = new RegExp(`^([-+]?)\\s*(?:${MARKS})\\s*(?=[-+]?[\\d.,])|(?<=[\\d.,%])\\s*(?:${MARKS})$`, 'i');

/** The currency a typed amount names by its sign or its code, before the number or after it; undefined for none. */
export function currencyIn(text: string): Currency | undefined {
	const s = text.trim();
	return MONEY_MARKS.find((m) => m.at.test(s))?.currency;
}

const moneyFormats = new Map<string, Intl.NumberFormat>();

/** An amount as `locale` writes `currency`, with its narrow sign: two decimals where it has any, none where it is
 * whole, none ever for a currency without them. */
function formatMoney(n: number, currency: Currency, locale: string): string {
	const digits = WHOLE_CURRENCIES.has(currency) || Number.isInteger(n) ? 0 : 2;
	const key = `${locale}|${currency}|${digits}`;
	let made = moneyFormats.get(key);
	if (made === undefined) {
		made = new Intl.NumberFormat(locale, {
			style: 'currency',
			currency: currency.toUpperCase(),
			currencyDisplay: 'narrowSymbol',
			minimumFractionDigits: digits,
			maximumFractionDigits: digits
		});
		moneyFormats.set(key, made);
	}
	return made.format(n);
}

/** The sign `locale` writes `currency` with, its narrow one (`$`, `₽`, `CHF`). */
export function currencySign(currency: Currency, locale: string): string {
	const parts = new Intl.NumberFormat(locale, { style: 'currency', currency: currency.toUpperCase(), currencyDisplay: 'narrowSymbol' }).formatToParts(0);
	return parts.find((p) => p.type === 'currency')?.value ?? currency.toUpperCase();
}

/** A number as its format writes it in `locale`: plain as it is, `comma` with the language's grouping, `percent`
 * with a `%` after, a currency as the language writes an amount of it; every digit a plain, grouped or percent
 * number holds is shown, never rounded to the language's three. */
export function formatNumber(n: number, format: NumberFormat | undefined, locale: string): string {
	if (format === undefined) return String(n);
	if (format !== 'comma' && format !== 'percent') return formatMoney(n, format, locale);
	const grouped = n.toLocaleString(locale, { maximumFractionDigits: 20 });
	return format === 'percent' ? `${grouped}%` : grouped;
}

/** A date value as the editor says a date (D-044), a range's end after an arrow. */
export function formatDate(value: { date: string; end?: string }, words: Words): string {
	const start = dateLabel(value.date, words.now, words.locale);
	return value.end === undefined ? start : `${start} → ${dateLabel(value.end, words.now, words.locale)}`;
}

/** A moment as the reader's date and time in `locale`. */
export function formatMoment(moment: string, locale: string): string {
	const at = new Date(moment);
	return Number.isNaN(at.getTime()) ? '' : at.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

/** The names of options `ids` names, of `field`'s, in the value's order. */
function optionNames(field: Field, ids: readonly string[]): string[] {
	const byId = new Map(field.options.map((o) => [o.id, o.name]));
	return ids.map((id) => byId.get(id) ?? '');
}

/** The cell as plain text: what search reads, a CSV's cell, the order of text. Empty for no value. */
export function shown(property: Field, row: Row, words: Words): string {
	const moment = momentOf(property, row);
	if (moment !== undefined) return formatMoment(moment, words.locale);
	const v = rowValue(property, row);
	if (v === undefined) return '';
	if ('text' in v) return v.text;
	if (property.type === 'row_number' && 'number' in v) return rowNumberLabel(property, v.number);
	if ('number' in v) return formatNumber(v.number, property.format, words.locale);
	if ('check' in v) return '✓';
	if ('options' in v) return optionNames(property, v.options).join(', ');
	if ('date' in v) return formatDate(v, words);
	if ('rows' in v) return relatedTitles(property, v.rows, words).join(', ');
	if ('files' in v) return filesText(v.files);
	return v.people.map((id) => words.member(id)).join(', ');
}

/** Files as text (D-059), offidia's: an upload by its name, a link by its address, so a link comes back whole when
 * the text is read in; joined by `, `. */
export function filesText(files: readonly FileRef[]): string {
	return files.map((f) => (isUploadSrc(f.src) ? f.name : f.src)).join(', ');
}

/** The name a link is given when it is added: the last part of its path, decoded, else its host; the address itself
 * when neither reads. Cleaned as a typed name. */
export function linkName(src: string): string {
	let name = '';
	try {
		const url = new URL(src);
		const parts = url.pathname.split('/').filter((p) => p !== '');
		const last = parts.at(-1);
		if (last !== undefined) {
			try {
				name = decodeURIComponent(last);
			} catch {
				name = last; // a broken escape: the part as it is spelt
			}
		}
		if (cleanFileName(name) === '') name = url.host;
	} catch {
		name = src;
	}
	const clean = cleanFileName(name);
	return clean === '' ? cleanFileName(src) : clean;
}

/** The links of typed or pasted text (D-059): each `http(s)` address among its blanks and commas, as a link named by
 * `linkName`; undefined when any part is no such address. */
export function typedLinks(text: string): FileRef[] | undefined {
	const parts = text.split(/[\s,]+/).filter((s) => s !== '');
	const out: FileRef[] = [];
	for (const part of parts) {
		if (!isFileLink(part)) return undefined;
		out.push({ src: part, name: linkName(part) });
	}
	return out;
}

/** What `parseValue` answers: the value (null clears), and the names of options to make for it. */
export interface Parsed {
	value: Value | null;
	/** Names no option of the property bears: the caller makes each and adds its id to the value. */
	newOptions: string[];
}

/** A number as people type it: spaces, a currency's sign or code before it or after, and a trailing `%` left out;
 * `1,234.5` with its thousands marks, `1,5` with a decimal comma. */
export function typedNumber(text: string): number | undefined {
	let s = text.trim().replace(MONEY_RE, '$1').replace(/\s/g, '');
	if (s.endsWith('%')) s = s.slice(0, -1);
	if (/^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
	else if (/^[-+]?\d+,\d+$/.test(s)) s = s.replace(',', '.');
	return numberIn(s);
}

/** A ticked box as typed or exported (`Yes` is what a CSV export writes). */
export const YES = /^(?:yes|true|y|1|x|✓|✔|checked|да|д)$/i;
/** An unticked box as typed or exported. */
export const NO = /^(?:no|false|n|0|unchecked|нет|н)$/i;

/** One day typed: `2026-12-25`, `2026.12.25`, `2026/12/25`, `25.12.2026`, each with an optional `HH:MM`, or words
 * (`tomorrow`, `25 декабря`) as the editor reads them. */
function typedDay(part: string, words: Pick<Words, 'now' | 'locale'>): string | undefined {
	const s = part.trim();
	const iso = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?$/.exec(s);
	if (iso !== null) {
		const time = iso[4] === undefined ? '' : `T${pad2(Number(iso[4]))}:${iso[5]}`;
		return validDate(`${iso[1]}-${pad2(Number(iso[2]))}-${pad2(Number(iso[3]))}${time}`);
	}
	const dotted = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?: (\d{1,2}):(\d{2}))?$/.exec(s);
	if (dotted !== null) {
		const time = dotted[4] === undefined ? '' : `T${pad2(Number(dotted[4]))}:${dotted[5]}`;
		return validDate(`${dotted[3]}-${pad2(Number(dotted[2]))}-${pad2(Number(dotted[1]))}${time}`);
	}
	return parseDate(s, words.now, words.locale);
}

/** A date or a range typed: two days joined by `→`, or by a dash with spaces around it; an end before its start
 * swaps with it. */
export function typedDate(text: string, words: Pick<Words, 'now' | 'locale'>): Value | undefined {
	const parts = text.split(/\s*→\s*|\s+[-–—]\s+/);
	if (parts.length > 2) return undefined;
	const start = typedDay(parts[0], words);
	if (start === undefined) return undefined;
	if (parts.length === 1) return { date: start };
	const end = typedDay(parts[1], words);
	if (end === undefined) return undefined;
	return end < start ? { date: end, end: start } : { date: start, end };
}

/** The option of `property` named `name`: the same name, else the same name in another case. */
function optionNamed(property: Property, name: string): string | undefined {
	const exact = property.options.find((o) => o.name === name);
	if (exact !== undefined) return exact.id;
	const lower = name.toLocaleLowerCase();
	return property.options.find((o) => o.name.toLocaleLowerCase() === lower)?.id;
}

/** The rows of the database a relation names that `text` names by title (`ReadWords.rowNamed`): the whole text when
 * one row bears it, else each of its parts at commas; each found once, in the text's order. `missing`: the parts no
 * row bears, never made (a row is a page, not an option). */
export function rowsNamed(property: Field, text: string, words: ReadWords): { rows: string[]; missing: string[] } {
	const t = text.trim();
	const target = property.target;
	if (t === '') return { rows: [], missing: [] };
	if (target === undefined) return { rows: [], missing: [t] };
	const whole = words.rowNamed(target, t);
	if (whole !== undefined) return { rows: [whole], missing: [] };
	const rows: string[] = [];
	const missing: string[] = [];
	for (const part of t.split(/\s*,\s*/).filter((s) => s !== '')) {
		const id = words.rowNamed(target, part);
		if (id === undefined) {
			if (!missing.includes(part)) missing.push(part);
		} else if (!rows.includes(id)) rows.push(id);
	}
	return { rows, missing };
}

/**
 * Typed or pasted text, or a CSV's cell, as `property`'s value. Blank text clears. Options are found by name; names
 * no option bears come back in `newOptions`, a multi-select's split at commas. People are found by name or id, related
 * rows by title (`rowsNamed`), one no row bears making the text unreadable. Files are `http(s)` addresses, each a link
 * (`typedLinks`); a name, or any other word, is unreadable: an upload cannot be named by text.
 * `'unreadable'` when the text is no value of the type (a word in a number, a day that does not exist, a name of
 * nobody, past a limit) or the type is the row's own fact: nothing is written then, and the caller keeps the text.
 */
export function parseValue(property: Property, text: string, words: ReadWords): Parsed | 'unreadable' {
	const t = text.trim();
	if (t === '') return { value: null, newOptions: [] };
	if (isComputed(property)) return 'unreadable';
	switch (property.type) {
		case 'files': {
			const links = typedLinks(t);
			return links === undefined || links.length > FILES_MAX ? 'unreadable' : { value: { files: links }, newOptions: [] };
		}
		case 'relation': {
			const named = rowsNamed(property, t, words);
			return named.missing.length > 0 || named.rows.length > ROWS_MAX ? 'unreadable' : { value: { rows: named.rows }, newOptions: [] };
		}
		case 'text':
		case 'url':
		case 'email':
		case 'phone':
			return textFits(t) ? { value: { text: t }, newOptions: [] } : 'unreadable';
		case 'number': {
			const n = typedNumber(t);
			return n === undefined ? 'unreadable' : { value: { number: n }, newOptions: [] };
		}
		case 'checkbox':
			if (YES.test(t)) return { value: { check: true }, newOptions: [] };
			return NO.test(t) ? { value: null, newOptions: [] } : 'unreadable';
		case 'date': {
			const v = typedDate(t, words);
			return v === undefined ? 'unreadable' : { value: v, newOptions: [] };
		}
		case 'person': {
			const ids: string[] = [];
			for (const name of t.split(/\s*,\s*/).filter((s) => s !== '')) {
				const lower = name.toLowerCase();
				const id = MEMBER_ID.test(lower) ? lower : words.memberNamed(name);
				if (id === undefined) return 'unreadable';
				if (!ids.includes(id)) ids.push(id);
			}
			return ids.length > PEOPLE_MAX ? 'unreadable' : { value: { people: ids }, newOptions: [] };
		}
		default:
			break;
	}
	if (!OPTION_TYPES.has(property.type)) return 'unreadable';
	const names = property.type === 'multi_select' ? t.split(/\s*,\s*/).filter((s) => s !== '') : [t];
	const ids: string[] = [];
	const fresh: string[] = [];
	for (const name of names) {
		const id = optionNamed(property, name);
		if (id === undefined) {
			if (!fresh.includes(name)) fresh.push(name);
		} else if (!ids.includes(id)) ids.push(id);
	}
	if (ids.length + fresh.length > VALUE_OPTIONS_MAX) return 'unreadable';
	return { value: ids.length === 0 ? null : { options: ids }, newOptions: fresh };
}
