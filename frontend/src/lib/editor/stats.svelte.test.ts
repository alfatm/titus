/**
 * How long a page is, as the ⋯'s foot tells it: `textStats`, the text a reader sees (`blockText`, `pageText`,
 * `rangeText`) and the lines `statsNotes` makes. The client project (jsdom): a stored text is sanitised as it is drawn.
 * Each test names in a comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { versionStamp } from '#lib/history/history';
import * as m from '#lib/paraglide/messages.js';
import type { BlockView } from './model/schema';
import { blockText, pageText, rangeText, statsNotes, textStats } from './stats';
import type { StatsInput } from './stats';

let next = 0;
/** A block of `type` with `fields`, its id and place made up. */
function block(type: BlockView['type'], fields: Partial<BlockView> = {}): BlockView {
	next += 1;
	return { id: `b${next}`, type, pos: `a${next}`, indent: 0, ...fields };
}

describe('textStats', () => {
	it('counts words between spaces, characters with and without spaces, line breaks and zero widths as nothing', () => {
		// Mutation caught: a line break counted as a character; a zero-width space counted; a surrogate pair counted as
		// two characters; white space other than the space kept in the count without spaces.
		const s = textStats('one two\nthree\u200b 😀\tfour');
		expect(s.words).toBe(5);
		expect(s.chars).toBe([...'one twothree 😀\tfour'].length);
		expect(s.noSpace).toBe([...'onetwothree😀four'].length);
	});

	it('reads words of any alphabet at 220 a minute and ideographs at 500', () => {
		// Mutation caught: only Latin words read (offidia's pattern: a Russian page reads in no time); an ideograph read as
		// a word, or a run of them as one word; a digit or an apostrophe splitting a word.
		expect(textStats('Привет, мир! Γειά σου κόσμε').minutes).toBeCloseTo(5 / 220);
		expect(textStats("don't stop 2026").minutes).toBeCloseTo(3 / 220);
		expect(textStats('漢字かな한글').minutes).toBeCloseTo(6 / 500);
		expect(textStats('漢字 and words').minutes).toBeCloseTo(2 / 500 + 2 / 220);
	});
});

describe('the text a reader sees', () => {
	it('counts the title, rich text, code, cells, captions and a file’s name; nothing a block only draws', () => {
		// Mutation caught: the title left out; a table's cells, a caption or a file's name not counted; a video's name,
		// which only paper shows, counted; a bookmark's title or description not; the markup of a rich text counted; a divider, a link to a page, a contents or a trail counting words of their own.
		const blocks = [
			block('h1', { html: 'Big <b>bold</b> head' }),
			block('code', { text: 'let x = 1;' }),
			block('table', {
				table: { cols: [{ id: 'c1' }, { id: 'c2' }], rows: [{ id: 'r1', cells: [{ col: 'c1', html: 'cell one' }, { col: 'c2', html: 'two' }] }] }
			}),
			block('image', { src: 'asset:x', html: 'a <i>caption</i>' }),
			block('file', { src: 'asset:y', name: 'report.pdf', html: '' }),
			block('audio', { src: 'asset:z', name: 'talk.mp3' }),
			block('pdf', { src: 'asset:w', name: 'plan.pdf' }),
			block('video', { src: 'asset:v', name: 'clip.mp4' }),
			block('bookmark', { src: 'https://example.com/', name: 'A site', desc: 'about it' }),
			block('divider'),
			block('page', { page: 'p1' }),
			block('toc'),
			block('breadcrumb')
		];
		expect(pageText('The title', blocks).split('\n').filter((line) => line !== '')).toEqual([
			'The title',
			'Big bold head',
			'let x = 1;',
			'cell one',
			'two',
			'a caption',
			'report.pdf',
			'talk.mp3',
			'plan.pdf',
			'A site',
			'about it'
		]);
	});

	it('counts the blocks inside a closed toggle as any others', () => {
		// Mutation caught: the text read from what is drawn, so the blocks a closed toggle hides go uncounted.
		const blocks = [block('toggle', { html: 'Closed', open: false }), block('p', { html: 'hidden words here', indent: 1 })];
		expect(textStats(pageText('', blocks)).words).toBe(4);
	});

	it('counts an equation as one word and one character, inside text and as a block', () => {
		// Mutation caught: an equation's TeX counted word by word; an empty equation block counted as one; the text's own
		// private use character taken for an equation.
		const inline = block('p', { html: 'area <span data-tex="">\\pi r^2 + x</span> here' });
		expect(textStats(blockText(inline))).toMatchObject({ words: 3, chars: 'area x here'.length });
		expect(textStats(blockText(block('equation', { text: 'e = mc^2' })))).toMatchObject({ words: 1, chars: 1 });
		expect(blockText(block('equation', { text: '  ' }))).toBe('');
		expect(textStats(blockText(block('p', { html: 'a\ue002b' }))).chars).toBe(2);
	});

	it('reads the words a range selects: an equation as one, each block and line its own line, no buttons', () => {
		// Mutation caught: two blocks' words run together into one; an equation's TeX counted word by word; an empty
		// equation block's hint counted; a button's or
		// an icon's text counted; a line break joining two words.
		const root = document.createElement('div');
		root.innerHTML =
			'<div class="blk"><div class="txt">first <span data-tex="">a + b</span> end<br>next</div></div>' +
			'<div class="blk"><button>Open</button><span aria-hidden="true">⋮⋮</span><div class="txt">second</div></div>' +
			'<div class="blk"><div data-eq><span class="tex">a + b</span></div></div><div class="blk"><div data-eq>Add an equation</div></div>';
		document.body.append(root);
		const range = document.createRange();
		range.selectNodeContents(root);
		const s = textStats(rangeText(range));
		root.remove();
		expect(s.words).toBe(6);
		expect(s.noSpace).toBe('first'.length + 1 + 'end'.length + 'next'.length + 'second'.length + 1);
	});
});

describe('statsNotes', () => {
	const base: StatsInput = {
		title: 'Title',
		blocks: [block('p', { html: 'one two three' })],
		selected: null,
		created: null,
		edited: null,
		now: new Date('2026-12-25T12:00:00Z'),
		locale: 'en'
	};
	const notes = (input: StatsInput): string[] => statsNotes(input).map((one) => ('note' in one ? one.note : ''));

	it('tells words and blocks, characters and the reading time, each a plain note', () => {
		// Mutation caught: a line missing or out of order; a short page given minutes instead of "less than a minute"; the
		// blocks counted from the text instead of the page; a line made a row.
		expect(statsNotes(base).every((one) => 'note' in one)).toBe(true);
		expect(notes(base)).toEqual([
			`${m.page_stats_words({ count: 4, shown: '4' })} · ${m.page_stats_blocks({ count: 1, shown: '1' })}`,
			m.page_stats_chars({ count: 18, shown: '18', bare: '16' }),
			m.page_stats_read_short()
		]);
	});

	it('writes the numbers as the locale writes them, and rounds the minutes', () => {
		// Mutation caught: a large count written without its group separator; minutes floored or left fractional.
		const words = Array.from({ length: 1210 }, () => 'word').join(' ');
		const lines = notes({ ...base, title: '', blocks: [block('p', { html: words })] });
		expect(lines[0]).toContain('1,210');
		expect(lines[2]).toBe(m.page_stats_read({ count: 6, shown: '6' }));
	});

	it('puts the selection first, with its blocks when whole blocks are selected', () => {
		// Mutation caught: the selection left out, put under the page's lines, given a blocks count for selected words, or
		// shown for a selection of white space alone.
		const words = notes({ ...base, selected: { text: 'two three', blocks: 0 } });
		expect(words[0]).toBe(
			m.page_stats_selected({
				stats: `${m.page_stats_words({ count: 2, shown: '2' })} · ${m.page_stats_chars({ count: 9, shown: '9', bare: '8' })}`
			})
		);
		expect(words).toHaveLength(4);
		const blocks = notes({ ...base, selected: { text: 'one two three', blocks: 2 } });
		expect(blocks[0]).toContain(m.page_stats_blocks({ count: 2, shown: '2' }));
		expect(notes({ ...base, selected: { text: ' \n ', blocks: 0 } })).toHaveLength(3);
	});

	it('tells who made the page and who edited it last, when, only as far as the tree tells it', () => {
		// Mutation caught: the creation or the last edit line missing, swapped, or made up while the tree holds no page.
		const lines = notes({
			...base,
			created: { at: '2026-12-01T09:00:00Z', by: 'Ann' },
			edited: { at: '2026-12-24T18:30:00Z', by: 'Bob' }
		});
		expect(lines[3]).toBe(m.page_stats_created({ time: versionStamp('2026-12-01T09:00:00Z', base.now, 'en'), name: 'Ann' }));
		expect(lines[4]).toBe(m.page_last_edited({ time: versionStamp('2026-12-24T18:30:00Z', base.now, 'en'), name: 'Bob' }));
		expect(lines).toHaveLength(5);
		expect(notes({ ...base, edited: { at: '2026-12-24T18:30:00Z', by: 'Bob' } })).toHaveLength(4);
	});
});

describe('the words in Russian', () => {
	it('take the right plural for one, a few and many', () => {
		// Mutation caught: one form for every count ("5 слова", "1 минут"), or the few and many forms swapped.
		const ru = { locale: 'ru' as const };
		const words = [1, 3, 5, 21].map((count) => m.page_stats_words({ count, shown: String(count) }, ru));
		expect(words).toEqual(['1 слово', '3 слова', '5 слов', '21 слово']);
		const blocks = [1, 2, 11].map((count) => m.page_stats_blocks({ count, shown: String(count) }, ru));
		expect(blocks).toEqual(['1 блок', '2 блока', '11 блоков']);
		expect(m.page_stats_chars({ count: 4, shown: '4', bare: '3' }, ru)).toBe('4 знака (без пробелов 3)');
		const minutes = [1, 2, 5].map((count) => m.page_stats_read({ count, shown: String(count) }, ru));
		expect(minutes).toEqual(['Читать около 1 минуты', 'Читать около 2 минут', 'Читать около 5 минут']);
	});
});

describe('a date in the statistics (D-044)', () => {
	it('is one word and one character, whatever it holds', () => {
		// Mutation caught: a date counted as its stored words (`2026-12-26 15:00`, two words) or its drawn ones.
		const s = textStats(blockText(block('p', { html: 'by <span data-date="2026-12-26T15:00">2026-12-26 15:00</span> ok' })));
		expect(s.words).toBe(3);
		expect(s.chars).toBe('by x ok'.length);
	});
});
