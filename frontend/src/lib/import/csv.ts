// The text of a CSV or TSV file as its rows, which an import makes a database of (`#lib/database/csv`).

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
