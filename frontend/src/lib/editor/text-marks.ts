// The characters a version changed, drawn into a read-only block: the text a block shows, and the marks of what
// was inserted and deleted since the version before (Google Docs' "show changes"). An equation (D-040) and a date
// (D-044) are one unit each: changed, the old one stands struck and the new one marked, never a cut inside its TeX or
// its date.

import { decorateDates } from './date-chip';
import { decorateMath, TEX_OPEN } from './math-chip';
import { dateHtml, dateText, readDate } from './model/date';
import { diffText } from './model/diff';
import { htmlToText, sanitizeInline, textToHtml } from './model/sanitize';
import { CAPTIONED, PLAIN_TYPES, TEXT_TYPES } from './model/schema';
import type { BlockView } from './model/schema';
import { texOf } from './tex';

/** Where a unit opens and closes in the text `unitText` reads: characters of the private use area, which the text
 * itself is stripped of. Between them its key: an equation's TeX, or `DATE` and a date's stored attributes. */
const OPEN = '\ue000';
const CLOSE = '\ue001';

/** What a date's key starts with: a character of the private use area no TeX is taken to start with. */
const DATE = '\ue003';

/** A date's key: `DATE` and the attributes of its stored span, as written there. */
function dateKey(stored: string): string {
	return DATE + stored.slice('<span '.length, stored.indexOf('>'));
}

/** A stored inline HTML read as `markText` reads it: its text, a `<br>` as `\n`, each equation and each date its key
 * between `OPEN` and `CLOSE`. Needs a DOM (`sanitizeInline`). */
export function unitText(html: string): string {
	const clean = sanitizeInline(html).replace(/[\ue000\ue001]/g, '');
	const marked = clean
		.replace(new RegExp(`${TEX_OPEN}((?:[^<]|<br>)*)</span>`, 'g'), (_whole, inner: string) => OPEN + inner + CLOSE)
		.replace(/<span data-date="[^>]*>[^<]*<\/span>/g, (whole) => OPEN + dateKey(whole) + CLOSE);
	return htmlToText(marked);
}

/** The key of a unit `el` of a drawn text: its TeX, or its date as stored. */
function keyOf(el: Element): string {
	const date = el.hasAttribute('data-date') ? readDate(el) : undefined;
	return date === undefined ? texOf(el) : dateKey(dateHtml(date));
}

/** The stored HTML of the unit `key` stands for. */
function unitHtml(key: string): string {
	if (!key.startsWith(DATE)) return TEX_OPEN + textToHtml(key) + '</span>';
	const date = /data-date="([^"]*)"/.exec(key)?.[1] ?? '';
	return `<span ${key.slice(1)}>${dateText(date)}</span>`;
}

/** The text a block shows, as `markText` reads it from the DOM: a rich block's text as `unitText` reads it, a picture's
 * or a file's caption the same way, a code block's or an equation block's `text`, nothing for the other kinds. Needs a
 * DOM. */
export function plainText(view: BlockView): string {
	if (PLAIN_TYPES.has(view.type)) return view.text ?? '';
	if (TEXT_TYPES.has(view.type) || CAPTIONED.has(view.type)) return unitText(view.html ?? '');
	return '';
}

/** The units of two texts as one character each, the same key the same character, one neither text holds: a diff of
 * the two then moves a unit whole. */
class Units {
	private readonly codes = new Map<string, string>();
	private readonly texts = new Map<string, string>();
	private next = 0xe100;

	/** `used`: the characters the texts hold, which no equation may stand for. */
	constructor(private readonly used: ReadonlySet<string>) {}

	/** The one character standing for the unit `key`. */
	code(key: string): string {
		const known = this.codes.get(key);
		if (known !== undefined) return known;
		let made = String.fromCharCode(this.next++);
		while (this.used.has(made) && this.next <= 0xf8ff) made = String.fromCharCode(this.next++);
		this.codes.set(key, made);
		this.texts.set(made, key);
		return made;
	}

	/** The key of the unit `ch` stands for; undefined for an ordinary character. */
	key(ch: string): string | undefined {
		return this.texts.get(ch);
	}

	/** `text` as `unitText` reads it, each unit its one character. */
	squeeze(text: string): string {
		return text.replace(/\ue000([^\ue001]*)\ue001/g, (_whole, key: string) => this.code(key)).replace(/[\ue000\ue001]/g, '');
	}
}

/** Mark in `root` what changed since `before`, the text it held in the version before: each character `root`
 * holds that `before` lacked is wrapped in `<ins class="d-ins">`, and each run `before` held that `root` lacks
 * is put back, struck, as `<del class="d-del">` where it stood, inside the formatting found there. `root`'s text
 * is read as `htmlToText` reads HTML: its text nodes in order, a `<br>` as `\n`. Only for a read-only editable:
 * the elements added would otherwise be typed into the page. */
export function markText(root: HTMLElement, before: string): void {
	const doc = root.ownerDocument;
	const pieces: Node[] = [];
	// an equation or a date is one piece, its text never walked into
	const walk = (parent: Node): void => {
		for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
			if (node.nodeType === Node.TEXT_NODE || node.nodeName === 'BR') pieces.push(node);
			else if (node instanceof Element && node.matches('span[data-tex], span[data-date]')) pieces.push(node);
			else walk(node);
		}
	};
	walk(root);
	const isTex = (piece: Node): piece is Element => piece.nodeType === Node.ELEMENT_NODE && piece.nodeName !== 'BR';
	const plain = (piece: Node): string => (piece.nodeType === Node.TEXT_NODE ? (piece.nodeValue ?? '').replace(/[\ue000\ue001]/g, '') : '\n');
	const units = new Units(new Set([...before, ...pieces.filter((one) => !isTex(one)).map(plain).join('')]));
	const textOf = (piece: Node): string => (isTex(piece) ? units.code(keyOf(piece)) : plain(piece));
	const after = pieces.map(textOf).join('');
	before = units.squeeze(before);
	if (after === before) return;
	const inserts: Array<{ from: number; to: number }> = [];
	const removals: Array<{ at: number; text: string }> = [];
	let at = 0;
	for (const run of diffText(before, after)) {
		if (run.kind === 'del') {
			removals.push({ at, text: run.text });
			continue;
		}
		if (run.kind === 'ins') inserts.push({ from: at, to: at + run.text.length });
		at += run.text.length;
	}
	// a struck run: its text, each equation or date in it drawn as the one it was
	const struck = (text: string): HTMLElement => {
		const del = doc.createElement('del');
		del.className = 'd-del';
		let html = '';
		for (const ch of text) {
			const key = units.key(ch);
			html += key === undefined ? textToHtml(ch) : unitHtml(key);
		}
		del.innerHTML = html;
		decorateMath(del, false);
		decorateDates(del, false);
		return del;
	};
	let start = 0;
	for (const piece of pieces) {
		const text = textOf(piece);
		const end = start + text.length;
		if (isTex(piece)) {
			// one unit: what was deleted right before it, then the equation or the date, marked whole when it is new
			for (const one of removals) {
				if (one.at === start) piece.before(struck(one.text));
			}
			if (inserts.some((one) => one.from <= start && start < one.to)) {
				const ins = doc.createElement('ins');
				ins.className = 'd-ins';
				piece.replaceWith(ins);
				ins.append(piece);
			}
			start = end;
			continue;
		}
		const cuts = new Set<number>([start, end]);
		for (const one of inserts) {
			if (one.from > start && one.from < end) cuts.add(one.from);
			if (one.to > start && one.to < end) cuts.add(one.to);
		}
		for (const one of removals) {
			if (one.at > start && one.at < end) cuts.add(one.at);
		}
		const points = [...cuts].sort((x, y) => x - y);
		const out = doc.createDocumentFragment();
		for (let i = 0; i + 1 < points.length; i += 1) {
			const from = points[i];
			for (const one of removals) {
				if (one.at === from) out.append(struck(one.text));
			}
			const part = piece.nodeType === Node.TEXT_NODE
				? doc.createTextNode(text.slice(from - start, points[i + 1] - start))
				: doc.createElement('br');
			const inserted = inserts.some((one) => one.from <= from && from < one.to);
			if (inserted) {
				const ins = doc.createElement('ins');
				ins.className = 'd-ins';
				ins.append(part);
				out.append(ins);
			} else {
				out.append(part);
			}
		}
		(piece as ChildNode).replaceWith(out);
		start = end;
	}
	const tail = removals.filter((one) => one.at === after.length).map((one) => struck(one.text));
	root.append(...tail);
}