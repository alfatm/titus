// A CSV or TSV file as a page holding a simple table (D-031): databases do not exist yet. What passes the table's limits
// or one page's size stays in the CSV itself, carried as a file block under the rows that fit: nothing is dropped unsaid.

import { pasteTooLarge } from '#lib/editor/paste-blocks';
import type { NewBlock, TableData } from '#lib/editor/model/schema';
import { TABLE_MAX_COLS, TABLE_MAX_ROWS } from '#lib/editor/model/schema';
import * as m from '#lib/paraglide/messages.js';
import { baseOf, escHtml, fileRef, mentionHtml } from './links';

/** The cell separator of a `.csv`: the most frequent of `,` `;` and a tab outside quotes on the first line (Excel
 * writes `;` where the decimal mark is a comma), `,` on a tie or none. */
function separatorOf(text: string): string {
	const counts = new Map<string, number>([
		[',', 0],
		[';', 0],
		['\t', 0]
	]);
	let quoted = false;
	for (const c of text) {
		if (c === '\n' && !quoted) break;
		if (c === '"') quoted = !quoted;
		else if (!quoted && counts.has(c)) counts.set(c, (counts.get(c) ?? 0) + 1);
	}
	let best = ',';
	for (const [sep, n] of counts) if (n > (counts.get(best) ?? 0)) best = sep;
	return best;
}

/** The rows of a CSV (RFC 4180: a quoted cell holds separators, line breaks and `""` for a quote), the separator a
 * tab for a TSV and `separatorOf` for a CSV; rows of nothing but blank cells left out. */
export function parseCsv(text: string, tsv = false): string[][] {
	const sep = tsv ? '\t' : separatorOf(text);
	const rows: string[][] = [];
	let row: string[] = [];
	let cell = '';
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text.charAt(i);
		if (quoted) {
			if (c !== '"') cell += c;
			else if (text.charAt(i + 1) === '"') {
				cell += '"';
				i++;
			} else quoted = false;
		} else if (c === '"' && cell === '') quoted = true;
		else if (c === sep) {
			row.push(cell);
			cell = '';
		} else if (c === '\n' || c === '\r') {
			if (c === '\r' && text.charAt(i + 1) === '\n') i++;
			row.push(cell);
			rows.push(row);
			row = [];
			cell = '';
		} else cell += c;
	}
	if (cell !== '' || row.length > 0) {
		row.push(cell);
		rows.push(row);
	}
	return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

/** A cell's text as inline HTML: escaped, its line breaks `<br>`. */
function cellHtml(text: string): string {
	return escHtml(text).replace(/\r\n?|\n/g, '<br>');
}

/**
 * A CSV's rows as a page's blocks: a table, its first row the header, every row as wide as the widest (at most
 * `TABLE_MAX_COLS` columns), its first cell a mention of the page `linkOf(row)` names, if any. When the rows pass the
 * table's limits (`TABLE_MAX_COLS`, `TABLE_MAX_ROWS`) or one update's size (`PASTE_MAX_BYTES`), the table holds the
 * first rows and columns that fit, a paragraph after it says in the member's language how many rows of how many (the
 * header not counted) and, when cut, columns, and a file block carries the CSV at
 * `path` whole; `cut` says so. No rows: no block.
 */
export function csvBlocks(
	rows: readonly string[][],
	path: string,
	linkOf: (row: number) => string | null
): { blocks: NewBlock[]; cut: boolean } {
	if (rows.length === 0) return { blocks: [], cut: false };
	const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
	const cols = Math.min(width, TABLE_MAX_COLS);
	const grid = rows.map((r, i) => {
		const cells = Array.from({ length: cols }, (_, k) => ({ html: cellHtml(r[k] ?? '') }));
		const key = i === 0 ? null : linkOf(i);
		const first = cells[0];
		if (key !== null && first !== undefined && first.html !== '') first.html = mentionHtml(key, first.html);
		return { cells };
	});
	const tableOf = (n: number): NewBlock => {
		const table: TableData = { hrow: true, cols: Array.from({ length: cols }, () => ({})), rows: grid.slice(0, n) };
		return { type: 'table', indent: 0, table };
	};
	// the most rows one update holds, measured exactly (`pasteTooLarge`): all of them at once when they fit, else by
	// halving between the rows that fit and those that do not
	let fit = Math.min(grid.length, TABLE_MAX_ROWS);
	if (pasteTooLarge([tableOf(fit)])) {
		let low = 0;
		let high = fit;
		while (high - low > 1) {
			const mid = Math.floor((low + high) / 2);
			const over = pasteTooLarge([tableOf(mid)]);
			if (over) high = mid;
			else low = mid;
		}
		fit = low;
	}
	const cut = fit < rows.length || cols < width;
	const blocks: NewBlock[] = fit > 0 ? [tableOf(fit)] : [];
	if (cut) {
		const counted = { kept: Math.max(0, fit - 1), all: rows.length - 1 };
		const said = cols < width ? m.import_csv_cut_wide({ ...counted, cols, width }) : m.import_csv_cut(counted);
		blocks.push({ type: 'p', indent: 0, html: `<i>${escHtml(said)}</i>` });
		blocks.push({ type: 'file', indent: 0, src: fileRef(path), name: baseOf(path) });
	}
	return { blocks, cut };
}
