// A code block whose language is `mermaid` draws its text as a diagram (D-048): the Mermaid library, loaded by a
// dynamic `import()` the first time a page draws one, makes an SVG, which reaches the page only as the address of an
// `<img>` — an image runs nothing and loads nothing. A peer's code is hostile: the library runs at its strictest
// level, its labels are SVG text, and the settings a diagram's own directives or front matter may change are held to
// those that only change the look. The draws run one at a time, in the order asked; their answers are kept by code and
// theme, a few dozen at most.

import type { Mermaid } from 'mermaid';
import * as m from '#lib/paraglide/messages.js';
import { getLocale } from '#lib/paraglide/runtime.js';
import type { BlockView, DiagramView } from './model/schema';

/** A drawn diagram: its SVG and its natural size in px. */
export interface Drawn {
	svg: string;
	width: number;
	height: number;
}

/** The longest code drawn: a longer one says so and draws nothing. */
export const DIAGRAM_MAX = 20_000;

/** How many answers are kept, by code and theme; the oldest goes first past it. */
const CACHE_SIZE = 48;

/** The keys a diagram's own text may not set, past the library's own list (`secure` and its integrator-only keys):
 * each does something besides the look — what the console is told, how the ids are drawn. */
const MORE_SECURE: readonly string[] = ['logLevel', 'deterministicIds', 'deterministicIDSeed'];

/** What the library is told once: the strictest level (relative links only, no click bindings, no pictures in labels),
 * the longest code, no error drawing of its own, nothing on the console, and the keys a diagram cannot set. */
export const SITE_CONFIG = {
	securityLevel: 'stricter',
	maxTextSize: DIAGRAM_MAX,
	imageLabels: false,
	startOnLoad: false,
	suppressErrorRendering: true,
	logLevel: 5,
	secure: [...MORE_SECURE]
} as const;

/** The id the library gives the drawing's root; each image is a document of its own, so one id serves them all. */
const DRAW_ID = 'titus-mermaid';

let loading: Promise<Mermaid> | undefined;
let queue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, Drawn | { error: string }>();

/** Load the library once, with its settings; a failed load rejects, and the next draw tries again. */
function load(): Promise<Mermaid> {
	if (loading !== undefined) return loading;
	const run = import('mermaid').then((lib) => {
		const api = lib.createMermaid();
		api.initialize({ ...SITE_CONFIG, secure: [...SITE_CONFIG.secure] });
		return api;
	});
	loading = run.catch((error: unknown) => {
		loading = undefined;
		throw error;
	});
	return loading;
}

/** Why a diagram does not draw, as the member reads it: the library's first line, or our words for a kind it does not
 * know (its own says how to register one). */
function reasonOf(error: unknown): string {
	const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
	if (code === 'UNSUPPORTED_DIAGRAM') return m.mermaid_unknown();
	const message = error instanceof Error ? error.message : String(error);
	return message.split(/\r?\n/, 1)[0] ?? message;
}

/** Whatever the library left in the document under its id, taken out: nothing it makes stays after a draw. */
function sweep(): void {
	if (typeof document === 'undefined') return;
	for (const id of [DRAW_ID, 'd' + DRAW_ID]) document.getElementById(id)?.remove();
}

function remember(key: string, answer: Drawn | { error: string }): void {
	cache.delete(key);
	cache.set(key, answer);
	while (cache.size > CACHE_SIZE) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

async function drawNow(api: Mermaid, code: string, dark: boolean): Promise<Drawn | { error: string }> {
	try {
		const out = await api.render(DRAW_ID, code, { config: { theme: dark ? 'dark' : 'default', darkMode: dark } });
		return { svg: out.svg, width: out.width, height: out.height };
	} catch (error) {
		return { error: reasonOf(error) };
	} finally {
		sweep();
	}
}

/**
 * `code` drawn in the light or the dark theme: the SVG and its natural size, or why it does not draw. One draw at a
 * time, in the order asked; a draw whose `signal` was aborted before its turn is skipped and rejects with the signal's
 * reason. A code past `DIAGRAM_MAX` says so and draws nothing; an answer is kept for the same code and theme; a library
 * that did not load says so, and the next draw tries again.
 */
export function drawDiagram(code: string, dark: boolean, signal?: AbortSignal): Promise<Drawn | { error: string }> {
	if (code.length > DIAGRAM_MAX) return Promise.resolve({ error: m.mermaid_too_long({ max: DIAGRAM_MAX.toLocaleString(getLocale()) }) });
	const key = (dark ? 'd' : 'l') + code;
	const known = cache.get(key);
	if (known !== undefined) {
		remember(key, known);
		return Promise.resolve(known);
	}
	const run = queue.then(async () => {
		signal?.throwIfAborted();
		const kept = cache.get(key);
		if (kept !== undefined) return kept;
		let api: Mermaid;
		try {
			api = await load();
		} catch {
			return { error: m.mermaid_load_failed() };
		}
		const answer = await drawNow(api, code, dark);
		remember(key, answer);
		return answer;
	});
	queue = run.catch(() => undefined);
	return run;
}

/** Whether `view` is a code block whose language is Mermaid's. */
export function isMermaid(view: Pick<BlockView, 'type' | 'lang'>): boolean {
	return view.type === 'code' && view.lang?.toLowerCase() === 'mermaid';
}

/** How a diagram's block is shown: as chosen; until then, both in a page that can change and the diagram alone in one
 * that cannot. */
export function shownView(view: Pick<BlockView, 'mview'>, readonly: boolean): DiagramView {
	return view.mview ?? (readonly ? 'preview' : 'split');
}

/** Whether `view` is a diagram chosen to show alone: its code out of the way of the keys, as a divider is. */
export function diagramOnly(view: Pick<BlockView, 'type' | 'lang' | 'mview'>): boolean {
	return isMermaid(view) && view.mview === 'preview';
}

/** The diagram's own title, for its picture's `alt`: its `accTitle`, else the title of its front matter; '' when it
 * has none. */
export function diagramTitle(code: string): string {
	const acc = /^[ \t]*accTitle[ \t]*:[ \t]*(.+)$/m.exec(code)?.[1]?.trim();
	if (acc !== undefined && acc !== '') return acc.slice(0, 200);
	const front = /^[ \t]*---[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*---[ \t]*(?:\r?\n|$)/.exec(code)?.[1];
	const title = front === undefined ? undefined : /^title[ \t]*:[ \t]*(.+)$/m.exec(front)?.[1]?.trim();
	if (title === undefined) return '';
	return title.replace(/^(["'])(.*)\1$/, '$2').trim().slice(0, 200);
}

/** An SVG as a `data:` address, which an `<img>` shows and an exported file carries. */
export function svgDataUrl(svg: string): string {
	return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** The light drawings an export writes, by code (`prepareDiagrams`). */
let forExport = new Map<string, Drawn | { error: string }>();

/** Draw every code of `codes` in the light theme for an export, which then reads each with `exportDrawing`: the export
 * writes as a page does, without waiting. `drawn` hears how many codes are drawn after each; `signal` aborted stops
 * the run between two draws and throws its reason. Replaces what the last export prepared once every code is drawn. */
export async function prepareDiagrams(
	codes: Iterable<string>,
	opts: { signal?: AbortSignal; drawn?(done: number): void } = {}
): Promise<void> {
	const next = new Map<string, Drawn | { error: string }>();
	for (const code of codes) {
		if (next.has(code)) continue;
		opts.signal?.throwIfAborted();
		next.set(code, await drawDiagram(code, false, opts.signal));
		opts.drawn?.(next.size);
	}
	forExport = next;
}

/** The drawing `prepareDiagrams` made of `code`; undefined when it made none. */
export function exportDrawing(code: string): Drawn | { error: string } | undefined {
	return forExport.get(code);
}
