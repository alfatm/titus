// The page model: one page is one `Y.Doc`. `doc.getText('title')` is the title; `doc.getMap('blocks')` maps a
// block id to a `Y.Map` of its fields. Blocks are flat with an `indent`, as in offidia (no children arrays); a
// block's subtree is the following blocks with a larger indent. The page order is ascending `(pos, id)`, where
// `pos` is a fractional-indexing key — a move rewrites `pos` only, so text typed concurrently in a moved block
// survives it, and two inserts at the same place get the same `pos` and are ordered by id.
//
// Rich blocks keep their inline HTML in a `Y.Text` under `html`, code blocks their plain text under `text`; a
// local edit is applied as one delete plus one insert (text-diff.ts), so concurrent typing merges by character.
// `insert` and `setText` run rich HTML through the sanitiser; every mutation runs in a transaction whose origin
// is the exported `LOCAL` symbol, and updates from the server carry any other origin.
//
// Stored strings are not trusted by renders: `blocks()` hands back what is stored, and the editor sanitises
// before inserting anything into the DOM. This module and its siblings (except sanitize.ts) touch no DOM, so
// the model runs under plain node and under jsdom alike.

import { generateNKeysBetween } from 'fractional-indexing';
import * as Y from 'yjs';

import { htmlToText, sanitizeInline, textToHtml } from './sanitize';
import { applyStringDiff } from './text-diff';
import { MAX_INDENT, TEXT_TYPES, validColor } from './schema';
import type { BlockType, BlockView, NewBlock } from './schema';

/** The transaction origin of this person's local edits; remote updates carry any other origin. */
export const LOCAL: unique symbol = Symbol('titus.local');

type YBlock = Y.Map<unknown>;
type YBlocks = Y.Map<YBlock>;

/** The ordering facts of a stored block; the page order is ascending `(pos, id)`. */
interface OrderedBlock {
	id: string;
	pos: string;
	indent: number;
}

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
 * v1 fields; `color`, `indent` and the id survive a conversion. */
const CONVERTED_FIELDS: readonly string[] = [
	'html',
	'text',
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
	'wrap',
	'toggle'
];

const isHeading = (t: string): boolean => t === 'h1' || t === 'h2' || t === 'h3';

function strField(m: YBlock, key: string): string | undefined {
	const v = m.get(key);
	return typeof v === 'string' && v !== '' ? v : undefined;
}

function numField(m: YBlock, key: string): number | undefined {
	const v = m.get(key);
	return typeof v === 'number' ? v : undefined;
}

function trueField(m: YBlock, key: string): boolean | undefined {
	return m.get(key) === true ? true : undefined;
}

/** The `Y.Text` of a block field, creating it when absent (its content stays empty). */
function textOf(m: YBlock, key: 'html' | 'text'): Y.Text {
	const t = m.get(key);
	if (t instanceof Y.Text) return t;
	const fresh = new Y.Text();
	m.set(key, fresh);
	return fresh;
}

export class PageModel {
	readonly doc: Y.Doc;
	private readonly blocksMap: YBlocks;
	private readonly titleText: Y.Text;

	constructor(doc: Y.Doc) {
		this.doc = doc;
		this.blocksMap = doc.getMap('blocks');
		this.titleText = doc.getText('title');
	}

	/** The blocks of the page, in page order. */
	blocks(): BlockView[] {
		return this.sorted().map((b) => this.view(b.id));
	}

	/** One block by id, or undefined. */
	block(id: string): BlockView | undefined {
		return this.blocksMap.has(id) ? this.view(id) : undefined;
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

	title(): string {
		return this.titleText.toString();
	}

	setTitle(next: string): void {
		this.doc.transact(() => applyStringDiff(this.titleText, next), LOCAL);
	}

	/**
	 * Insert `blocks` in order at the place given by `at`: before / after a block, or (with neither) at the
	 * end. An anchor that is not in the page inserts nothing. Returns the new ids, in page order.
	 */
	insert(at: { before?: string; after?: string }, blocks: NewBlock[]): string[] {
		if (blocks.length === 0) return [];
		const ids = blocks.map(() => crypto.randomUUID());
		let placed = false;
		this.doc.transact(() => {
			const order = this.sorted();
			let prev: string | null = null;
			let next: string | null = null;
			if (at.before !== undefined) {
				const i = order.findIndex((b) => b.id === at.before);
				if (i < 0) return;
				prev = this.prevDistinctPos(order, i);
				next = order[i].pos;
			} else if (at.after !== undefined) {
				const i = order.findIndex((b) => b.id === at.after);
				if (i < 0) return;
				prev = order[i].pos;
				next = this.nextDistinctPos(order, i + 1, prev);
			} else if (order.length > 0) {
				prev = order[order.length - 1].pos;
			}
			const positions = generateNKeysBetween(prev, next, blocks.length);
			blocks.forEach((nb, k) => this.createBlock(ids[k], nb, positions[k]));
			placed = true;
		}, LOCAL);
		return placed ? ids : [];
	}

	/** Remove blocks; the caller lists the subtree members it wants gone too. */
	remove(ids: string[]): void {
		this.doc.transact(() => {
			for (const id of ids) this.blocksMap.delete(id);
		}, LOCAL);
	}

	/**
	 * Place the listed blocks at `at` (before / after a block, or at the end), keeping their relative order,
	 * and shift each one's `indent` by `indentDelta`. Only `pos` and `indent` are rewritten, so concurrent
	 * typing in a moved block survives the move. The anchor must be in the page and not among the moved ids.
	 */
	move(ids: string[], at: { before?: string; after?: string }, indentDelta = 0): void {
		this.doc.transact(() => {
			const moving = new Set(ids);
			const order = this.sorted();
			const chunk = order.filter((b) => moving.has(b.id)); // their current order, not the caller's
			if (chunk.length === 0) return;
			const rest = order.filter((b) => !moving.has(b.id));
			let prev: string | null;
			let next: string | null;
			if (at.before !== undefined) {
				const i = rest.findIndex((b) => b.id === at.before);
				if (i < 0) return;
				prev = this.prevDistinctPos(rest, i);
				next = rest[i].pos;
			} else if (at.after !== undefined) {
				const i = rest.findIndex((b) => b.id === at.after);
				if (i < 0) return;
				prev = rest[i].pos;
				next = this.nextDistinctPos(rest, i + 1, prev);
			} else {
				prev = rest.length > 0 ? rest[rest.length - 1].pos : null;
				next = null;
			}
			const positions = generateNKeysBetween(prev, next, chunk.length);
			chunk.forEach((b, k) => {
				const m = this.blocksMap.get(b.id);
				if (!m) return;
				m.set('pos', positions[k]);
				if (indentDelta !== 0) {
					const n = Math.max(0, Math.min(MAX_INDENT, b.indent + indentDelta));
					if (n > 0) m.set('indent', n);
					else m.delete('indent');
				}
			});
		}, LOCAL);
	}

	/**
	 * The new text of a block: the inline HTML for a rich block (sanitised first), the plain text for a
	 * code block. Applied as the difference from the current string, so a concurrent edit in the same block
	 * merges by character.
	 */
	setText(id: string, next: string): void {
		this.doc.transact(() => {
			const m = this.blocksMap.get(id);
			if (!m) return;
			const code = m.get('type') === 'code';
			applyStringDiff(textOf(m, code ? 'text' : 'html'), code ? next : sanitizeInline(next));
		}, LOCAL);
	}

	/**
	 * Set plain fields of a block (`html` and `text` go through `setText`; a type change goes through
	 * `convert`). A value of undefined, false, 0 or the empty string deletes the key, leaving the default.
	 */
	set(id: string, fields: Partial<Omit<BlockView, 'id' | 'pos' | 'html' | 'text'>>): void {
		this.doc.transact(() => {
			const m = this.blocksMap.get(id);
			if (!m) return;
			for (const [key, value] of Object.entries(fields)) {
				if (value === undefined || value === false || value === 0 || value === '') {
					m.delete(key);
				} else if (key === 'indent') {
					const n = Math.max(0, Math.min(MAX_INDENT, Math.floor(Number(value))));
					if (n > 0) m.set('indent', n);
					else m.delete('indent');
				} else {
					m.set(key, value);
				}
			}
		}, LOCAL);
	}

	/**
	 * Change the type of a block, offidia's `convertBlock` (edit-block-ops.js:7-30) without columns: rich to
	 * rich keeps the HTML; to and from code passes through plain text (`htmlToText` / `textToHtml`); the old
	 * type's fields are dropped; a callout gets `💡`; a toggle starts open; toggle-headings keep `toggle` and
	 * `open` between heading types.
	 */
	convert(id: string, type: BlockType): void {
		this.doc.transact(() => {
			const m = this.blocksMap.get(id);
			if (!m) return;
			const from = typeof m.get('type') === 'string' ? (m.get('type') as string) : 'p';
			const fromCode = from === 'code';
			const plain = fromCode ? textOf(m, 'text').toString() : '';
			const html = fromCode ? textToHtml(plain) : textOf(m, 'html').toString();
			const isToggle = from === 'toggle' || (m.get('toggle') === true && isHeading(from));
			const wasOpen = m.get('open') === true;
			const keepToggle = isToggle && isHeading(from) && isHeading(type);
			for (const k of CONVERTED_FIELDS) m.delete(k);
			m.set('type', type);
			if (keepToggle) {
				m.set('toggle', true);
				if (wasOpen) m.set('open', true);
			}
			if (type === 'code') {
				textOf(m, 'text').insert(0, fromCode ? plain : htmlToText(html));
			} else if (TEXT_TYPES.has(type)) {
				textOf(m, 'html').insert(0, html);
			}
			if (type === 'callout') m.set('icon', '💡');
			if (type === 'toggle') m.set('open', true);
		}, LOCAL);
	}

	/** Whether the block may be indented (`delta` 1) or outdented (-1), offidia's `canShift`
	 * (edit-block-ops.js:41-52) without columns: indent only to at most the previous block's depth plus one,
	 * at most `MAX_INDENT`; outdent only while indented. */
	canShift(id: string, delta: 1 | -1): boolean {
		const order = this.sorted();
		const i = order.findIndex((b) => b.id === id);
		if (i < 0) return false;
		const cur = order[i].indent;
		if (delta > 0) return i > 0 && cur < MAX_INDENT && cur <= order[i - 1].indent;
		return cur > 0;
	}

	/** Indent or outdent a block and its whole subtree, when `canShift` allows it (offidia's `shiftIndent`,
	 * edit-block-ops.js:53-59). */
	shiftIndent(id: string, delta: 1 | -1): void {
		this.doc.transact(() => {
			if (!this.canShift(id, delta)) return;
			const order = this.sorted();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return;
			for (const member of order.slice(i, subtreeEndOf(order, i))) {
				const m = this.blocksMap.get(member.id);
				if (!m) continue;
				const n = Math.max(0, Math.min(MAX_INDENT, member.indent + delta));
				if (n > 0) m.set('indent', n);
				else m.delete('indent');
			}
		}, LOCAL);
	}

	/**
	 * Copy a block with its subtree just after it, with fresh ids; returns the id of the copied block
	 * ('' when there is nothing to copy). Text is copied character by character (offidia's
	 * `duplicateBlock`, edit-block-ops.js:60-65).
	 */
	duplicate(id: string): string {
		let copyId = '';
		this.doc.transact(() => {
			const order = this.sorted();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return;
			const end = subtreeEndOf(order, i);
			const members = order.slice(i, end);
			const prevPos = order[end - 1].pos;
			const nextPos = this.nextDistinctPos(order, end, prevPos);
			const positions = generateNKeysBetween(prevPos, nextPos, members.length);
			copyId = crypto.randomUUID();
			members.forEach((member, k) => {
				const src = this.blocksMap.get(member.id);
				if (!src) return;
				const fresh = new Y.Map<unknown>();
				this.blocksMap.set(k === 0 ? copyId : crypto.randomUUID(), fresh);
				src.forEach((v, key) => {
					if (key === 'pos') return;
					fresh.set(key, v instanceof Y.Text ? new Y.Text(v.toString()) : v);
				});
				fresh.set('pos', positions[k]);
			});
		}, LOCAL);
		return copyId;
	}

	/**
	 * Move a block and its subtree one row up or down, past the neighbour block with its whole subtree
	 * (offidia's `moveBlockBy` / `moveChunk`, edit-block-ops.js:76-94, without columns); at an edge, nothing
	 * happens.
	 */
	moveBy(id: string, delta: 1 | -1): void {
		this.doc.transact(() => {
			const order = this.sorted();
			const i = order.findIndex((b) => b.id === id);
			if (i < 0) return;
			const ind = order[i].indent;
			const end = subtreeEndOf(order, i);
			const chunk = order.slice(i, end).map((b) => b.id);
			if (delta < 0) {
				// the row above: the nearest preceding block at the chunk's depth or shallower
				let j = i - 1;
				while (j >= 0 && order[j].indent > ind) j--;
				if (j < 0) return;
				this.reposition(chunk, j > 0 ? this.prevDistinctPos(order, j) : null, order[j].pos);
			} else {
				// the row below: the block after the subtree, and its whole subtree too
				if (end >= order.length) return;
				const nEnd = subtreeEndOf(order, end);
				const prevPos = order[nEnd - 1].pos;
				const nextPos = this.nextDistinctPos(order, nEnd, prevPos);
				this.reposition(chunk, prevPos, nextPos);
			}
		}, LOCAL);
	}

	/**
	 * Call `fn` after every transaction that changed blocks, with the ids of the blocks that changed (added,
	 * removed, any field or text) and the transaction's origin; title-only changes call it with no block
	 * ids, so they are not reported. Returns the unsubscribe.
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
			if (changed.size > 0) fn(changed, events[0].transaction.origin);
		};
		this.blocksMap.observeDeep(handler);
		return () => this.blocksMap.unobserveDeep(handler);
	}

	// ---- internals ---------------------------------------------------------------------

	private sorted(): OrderedBlock[] {
		const out: OrderedBlock[] = [];
		this.blocksMap.forEach((m, id) => {
			out.push({
				id,
				pos: typeof m.get('pos') === 'string' ? (m.get('pos') as string) : '',
				indent: typeof m.get('indent') === 'number' ? (m.get('indent') as number) : 0
			});
		});
		out.sort((a, b) => (a.pos === b.pos ? (a.id < b.id ? -1 : 1) : a.pos < b.pos ? -1 : 1));
		return out;
	}

	private view(id: string): BlockView {
		const m = this.blocksMap.get(id);
		if (!m) return { id, type: 'p', pos: '', indent: 0 };
		const view: BlockView = {
			id,
			type: (typeof m.get('type') === 'string' ? m.get('type') : 'p') as BlockType,
			pos: strField(m, 'pos') ?? '',
			indent: numField(m, 'indent') ?? 0
		};
		const html = m.get('html');
		if (html instanceof Y.Text) view.html = html.toString();
		const text = m.get('text');
		if (text instanceof Y.Text) view.text = text.toString();
		const align = strField(m, 'align');
		for (const key of ['checked', 'open', 'toggle', 'wrap'] as const) {
			const v = trueField(m, key);
			if (v !== undefined) view[key] = v;
		}
		for (const key of ['lang', 'icon', 'color', 'src', 'name', 'page'] as const) {
			const v = strField(m, key);
			if (v !== undefined) view[key] = v;
		}
		for (const key of ['size', 'width'] as const) {
			const v = numField(m, key);
			if (v !== undefined) view[key] = v;
		}
		if (align === 'center' || align === 'right') view.align = align;
		return view;
	}

	private createBlock(id: string, nb: NewBlock, pos: string): void {
		const m = new Y.Map<unknown>();
		this.blocksMap.set(id, m);
		m.set('type', nb.type);
		m.set('pos', pos);
		const indent = Math.max(0, Math.min(MAX_INDENT, Math.floor(nb.indent ?? 0)));
		if (indent > 0) m.set('indent', indent);
		if (nb.type === 'code') {
			m.set('text', new Y.Text(nb.text ?? ''));
		} else if (TEXT_TYPES.has(nb.type)) {
			m.set('html', new Y.Text(sanitizeInline(nb.html ?? '')));
		}
		if (nb.checked) m.set('checked', true);
		if (nb.open) m.set('open', true);
		if (nb.toggle) m.set('toggle', true);
		if (nb.lang) m.set('lang', nb.lang);
		if (nb.wrap) m.set('wrap', true);
		const icon = nb.type === 'callout' ? (nb.icon ?? '') || '💡' : nb.icon;
		if (icon) m.set('icon', icon);
		const color = validColor(nb.color);
		if (color) m.set('color', color);
		if (nb.src) m.set('src', nb.src);
		if (nb.name) m.set('name', nb.name);
		if (nb.size) m.set('size', nb.size);
		if (nb.width) m.set('width', nb.width);
		if (nb.align === 'center' || nb.align === 'right') m.set('align', nb.align);
		if (nb.page) m.set('page', nb.page);
	}

	/** The nearest position before index `i` that is strictly below `order[i].pos`: blocks sharing a position
	 * (two inserts that converged) cannot hold a new key between them. */
	private prevDistinctPos(order: readonly OrderedBlock[], i: number): string | null {
		let j = i - 1;
		while (j >= 0 && order[j].pos === order[i].pos) j--;
		return j >= 0 ? order[j].pos : null;
	}

	/** The nearest position at or after index `i` that is strictly above `below`. */
	private nextDistinctPos(order: readonly OrderedBlock[], i: number, below: string): string | null {
		let j = i;
		while (j < order.length && order[j].pos === below) j++;
		return j < order.length ? order[j].pos : null;
	}

	private reposition(ids: string[], prev: string | null, next: string | null): void {
		const positions = generateNKeysBetween(prev, next, ids.length);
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
