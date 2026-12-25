/**
 * What a chosen file becomes: its block, its card's shape, its size for people. The mutations these catch:
 * any `image/` type made a picture (a HEIC no browser shows), an extension compared case-sensitively
 * (`Report.PDF` an `other`), and bytes counted in steps of 1000 or a decimal kept at 10 of a unit.
 */

import { describe, expect, it } from 'vitest';

import { fileShape, fmtBytes, kindOfFile, playedKindOfName, typeExt, unnamedFile, unnamedStem } from './files';

describe('kindOfFile', () => {
	it('makes a shown picture an image and everything else a file', () => {
		// the mutation: `type.startsWith('image/')` — `image/heic` would become an image no browser shows
		expect(kindOfFile({ type: 'image/png' })).toBe('image');
		expect(kindOfFile({ type: 'image/svg+xml' })).toBe('image');
		expect(kindOfFile({ type: 'image/heic' })).toBe('file');
		expect(kindOfFile({ type: '' })).toBe('file');
	});

	it('makes a video, an audio and a PDF every browser plays its player, and leaves the rest files', () => {
		// the mutation: any `video/` or `audio/` type made a player (a QuickTime or Matroska video only some browsers
		// play would stand as a player that never plays), or the type's parameters and case kept (`Video/MP4;
		// codecs=…` a file)
		expect(kindOfFile({ type: 'video/mp4' })).toBe('video');
		expect(kindOfFile({ type: 'Video/MP4; codecs="avc1"' })).toBe('video');
		expect(kindOfFile({ type: 'video/webm' })).toBe('video');
		expect(kindOfFile({ type: 'audio/mpeg' })).toBe('audio');
		expect(kindOfFile({ type: 'audio/x-m4a' })).toBe('audio');
		expect(kindOfFile({ type: 'application/pdf' })).toBe('pdf');
		expect(kindOfFile({ type: 'video/quicktime' })).toBe('file');
		expect(kindOfFile({ type: 'video/x-matroska' })).toBe('file');
		expect(kindOfFile({ type: 'audio/x-ms-wma' })).toBe('file');
	});

	it('tells a file with no type by its extension, case ignored, as its type would', () => {
		// the mutation: a typeless file left a file whatever its name (*Show as a video* needed for a `.mp4`); an SVG
		// with no type made a picture the server would not serve as one; a `.mov` made a player; a type the browser
		// gave overruled by the name.
		expect(kindOfFile({ type: '', name: 'Talk.MP4' })).toBe('video');
		expect(kindOfFile({ type: '', name: 'notes.pdf' })).toBe('pdf');
		expect(kindOfFile({ type: '', name: 'song.flac' })).toBe('audio');
		expect(kindOfFile({ type: '', name: 'photo.JPEG' })).toBe('image');
		expect(kindOfFile({ type: '', name: 'logo.svg' })).toBe('file');
		expect(kindOfFile({ type: '', name: 'clip.mov' })).toBe('file');
		expect(kindOfFile({ type: '', name: 'README' })).toBe('file');
		expect(kindOfFile({ type: 'application/zip', name: 'x.mp4' })).toBe('file');
	});
});

describe('playedKindOfName', () => {
	it('reads the player a file is shown as from its name\'s last extension, case ignored', () => {
		// the mutation: the extension compared case-sensitively (`Talk.MP4` no video), or a `.mov` offered as a video
		expect(playedKindOfName('Talk.MP4')).toBe('video');
		expect(playedKindOfName('song.mp3')).toBe('audio');
		expect(playedKindOfName('a.tar.ogg')).toBe('audio');
		expect(playedKindOfName('Report.PDF')).toBe('pdf');
		expect(playedKindOfName('clip.mov')).toBeUndefined();
		expect(playedKindOfName('mp4')).toBeUndefined();
	});
});

describe('fileShape', () => {
	it('reads the last extension, case ignored, and falls back to other', () => {
		// the mutation: the extension compared case-sensitively — `PDF` and `XLSX` would land in `other`
		expect(fileShape('Report.PDF')).toBe('pdf');
		expect(fileShape('a.tar.gz')).toBe('archive');
		expect(fileShape('sheet.XLSX')).toBe('sheet');
		expect(fileShape('README')).toBe('other');
	});
});

describe('fmtBytes', () => {
	it('writes a size in steps of 1024, one decimal under 10 of a unit', () => {
		// the mutation: steps of 1000 (1536 would read `1.5 KB` by luck, 1023 `1 KB`), or the decimal
		// kept at 10 of a unit and above (`10.0 MB`)
		expect(fmtBytes(0)).toBe('');
		expect(fmtBytes(-5)).toBe('');
		expect(fmtBytes(Number.NaN)).toBe('');
		expect(fmtBytes(Number.POSITIVE_INFINITY)).toBe('');
		expect(fmtBytes(1023)).toBe('1023 B');
		expect(fmtBytes(1536)).toBe('1.5 KB');
		expect(fmtBytes(10_485_760)).toBe('10 MB');
		expect(fmtBytes(5_368_709_120)).toBe('5 GB');
	});
});

describe('unnamedFile', () => {
	it('names a file without a name by its id, with its type\'s extension only where the block knows the type', () => {
		// the mutation: the card's *Untitled file* saved as the name; the hex taken from the end of the id; an
		// extension guessed for an asset, whose type the block does not hold; a `data:` picture's type ignored
		expect(unnamedFile('asset:' + '0123abcd'.repeat(8))).toBe('file-0123abcd');
		expect(unnamedStem('asset:' + '0123abcd'.repeat(8))).toBe('file-0123abcd');
		const dot = 'data:image/png;base64,iVBORw0KGgo=';
		expect(unnamedFile(dot)).toMatch(/^file-[0-9a-f]{8}\.png$/);
		expect(unnamedFile(dot)).toBe(`${unnamedStem(dot)}.png`);
		expect(unnamedFile('data:application/x-thing,abc')).toBe(unnamedStem('data:application/x-thing,abc'));
		expect(typeExt('Application/PDF; charset=binary')).toBe('pdf');
		expect(typeExt('application/x-thing')).toBeUndefined();
		expect(typeExt('video/mp4')).toBe('mp4'); // a nameless video saved and packed as `.mp4`, not `.bin`
		expect(typeExt('audio/mpeg')).toBe('mp3');
	});

	it('names a picture without a name `image-` and its hex, with its type\'s extension, as a file takes `file-`', () => {
		// the mutation: a nameless picture saved as the bare word `image`, with no hex and no extension; the
		// picture's stem read as `file-`
		expect(unnamedFile('asset:' + '0123abcd'.repeat(8), 'image')).toBe('image-0123abcd');
		const dot = 'data:image/png;base64,iVBORw0KGgo=';
		expect(unnamedFile(dot, 'image')).toBe(`${unnamedStem(dot, 'image')}.png`);
		expect(unnamedFile(dot, 'image')).toMatch(/^image-[0-9a-f]{8}\.png$/);
		expect(unnamedFile(dot, 'image').slice(6)).toBe(unnamedFile(dot).slice(5)); // the same hex as the file's
	});
});
