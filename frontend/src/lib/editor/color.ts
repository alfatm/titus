// offidia's block colours (`ui-color.js`): a block wears one colour — a name (`red`) paints its text,
// a `name_bg` (`red_bg`) a ground behind the row; those are the values the model stores (`schema.ts`
// checks them). The words a colour answers to are English and Russian whatever the interface language
// (D-003): its key, its English and Russian names, a background's each of those with ` background`,
// ` bg` and ` фон`. In the slash menu the colour rows rank among the block rows (`slash.ts`): a name
// matches at its start or anywhere inside, the generic words (`color`, `background`) only at their
// start — as offidia matches them (ui-color.js:88-105).

import * as m from '#lib/paraglide/messages.js';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { COLOR_NAMES } from './model/schema';
import type { SlashSection } from './slash';

/** The swatch every colour row shows (ui-color.js:5). */
const SWATCH = 'font-weight: 600; border-radius: 3px; padding: 0 5px;';

/** A colour's label in the interface language. */
const COLOR_LABEL: Readonly<Record<string, () => string>> = {
	gray: m.color_gray, brown: m.color_brown, orange: m.color_orange, yellow: m.color_yellow, green: m.color_green,
	blue: m.color_blue, purple: m.color_purple, pink: m.color_pink, red: m.color_red
};

/** The words a colour is typed as besides its key, in English and Russian whatever the interface language. */
const COLOR_ALIAS: Readonly<Record<string, string>> = {
	gray: 'grey серый', brown: 'коричневый', orange: 'оранжевый', yellow: 'жёлтый желтый', green: 'зелёный зеленый',
	blue: 'синий голубой', purple: 'фиолетовый пурпурный', pink: 'розовый', red: 'красный'
};
const DEFAULT_NAMES: readonly string[] = ['default', 'none', 'по умолчанию', 'без цвета', 'убрать цвет'];
const TEXT_WORDS: readonly string[] = ['color', 'text color', 'цвет', 'цвет текста'];
const BACKGROUND_WORDS: readonly string[] = ['color', 'background', 'bg', 'цвет', 'фон'];

/** offidia's `colorItems` (ui-color.js:4-13) without its section heads: Default, the nine text colours,
 * the nine backgrounds, in that order; `apply` gets `''`, `'red'` or `'red_bg'`. */
export function colorRows(apply: (color: string) => void): MenuItemData[] {
	const rows: MenuItemData[] = [{ label: m.color_default(), icon: 'A', iconStyle: SWATCH, action: () => apply('') }];
	for (const c of COLOR_NAMES) {
		rows.push({
			label: COLOR_LABEL[c](),
			icon: 'A',
			iconStyle: `${SWATCH} color: var(--t-${c});`,
			action: () => apply(c)
		});
	}
	for (const c of COLOR_NAMES) {
		rows.push({
			label: m.color_background({ color: COLOR_LABEL[c]() }),
			icon: 'A',
			iconStyle: `${SWATCH} background: var(--b-${c});`,
			action: () => apply(`${c}_bg`)
		});
	}
	return rows;
}

/** offidia's `colorItems` with its section heads (ui-color.js:4-13): *Text color* over Default and the nine text
 * colours, *Background color* over the nine backgrounds — the block menu's colour submenu. */
export function colorEntries(apply: (color: string) => void): MenuEntry[] {
	const rows = colorRows(apply);
	const text = COLOR_NAMES.length + 1;
	return [
		{ section: m.color_hint_text() },
		...rows.slice(0, text),
		{ section: m.color_hint_background() },
		...rows.slice(text)
	];
}

/** The slash menu's *Color* section (offidia's `withColorSlash`, ui-color.js:88-105): the colour rows
 * with their hints, their names as `words` and the generic words as `prefixWords`; `slashMenu` ranks them. */
export function colorSection(apply: (color: string) => void): SlashSection {
	const rows = colorRows(apply).map((row, i) => {
		const name = i === 0 ? '' : COLOR_NAMES[(i - 1) % COLOR_NAMES.length];
		const bg = i > COLOR_NAMES.length;
		const own = name === '' ? DEFAULT_NAMES : [name, ...COLOR_ALIAS[name].split(' ')];
		const names = bg
			? [...own.flatMap((n) => [`${n} background`, `${n} bg`, `${n} фон`]), `${name}_bg`]
			: own;
		const generic = bg ? BACKGROUND_WORDS : TEXT_WORDS;
		const hint = name === '' ? m.color_hint_clear() : bg ? m.color_hint_background() : m.color_hint_text();
		return { item: { ...row, hint }, words: names, prefixWords: generic };
	});
	return { title: m.color_section(), rows };
}

/** How a block wears its colour (view-page.js:177-181): a name paints the text, `name_bg` the ground.
 * The model hands back only valid names. */
export function blockColor(color: string | undefined): { fg?: string; bg?: string } {
	if (color === undefined) return {};
	if (color.endsWith('_bg')) return { bg: color.slice(0, -3) };
	return { fg: color };
}
