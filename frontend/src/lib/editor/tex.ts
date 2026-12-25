// TeX drawn as MathML, by Temml (D-040). The library is fetched by a dynamic `import()` the first time an equation is
// shown, so a page without one never loads it; its stylesheet — the local math fonts and the small script font it
// ships — comes from the app's own build, never from another host. A peer's formula is bounded: no `\href`, `\class`
// or `\style` (`trust` off), at most `MAX_EXPAND` macro expansions, sizes capped, and a source past `MAX_SOURCE`
// characters is refused before it is parsed, so it can neither hang the page nor fill it.
//
// Every drawing goes through `texMarkup`, which never throws: what does not parse comes back as the reason, and the
// caller shows the source. The MathML carries the source as `<annotation encoding="application/x-tex">`, as KaTeX's and
// Wikipedia's do, so a copy into another app keeps the TeX.

import type * as Temml from 'temml';

type TemmlApi = typeof Temml.default;

/** The library once loaded; undefined before. */
let temml: TemmlApi | undefined;

/** The load under way or done; undefined before the first ask, and again after a load that failed. */
let loading: Promise<void> | undefined;

/** Who waits for the load: each told once, when it has come. */
const waiting = new Set<() => void>();

/** The shadow roots' stylesheet: Temml's own, less its `@font-face`, which a shadow root does not register. */
let shadowSheet: CSSStyleSheet | undefined;

/** The most macro expansions one formula may take (Temml's own default is 1000). */
const MAX_EXPAND = 500;

/** The largest size a formula may ask for: in em, and in points. */
const MAX_SIZE: [number, number] = [20, 400];

/** The longest source drawn: a longer one shows as its source. */
export const MAX_SOURCE = 4000;

/** How many drawings are kept, by source; the oldest goes first past it. */
const CACHE_SIZE = 500;

const cache = new Map<string, { mathml: string } | { error: string }>();

/** Temml's stylesheet put to use: its `@font-face` rules on the document (the only place a font registers), the rest
 * kept for the shadow roots the equations draw in. Nothing where the browser lacks constructed stylesheets (jsdom). */
function useStyles(css: string): void {
	if (typeof CSSStyleSheet === 'undefined' || !('replaceSync' in CSSStyleSheet.prototype)) return;
	const all = new CSSStyleSheet();
	all.replaceSync(css);
	const fonts: string[] = [];
	const rest: string[] = [];
	for (const rule of Array.from(all.cssRules)) (rule instanceof CSSFontFaceRule ? fonts : rest).push(rule.cssText);
	const page = new CSSStyleSheet();
	page.replaceSync(fonts.join('\n'));
	document.adoptedStyleSheets = [...document.adoptedStyleSheets, page];
	shadowSheet = new CSSStyleSheet();
	shadowSheet.replaceSync(rest.join('\n'));
}

/** Load the library and its stylesheet; resolves at once once loaded. A failed load rejects, and the next call tries
 * again. */
export function loadTex(): Promise<void> {
	if (loading !== undefined) return loading;
	const run = Promise.all([import('temml'), import('temml/dist/Temml-Local.css?inline')]).then(([lib, css]) => {
		temml = lib.default;
		try {
			useStyles(css.default);
		} catch {
			// a stylesheet the browser cannot take leaves the browser's own MathML look, and the formulas still draw
		}
		const told = [...waiting];
		waiting.clear();
		for (const fn of told) fn();
	});
	loading = run.catch((error: unknown) => {
		loading = undefined;
		throw error;
	});
	return loading;
}

/** Whether the library has loaded. */
export function texLoaded(): boolean {
	return temml !== undefined;
}

/** `fn` once the library has loaded: at once when it has; the load itself is not started. Answers the way to stop
 * waiting. */
export function whenTexLoaded(fn: () => void): () => void {
	if (temml !== undefined) {
		fn();
		return () => {};
	}
	waiting.add(fn);
	return () => waiting.delete(fn);
}

/** The stylesheet a shadow root drawing MathML takes; undefined before the load or without constructed sheets. */
export function texSheet(): CSSStyleSheet | undefined {
	return shadowSheet;
}

/** `tex` as MathML, inline or `display`, after the load: the markup with the source in its TeX annotation, or why it
 * cannot be drawn (it does not parse, it is too long, the library has not loaded). Never throws; cached by source. */
export function texMarkup(tex: string, display: boolean): { mathml: string } | { error: string } {
	const lib = temml;
	if (lib === undefined) return { error: 'TeX is not loaded yet' };
	if (tex.length > MAX_SOURCE) return { error: `TeX longer than ${MAX_SOURCE} characters` };
	const key = (display ? 'd' : 'i') + tex;
	const known = cache.get(key);
	if (known !== undefined) return known;
	let out: { mathml: string } | { error: string };
	try {
		const mathml = lib.renderToString(tex, {
			displayMode: display,
			annotate: true,
			throwOnError: true,
			trust: false,
			maxExpand: MAX_EXPAND,
			maxSize: MAX_SIZE
		});
		out = { mathml };
	} catch (error) {
		out = { error: error instanceof Error ? error.message : String(error) };
	}
	if (cache.size >= CACHE_SIZE) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(key, out);
	return out;
}

/** An equation's TeX as the text of its span holds it: its text, a `<br>` a line break, the editor's U+200B left
 * out. */
export function texOf(span: Node): string {
	let out = '';
	for (const node of Array.from(span.childNodes)) {
		if (node.nodeType === 3) out += (node as Text).data;
		else if (node.nodeName === 'BR') out += '\n';
		else out += node.textContent ?? '';
	}
	return out.replace(/\u200b/g, '');
}
