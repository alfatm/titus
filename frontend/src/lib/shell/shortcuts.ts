// The shortcut help's table (offidia's shortcuts.js): only the chords Titus handles, so the list never promises a key
// that does nothing. offidia's rows for features Titus lacks (AI) are left out.

import * as m from '#lib/paraglide/messages.js';
import { isApplePlatform, shortcutLabel as formatLabel } from '#lib/ui/menu';

/** `text` as this platform writes it: ⌘⌥⇧ on Apple, the words elsewhere. */
export function shortcutLabel(text: string): string {
	return formatLabel(text, isApplePlatform());
}

/** Only chords with handlers in the shell, editor or page history. */
export function shortcutSections(): { title: string; rows: { label: string; keys: string[] }[] }[] {
	return [
		{ title: m.shortcuts_navigation(), rows: [
			{ label: m.shortcuts_search(), keys: ['Ctrl+P', 'Ctrl+K'] },
			{ label: m.shortcuts_history_nav(), keys: ['Ctrl+[', 'Ctrl+]'] },
			{ label: m.shortcuts_parent(), keys: ['Ctrl+Shift+U'] },
			{ label: m.shortcuts_row_panel(), keys: ['Ctrl+Shift+K', 'Ctrl+Shift+J'] },
			{ label: m.shortcuts_sidebar(), keys: ['Ctrl+\\'] },
			{ label: m.shortcuts_theme(), keys: ['Ctrl+Shift+L', 'Ctrl+Alt+L'] },
			{ label: m.shortcuts_toggles(), keys: ['Ctrl+Alt+T'] },
			{ label: m.shortcuts_new_page(), keys: ['Ctrl+Alt+N'] },
			{ label: m.shortcuts_new_window(), keys: ['Ctrl+Alt+Shift+N'] },
			{ label: m.shortcuts_help(), keys: ['Ctrl+Shift+/'] },
			{ label: m.shortcuts_history(), keys: ['Ctrl+Alt+H'] },
			{ label: m.shortcuts_version(), keys: ['Ctrl+Alt+S'] }
		] },
		{ title: m.shortcuts_blocks(), rows: [
			{ label: m.shortcuts_command(), keys: ['Ctrl+/'] },
			{ label: m.shortcuts_slash(), keys: ['/'] },
			{ label: m.shortcuts_color(), keys: ['/red'] },
			{ label: m.shortcuts_emoji(), keys: [':smile:'] },
			{ label: m.shortcuts_turn(), keys: ['Ctrl+Alt+0–8', 'Ctrl+Shift+0–8'] },
			{ label: m.block_turn_into_page(), keys: ['Ctrl+Shift+9'] },
			{ label: m.shortcuts_indent(), keys: ['Tab', 'Shift+Tab'] },
			{ label: m.shortcuts_move(), keys: ['Ctrl+Shift+↑', 'Ctrl+Shift+↓'] },
			{ label: m.shortcuts_duplicate(), keys: ['Ctrl+D'] },
			{ label: m.shortcuts_comment(), keys: ['Ctrl+Shift+M'] },
			{ label: m.shortcuts_check(), keys: ['Ctrl+Enter'] },
			{ label: m.shortcuts_table_menu(), keys: ['Shift+F10', 'Menu'] }
		] },
		{ title: m.shortcuts_text(), rows: [
			{ label: m.shortcuts_inline_code(), keys: ['Ctrl+E'] },
			{ label: m.shortcuts_equation(), keys: ['Ctrl+Shift+E'] },
			{ label: m.shortcuts_equation_typed(), keys: ['$$…$$'] },
			{ label: m.shortcuts_strike(), keys: ['Ctrl+Shift+S', 'Ctrl+Shift+X'] },
			{ label: m.shortcuts_highlight(), keys: ['Ctrl+Shift+H'] },
			{ label: m.shortcuts_link(), keys: ['Ctrl+K'] },
			{ label: m.shortcuts_undo(), keys: ['Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y'] },
			{ label: m.shortcuts_autoreplace(), keys: ['->', '<-', '<->', '=>', '--'] },
			{ label: m.shortcuts_undo_replace(), keys: ['Backspace', 'Ctrl+Z'] }
		] },
		{ title: m.shortcuts_selection(), rows: [
			{ label: m.shortcuts_select_block(), keys: ['Esc'] },
			{ label: m.shortcuts_extend(), keys: ['Shift+↑', 'Shift+↓'] },
			{ label: m.shortcuts_select_all(), keys: ['Ctrl+A'] },
			{ label: m.shortcuts_cells(), keys: ['Shift+↑ ↓ ← →', 'Shift+Click'] },
			{ label: m.shortcuts_cells_column(), keys: ['Ctrl+A'] },
			{ label: m.shortcuts_rows(), keys: ['Shift+Space', 'Shift+Click'] },
			{ label: m.shortcuts_sub_open(), keys: ['Alt+→', 'Alt+←'] },
			{ label: m.shortcuts_sub_move(), keys: ['Alt+Shift+→', 'Alt+Shift+←'] }
		] }
	];
}
