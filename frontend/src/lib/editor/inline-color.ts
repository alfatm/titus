// offidia's inline colour (`applyInlineColor` and `liftOut`, ui-color.js:19-56) under Titus's own
// discipline: one `structural` step anchored at the selection's start as a caret (as `toggleInline`
// anchors its own), `model.setText` storing what the sanitiser keeps, and the selection set back over
// the same plain-text characters afterwards. `color` is what `colorEntries` hands — `''` (default),
// `'red'`, `'red_bg'` — and one `validColor` refuses changes nothing at all.

import type { AssistCtx } from './assist';
import { pointAt } from './assist';
import { caretOffset } from './caret';
import { validColor } from './model/schema';

/** offidia's `liftOut` (ui-color.js:19-31): `node` out from under `anc` — `anc` split into the pieces
 * before and after it (each a clone wearing `anc`'s attributes, a hollow one dropped), and `anc`
 * itself unwrapped, so `node` stands where it was without the old colour around it. */
function liftOut(node: Node, anc: Element): void {
	const r = document.createRange();
	r.setStart(anc, 0);
	r.setEndBefore(node);
	const before = r.extractContents();
	r.setStartAfter(node);
	r.setEnd(anc, anc.childNodes.length);
	const after = r.extractContents();
	const keep = (f: DocumentFragment): boolean => Boolean(f.textContent) || f.querySelector('br') !== null;
	if (keep(before)) {
		const x = anc.cloneNode(false) as Element;
		x.append(before);
		anc.before(x);
	}
	if (keep(after)) {
		const x = anc.cloneNode(false) as Element;
		x.append(after);
		anc.after(x);
	}
	anc.replaceWith(...anc.childNodes);
}

/**
 * offidia's `applyInlineColor` (ui-color.js:33-56): colour the selection as one undo step. `''`
 * unwraps every `span[data-color]` the range touches, children kept; a colour puts the range's
 * contents into a fresh `span[data-color]` (inner colour spans unwrapped first) and lifts it out of
 * any enclosing colour span inside the editable, so a new colour is never nested inside an old one.
 * A collapsed selection, one reaching out of the block, or a colour `validColor` refuses changes
 * nothing and records no step.
 */
export function applyInlineColor(ctx: AssistCtx, color: string): void {
	const { model, undo, id, el } = ctx;
	const sel = document.getSelection();
	if (sel === null || sel.rangeCount === 0) return;
	const r = sel.getRangeAt(0);
	if (r.collapsed) return; // nothing to colour, and no step for it
	// a selection reaching out of this block, at either end, is not ours
	if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return;
	if (color !== '' && validColor(color) === undefined) return;
	const start = caretOffset(el);
	const pre = document.createRange();
	pre.selectNodeContents(el);
	pre.setEnd(r.endContainer, r.endOffset);
	const end = pre.toString().length;
	undo.structural({ caret: { id, offset: start } }, () => {
		if (color === '') {
			for (const span of Array.from(el.querySelectorAll('span[data-color]'))) {
				if (r.intersectsNode(span)) span.replaceWith(...span.childNodes);
			}
		} else {
			const w = document.createElement('span');
			w.append(r.extractContents());
			for (const x of Array.from(w.querySelectorAll('span[data-color]'))) x.replaceWith(...x.childNodes);
			w.setAttribute('data-color', color);
			r.insertNode(w);
			let a = w.parentElement?.closest('span[data-color]') ?? null;
			while (a !== null && el.contains(a)) {
				liftOut(w, a);
				a = w.parentElement?.closest('span[data-color]') ?? null;
			}
		}
		model.setText(id, el.innerHTML);
	});
	// The step's observer re-synced the block from the stored string, which drops any range over the
	// old nodes; the selection goes back over the same plain-text characters it spanned (as
	// `toggleInline` puts an unwrapped selection back).
	const nr = document.createRange();
	const [sn, so] = pointAt(el, start);
	const [en, eo] = pointAt(el, end);
	nr.setStart(sn, so);
	nr.setEnd(en, eo);
	sel.removeAllRanges();
	sel.addRange(nr);
}
