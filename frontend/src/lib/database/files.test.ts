/**
 * A row's files (D-059) in the model: read as the server reads them, shown, filtered, sorted, counted, written to a
 * CSV, typed or pasted, read by a formula, and sent on the wire. Each test names the mutation it catches.
 */

import { describe, expect, it } from 'vitest';

import { calculate, calcsFor } from './calc';
import { toCsv } from './csv';
import { filesShown, movedFile, renamedFile, typedLink, uploadedFile, withFiles, withoutFile } from './files';
import { applyFilter, opKind } from './filter';
import { withFormulas } from './formula/columns';
import { rowOf, valueInput } from './rows-api';
import { applySorts } from './sort';
import { database, prop, row, words } from './test-rows';
import { cleanFileName, filesText, linkName, parseValue, readValue, sameValue, shown, valueFor } from './values';
import type { FileRef, Value, View } from './types';
import cases from './files-value-cases.json';

const ASSET = `asset:${'ab'.repeat(32)}`;
const plan: FileRef = { src: ASSET, name: 'plan.pdf', type: 'application/pdf', size: 2048 };
const photo: FileRef = { src: 'https://example.com/pics/photo.png', name: 'photo.png' };
const files = prop('f', 'files');

describe('reading a files value', () => {
	// Mutation: a check of the shape dropped or loosened (a `data:`, `file:`, relative or upper-case address, an asset
	// of another length, a blank or two-line name, a type or a size on a link, a size in parts, a field beside the four,
	// an empty list); a good value rewritten, so the copy the server keeps and this reading differ.
	it('takes each case the server takes, as it is, and refuses each it refuses', () => {
		expect(cases.good.length).toBeGreaterThan(0);
		expect(cases.bad.length).toBeGreaterThan(0);
		for (const good of cases.good) expect(readValue(good), JSON.stringify(good)).toEqual(good);
		for (const bad of cases.bad) expect(readValue(bad), JSON.stringify(bad)).toBeUndefined();
	});

	// Mutation: the limit of 100 off by one; a name counted in UTF-16 units, so 200 emoji refused.
	it('holds at most 100 files and a name of 200 characters, bytes aside', () => {
		const many = (n: number) => ({ files: Array.from({ length: n }, () => ({ src: 'https://e.com/a', name: 'a' })) });
		expect(readValue(many(100))).toBeDefined();
		expect(readValue(many(101))).toBeUndefined();
		expect(readValue({ files: [{ src: 'https://e.com/a', name: '😀'.repeat(200) }] })).toBeDefined();
		expect(readValue({ files: [{ src: 'https://e.com/a', name: 'a'.repeat(201) }] })).toBeUndefined();
	});

	// Mutation: a files value read by a text property (a link taken for an address) or a text by files.
	it('is read by a files property alone', () => {
		const value: Value = { files: [plan] };
		expect(valueFor(files, value)).toEqual(value);
		expect(valueFor(prop('t', 'url'), value)).toBeUndefined();
		expect(valueFor(files, { text: 'https://example.com/a.png' })).toBeUndefined();
	});

	// Mutation: two files compared as a set, so a reorder or a rename reads as no change and is not written.
	it('is the same value only with the same files in the same order', () => {
		expect(sameValue({ files: [plan, photo] }, { files: [{ ...plan }, { ...photo }] })).toBe(true);
		expect(sameValue({ files: [plan, photo] }, { files: [photo, plan] })).toBe(false);
		expect(sameValue({ files: [plan] }, { files: [{ ...plan, name: 'other.pdf' }] })).toBe(false);
	});
});

describe('a files value as text', () => {
	// Mutation: a link said by its name, so a CSV or a copied range loses its address; an upload said by its address.
	it('says an upload by its name and a link by its address, joined by a comma', () => {
		const r = row('r', { f: { files: [plan, photo] } });
		expect(shown(files, r, words())).toBe('plan.pdf, https://example.com/pics/photo.png');
		expect(filesText([photo])).toBe('https://example.com/pics/photo.png');
	});

	// Mutation: the CSV writing the names alone (a link lost) or the uploads' addresses (which nobody outside can read).
	it('goes into a CSV as it is shown', () => {
		const view: View = {
			id: 'v',
			name: '',
			kind: 'table',
			columns: [{ prop: 'f', hidden: false, wrap: false }],
			hideEmpty: false,
			filter: null,
			sorts: []
		};
		const csv = toCsv([row('r', { f: { files: [plan, photo] } })], view, database([files]), words());
		expect(csv.split('\r\n')[1]).toBe('"plan.pdf, https://example.com/pics/photo.png"');
	});

	// Mutation: text that is no address made into a link, a word taken for an upload's name, the parts not split at
	// blanks and commas, a link left unnamed.
	it('reads typed or pasted addresses as links, and anything else as unreadable', () => {
		const parsed = parseValue(files, 'https://example.com/a%20b.pdf, http://example.com/', words());
		expect(parsed).toEqual({
			value: {
				files: [
					{ src: 'https://example.com/a%20b.pdf', name: 'a b.pdf' },
					{ src: 'http://example.com/', name: 'example.com' }
				]
			},
			newOptions: []
		});
		expect(parseValue(files, 'plan.pdf', words())).toBe('unreadable');
		expect(parseValue(files, 'https://example.com/a.png notes', words())).toBe('unreadable');
		expect(parseValue(files, 'data:image/png;base64,AAAA', words())).toBe('unreadable');
		expect(parseValue(files, '   ', words())).toEqual({ value: null, newOptions: [] });
	});

	// Mutation: a name kept with a line break (the server refuses the whole value), or past 200 characters.
	it('makes a name one line of at most 200 characters', () => {
		expect(cleanFileName(' a\r\nb\t c ')).toBe('a b  c');
		expect([...cleanFileName('ё'.repeat(300))].length).toBe(200);
		expect(linkName('https://example.com/%E0%A4%A')).toBe('%E0%A4%A');
		expect(linkName('https://example.com')).toBe('example.com');
	});
});

describe('filters, sorts and calculations over files', () => {
	const a = row('a', { f: { files: [{ src: ASSET, name: 'Budget.xlsx' }, photo] } });
	const b = row('b', { f: { files: [{ src: 'https://example.com/notes', name: 'agenda' }] } });
	const none = row('n');
	const db = database([files]);

	// Mutation: files compared as text, so an address matches `contains`; the operators of a text offered (`is`,
	// `starts`); `not_contains` the same as `contains`.
	it('filters by the names, or by having any', () => {
		expect(opKind('files')).toBe('files');
		const by = (is: string, value?: string) =>
			applyFilter([a, b, none], { op: 'and', items: [{ prop: 'f', is, value }] }, db, words()).map((r) => r.id);
		expect(by('contains', 'budget')).toEqual(['a']);
		expect(by('contains', 'example.com')).toEqual([]);
		expect(by('not_contains', 'budget')).toEqual(['b', 'n']);
		expect(by('empty')).toEqual(['n']);
		expect(by('not_empty')).toEqual(['a', 'b']);
	});

	// Mutation: sorted by the text shown (a link's address first) or by the last file; no value not last.
	it('sorts by the first name, no value last', () => {
		const sorted = applySorts([none, a, b], [{ prop: 'f' }], db, words()).map((r) => r.id);
		expect(sorted).toEqual(['b', 'a', 'n']);
	});

	// Mutation: a sum or a date offered for files; a file counted by its address, so two uploads of one name count as
	// two unique ones.
	it('takes the counts alone, each file by its name', () => {
		expect(calcsFor(files)).toEqual(['count_all', 'count_values', 'unique', 'empty', 'not_empty', 'percent_empty', 'percent_not_empty']);
		const twice = row('t', { f: { files: [{ src: ASSET, name: 'agenda' }] } });
		expect(calculate('unique', 'f', [a, b, twice], db, words())).toBe('3');
	});

	// Mutation: a formula reading files as nothing, or as the text shown (addresses), not as a list of names.
	it('is read by a formula as a list of names', () => {
		const out = withFormulas([a], [files], [{ id: 'x', expr: 'prop("#f")' }], words());
		expect(out.rows[0].values.get('x')).toEqual({ text: 'Budget.xlsx, photo.png' });
	});
});

describe('files on the wire', () => {
	// Mutation: the files left out of a row read from the server; a type or a size sent as null for a link (the
	// server refuses it); the keys read in another order, so the row reads as changed against its own document.
	it('goes both ways as the document holds it', () => {
		const value: Value = { files: [plan, photo] };
		expect(valueInput('f', value)).toEqual({ property_id: 'f', files: [plan, photo] });
		const read = rowOf({
			id: '33333333-3333-4333-8333-333333333333',
			title: '',
			icon: null,
			position: 'a0',
			number: 1,
			created_by: '11111111-1111-4111-8111-111111111111',
			created_at: '2026-12-01T10:00:00Z',
			edited_by: '11111111-1111-4111-8111-111111111111',
			edited_at: '2026-12-01T10:00:00Z',
			values: [
				{
					property_id: 'f',
					files: [
						{ src: ASSET, name: 'plan.pdf', type: 'application/pdf', size: 2048 },
						{ src: photo.src, name: photo.name, type: null, size: null }
					]
				}
			]
		});
		expect(JSON.stringify(read.values.get('f'))).toBe(JSON.stringify(value));
	});
});

describe('the steps over a row’s files', () => {
	const many = (n: number): FileRef[] => Array.from({ length: n }, (_, i) => ({ src: photo.src, name: `p${i}.png` }));

	it('shows a picture by an upload’s type or a link’s extension, anything else by its mark', () => {
		// Mutation: an upload told a picture by its name (a `.png` the server served as a PDF shown as a thumbnail), a
		// link with a picture's extension shown as a file, or an upload taken for a link.
		const shownFiles = filesShown([plan, photo, { src: ASSET, name: 'x.png', type: 'application/pdf' }, { src: 'https://e.test/a', name: 'a' }]);
		expect(shownFiles.map((f) => [f.picture, f.link, f.shape])).toEqual([
			[false, false, 'pdf'],
			[true, true, 'image'],
			[false, false, 'image'],
			[false, true, 'other']
		]);
		expect(shownFiles[0]?.url).toBe(`/v1/assets/${'ab'.repeat(32)}`);
	});

	it('adds after the files as they stand, and refuses past the limit', () => {
		// Mutation: an addition put first, the value replaced by the files added, or a value of 101 files written.
		expect(withFiles({ files: [plan] }, [photo])).toEqual({ files: [plan, photo] });
		expect(withFiles(undefined, [photo])).toEqual({ files: [photo] });
		expect(withFiles({ files: many(99) }, [photo])).toEqual({ files: [...many(99), photo] });
		expect(withFiles({ files: many(100) }, [photo])).toBe('full');
		expect(withFiles({ files: [plan] }, [])).toBeNull();
	});

	it('removes, renames and moves one file, the same address twice kept apart', () => {
		// Mutation: a removal by address (both copies go), a name kept raw or emptied, a move off by one or past the end.
		const twice = [plan, photo, plan];
		expect(withoutFile(twice, 2)).toEqual({ files: [plan, photo] });
		expect(withoutFile([plan], 0)).toBeNull();
		expect(renamedFile(twice, 1, ' new\tname ')).toEqual({ files: [plan, { ...photo, name: 'new name' }, plan] });
		expect(renamedFile(twice, 1, '   ')).toBeNull();
		expect(renamedFile(twice, 1, 'photo.png')).toBeNull();
		expect(movedFile(twice, 0, 1)).toEqual({ files: [photo, plan, plan] });
		expect(movedFile(twice, 2, 0)).toEqual({ files: [plan, plan, photo] });
		expect(movedFile(twice, 0, 3)).toBeNull();
		expect(movedFile(twice, 1, 1)).toBeNull();
	});

	it('takes a typed address as a link named by its path, and refuses anything else', () => {
		// Mutation: a `javascript:` or bare word added as a link, or a link named by its whole address.
		expect(typedLink(' https://e.test/docs/Plan%20B.pdf ')).toEqual({ src: 'https://e.test/docs/Plan%20B.pdf', name: 'Plan B.pdf' });
		expect(typedLink('javascript:alert(1)')).toBeUndefined();
		expect(typedLink('e.test/a.pdf')).toBeUndefined();
	});

	it('names an upload as it came, the untitled word for none, and keeps only a type the value holds', () => {
		// Mutation: an empty name stored (a value the server refuses), or a type past 100 characters kept.
		expect(uploadedFile({ name: '' }, { src: ASSET, size: 5, mediaType: 'image/png' }, 'File')).toEqual({ src: ASSET, name: 'File', type: 'image/png', size: 5 });
		expect(uploadedFile({ name: 'a.bin' }, { src: ASSET, size: 5, mediaType: 'x/'.padEnd(101, 'y') }, 'File')).toEqual({ src: ASSET, name: 'a.bin', size: 5 });
	});
});
