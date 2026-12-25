// The code block's language menu (offidia's `LANGS` and `openLangMenu`, ui-page-menu.js:2-11): the list
// the button in a code block's corner opens, `mermaid` last as offidia pushes it: such a block draws its code as a
// diagram (D-048). The menu kit (`#lib/ui`) renders it; this file only builds the rows and picks.

import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry } from '#lib/ui/menu';
import { openMenu } from '#lib/ui/menu-state.svelte';
import type { EditorNav } from './nav';
import type { PageModel } from './model/page';
import type { PageUndo } from './model/undo';

/** offidia's `LANGS` (ui-page-menu.js:2-4), `mermaid` last: '' is plain text. */
export const CODE_LANGS: readonly string[] = ['', 'javascript', 'typescript', 'python', 'html', 'css', 'json', 'bash',
	'powershell', 'sql', 'java', 'kotlin', 'c', 'cpp', 'csharp', 'go', 'rust', 'swift', 'markdown', 'yaml', 'mermaid'];

/** What the menu acts through: the page, its undo stack, and the editor's nav. */
export interface LangCtx {
	model: PageModel;
	undo: PageUndo;
	nav: EditorNav;
}

/** Where the last picked language stands (offidia's `LAST_LANG_KEY`, code-highlight.js:166). */
const LAST_LANG_KEY = 'titus:lastCodeLang';

/**
 * The last language picked in the menu (offidia's `lastCodeLang`, code-highlight.js:167): what
 * `rememberCodeLang` stored when it is one of `CODE_LANGS` — the stored `''` (plain text) reads as `''`
 * through the same door; anything else, and a throwing storage, reads as `''`.
 */
export function lastCodeLang(): string {
	let stored: string | null = null;
	try {
		stored = localStorage.getItem(LAST_LANG_KEY);
	} catch {
		return ''; // a storage that throws (private mode, disabled) remembers nothing
	}
	return stored !== null && CODE_LANGS.includes(stored) ? stored : '';
}

/** Store `lang` as the last picked language (offidia's `lsSet` at the menu's pick); a throwing
 * storage is ignored — the memory is a convenience, never a fact the page depends on. */
export function rememberCodeLang(lang: string): void {
	try {
		localStorage.setItem(LAST_LANG_KEY, lang);
	} catch {
		// ignored: see `lastCodeLang`
	}
}

/**
 * A pick (offidia's row action, ui-page-menu.js:6-10): it remembers its language either way —
 * `''` included, so picking *Plain text* remembers plain (offidia, ui-page-menu.js:8). A block
 * gone or no longer `code` by now changes nothing; the language the block already has records no step;
 * else one `structural` step sets it — the empty string stores no `lang` at all — and the caret goes to
 * the block's end.
 */
function pickLang(ctx: LangCtx, id: string, lang: string): void {
	rememberCodeLang(lang);
	const block = ctx.model.block(id);
	if (block === undefined || block.type !== 'code') return;
	if ((block.lang ?? '') === lang) return;
	const text = block.text ?? '';
	ctx.undo.structural({ caret: { id, offset: text.length } }, () => ctx.model.set(id, { lang }));
	ctx.nav.focus(id, 'end');
}

/**
 * The menu under `anchor` (offidia's `openLangMenu`): one keyboard row per language — the plain-text row
 * named `m.editor_code_plain()`, the block's current language marked the way `block-menu.ts` marks the
 * current *Turn into* kind — a pick setting it as one undo step and putting the caret at the block's end.
 * A language the block holds that the list has not (a peer's word) stands first, marked, under its own word.
 */
export function openLangMenu(ctx: LangCtx, id: string, anchor: HTMLElement): void {
	const current = ctx.model.block(id)?.lang ?? '';
	const langs = CODE_LANGS.includes(current) ? CODE_LANGS : [current, ...CODE_LANGS];
	const entries: MenuEntry[] = langs.map((lang) => ({
		label: lang === '' ? m.editor_code_plain() : lang,
		checked: lang === current,
		action: () => pickLang(ctx, id, lang)
	}));
	openMenu(anchor, entries, { keyboard: true });
}
