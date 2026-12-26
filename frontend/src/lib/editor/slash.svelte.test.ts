/**
 * The client project (see `vitest.config.ts`): the slash menu's data — the sections and rows
 * `slashEntries` builds over the block types Titus has, and the seam `slashMenu` keeps for the sections
 * later lanes add (colours, block actions) over hand-made rows. Each test names in a comment the
 * mutation it catches.
 */
import { describe, expect, it, vi } from 'vitest';

import * as m from '#lib/paraglide/messages.js';

import { isRow, isSection } from '#lib/ui/menu';
import type { MenuEntry, MenuItemData } from '#lib/ui/menu';
import { slashEntries, slashMenu, matchRank, normalQuery, rankRows } from './slash';
import type { SlashAction, SlashDatabase, SlashKind, SlashRow, SlashSection } from './slash';

/** The entries' shape as one list: section titles and row labels alike. */
const shown = (entries: MenuEntry[]): string[] => entries.map((entry) => (isSection(entry) ? entry.section : isRow(entry) ? entry.label : entry.note));
/** The rows' labels, sections left out. */
const labels = (entries: MenuEntry[]): string[] => entries.flatMap((entry) => (isRow(entry) ? [entry.label] : []));
/** The row drawn with `label`, or a failure naming it. */
function rowOf(entries: MenuEntry[], label: string): MenuItemData {
	for (const entry of entries) {
		if (isRow(entry) && entry.label === label) return entry;
	}
	throw new Error(`no row ${label}`);
}

const HEADINGS = ['Heading 1', 'Heading 2', 'Heading 3', 'Toggle heading 1', 'Toggle heading 2', 'Toggle heading 3'];

describe('the block rows', () => {
	it('an empty query shows Basic blocks with its twelve rows in order, then Advanced blocks with the toggle headings, the table, the table of contents, the breadcrumb, the block equation, the Mermaid diagram and the inline equation, then Color with the nineteen colour rows', () => {
		// Mutation caught: a section missing; the rows' order changed; the table of contents, the breadcrumb, either
		// equation, the Mermaid diagram, the date or the reminder left out of Advanced blocks, or out of offidia's order (the
		// table, the table of contents, the breadcrumb, the block equation, the inline one).
		expect(shown(slashEntries('', () => {}, () => {}, () => {}))).toEqual([
			'Basic blocks',
			'Text',
			'Heading 1',
			'Heading 2',
			'Heading 3',
			'Bulleted list',
			'Numbered list',
			'To-do list',
			'Toggle list',
			'Quote',
			'Callout',
			'Code',
			'Divider',
			'Advanced blocks',
			'Toggle heading 1',
			'Toggle heading 2',
			'Toggle heading 3',
			'Table',
			'Table of contents',
			'Breadcrumb',
			'Block equation',
			'Mermaid diagram',
			'Inline equation',
			'Date',
			'Reminder',
			'Color',
			'Default',
			'Gray',
			'Brown',
			'Orange',
			'Yellow',
			'Green',
			'Blue',
			'Purple',
			'Pink',
			'Red',
			'Gray background',
			'Brown background',
			'Orange background',
			'Yellow background',
			'Green background',
			'Blue background',
			'Purple background',
			'Pink background',
			'Red background',
			'Actions',
			'Duplicate',
			'Delete',
			'Turn into'
		]);
	});

	it('a query matches the labels, the keywords and the kinds — trimmed and lower-cased, flat, no sections', () => {
		// Mutation caught: no trim or lower-case; the keywords or the kind left out of the haystack; the
		// sections kept while filtering; D2's aliases missing.
		// The table of contents lists headings, so its keywords match them too: after the headings, by its rank.
		expect(labels(slashEntries('head', () => {}, () => {}, () => {}))).toEqual([...HEADINGS, 'Table of contents']);
		expect(labels(slashEntries('заголов', () => {}, () => {}, () => {}))).toEqual([...HEADINGS, 'Table of contents']);
		expect(labels(slashEntries('  LIST ', () => {}, () => {}, () => {}))).toEqual([
			'Bulleted list',
			'Numbered list',
			'To-do list',
			'Toggle list'
		]);
		expect(labels(slashEntries('th2', () => {}, () => {}, () => {}))).toEqual(['Toggle heading 2']);
		expect(labels(slashEntries('plain', () => {}, () => {}, () => {}))).toEqual(['Text']);
		expect(labels(slashEntries('##', () => {}, () => {}, () => {}))).toEqual(['Heading 2', 'Heading 3']);
		expect(labels(slashEntries('zzz', () => {}, () => {}, () => {}))).toEqual([]);
	});

	it('both equations are found by their words in either language', () => {
		// Mutation caught: an equation's keywords left out of the haystack (`latex` or `формула` finding nothing).
		for (const query of ['latex', 'формула', 'уравнение', 'math']) {
			expect(labels(slashEntries(query, () => {}, () => {}, () => {})), query).toContain('Inline equation');
			expect(labels(slashEntries(query, () => {}, () => {}, () => {})), query).toContain('Block equation');
		}
	});

	it('the Mermaid diagram row is found by its words in either language', () => {
		// Mutation caught: the row's keywords left out of the haystack (`flowchart` or `схема` finding nothing).
		for (const query of ['mermaid', 'flowchart', 'diagram', 'диаграмма', 'схема', 'блок-схема', 'граф']) {
			expect(labels(slashEntries(query, () => {}, () => {}, () => {})), query).toContain('Mermaid diagram');
		}
	});

	it('the Date row is found by its words in either language', () => {
		// Mutation caught: the Date row's keywords left out of the haystack (`сегодня` or `today` finding nothing).
		for (const query of ['date', 'today', 'дата', 'сегодня', 'число']) {
			expect(labels(slashEntries(query, () => {}, () => {}, () => {})), query).toContain('Date');
		}
	});

	it('with `media`, the Media section stands right after Basic blocks, as offidia and Notion order it', () => {
		// Mutation caught: the Media section placed after Advanced blocks, or before Basic blocks.
		const titles = slashEntries('', () => {}, () => {}, () => {}, false, () => {}).flatMap((entry) =>
			isSection(entry) ? [entry.section] : []
		);
		expect(titles.slice(0, 3)).toEqual(['Basic blocks', 'Media', 'Advanced blocks']);
	});

	it('a row runs its kind through `pick`', () => {
		// Mutation caught: a row wired to the wrong kind.
		const pick = vi.fn<(kind: SlashKind) => void>();
		const entries = slashEntries('', pick, () => {}, () => {});
		rowOf(entries, 'Quote').action?.();
		rowOf(entries, 'Toggle heading 1').action?.();
		expect(pick.mock.calls).toEqual([['quote'], ['th1']]);
	});
});

describe('the actions rows', () => {
	it('an empty query ends with Actions: Duplicate, Delete, Turn into; the query finds them and a pick runs the action', () => {
		// Mutation caught: the section missing or out of place; a row wired to the wrong action.
		const act = vi.fn<(action: SlashAction) => void>();
		expect(shown(slashEntries('', () => {}, () => {}, act)).slice(-4)).toEqual([
			'Actions',
			'Duplicate',
			'Delete',
			'Turn into'
		]);
		expect(labels(slashEntries('dup', () => {}, () => {}, act))[0]).toBe('Duplicate');
		expect(labels(slashEntries('удал', () => {}, () => {}, act))[0]).toBe('Delete');
		expect(labels(slashEntries('turn', () => {}, () => {}, act))[0]).toBe('Turn into');
		const entries = slashEntries('', () => {}, () => {}, act);
		rowOf(entries, 'Duplicate').action?.();
		rowOf(entries, 'Delete').action?.();
		rowOf(entries, 'Turn into').action?.();
		expect(act.mock.calls).toEqual([['duplicate'], ['delete'], ['turn']]);
	});

	it('*Move to* joins *Actions* after *Delete* only when the editor can move blocks, and the query finds it by its words', () => {
		// Mutation caught: the row offered with no way to move; the words missing.
		const act = vi.fn<(action: SlashAction) => void>();
		expect(shown(slashEntries('', () => {}, () => {}, act, true)).slice(-5)).toEqual([
			'Actions',
			'Duplicate',
			'Delete',
			'Move to',
			'Turn into'
		]);
		expect(shown(slashEntries('', () => {}, () => {}, act))).not.toContain('Move to');
		expect(labels(slashEntries('movet', () => {}, () => {}, act, true))[0]).toBe('Move to');
		rowOf(slashEntries('', () => {}, () => {}, act, true), 'Move to').action?.();
		expect(act.mock.calls).toEqual([['moveto']]);
	});
});

describe('the page rows', () => {
	it('with `pages`, the Pages section stands right after Media — after Basic blocks when there is no media; without `pages`, none of it shows', () => {
		// Mutation caught: the section placed after Advanced blocks or before Media; it offered though the
		// caller gives no seam (an editor without `ops` would be asked picks it cannot answer).
		const sections = (entries: MenuEntry[]): string[] =>
			entries.flatMap((entry) => (isSection(entry) ? [entry.section] : []));
		expect(sections(slashEntries('', () => {}, () => {}, () => {}, false, () => {}, () => {}))).toEqual([
			'Basic blocks',
			'Media',
			'Pages',
			'Advanced blocks',
			'Color',
			'Actions'
		]);
		const shownNoMedia = shown(slashEntries('', () => {}, () => {}, () => {}, false, undefined, () => {}));
		expect(sections(slashEntries('', () => {}, () => {}, () => {}, false, undefined, () => {}))).toEqual([
			'Basic blocks',
			'Pages',
			'Advanced blocks',
			'Color',
			'Actions'
		]);
		const at = shownNoMedia.indexOf('Pages');
		expect(at).toBeGreaterThan(0);
		expect(shownNoMedia.slice(at + 1, at + 3)).toEqual(['Sub-page', 'Link to page']);
		expect(shown(slashEntries('', () => {}, () => {}, () => {}))).not.toContain('Pages');
		expect(labels(slashEntries('', () => {}, () => {}, () => {}))).not.toContain('Sub-page');
	});

	it('the Database section stands after Advanced blocks where its seam is given, its rows found by database and by their kinds', () => {
		// Mutation caught: the section offered without its seam (an editor that reaches no page would be asked for a
		// database); placed before Advanced blocks (`/table` + Enter would make a database instead of a simple table); a
		// row wired to another kind (the gallery's, the chart's, the form's and the feed's among them); the word *database*, English or
		// Russian, finding none of its rows.
		const sections = (entries: MenuEntry[]): string[] =>
			entries.flatMap((entry) => (isSection(entry) ? [entry.section] : []));
		const databases = vi.fn<(row: SlashDatabase) => void>();
		const entries = slashEntries('', () => {}, () => {}, () => {}, false, undefined, () => {}, false, databases);
		expect(sections(entries)).toEqual(['Basic blocks', 'Pages', 'Advanced blocks', 'Database', 'Color', 'Actions']);
		const list = shown(entries);
		expect(list.slice(list.indexOf('Database'), list.indexOf('Database') + 11)).toEqual([
			'Database',
			'Table',
			'Board',
			'List',
			'Calendar',
			'Gallery',
			'Timeline',
			'Chart',
			'Form',
			'Feed',
			'Linked view of a database'
		]);
		expect(sections(slashEntries('', () => {}, () => {}, () => {}, false, undefined, () => {}))).not.toContain('Database');
		const db = entries.slice(list.indexOf('Database') + 1, list.indexOf('Database') + 11);
		for (const row of db) if (isRow(row)) row.action?.();
		expect(databases.mock.calls.map((call) => call[0])).toEqual(['table', 'board', 'list', 'calendar', 'gallery', 'timeline', 'chart', 'form', 'feed', 'linked']);
		const found = (q: string): string[] => labels(slashEntries(q, () => {}, () => {}, () => {}, false, undefined, () => {}, false, databases));
		for (const q of ['database', 'база данных']) {
			expect(found(q), q).toEqual(expect.arrayContaining(['Table', 'Board', 'List', 'Calendar', 'Gallery', 'Timeline', 'Chart', 'Form', 'Feed', 'Linked view of a database']));
			expect(found(q).filter((one) => one === 'Table'), q).toHaveLength(1);
		}
		const tables = slashEntries('table', () => {}, () => {}, () => {}, false, undefined, () => {}, false, databases).filter(isRow);
		expect(tables.slice(0, 2).map((row) => [row.label, row.hint])).toEqual([
			['Table', m.slash_table_hint()],
			['Table', m.slash_db_table_hint()]
		]);
		expect(found('доска')).toEqual(['Board']);
		expect(found('галерея')).toEqual(['Gallery']);
	});

	it('a page row runs its row through the seam, and the query finds the rows by their Russian words', () => {
		// Mutation caught: a row wired to the wrong seam value; the Russian words left out of the match.
		const pages = vi.fn<(row: 'subpage' | 'link') => void>();
		const entries = slashEntries('', () => {}, () => {}, () => {}, false, undefined, pages);
		rowOf(entries, 'Sub-page').action?.();
		rowOf(entries, 'Link to page').action?.();
		expect(pages.mock.calls).toEqual([['subpage'], ['link']]);
		expect(labels(slashEntries('подстр', () => {}, () => {}, () => {}, false, undefined, pages))[0]).toBe('Sub-page');
		expect(labels(slashEntries('ссылк', () => {}, () => {}, () => {}, false, undefined, pages))[0]).toBe('Link to page');
	});
});

describe('the seam for later sections', () => {
	it('a later lane’s rows come through: titles with no query, a flat match list with one', () => {
		// Mutation caught: a later section's rows left out of the flat list; the words left out of the
		// match; the titles kept under a query.
		const alpha: SlashRow = { item: { label: 'Alpha' }, words: ['one'] };
		const beta: SlashRow = { item: { label: 'Beta' }, words: ['alphabet'] };
		const sections: SlashSection[] = [
			{ title: 'S1', rows: [alpha] },
			{ title: 'S2', rows: [beta] }
		];
		expect(shown(slashMenu('', sections))).toEqual(['S1', 'Alpha', 'S2', 'Beta']);
		expect(shown(slashMenu('alpha', sections))).toEqual(['Alpha', 'Beta']);
		expect(labels(slashMenu('one', sections))).toEqual(['Alpha']);
		expect(slashMenu('zzz', sections)).toEqual([]);
	});
});

describe('ranking', () => {
	it('normalQuery trims, lower-cases and folds each run of whitespace to one space', () => {
		// Mutation caught: runs of spaces not folded.
		expect(normalQuery('  Toggle   Heading 2 ')).toBe('toggle heading 2');
	});

	it('matchRank scores a row 1 to 5, best match first, and 0 for no match', () => {
		// Mutation caught: the label compared without lower-casing (1 becomes 0); the label-word step
		// missing (3 becomes 5); steps 2 and 3 swapped; the words left out of step 5.
		const heading2: SlashRow = { item: { label: 'Heading 2' }, words: [] };
		const toggleHeading2: SlashRow = { item: { label: 'Toggle heading 2' }, words: [] };
		const text: SlashRow = { item: { label: 'Text' }, words: ['plain'] };
		const divider: SlashRow = { item: { label: 'Divider' }, words: ['separator'] };
		const bulleted: SlashRow = { item: { label: 'Bulleted list' }, words: ['bullet', 'list'] };
		expect(matchRank('heading 2', heading2)).toBe(1);
		expect(matchRank('head', heading2)).toBe(2);
		expect(matchRank('head', toggleHeading2)).toBe(3);
		expect(matchRank('pla', text)).toBe(4);
		expect(matchRank('rat', divider)).toBe(5);
		expect(matchRank('eted', bulleted)).toBe(5);
		expect(matchRank('zzz', bulleted)).toBe(0);
	});

	it('prefix words match at their start only, never inside', () => {
		// Mutation caught: prefix words matched inside.
		const redBg: SlashRow = {
			item: { label: 'Red background' },
			words: ['red background'],
			prefixWords: ['color', 'bg']
		};
		expect(matchRank('col', redBg)).toBe(4);
		expect(matchRank('bg', redBg)).toBe(4);
		expect(matchRank('olo', redBg)).toBe(0);
	});

	it('rankRows keeps matches of every rank in rank order and ties in list order', () => {
		// Mutation caught: ties sorted by label instead of kept in order (Beta three would come before
		// Beta two); a non-match kept; the order reversed.
		const row = (label: string, words: string[] = []): SlashRow => ({ item: { label }, words });
		const rows = [row('Alpha', ['xbeta']), row('Beta two'), row('Gamma'), row('Beta'), row('Beta three')];
		expect(rankRows('beta', rows).map((hit) => hit.item.label)).toEqual(['Beta', 'Beta two', 'Beta three', 'Alpha']);
	});

	it('slashEntries under a query: the rows typed out first, the substring hit last', () => {
		// Mutation caught: the fixed order kept (Divider would be third). The table of contents comes by its kind,
		// `toc`, and the date by `today`, words that start with the query.
		expect(labels(slashEntries('to', () => {}, () => {}, () => {}))).toEqual([
			'To-do list',
			'Toggle list',
			'Toggle heading 1',
			'Toggle heading 2',
			'Toggle heading 3',
			'Table of contents',
			'Date',
			'Divider',
			'Turn into'
		]);
	});

	it('a colour name typed ranks its rows among the block rows, not after them', () => {
		// Mutation caught: the colour rows left out of the ranking (appended after the block rows).
		expect(labels(slashEntries('red', () => {}, () => {}, () => {}))).toEqual(['Red', 'Red background', 'Numbered list']);
	});
});
describe('the media rows', () => {
	it('Media holds Image, Video, Audio, File and PDF in offidia\'s order, each running its kind, found by its Russian words', () => {
		// Mutation caught: a player's row missing or out of offidia's order; a row wired to another kind (`/video`
		// making a file block); the Russian keywords left out (`видео` finds nothing).
		const media = vi.fn();
		const entries = slashEntries('', () => {}, () => {}, () => {}, false, media);
		const all = shown(entries);
		const at = all.indexOf('Media');
		expect(all.slice(at + 1, at + 6)).toEqual(['Image', 'Video', 'Audio', 'File', 'PDF']);
		for (const label of ['Video', 'Audio', 'PDF']) rowOf(entries, label).action?.();
		expect(media.mock.calls).toEqual([['video'], ['audio'], ['pdf']]);
		const first = (query: string): string | undefined =>
			labels(slashEntries(query, () => {}, () => {}, () => {}, false, media))[0];
		expect(first('видео')).toBe('Video');
		expect(first('музыка')).toBe('Audio');
		expect(first('пдф')).toBe('PDF');
		expect(first('movie')).toBe('Video');
	});

	it('Web bookmark and Embed follow PDF, each running its kind, found by their Russian words and the services', () => {
		// Mutation caught: the two rows missing, out of offidia's order or wired to a file kind; the services or the
		// Russian keywords left out (`закладка`, `youtube` finding nothing).
		const media = vi.fn();
		const entries = slashEntries('', () => {}, () => {}, () => {}, false, media);
		const all = shown(entries);
		const at = all.indexOf('PDF');
		expect(all.slice(at + 1, at + 3)).toEqual(['Web bookmark', 'Embed']);
		rowOf(entries, 'Web bookmark').action?.();
		rowOf(entries, 'Embed').action?.();
		expect(media.mock.calls).toEqual([['bookmark'], ['embed']]);
		const first = (query: string): string | undefined =>
			labels(slashEntries(query, () => {}, () => {}, () => {}, false, media))[0];
		expect(first('закладка')).toBe('Web bookmark');
		expect(first('youtube')).toBe('Embed');
		expect(first('встроить')).toBe('Embed');
	});
});
