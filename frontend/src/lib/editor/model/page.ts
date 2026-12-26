// The page model: one page is one `Y.Doc`. `doc.getText('title')` is the title; `doc.getMap('blocks')` maps a
// block id to a `Y.Map` of its fields; `doc.getMap('page')` holds page-wide fields: its `icon` (D-021), its look,
// cover and lock (D-039), and its tags, one entry a tag (D-047, `tag.ts`).
// Blocks are flat with an `indent`, as in offidia (no children arrays); a block's subtree is the
// following blocks with a larger indent. The page order is ascending `(pos, id)`, where
// `pos` is a fractional-indexing key — a move rewrites `pos` only, so text typed concurrently in a moved block
// survives it. A key drawn for a new block carries a random tail, so two people inserting at one place at the
// same moment still get different keys; a key two blocks share can then only come from a peer's data or from
// re-keying an invalid one, and the next local change that places a block re-keys such twins first (the same
// keys on every client), which can take back a move one of them made in between.
//
// Every block — of every type, even one that shows no text — carries its one shared text, a `Y.Text`
// under `html`, from birth. A code block's holds the same rich form the rich types do, with the
// formatting tags left out; going to code only deletes those tags and any other type change writes no
// text at all, so typing that lands in the block at that moment merges instead of being lost, and two
// people changing the same block at once write the same deletes. `remove` marks
// the block `deleted` instead of deleting its entry, and a marked block reads as absent everywhere until an
// undo takes the mark back — bringing with it any typing a peer put into the block meanwhile. A local edit is
// applied as one delete plus one insert (text-diff.ts), so concurrent typing merges by character. `insert` and
// `setText` run rich HTML through the sanitiser; every mutation runs in a transaction whose origin is the
// exported `LOCAL` symbol, and updates from the server carry any other origin. A finished upload filling
// the block it was inserted for is one exception: it writes with the exported `UPLOADED` origin, which
// no undo tracks — the insert was the step. Locking and unlocking the page is another: the `LOCK` origin, no step.
//
// Stored strings are not trusted by renders: `blocks()` hands back what is stored, and the editor sanitises
// before inserting anything into the DOM — the HTML, and the plain fields a peer can set too (`src`, `page`,
// `icon`, `name`), which the editor filters as offidia's `safeSrc` does before they reach an attribute. What
// this module does check is the shape: an entry that is not a block map is skipped, a marked block is absent,
// an unknown type reads as a paragraph (offidia's `isRich`), a colour outside the names reads as none, a
// `lang` outside a short word of `[\w#+.-]` reads as none, a `size` or `width` that is not a finite positive
// number reads as none, a `height` is clamped to whole pixels in its range, a `thumb` that is no uploaded file's
// address reads as none, an indent outside 0..8 is clamped, and a position that is not a valid key is re-keyed
// before anything is placed next to it. This module and its siblings (except sanitize.ts) touch no DOM, so the
// model runs under plain node and under jsdom alike.
// A table block keeps its rows and columns in maps keyed by their own ids under the block, ordered and deleted
// as blocks are, each cell a `Y.Text` (D-031).
// A block at depth 0 says which column it stands in (`col`, `colw`, D-049); `columnsOf` alone reads them. Every write
// that places a block at depth 0 writes its column with it: an insert or a move takes the column of the block it lands
// beside, a page's end is full width, and a set holding two or more columns of one row keeps them at full width; a new
// column made by dragging (`newColumn`) takes a name of its own beside the block it is dropped by.

import * as Y from 'yjs';

import { tagEnd } from './caret-map';
import type { TextDelta } from './caret-map';
import { filterMarks } from './comment-marks';
import { columnsOf, holdsRow, isRow, MAX_COLUMNS, newName, placesOf, splitCol, validCol, validShare } from './columns';
import type { PagePart, Placed } from './columns';
import { byPos, drawKeys, rekeyed } from './order';
import { ownMarkup } from './own-markup';
import { htmlToText, sanitizeInline, textToHtml } from './sanitize';
import { KEY_PREFIX, tagClean, tagKey, tagsOf, TAGS_PER_PAGE } from './tag';
import { applyStringDiff } from './text-diff';
import { copyTable, readTable, TableEdit, tableData, tableFits, writeTable } from './table';
import { drawableIcon } from '#lib/ui/page-icon';
import { COVER_POS_DEFAULT, coverIsPicture, coverOf, coverPosOf } from '../cover';
import { assetIdOf, mediaUrl } from '../media/src';
import {
	BLOCK_DESC_MAX,
	BLOCK_MAX_HEIGHT,
	BLOCK_MIN_HEIGHT,
	BLOCK_TYPES,
	CAPTIONED,
	MAX_INDENT,
	mviewOf,
	PLAIN_TYPES,
	TEXT_TYPES,
	validColor,
	viewSetOf
} from './schema';
import type { BlockType, BlockView, DiagramView, NewBlock, TableData } from './schema';

const DEFAULT_TABLE: TableData = { cols: [{}, {}], rows: [{ cells: [] }, { cells: [] }, { cells: [] }] };

/** The transaction origin of this person's local edits; remote updates carry any other origin. */
export const LOCAL: unique symbol = Symbol('titus.local');

/** The origin of a finished upload filling the block it was inserted for (D-025): sent to the server like
 * every change made here, but tracked by no undo manager — the insert was the step. */
export const UPLOADED: unique symbol = Symbol('titus.uploaded');

/** The origin of the model's own edits to a crossing cell (D-031): its making, just before the first input lands in
 * it, and the re-adding of text a concurrent making dropped. Sent to the server like every change made here, tracked
 * by no undo manager as a step (as `UPLOADED`): no Ctrl+Z ever takes a cell away, only the characters typed into it,
 * and a re-added copy goes with the typing step of the characters it replaces (`onReadded`). */
export const CROSSING: unique symbol = Symbol('titus.crossing');

/** The origin of locking and unlocking a page (D-039): sent to the server like every change made here, but tracked by
 * no undo manager — Ctrl+Z never locks or unlocks. */
export const LOCK: unique symbol = Symbol('titus.lock');

/** How the page is drawn, for everybody (D-039). Absent fields mean the default. */
export interface PageLook {
	font?: 'serif' | 'mono';
	smallText?: true;
	fullWidth?: true;
	locked?: true;
	/** `preset:<name>`, `asset:<id>` or an `https://` address (`coverOf`). */
	cover?: string;
	/** Where a picture cover stands, 0 (its top) to 100 (its bottom); absent at the middle and for a preset. */
	coverPos?: number;
}

/** What `setLook` may change; `null` and `false` ask for the default. */
export interface LookChange {
	font?: 'serif' | 'mono' | null;
	smallText?: boolean;
	fullWidth?: boolean;
	cover?: string | null;
	coverPos?: number | null;
}

/** The page-wide fields of the look, the cover and the lock, under offidia's names. */
const LOOK_KEYS = ['font', 'smallText', 'fullWidth', 'locked', 'cover', 'coverPos'] as const;

/** The most bytes of UTF-8 an icon may hold: the tree's copy keeps no more (D-021). */
export const ICON_MAX_BYTES = 64;

type YBlock = Y.Map<unknown>;
type YBlocks = Y.Map<YBlock>;

/** What `attachAsset` did. */
export type AttachResult = 'written' | 'taken' | 'gone';

/** One lost crossing text's repair: the Yjs ids of this tab's characters it held, in text order, as runs of one
 * client's clocks, and the first clock of their copies, one consecutive run of `client`'s, in the same order. */
export interface Readded {
	from: ReadonlyArray<{ client: number; clock: number; len: number }>;
	client: number;
	clock: number;
}

/** The ordering facts of a stored block, and its column as stored; the page order is ascending `(pos, id)`. */
interface OrderedBlock {
	id: string;
	pos: string;
	indent: number;
	col?: string;
	colw?: number;
}

/** Where to put blocks: before or after a block, or (with neither) at the page's end; `col` names the column they take
 * (`null`: full width), else they take the column of the block they land beside, and full width at the end. */
export interface Place {
	before?: string;
	after?: string;
	col?: string | null;
}

/** Where blocks make a new column (D-049): on `side` of the column the block `beside` stands in; beside a full-width
 * block at depth 0, that block and its subtree make a row of two with them. A block, never a row's name: one name can
 * stand for two rows of a page. */
export interface ColumnPlace {
	beside: string;
	side: 'left' | 'right';
}

/** What a new column is made of: live blocks moved there, in page order whatever order they are listed in (a caller
 * lists every block of a subtree it carries), or new blocks. */
export type ColumnContent = { move: readonly string[] } | { insert: readonly NewBlock[] };

/** Anything shared with a parent, as far as the walk to a block's id needs to see. */
interface Parented {
	parent: Parented | null;
}

/** The index after the last block of `blocks[i]`'s subtree: the following blocks with a larger indent
 * (offidia's `subtreeEnd`, core-state.js:20-25). */
function subtreeEndOf(blocks: readonly OrderedBlock[], i: number): number {
	const ind = blocks[i].indent;
	let j = i + 1;
	while (j < blocks.length && blocks[j].indent > ind) j++;
	return j;
}

/** The fields a type change clears, offidia's list in `convertBlock` (edit-block-ops.js:12-15) restricted to
 * v1 fields and without the text: the shared `html` text outlives every type change. `color`, `indent` and
 * the id survive a conversion. */
const CONVERTED_FIELDS: readonly string[] = [
	'lang',
	'checked',
	'open',
	'icon',
	'src',
	'name',
	'size',
	'width',
	'align',
	'page',
	'set',
	'wrap',
	'mview',
	'toggle',
	'height',
	'desc',
	'thumb'
];

const isHeading = (t: string): boolean => t === 'h1' || t === 'h2' || t === 'h3';

/** The keys `duplicate` copies: everything a block may hold except the id (its entry's key) and
 * `deleted`. `pos` is the freshly drawn one, set with the rest; `html` becomes a new shared text; and a
 * key holding anything but a string, number or boolean — a peer's shared type — copies nothing, so no
 * shared type ever ends up under two blocks. */
const COPY_KEYS: readonly string[] = [
	'pos',
	'type',
	'indent',
	'checked',
	'open',
	'toggle',
	'lang',
	'wrap',
	'mview',
	'icon',
	'color',
	'src',
	'name',
	'size',
	'width',
	'align',
	'page',
	'set',
	'hrow',
	'hcol',
	'height',
	'desc',
	'thumb',
	'col',
	'colw',
	'html'
];

function strField(m: YBlock, key: string): string | undefined {
	const v = m.get(key);
	return typeof v === 'string' && v !== '' ? v : undefined;
}

/** A peer's number, read only when it is finite and positive: the default is absent. */
function numField(m: YBlock, key: string): number | undefined {
	const v = m.get(key);
	return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

function trueField(m: YBlock, key: string): boolean | undefined {
	return m.get(key) === true ? true : undefined;
}

/** A peer's height in whole pixels, clamped to its range; one that is no finite number reads as none. */
function heightField(m: YBlock): number | undefined {
	const v = m.get('height');
	if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
	return Math.max(BLOCK_MIN_HEIGHT, Math.min(BLOCK_MAX_HEIGHT, Math.round(v)));
}

/** The shape a `lang` may have; anything a peer wrote outside it reads as none. */
const LANG_OK = /^[\w#+.-]{1,32}$/;

/** The block's one shared text under `html`. Every block is created with one; the creation path here
 * only repairs a peer's block that lacks it. */
function htmlOf(m: YBlock): Y.Text {
	const t = m.get('html');
	if (t instanceof Y.Text) return t;
	const fresh = new Y.Text();
	m.set('html', fresh);
	return fresh;
}

/** A block as another page's room writes it (D-022): type, depth, its stored text and its fields; no id, no pos. */
export interface BlockData {
	type: BlockType;
	indent: number;
	/** The shared text exactly as stored (inline HTML, or a code block's escaped text). */
	html: string;
	checked?: boolean;
	open?: boolean;
	toggle?: boolean;
	wrap?: boolean;
	lang?: string;
	mview?: DiagramView;
	icon?: string;
	color?: string;
	src?: string;
	name?: string;
	align?: string;
	page?: string;
	set?: string;
	size?: number;
	width?: number;
	height?: number;
	desc?: string;
	thumb?: string;
	table?: TableData;
	/** The column it stands in, only where the set holds two or more columns of its row (D-049). */
	col?: string;
	colw?: number;
}

export class PageModel {
	readonly doc: Y.Doc;
	private readonly blocksMap: YBlocks;
	private readonly titleText: Y.Text;
	private readonly pageMap: Y.Map<unknown>;
	/** The cell texts this tab changed (typed, pasted, re-added into), any of which may be a crossing cell's: dropped once
	 * the text is deleted, lost or with its row. */
	private readonly written = new Set<Y.Text>();
	/** The Yjs client ids this tab wrote under: Yjs draws a new one when it meets a peer using the same. */
	private readonly own = new Set<number>();
	private readonly readdedFns = new Set<(moves: readonly Readded[]) => void>();
	/** The events of the transaction whose `observe` callbacks run now, which `textDelta` reads. */
	private observed: ReadonlyArray<Y.YEvent<YBlocks>> = [];

	constructor(doc: Y.Doc) {
		this.doc = doc;
		this.blocksMap = doc.getMap('blocks');
		this.titleText = doc.getText('title');
		this.pageMap = doc.getMap('page');
		doc.on('afterTransaction', (tr) => this.repairCrossings(tr));
	}

	/**
	 * Call `fn` after each repair of crossing cells with what it moved; `PageUndo` credits the copies to the typing
	 * steps of the characters they replace. Returns the unsubscribe.
	 */
	onReadded(fn: (moves: readonly Readded[]) => void): () => void {
		this.readdedFns.add(fn);
		return () => this.readdedFns.delete(fn);
	}

	/** The blocks of the page, in page order. */
	blocks(): BlockView[] {
		return this.sorted().map((b) => this.view(b.id));
	}

	/** One block by id, or undefined (a removed block reads as absent, though its entry stays marked). */
	block(id: string): BlockView | undefined {
		return this.live(id) === undefined ? undefined : this.view(id);
	}

	/** The index of a block in page order, -1 when it is not in the page. */
	index(id: string): number {
		return this.sorted().findIndex((b) => b.id === id);
	}

	/** The index after the last block of the subtree of `id` (the block itself included), or -1. */
	subtreeEnd(id: string): number {
		const order = this.sorted();
		const i = order.findIndex((b) => b.id === id);
		return i < 0 ? -1 : subtreeEndOf(order, i);
	}

	/**
	 * The live blocks `ids` stand for, each with its whole subtree, in page order (an id inside another's
	 * subtree is taken once): their stored text and the fields `BlockView` reads, the depths less the first
	 * block's (offidia's `moveBlocksToPage`), never below 0. The `html` is the block's `Y.Text` as stored,
	 * read with `toString()` and never through the sanitiser; the other fields come from the validated view.
	 */
	blockData(ids: readonly string[]): BlockData[] {
		const entries = this.taken(ids);
		const places = placesOf(this.sorted());
		const kept = rowsKept(columnsOf(entries.map((entry) => withPlace(entry, places.get(entry.id)))), (row) => row);
		return entries.map((entry) => {
			const data = this.dataOf(entry.id, entry.indent);
			const place = kept.get(entry.id);
			if (place !== undefined) {
				data.col = `${place.row}/${place.key}`;
				if (place.share !== 1) data.colw = place.share;
			}
			return data;
		});
	}

	/** The ids of the blocks `blockData(ids)` answers, one for one and in its order. */
	blockIds(ids: readonly string[]): string[] {
		return this.taken(ids).map((entry) => entry.id);
	}

	title(): string {
		return this.titleText.toString();
	}

	setTitle(next: string): void {
		this.doc.transact(() => applyStringDiff(this.titleText, next), LOCAL);
	}

	/** The page's icon, or null: a string under `page.icon` that `drawableIcon` lets through. A peer's value
	 * that is no emoji and no icon value (control characters, plain words) reads as null, as anything that is
	 * not a non-empty string does: the head offers *Add icon* rather than drawing it. */
	icon(): string | null {
		const v = this.pageMap.get('icon');
		return typeof v === 'string' ? drawableIcon(v) : null;
	}

	/** Set the page's icon, trimmed; null or blank clears it. An icon longer than `ICON_MAX_BYTES` bytes of UTF-8,
	 * or one holding a control character, is refused — the tree's copy would drop it, and the page and the
	 * sidebar would disagree: nothing is written and the answer is false. One transaction with the `LOCAL`
	 * origin; setting the icon it already has writes nothing. */
	setIcon(icon: string | null): boolean {
		const trimmed = icon === null ? '' : icon.trim();
		const bytes = new TextEncoder().encode(trimmed).length;
		const control = /\p{Cc}/u.test(trimmed);
		if (bytes > ICON_MAX_BYTES || control) return false;
		// the state asked for is the state had: nothing to write, nothing to tell the peers
		const current = this.icon();
		if (trimmed === '' ? current === null : current === trimmed) return true;
		this.doc.transact(() => {
			if (trimmed === '') this.pageMap.delete('icon');
			else this.pageMap.set('icon', trimmed);
		}, LOCAL);
		return true;
	}

	/** Call `fn` after every transaction that changed the page's icon, a peer's included. Returns the unsubscribe. */
	observeIcon(fn: () => void): () => void {
		// `observe` (not deep): one event for the `page` map itself per transaction
		const handler = (event: Y.YEvent<Y.Map<unknown>>): void => {
			if ((event as Y.YMapEvent<Y.Map<unknown>>).changes.keys.has('icon')) fn();
		};
		this.pageMap.observe(handler);
		return () => this.pageMap.unobserve(handler);
	}

	/** The page's look (D-039): a field reads as set only when it holds one of offidia's values — `font` the string
	 * `serif` or `mono`, the cover what `coverOf` lets through, the others `true`; anything else a peer stored reads as
	 * absent, the default. A position reads only beside a picture cover, rounded and held to 0..100, and not at the
	 * middle. */
	look(): PageLook {
		const out: PageLook = {};
		const font = this.pageMap.get('font');
		if (font === 'serif' || font === 'mono') out.font = font;
		if (this.pageMap.get('smallText') === true) out.smallText = true;
		if (this.pageMap.get('fullWidth') === true) out.fullWidth = true;
		if (this.pageMap.get('locked') === true) out.locked = true;
		const cover = coverOf(this.pageMap.get('cover'));
		if (cover !== undefined) out.cover = cover;
		const pos = coverPosOf(this.pageMap.get('coverPos'));
		if (coverIsPicture(cover) && pos !== COVER_POS_DEFAULT) out.coverPos = pos;
		return out;
	}

	/** Change the look's fields `change` names, in one transaction with the `LOCAL` origin: one undo step. The default
	 * (`null`, `false`, the middle) is stored as an absent field; a field that already reads as asked is left as it is,
	 * and a change asking for nothing new writes nothing. A cover `coverOf` refuses writes nothing; a new cover, or none,
	 * drops the position, and a position is written only beside a picture cover, rounded and held to 0..100. */
	setLook(change: LookChange): void {
		const now = this.look();
		type Key = 'font' | 'smallText' | 'fullWidth' | 'cover' | 'coverPos';
		const writes: Array<[key: Key, value: string | number | true | null]> = [];
		if (change.font !== undefined && (now.font ?? null) !== change.font) writes.push(['font', change.font]);
		if (change.smallText !== undefined && (now.smallText === true) !== change.smallText) {
			writes.push(['smallText', change.smallText ? true : null]);
		}
		if (change.fullWidth !== undefined && (now.fullWidth === true) !== change.fullWidth) {
			writes.push(['fullWidth', change.fullWidth ? true : null]);
		}
		let cover = now.cover;
		const asked = change.cover === null ? null : coverOf(change.cover);
		if (change.cover !== undefined && asked !== undefined && asked !== (now.cover ?? null)) {
			cover = asked ?? undefined;
			writes.push(['cover', asked]);
			if (this.pageMap.has('coverPos')) writes.push(['coverPos', null]);
		}
		if (change.coverPos !== undefined && coverIsPicture(cover)) {
			const pos = change.coverPos === null ? COVER_POS_DEFAULT : coverPosOf(change.coverPos);
			const held = cover === now.cover ? (now.coverPos ?? COVER_POS_DEFAULT) : COVER_POS_DEFAULT;
			if (pos !== held) writes.push(['coverPos', pos === COVER_POS_DEFAULT ? null : pos]);
		}
		if (writes.length === 0) return;
		this.doc.transact(() => {
			for (const [key, value] of writes) {
				if (value === null) this.pageMap.delete(key);
				else this.pageMap.set(key, value);
			}
		}, LOCAL);
	}

	/** Lock or unlock the page (D-039), under the `LOCK` origin, which no undo manager tracks; unlocked is stored as an
	 * absent field. Asking for the state it already reads as writes nothing. */
	setLocked(locked: boolean): void {
		if ((this.look().locked === true) === locked) return;
		this.doc.transact(() => {
			if (locked) this.pageMap.set('locked', true);
			else this.pageMap.delete('locked');
		}, LOCK);
	}

	/** Call `fn` after every transaction that changed a field of the look, the cover or the lock, a peer's included.
	 * Returns the unsubscribe. */
	observeLook(fn: () => void): () => void {
		const handler = (event: Y.YEvent<Y.Map<unknown>>): void => {
			const keys = (event as Y.YMapEvent<Y.Map<unknown>>).changes.keys;
			if (LOOK_KEYS.some((key) => keys.has(key))) fn();
		};
		this.pageMap.observe(handler);
		return () => this.pageMap.unobserve(handler);
	}

	/** The names of the tags the page wears, by key (D-047): read from the page's own entries as `tagsOf` reads them, so
	 * a peer's value that is no string or cleans to nothing is no tag. */
	tags(): string[] {
		return tagsOf(this.pageMap.entries()).map((tag) => tag.name);
	}

	/** Put the tag `name` on, cleaned, as `tag:<key>`, in one transaction with the `LOCAL` origin: one undo step. False,
	 * nothing written: the name cleans to nothing, the page wears that tag already (in any case), or it wears
	 * `TAGS_PER_PAGE`. */
	addTag(name: string): boolean {
		const clean = tagClean(name);
		const key = clean.toLowerCase();
		if (key === '') return false;
		const worn = tagsOf(this.pageMap.entries());
		if (worn.length >= TAGS_PER_PAGE || worn.some((tag) => tag.key === key)) return false;
		this.doc.transact(() => this.pageMap.set(KEY_PREFIX + key, clean), LOCAL);
		return true;
	}

	/** Take the tag `name` off: every entry whose name keys as `name` does, in one transaction with the `LOCAL` origin.
	 * A tag the page does not wear writes nothing. */
	removeTag(name: string): void {
		const key = tagKey(name);
		if (key === '') return;
		const doomed: string[] = [];
		for (const [entry, value] of this.pageMap.entries()) {
			if (entry.startsWith(KEY_PREFIX) && typeof value === 'string' && tagKey(value) === key) doomed.push(entry);
		}
		if (doomed.length === 0) return;
		this.doc.transact(() => {
			for (const entry of doomed) this.pageMap.delete(entry);
		}, LOCAL);
	}

	/** Call `fn` after every transaction that changed an entry of the tags, a peer's included. Returns the unsubscribe. */
	observeTags(fn: () => void): () => void {
		const handler = (event: Y.YEvent<Y.Map<unknown>>): void => {
			const keys = (event as Y.YMapEvent<Y.Map<unknown>>).changes.keys;
			for (const key of keys.keys()) {
				if (key.startsWith(KEY_PREFIX)) {
					fn();
					return;
				}
			}
		};
		this.pageMap.observe(handler);
		return () => this.pageMap.unobserve(handler);
	}

	/**
	 * Insert `blocks` in order at the place given by `at`: before / after a block, or (with neither) at the
	 * end. An anchor that is not in the page inserts nothing. Returns the new ids, in page order.
	 * The blocks at depth 0 take the column `at.col` names, else the anchor's, else full width (D-049); at full width,
	 * the rows the blocks themselves hold (two or more columns of one row, as `col` reads among them) stay rows, each
	 * under a new name, and inside a column every block stands in that column.
	 */
	insert(at: Place, blocks: NewBlock[]): string[] {
		if (blocks.length === 0) return [];
		if (blocks.some((block) => block.type === 'table' && block.table !== undefined && !tableFits(block.table))) return [];
		const ids = blocks.map(() => crypto.randomUUID());
		let placed = false;
		this.doc.transact(() => {
			const order = this.placeable();
			const places = placesOf(order);
			let prev: string | null = null;
			let next: string | null = null;
			if (at.before !== undefined) {
				const i = order.findIndex((b) => b.id === at.before);
				if (i < 0) return;
				prev = i > 0 ? order[i - 1].pos : null;
				next = order[i].pos;
			} else if (at.after !== undefined) {
				const i = order.findIndex((b) => b.id === at.after);
				if (i < 0) return;
				prev = order[i].pos;
				next = i + 1 < order.length ? order[i + 1].pos : null;
			} else if (order.length > 0) {
				prev = order[order.length - 1].pos;
			}
			const positions = drawKeys(prev, next, blocks.length);
			const target = targetOf(at, places);
			const depths = blocks.map((nb) => clampIndent(nb.indent));
			const own =
				target === null
					? rowsKept(columnsOf(blocks.map((nb, k) => ({ id: ids[k], indent: depths[k], col: nb.col, colw: nb.colw }))), newName)
					: new Map<string, Placed>();
			blocks.forEach((nb, k) => {
				const m = this.createBlock(ids[k], nb, positions[k]);
				if (depths[k] === 0) writePlace(m, target ?? own.get(ids[k]) ?? null);
			});
			placed = true;
		}, LOCAL);
		return placed ? ids : [];
	}

	/** Remove blocks; the caller lists the subtree members it wants gone too. A removal marks the block map
	 * `deleted` and deletes nothing: undo takes the mark back, and text a peer typed into the block in the
	 * meantime comes back with it. */
	remove(ids: string[]): void {
		this.doc.transact(() => {
			for (const id of ids) {
				const m = this.live(id); // naming an absent or already-removed block is a no-op
				if (m !== undefined) m.set('deleted', true);
			}
		}, LOCAL);
	}

	/**
	 * Place the listed blocks at `at` (before / after a block, or at the end), keeping their relative order,
	 * and shift each one's `indent` by `indentDelta`. Only `pos`, `indent` and the column are rewritten, so concurrent
	 * typing in a moved block survives the move. The anchor must be in the page and not among the moved ids.
	 * Each block landing at depth 0 takes the column `at.col` names, else the anchor's, else full width (D-049); at
	 * full width, blocks of a row the moved set holds two or more columns of keep their columns, under a new name
	 * while a block left behind still stands in that row.
	 */
	move(ids: string[], at: Place, indentDelta = 0): void {
		this.doc.transact(() => {
			const moving = new Set(ids);
			const order = this.placeable();
			const places = placesOf(order);
			const chunk = order.filter((b) => moving.has(b.id)); // their current order, not the caller's
			if (chunk.length === 0) return;
			const rest = order.filter((b) => !moving.has(b.id));
			let prev: string | null;
			let next: string | null;
			if (at.before !== undefined) {
				const i = rest.findIndex((b) => b.id === at.before);
				if (i < 0) return;
				prev = i > 0 ? rest[i - 1].pos : null;
				next = rest[i].pos;
			} else if (at.after !== undefined) {
				const i = rest.findIndex((b) => b.id === at.after);
				if (i < 0) return;
				prev = rest[i].pos;
				next = i + 1 < rest.length ? rest[i + 1].pos : null;
			} else {
				prev = rest.length > 0 ? rest[rest.length - 1].pos : null;
				next = null;
			}
			const positions = drawKeys(prev, next, chunk.length);
			const depths = chunk.map((b) => clampIndent(b.indent + indentDelta));
			const target = targetOf(at, places);
			let own = new Map<string, Placed>();
			if (target === null) {
				// a block left behind in a row the set takes columns of: the moved ones form a row of their own
				const stays = new Set(rest.map((b) => places.get(b.id)?.row));
				const landed = chunk.map((b, k) => withPlace({ id: b.id, indent: depths[k] }, places.get(b.id)));
				own = rowsKept(columnsOf(landed), (row) => (stays.has(row) ? newName() : row));
			}
			chunk.forEach((b, k) => {
				const m = this.blocksMap.get(b.id);
				if (!(m instanceof Y.Map)) return;
				m.set('pos', positions[k]);
				if (indentDelta !== 0) {
					const n = depths[k];
					if (n > 0) m.set('indent', n);
					else m.delete('indent');
				}
				if (depths[k] === 0) writePlace(m, target ?? own.get(b.id) ?? null);
			});
		}, LOCAL);
	}

	/**
	 * Give the columns of row `row` their shares of the width, by column key (D-049), in one transaction: every depth-0
	 * block read in such a column carries the share, a share of 1 as no field. A share outside 0.1 to 10 is skipped.
	 */
	setShares(row: string, shares: Readonly<Record<string, number>>): void {
		this.doc.transact(() => {
			const order = this.sorted();
			const places = placesOf(order);
			for (const b of order) {
				const place = places.get(b.id);
				if (b.indent !== 0 || place == null || place.row !== row || !Object.hasOwn(shares, place.key)) continue;
				const share = validShare(shares[place.key]);
				const m = this.blocksMap.get(b.id);
				if (share === undefined || !(m instanceof Y.Map)) continue;
				writePlace(m, { ...place, share });
			}
		}, LOCAL);
	}

	/**
	 * Make a new column at `at` of `what` (D-049), in one transaction with the `LOCAL` origin: one undo step. The blocks
	 * come to depth 0, the first of them, the rest keeping their depths relative to it; those at depth 0 stand in a
	 * column of a new name, of share 1. In a row, the new column stands in page order right before the first block
	 * (`left`) or right after the last block (`right`) of the column `beside` stands in, in that very row however many
	 * rows share its name; beside a full-width block at depth 0, that block and its subtree, and the new blocks on `side`
	 * of them, become a row of two under a new name. Only `pos`, `indent`, `col` and `colw` are written on blocks that
	 * stood in the page, so text a peer types in them survives.
	 * Nothing is written and `[]` is answered when `beside` is gone or among the moved blocks, or stands deeper at full
	 * width; when its row would stand with more than five columns after the move; when the moved blocks stand in two or
	 * more columns of one row; and when the page would read as it does. Otherwise the ids placed, in page order.
	 */
	newColumn(at: ColumnPlace, what: ColumnContent): string[] {
		const inserting = 'insert' in what;
		if (inserting && what.insert.length === 0) return [];
		const unfit = (nb: NewBlock): boolean => nb.type === 'table' && nb.table !== undefined && !tableFits(nb.table);
		if (inserting && what.insert.some(unfit)) return [];
		let placed: string[] = [];
		this.doc.transact(() => {
			const order = this.placeable();
			const moving = new Set(inserting ? [] : what.move);
			const carried = order.filter((b) => moving.has(b.id));
			if (!inserting && (carried.length === 0 || holdsRow(order, moving))) return;
			const rest = order.filter((b) => !moving.has(b.id));
			const spot = columnSpot(rest, at);
			if (spot === undefined) return;
			const ids = inserting ? what.insert.map(() => crypto.randomUUID()) : carried.map((b) => b.id);
			const given = inserting ? what.insert.map((nb) => clampIndent(nb.indent)) : carried.map((b) => b.indent);
			const depths = given.map((d) => Math.max(0, d - given[0]));
			// the page as it would read: the blocks landed in the new column, the block joining it in its row
			const col = `${spot.place.row}/${spot.place.key}`;
			const landed = ids.map((id, k): OrderedBlock => ({ id, pos: '', indent: depths[k], col: depths[k] === 0 ? col : undefined }));
			const joins = spot.joins;
			const joined = (b: OrderedBlock): OrderedBlock =>
				joins === undefined || b.id !== joins.id ? b : { ...b, col: `${joins.place.row}/${joins.place.key}`, colw: undefined };
			const next = [...rest.slice(0, spot.index), ...landed, ...rest.slice(spot.index)].map(joined);
			if (!inserting && sameReading(order, next)) return;
			const prev = spot.index > 0 ? rest[spot.index - 1].pos : null;
			const after = spot.index < rest.length ? rest[spot.index].pos : null;
			const positions = drawKeys(prev, after, ids.length);
			if (joins !== undefined) {
				const m = this.blocksMap.get(joins.id);
				if (m instanceof Y.Map) writePlace(m, joins.place);
			}
			ids.forEach((id, k) => {
				let m: YBlock | undefined;
				if (inserting) {
					m = this.createBlock(id, { ...what.insert[k], indent: depths[k] }, positions[k]);
				} else {
					const found = this.blocksMap.get(id);
					if (!(found instanceof Y.Map)) return;
					m = found;
					m.set('pos', positions[k]);
					if (depths[k] !== carried[k].indent) {
						if (depths[k] > 0) m.set('indent', depths[k]);
						else m.delete('indent');
					}
				}
				if (depths[k] === 0) writePlace(m, spot.place);
			});
			placed = ids;
		}, LOCAL);
		return placed;
	}

	/**
	 * The new text of a block: the inline HTML for a rich block (sanitised first), the plain text for a
	 * code block or an equation, which is stored in the same tagless rich form the sanitiser writes. Applied to the
	 * block's one shared text as the difference from the current string, so a concurrent edit in the
	 * same block merges by character.
	 */
	setText(id: string, next: string): void {
		this.doc.transact(() => {
			const m = this.live(id);
			if (m === undefined) return;
			const y = htmlOf(m);
			if (!PLAIN_TYPES.has(blockType(m))) {
				applyStringDiff(y, sanitizeInline(next));
				return;
			}
			// A code block can hold tags a peer's concurrent bold, or a trip through a non-text type, left in
			// it: stripped one by one first, so the diff below spans only what was typed.
			this.stripFormatting(y);
			applyStringDiff(y, textToHtml(next));
		}, LOCAL);
	}

	/**
	 * Set plain fields of a block (`html` and `text` go through `setText`; a type change goes through
	 * `convert`). A value of undefined, false, 0 or the empty string deletes the key, leaving the default.
	 * A `col` or `colw` that `validCol` or `validShare` refuses, and a share of 1, delete the key; an indent that brings
	 * the block to depth 0 writes the column it stood in, as an outdent does (D-049).
	 */
	set(id: string, fields: Partial<Omit<BlockView, 'id' | 'pos' | 'html' | 'text' | 'type' | 'table'>>): void {
		this.doc.transact(() => {
			const m = this.live(id);
			if (m === undefined) return;
			const before = indentOf(m);
			const place = before > 0 && 'indent' in fields ? placesOf(this.sorted()).get(id) : undefined;
			for (const [key, value] of Object.entries(fields)) {
				if (key === 'col' || key === 'colw') {
					const valid = key === 'col' ? validCol(value) : validShare(value);
					if (valid !== undefined && valid !== 1) m.set(key, valid);
					else m.delete(key);
				} else if (value === undefined || value === false || value === 0 || value === '') {
					m.delete(key);
				} else if (key === 'color') {
					const color = validColor(value);
					if (color !== undefined) m.set('color', color);
					else m.delete('color');
				} else if (key === 'indent') {
					const n = Math.max(0, Math.min(MAX_INDENT, Math.floor(Number(value))));
					if (n > 0) m.set('indent', n);
					else m.delete('indent');
				} else {
					m.set(key, value);
				}
			}
			const reachedTop = before > 0 && indentOf(m) === 0 && !('col' in fields);
			if (reachedTop) writePlace(m, place ?? null);
		}, LOCAL);
	}

	/** Run a change on a live table in one LOCAL transaction; false for an absent or non-table block. */
	editTable(id: string, change: (table: TableEdit) => void): boolean {
		const block = this.live(id);
		if (block === undefined || blockType(block) !== 'table') return false;
		this.doc.transact(() => change(new TableEdit(block)), LOCAL);
		return true;
	}

	/**
	 * Makes the missing cell (`row`, `col`) of the live table `id` — the crossing of a row and a column added at once —
	 * as an empty `Y.Text`, in a transaction of its own with the `CROSSING` origin. Should a peer's concurrent making of
	 * the same cell win, the characters typed here are added after the winner's (`repairCrossings`). Answers whether the
	 * cell exists now: `false` for a table, row or column that is not live. Call it outside any open transaction —
	 * inside one, the making joins that transaction and its origin.
	 */
	makeCell(id: string, row: string, col: string): boolean {
		const cells = this.liveCells(id, row, col);
		if (cells === undefined) return false;
		if (cells.get(col) instanceof Y.Text) return true;
		this.doc.transact(() => cells.set(col, new Y.Text()), CROSSING);
		return cells.get(col) instanceof Y.Text;
	}

	/** Make the cell if missing, then apply sanitised HTML as a character diff in one LOCAL transaction.
	 * The caller must be outside an open transaction when the cell is missing. */
	setCell(id: string, row: string, col: string, next: string): void {
		const exists = this.makeCell(id, row, col);
		if (!exists) return;
		this.doc.transact(() => {
			const text = this.liveCells(id, row, col)?.get(col);
			if (text instanceof Y.Text) applyStringDiff(text, sanitizeInline(next));
		}, LOCAL);
	}

	/** The stored inline HTML of the cell (`row`, `col`) of the live table `id`, read with `toString()` and never
	 * through the sanitiser: `''` for a cell not made yet (the crossing of a row and a column added at once);
	 * undefined when the table, the row or the column is not live. */
	cell(id: string, row: string, col: string): string | undefined {
		const cells = this.liveCells(id, row, col);
		if (cells === undefined) return undefined;
		const text = cells.get(col);
		return text instanceof Y.Text ? text.toString() : '';
	}

	/**
	 * Fill block `id`, an empty `type` block, with an upload: `src`, and `name` and `size` when given (a `size` only
	 * when it is a finite positive number, the only one the block reads), in one transaction with the `UPLOADED`
	 * origin. `gone`, nothing written: the block is absent (removed, undone, never there) or no longer of `type`, or
	 * `src` is one `mediaUrl` refuses, which no block could show — the caller says the upload is not on the page.
	 * `taken`, nothing written: it holds a `src` already — a peer's, never overwritten.
	 */
	attachAsset(
		id: string,
		type: 'image' | 'file' | 'video' | 'audio' | 'pdf',
		fields: { src: string; name?: string; size?: number }
	): AttachResult {
		let result: AttachResult = 'gone';
		const shown = mediaUrl(fields.src) !== undefined;
		if (!shown) return result;
		this.doc.transact(() => {
			const m = this.live(id);
			if (m === undefined) return;
			const kind = blockType(m);
			if (kind !== type) return;
			const held = strField(m, 'src');
			if (held !== undefined) {
				result = 'taken';
				return;
			}
			m.set('src', fields.src);
			if (fields.name !== undefined) m.set('name', fields.name);
			const size = fields.size;
			if (size !== undefined && Number.isFinite(size) && size > 0) m.set('size', size);
			result = 'written';
		}, UPLOADED);
		return result;
	}

	/**
	 * Change the type of a block, offidia's `convertBlock` (edit-block-ops.js:7-30) without columns:
	 * rich to rich writes nothing; going to code only deletes the formatting tags around the text, and
	 * coming back from code writes nothing because a code block's text is stored in that same tagless
	 * form; the old type's fields are dropped; a callout gets `💡`; a toggle starts open;
	 * toggle-headings keep `toggle` and `open` between heading types. The text is the block's one
	 * shared `Y.Text`, carried through every type change and never deleted, so typing that lands at the
	 * same moment merges and two people changing the same block at once delete the same tags; going to
	 * or from a non-text type writes no text and simply keeps the one it has out of sight.
	 */
	convert(id: string, type: BlockType): void {
		this.doc.transact(() => {
			const m = this.live(id);
			if (m === undefined) return;
			const from = blockType(m);
			// a table and a database block are turned into nothing, and nothing into them (D-031, D-056)
			const turnless = from === 'table' || type === 'table' || from === 'database' || type === 'database';
			if (turnless) return;
			// A change to the type it already has changes nothing — its fields (a code block's `lang`) stay.
			if (from === type) return;
			const isToggle = from === 'toggle' || (m.get('toggle') === true && isHeading(from));
			const wasOpen = m.get('open') === true;
			const keepToggle = isToggle && isHeading(from) && isHeading(type);
			for (const k of CONVERTED_FIELDS) m.delete(k);
			m.set('type', type);
			if (keepToggle) {
				m.set('toggle', true);
				if (wasOpen) m.set('open', true);
			}
			// Into a plain text from anything: a block that went rich → divider still holds its tags.
			if (PLAIN_TYPES.has(type)) this.stripFormatting(htmlOf(m));
			if (type === 'callout') m.set('icon', '💡');
			if (type === 'toggle') m.set('open', true);
		}, LOCAL);
	}

	/** Shows a file block as a player or a player as a file (D-041): the type alone changes, in one transaction, between
	 * `file`, `video`, `audio` and `pdf`; the file, its name and size and the caption stay, a PDF's `height` goes with
	 * the PDF. Answers whether it wrote: false for a block that is not live, is none of the four, or already has `type`. */
	showAs(id: string, type: 'file' | 'video' | 'audio' | 'pdf'): boolean {
		let written = false;
		this.doc.transact(() => {
			const m = this.live(id);
			if (m === undefined) return;
			const from = blockType(m);
			const shown = from === 'file' || from === 'video' || from === 'audio' || from === 'pdf';
			if (!shown || from === type) return;
			m.set('type', type);
			if (type !== 'pdf') m.delete('height');
			written = true;
		}, LOCAL);
		return written;
	}

	/** Fills bookmark `id` with what the server read of its page (D-042, D-043), in one transaction with the `UPLOADED`
	 * origin, which no undo tracks: the bookmark's making was the step. Only while the block is a live bookmark whose
	 * `src` is still `src`, and only the fields still empty: the title (`name`), `desc`, and the picture and icon, each
	 * written only when it is an uploaded file's address. Answers whether it wrote anything. */
	fillPreview(id: string, src: string, fields: { name?: string; desc?: string; thumb?: string; icon?: string }): boolean {
		let written = false;
		this.doc.transact(() => {
			const m = this.live(id);
			if (m === undefined || blockType(m) !== 'bookmark' || m.get('src') !== src) return;
			const put = (key: 'name' | 'desc' | 'thumb' | 'icon', value: string | undefined): void => {
				if (value === undefined || value === '' || strField(m, key) !== undefined) return;
				m.set(key, value);
				written = true;
			};
			put('name', fields.name);
			put('desc', fields.desc?.slice(0, BLOCK_DESC_MAX));
			put('thumb', assetIdOf(fields.thumb) === undefined ? undefined : fields.thumb);
			put('icon', assetIdOf(fields.icon) === undefined ? undefined : fields.icon);
		}, UPLOADED);
		return written;
	}

	/** Turns a bookmark into an embed or an embed into a bookmark (D-043): the type changes in one transaction, the
	 * address and the caption stay; a bookmark's title, description, picture and icon go with it, as an embed's
	 * height goes with the embed. Answers whether it wrote: false for a block that is not live, is neither, or already
	 * has `type`. */
	turnLink(id: string, type: 'bookmark' | 'embed'): boolean {
		let written = false;
		this.doc.transact(() => {
			const m = this.live(id);
			if (m === undefined) return;
			const from = blockType(m);
			if ((from !== 'bookmark' && from !== 'embed') || from === type) return;
			m.set('type', type);
			for (const key of ['name', 'desc', 'thumb', 'icon', 'height']) m.delete(key);
			written = true;
		}, LOCAL);
		return written;
	}

	/** Whether the block may be indented (`delta` 1) or outdented (-1), offidia's `canShift`
	 * (edit-block-ops.js:41-52) without columns: indent only to at most the previous block's depth plus one,
	 * at most `MAX_INDENT`; outdent only while indented. */
	canShift(id: string, delta: 1 | -1): boolean {
		const order = this.sorted();
		const i = order.findIndex((b) => b.id === id);
		if (i < 0) return false;
		const cur = order[i].indent;
		if (delta < 0) return cur > 0;
		if (!(i > 0 && cur < MAX_INDENT && cur <= order[i - 1].indent)) return false;
		if (cur > 0) return true;
		// a depth-0 block indented would stand where the block before it stands: never into another column or row
		const places = placesOf(order);
		return samePlace(places.get(id) ?? null, places.get(order[i - 1].id) ?? null);
	}

	/** Indent or outdent a block and its whole subtree, when `canShift` allows it (offidia's `shiftIndent`,
	 * edit-block-ops.js:53-59). A block brought to depth 0 takes the column of the depth-0 block it stood under. */
	shiftIndent(id: string, delta: 1 | -1): void {
		this.doc.transact(() => {
			if (!this.canShift(id, delta)) return;
			const order = this.sorted();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return;
			const places = placesOf(order);
			for (const member of order.slice(i, subtreeEndOf(order, i))) {
				const m = this.blocksMap.get(member.id);
				if (!m) continue;
				const n = Math.max(0, Math.min(MAX_INDENT, member.indent + delta));
				if (n > 0) m.set('indent', n);
				else m.delete('indent');
				if (n === 0 && member.indent > 0) writePlace(m, places.get(member.id) ?? null);
			}
		}, LOCAL);
	}

	/**
	 * Copy a block with its subtree just after it, with fresh ids; returns the id of the copied block
	 * ('' when there is nothing to copy). Text is copied character by character (offidia's
	 * `duplicateBlock`, edit-block-ops.js:60-65), and only the block's known fields travel: a shared
	 * type a peer put under some key stays with the block it belongs to.
	 */
	duplicate(id: string): string {
		let copyId = '';
		this.doc.transact(() => {
			const order = this.placeable();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return;
			const end = subtreeEndOf(order, i);
			const members = order.slice(i, end);
			const prevPos = order[end - 1].pos;
			const nextPos = end < order.length ? order[end].pos : null;
			const positions = drawKeys(prevPos, nextPos, members.length);
			const place = placesOf(order).get(id) ?? null;
			copyId = crypto.randomUUID();
			members.forEach((member, k) => {
				const src = this.blocksMap.get(member.id);
				if (!src) return;
				const fresh = new Y.Map<unknown>();
				this.blocksMap.set(k === 0 ? copyId : crypto.randomUUID(), fresh);
				// the copy starts alive and somewhere else: only the known fields travel, `pos` as the
				// fresh key drawn for it and the text as its own new `Y.Text`
				for (const key of COPY_KEYS) {
					if (key === 'pos') {
						fresh.set('pos', positions[k]);
						continue;
					}
					const v = src.get(key);
					if (key === 'html') {
						// always a text of its own, empty when a peer's source had none: two people typing into
						// the copy must share one `Y.Text`, never create one each
						// and without the page's comment marks: a thread stands in one place (D-035)
						fresh.set(key, new Y.Text(v instanceof Y.Text ? filterMarks(v.toString()) : ''));
					} else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
						fresh.set(key, v);
					}
				}
				if (blockType(src) === 'table') copyTable(src, fresh);
				// the copy stands in the column its block is read in, whatever that one names
				if (k === 0 && member.indent === 0) writePlace(fresh, place);
			});
		}, LOCAL);
		return copyId;
	}

	/**
	 * Move a block and its subtree one row up or down, past the neighbour block with its whole subtree
	 * (offidia's `moveBlockBy` / `moveChunk`, edit-block-ops.js:76-94); at an edge, nothing happens. A block at depth 0
	 * takes the column of the neighbour it passes (D-049): it walks page order, into and out of columns. A full-width
	 * block moved into a row of columns stays where it stands in page order: moved up it joins the row's last column, at
	 * its bottom, moved down the first one, at its top.
	 */
	moveBy(id: string, delta: 1 | -1): void {
		this.doc.transact(() => {
			const order = this.placeable();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return;
			const ind = order[i].indent;
			const end = subtreeEndOf(order, i);
			const chunk = order.slice(i, end).map((b) => b.id);
			const places = placesOf(order);
			// a full-width block whose neighbour stands in a row enters it without passing anything
			const enters = (next: string): boolean => ind === 0 && places.get(id) == null && places.get(next) != null;
			let passed: string;
			if (delta < 0) {
				// the row above: the nearest preceding block at the chunk's depth or shallower
				let j = i - 1;
				while (j >= 0 && order[j].indent > ind) j--;
				if (j < 0) return;
				passed = order[j].id;
				if (!enters(passed)) this.reposition(chunk, j > 0 ? order[j - 1].pos : null, order[j].pos);
			} else {
				// the row below: the block after the subtree, and its whole subtree too
				if (end >= order.length) return;
				passed = order[end].id;
				if (!enters(passed)) {
					const nEnd = subtreeEndOf(order, end);
					this.reposition(chunk, order[nEnd - 1].pos, nEnd < order.length ? order[nEnd].pos : null);
				}
			}
			const head = this.blocksMap.get(id);
			if (ind === 0 && head instanceof Y.Map) writePlace(head, places.get(passed) ?? null);
		}, LOCAL);
	}

	/**
	 * Call `fn` after every transaction that changed blocks, with the ids of the blocks that changed (added,
	 * removed, any field or text) and the transaction's origin. Title changes are not reported. Returns the
	 * unsubscribe.
	 */
	observe(fn: (changedIds: Set<string>, origin: unknown) => void): () => void {
		const handler = (events: Array<Y.YEvent<YBlocks>>): void => {
			if (events.length === 0) return;
			const changed = new Set<string>();
			for (const ev of events) {
				if (ev.target === this.blocksMap) {
					for (const key of (ev as Y.YMapEvent<YBlocks>).changes.keys.keys()) changed.add(key);
					continue;
				}
				const id = this.blockIdOf(ev.target);
				if (id !== undefined) changed.add(id);
			}
			if (changed.size === 0) return;
			const outer = this.observed;
			this.observed = events;
			try {
				fn(changed, events[0].transaction.origin);
			} finally {
				this.observed = outer;
			}
		};
		this.blocksMap.observeDeep(handler);
		return () => this.blocksMap.unobserveDeep(handler);
	}

	/** Inside an `observe` callback: what its transaction did to block `id`'s text, or to its cell (`row`, `col`), as
	 * Yjs reports it; undefined when it left that text alone, and outside a callback. */
	textDelta(id: string, cell?: [row: string, col: string]): TextDelta | undefined {
		const text = cell === undefined ? this.live(id)?.get('html') : this.liveCells(id, ...cell)?.get(cell[1]);
		const event = this.observed.find((ev) => ev.target === text);
		return event instanceof Y.YTextEvent ? event.delta : undefined;
	}

	// ---- internals ---------------------------------------------------------------------

	/**
	 * The repair of crossing cells (D-031), after every transaction. Two or more people making one crossing cell at once
	 * each set a `Y.Text` under its column; Yjs keeps one and deletes the others with everything typed into them. Every
	 * character has exactly one re-adder, the client whose Yjs id it carries: each tab watches every cell text it
	 * changed and, when one is deleted while its row stands, adds the characters of its own that this very transaction
	 * deleted after the text that now stands there — never anyone else's, so no character comes back twice, and a copy
	 * that loses again is re-added again by the same tab. Where several wrote into the lost text, a tag comes back only
	 * from the tab that typed it whole (`ownMarkup`): the words lose a formatting, never a letter. Which cell texts can
	 * lose is not written anywhere (a crossing text and one made with its row look alike), so every changed cell text is
	 * watched, and for as long as it stands: a peer offline since before the making can send its own at any time.
	 */
	private repairCrossings(tr: Y.Transaction): void {
		if (tr.local) {
			let wrote = false;
			for (const type of tr.changed.keys()) {
				if (!(type instanceof Y.Text) || !isCellText(type)) continue;
				this.written.add(type);
				wrote = true;
			}
			if (wrote) this.own.add(tr.doc.clientID);
		}
		// a lost text is a deleted one: a transaction that deleted nothing lost nothing
		if (tr.deleteSet.clients.size === 0) return;
		const lost: Array<{ cells: Y.Map<unknown>; col: string; chars: string; from: Readded['from'] }> = [];
		for (const text of this.written) {
			const item = text._item;
			if (item === null || !item.deleted) continue;
			this.written.delete(text);
			const cells = item.parent;
			const col = item.parentSub;
			// a row, column or table whose adding was undone took its cells along: nothing would show them, and a text put
			// under a column that is gone would stand in the way of the redo
			if (!(cells instanceof Y.Map) || cells._item?.deleted === true || col === null || !hasColumn(cells, col)) continue;
			const mine = this.ownDeleted(text, tr.deleteSet);
			if (mine.chars !== '') lost.push({ cells, col, ...mine });
		}
		if (lost.length === 0) return;
		const moves: Readded[] = [];
		this.doc.transact(() => {
			for (const entry of lost) {
				const held = entry.cells.get(entry.col);
				const text = held instanceof Y.Text ? held : new Y.Text();
				if (text !== held) entry.cells.set(entry.col, text);
				const client = this.doc.clientID;
				const clock = Y.getState(this.doc.store, client);
				text.insert(text.length, entry.chars);
				this.written.add(text);
				this.own.add(client);
				moves.push({ from: entry.from, client, clock });
			}
		}, CROSSING);
		for (const fn of this.readdedFns) fn(moves);
	}

	/** What this tab puts back of `text`, of which `deleted` holds what stood in it until now: the characters
	 * `ownMarkup` gives to the ones carrying this tab's client ids, in text order, with their ids. Read before Yjs collects
	 * the deleted content, which it does only once the transaction's handlers ran. */
	private ownDeleted(text: Y.Text, deleted: Y.Transaction['deleteSet']): { chars: string; from: Readded['from'] } {
		let html = '';
		const ids: Y.ID[] = [];
		for (let item = text._start; item !== null; item = item.right) {
			if (!(item.content instanceof Y.ContentString) || !Y.isDeleted(deleted, item.id)) continue;
			html += item.content.str;
			for (let k = 0; k < item.length; k++) ids.push(Y.createID(item.id.client, item.id.clock + k));
		}
		const keep = ownMarkup(html, ids.map((one) => this.own.has(one.client)));
		let chars = '';
		const from: Array<{ client: number; clock: number; len: number }> = [];
		ids.forEach(({ client, clock }, k) => {
			if (!keep[k]) return;
			chars += html.charAt(k);
			const last = from.at(-1);
			if (last !== undefined && last.client === client && last.clock + last.len === clock) last.len++;
			else from.push({ client, clock, len: 1 });
		});
		return { chars, from };
	}

	/** The live block's map, or undefined: no entry, an entry that is not a block, or a removed (marked)
	 * one. Every mutation names its block through this, so a mutation naming a removed block is a no-op. */
	private live(id: string): YBlock | undefined {
		const m = this.blocksMap.get(id);
		if (!(m instanceof Y.Map)) return undefined;
		if (m.get('deleted') === true) return undefined;
		return m;
	}

	private liveCells(id: string, row: string, col: string): Y.Map<unknown> | undefined {
		const block = this.live(id);
		if (block === undefined || blockType(block) !== 'table') return undefined;
		const rows = block.get('rows'), cols = block.get('cols');
		if (!(rows instanceof Y.Map) || !(cols instanceof Y.Map)) return undefined;
		const r = rows.get(row), c = cols.get(col);
		if (!(r instanceof Y.Map) || !(c instanceof Y.Map) || r.get('deleted') === true || c.get('deleted') === true) return undefined;
		const cells = r.get('cells');
		return cells instanceof Y.Map ? cells : undefined;
	}

	private sorted(): OrderedBlock[] {
		const out: OrderedBlock[] = [];
		this.blocksMap.forEach((m, id) => {
			if (!(m instanceof Y.Map)) return; // a peer's entry that is not a block
			if (m.get('deleted') === true) return; // removed: absent to everything
			out.push({
				id,
				pos: typeof m.get('pos') === 'string' ? (m.get('pos') as string) : '',
				indent: indentOf(m),
				col: validCol(m.get('col')),
				colw: validShare(m.get('colw'))
			});
		});
		out.sort(byPos);
		return out;
	}

	/**
	 * The page order, after giving every block a position something can be placed next to. Invalid keys —
	 * not valid fractional keys, so a peer's data or a repaired key — are re-keyed **in place**: each run
	 * of consecutive invalid entries in the sorted order gets the keys between the valid keys it sits
	 * between, so it keeps its spot. Twins — one key two blocks share — are re-keyed in their `(pos, id)`
	 * order between their distinct neighbours. Both draws are deterministic, the same keys on every
	 * client, so two clients doing it at once agree. Runs inside the caller's transaction.
	 */
	private placeable(): OrderedBlock[] {
		return rekeyed(this.sorted(), (id, pos) => this.blocksMap.get(id)?.set('pos', pos));
	}

	/** The blocks `blockData(ids)` takes, in page order, each with its depth less the first block's, never below 0. */
	private taken(ids: readonly string[]): Array<{ id: string; indent: number }> {
		const chosen = new Set(ids);
		const order = this.sorted();
		const out: Array<{ id: string; indent: number }> = [];
		let covered = 0;
		let base = 0;
		order.forEach((entry, i) => {
			const inside = i < covered; // a member of a head already taken: emitted once, at its place
			if (!inside && !chosen.has(entry.id)) return;
			if (!inside) {
				if (out.length === 0) base = entry.indent;
				covered = subtreeEndOf(order, i);
			}
			out.push({ id: entry.id, indent: Math.max(0, entry.indent - base) });
		});
		return out;
	}

	/** One live block as another page's room takes it: its `Y.Text` verbatim, and every defined field of the
	 * validated view. Runs for `blockData`, where the block is live by construction. */
	private dataOf(id: string, indent: number): BlockData {
		const m = this.blocksMap.get(id);
		const html = m instanceof Y.Map ? m.get('html') : undefined;
		const view = this.view(id);
		const data: BlockData = {
			type: view.type,
			indent,
			html: html instanceof Y.Text ? html.toString() : ''
		};
		for (const key of ['checked', 'open', 'toggle', 'wrap'] as const) {
			const v = view[key];
			if (v !== undefined) data[key] = v;
		}
		for (const key of ['lang', 'icon', 'color', 'src', 'name', 'align', 'page', 'desc', 'thumb'] as const) {
			const v = view[key];
			if (v !== undefined) data[key] = v;
		}
		if (view.mview !== undefined) data.mview = view.mview;
		if (view.set !== undefined) data.set = view.set;
		for (const key of ['size', 'width', 'height'] as const) {
			const v = view[key];
			if (v !== undefined) data[key] = v;
		}
		if (view.type === 'table' && view.table !== undefined) data.table = tableData(view.table);
		return data;
	}

	private view(id: string): BlockView {
		const m = this.blocksMap.get(id);
		if (!(m instanceof Y.Map)) return { id, type: 'p', pos: '', indent: 0 };
		const type = blockType(m);
		const view: BlockView = {
			id,
			type,
			pos: strField(m, 'pos') ?? '',
			indent: indentOf(m)
		};
		if (type === 'table') view.table = readTable(m);
		// the one shared text, read through the type: HTML for a rich block and for a captioned one
		// (D-026), plain text for a code one and an equation, hidden for a type that carries no text
		const html = m.get('html');
		if (html instanceof Y.Text) {
			if (TEXT_TYPES.has(type) || CAPTIONED.has(type)) view.html = html.toString();
			else if (PLAIN_TYPES.has(type)) view.text = htmlToText(html.toString());
		}
		const align = strField(m, 'align');
		for (const key of ['checked', 'open', 'toggle', 'wrap'] as const) {
			const v = trueField(m, key);
			if (v !== undefined) view[key] = v;
		}
		const color = validColor(m.get('color'));
		if (color !== undefined) view.color = color;
		const lang = strField(m, 'lang');
		if (lang !== undefined && LANG_OK.test(lang)) view.lang = lang;
		const mview = mviewOf(m.get('mview'));
		if (mview !== undefined) view.mview = mview;
		const set = viewSetOf(m.get('set'));
		if (set !== undefined) view.set = set;
		for (const key of ['icon', 'src', 'name', 'page'] as const) {
			const v = strField(m, key);
			if (v !== undefined) view[key] = v;
		}
		for (const key of ['size', 'width'] as const) {
			const v = numField(m, key);
			if (v !== undefined) view[key] = v;
		}
		const height = heightField(m);
		if (height !== undefined) view.height = height;
		const desc = strField(m, 'desc');
		if (desc !== undefined) view.desc = desc.slice(0, BLOCK_DESC_MAX);
		const thumb = strField(m, 'thumb');
		if (assetIdOf(thumb) !== undefined) view.thumb = thumb;
		if (align === 'left' || align === 'right') view.align = align;
		const col = validCol(m.get('col'));
		if (col !== undefined) view.col = col;
		const colw = validShare(m.get('colw'));
		if (colw !== undefined) view.colw = colw;
		return view;
	}

	/** Turn the rich text of `y` into the stored form of a code block by deleting every formatting tag —
	 * each one its own delete, from the last to the first, so a peer converting the same block at once
	 * deletes the very same ranges and a typist's characters only move around the deletes. Two things a
	 * tag walk cannot write: a peer's embed, whose presence the string does not show and whose indexes
	 * the string cannot name, and entities outside the canonical set the serializer writes; both go
	 * through one whole-string diff instead. Runs inside the caller's transaction. */
	private stripFormatting(y: Y.Text): void {
		const cur = y.toString();
		if (y.length !== cur.length) {
			applyStringDiff(y, textToHtml(htmlToText(cur)));
			return;
		}
		const tags: Array<[number, number]> = [];
		let i = 0;
		while (i < cur.length) {
			if (cur[i] !== '<') {
				i++;
				continue;
			}
			const end = tagEnd(cur, i);
			if (!/^<br[\s/>]/i.test(cur.slice(i, end))) tags.push([i, end]);
			i = end;
		}
		for (let k = tags.length - 1; k >= 0; k--) {
			const [start, end] = tags[k];
			y.delete(start, end - start);
		}
		const left = y.toString();
		const canonical = textToHtml(htmlToText(left));
		if (left !== canonical) applyStringDiff(y, canonical);
	}

	/** A new block's map, its column left to the caller. */
	private createBlock(id: string, nb: NewBlock, pos: string): YBlock {
		const m = new Y.Map<unknown>();
		this.blocksMap.set(id, m);
		m.set('type', nb.type);
		const type = blockType(m);
		m.set('pos', pos);
		const indent = Math.max(0, Math.min(MAX_INDENT, Math.floor(nb.indent ?? 0)));
		if (indent > 0) m.set('indent', indent);
		if (PLAIN_TYPES.has(type)) {
			m.set('html', new Y.Text(textToHtml(nb.text ?? '')));
		} else if (TEXT_TYPES.has(type) || CAPTIONED.has(type)) {
			// a captioned type carries a caption the same way a text one carries its text: sanitised on
			// the way in, so a duplicated or moved picture brings its caption along and a `<script>` in
			// it never does (D-026)
			m.set('html', new Y.Text(sanitizeInline(nb.html ?? '')));
		} else {
			// even a type that shows no text carries its shared text from birth, so converting such a
			// block to a text type never creates one and two people converting at once share it from
			// the first insert
			m.set('html', new Y.Text());
		}
		if (type === 'table') writeTable(m, nb.table ?? DEFAULT_TABLE);
		if (nb.checked) m.set('checked', true);
		if (nb.open) m.set('open', true);
		if (nb.toggle) m.set('toggle', true);
		if (nb.lang) m.set('lang', nb.lang);
		if (nb.wrap) m.set('wrap', true);
		const mview = mviewOf(nb.mview);
		if (mview !== undefined) m.set('mview', mview);
		const icon = type === 'callout' ? (nb.icon ?? '') || '💡' : nb.icon;
		if (icon) m.set('icon', icon);
		const color = validColor(nb.color);
		if (color) m.set('color', color);
		if (nb.src) m.set('src', nb.src);
		if (nb.name) m.set('name', nb.name);
		if (nb.size) m.set('size', nb.size);
		if (nb.width) m.set('width', nb.width);
		if (nb.align === 'left' || nb.align === 'right') m.set('align', nb.align);
		if (nb.page) m.set('page', nb.page);
		const set = viewSetOf(nb.set);
		if (set !== undefined) m.set('set', set);
		if (nb.height) m.set('height', nb.height);
		if (nb.desc) m.set('desc', nb.desc);
		if (nb.thumb) m.set('thumb', nb.thumb);
		return m;
	}

	private reposition(ids: string[], prev: string | null, next: string | null): void {
		const positions = drawKeys(prev, next, ids.length);
		ids.forEach((id, k) => {
			const m = this.blocksMap.get(id);
			if (m) m.set('pos', positions[k]);
		});
	}

	/** The id of the block that owns a shared type somewhere under its map, undefined when it is not in the
	 * blocks map at all. */
	private blockIdOf(target: Parented): string | undefined {
		let cur = target;
		while (cur.parent !== null && cur.parent !== this.blocksMap) cur = cur.parent;
		if (cur.parent !== this.blocksMap) return undefined;
		for (const [id, m] of this.blocksMap) if (m === cur) return id;
		return undefined;
	}
}

/** The type of a stored block; anything unknown reads as a paragraph, as offidia's `isRich` treats it. */
function blockType(m: YBlock): BlockType {
	const t = m.get('type');
	return typeof t === 'string' && BLOCK_TYPES.has(t) ? (t as BlockType) : 'p';
}

/** Whether `text` is a table cell: a value of a row's `cells` map. */
function isCellText(text: Y.Text): boolean {
	const item = text._item;
	const parent = item?.parent;
	return parent instanceof Y.Map && parent._item?.parentSub === 'cells' && typeof item?.parentSub === 'string';
}

/** Whether the table of the row whose `cells` map this is still has an entry for the column `col`, marked deleted or not:
 * only the undo of its adding takes the entry away. */
function hasColumn(cells: Y.Map<unknown>, col: string): boolean {
	const rows = cells._item?.parent instanceof Y.Map ? cells._item.parent._item?.parent : undefined;
	const block = rows instanceof Y.Map ? rows._item?.parent : undefined;
	const cols = block instanceof Y.Map ? block.get('cols') : undefined;
	return cols instanceof Y.Map && cols.has(col);
}

/** The indent of a stored block, clamped to 0..MAX_INDENT whatever a peer wrote. */
function indentOf(m: YBlock): number {
	const n = m.get('indent');
	return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(MAX_INDENT, Math.floor(n))) : 0;
}

/** A depth as the model keeps it: a whole number 0..MAX_INDENT; anything else is 0. */
function clampIndent(n: number | undefined): number {
	return typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(MAX_INDENT, Math.floor(n))) : 0;
}

/** Whether two blocks are read in one place: both full width, or one column of one row. */
function samePlace(a: Placed | null, b: Placed | null): boolean {
	return a === null || b === null ? a === b : a.row === b.row && a.key === b.key;
}

/** An entry carrying the column it is read in, for `columnsOf` to read a set by. */
function withPlace<E extends { id: string; indent: number }>(
	entry: E,
	place: Placed | null | undefined
): E & { col?: string; colw?: number } {
	return place == null ? entry : { ...entry, col: `${place.row}/${place.key}`, colw: place.share };
}

/** The column the place names: `col` when given (`null` or a malformed one: full width; a column the page shows: with
 * its share), else the anchor's, else full width. */
function targetOf(at: Place, places: ReadonlyMap<string, Placed | null>): Placed | null {
	if (at.col !== undefined) {
		const named = splitCol(validCol(at.col));
		if (named === undefined) return null;
		for (const place of places.values()) {
			if (place !== null && place.row === named.row && place.key === named.key) return { ...named, share: place.share };
		}
		return { ...named, share: 1 };
	}
	const anchor = at.before ?? at.after;
	return anchor === undefined ? null : (places.get(anchor) ?? null);
}

/** The depth-0 blocks of the rows among `parts`, by id, each with its column, the row under the name `name` gives it:
 * one call per row, so a row met twice gets two names when `name` draws them. */
function rowsKept<B extends { id: string; indent: number }>(
	parts: readonly PagePart<B>[],
	name: (row: string) => string
): Map<string, Placed> {
	const out = new Map<string, Placed>();
	for (const part of parts) {
		if (!isRow(part)) continue;
		const row = name(part.row);
		for (const c of part.cols) {
			for (const b of c.blocks) if (b.indent === 0) out.set(b.id, { row, key: c.key, share: c.share });
		}
	}
	return out;
}

/** Where a new column at `at` goes among `rest` (the page without the blocks it takes, in page order): the index its
 * blocks are put at, its column, and the block that joins it in a new row (beside a full-width block). Undefined when
 * `at.beside` is not among `rest`, stands deeper at full width, or stands in a row of five columns. */
function columnSpot(
	rest: readonly OrderedBlock[],
	at: ColumnPlace
): { index: number; place: Placed; joins?: { id: string; place: Placed } } | undefined {
	const i = rest.findIndex((b) => b.id === at.beside);
	if (i < 0) return undefined;
	for (const part of columnsOf(rest)) {
		if (!isRow(part)) {
			if (part.block.id !== at.beside) continue;
			if (part.block.indent !== 0) return undefined;
			const row = newName();
			const kept = newName();
			const key = freshKey([kept]);
			return {
				index: at.side === 'left' ? i : subtreeEndOf(rest, i),
				place: { row, key, share: 1 },
				joins: { id: at.beside, place: { row, key: kept, share: 1 } }
			};
		}
		const col = part.cols.find((c) => c.blocks.some((b) => b.id === at.beside));
		if (col === undefined) continue;
		if (part.cols.length >= MAX_COLUMNS) return undefined;
		const edge = at.side === 'left' ? col.blocks[0] : col.blocks[col.blocks.length - 1];
		const k = rest.indexOf(edge);
		return {
			index: at.side === 'left' ? k : k + 1,
			place: { row: part.row, key: freshKey(part.cols.map((c) => c.key)), share: 1 }
		};
	}
	return undefined;
}

/** A column name none of `taken` holds. */
function freshKey(taken: readonly string[]): string {
	let key = newName();
	while (taken.includes(key)) key = newName();
	return key;
}

/** Whether two arrangements of blocks read alike: the same blocks in the same order and depths, grouped into the same
 * rows and columns, whatever the names and shares. */
function sameReading(a: readonly OrderedBlock[], b: readonly OrderedBlock[]): boolean {
	const shape = (blocks: readonly OrderedBlock[]): string =>
		JSON.stringify(
			columnsOf(blocks).map((part) =>
				isRow(part) ? part.cols.map((c) => c.blocks.map((x) => [x.id, x.indent])) : [part.block.id, part.block.indent]
			)
		);
	return shape(a) === shape(b);
}

/** Write the column a depth-0 block stands in (`null`: full width), touching only the fields that change. */
function writePlace(m: YBlock, place: Placed | null): void {
	const col = place === null ? undefined : `${place.row}/${place.key}`;
	const share = place === null || place.share === 1 ? undefined : place.share;
	if (col === undefined) {
		if (m.has('col')) m.delete('col');
	} else if (m.get('col') !== col) {
		m.set('col', col);
	}
	if (share === undefined) {
		if (m.has('colw')) m.delete('colw');
	} else if (m.get('colw') !== share) {
		m.set('colw', share);
	}
}
