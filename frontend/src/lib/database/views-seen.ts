// What this browser keeps of a member's look at a database (offidia's `DBUI.view`): the view they last opened in it,
// the groups they folded in each view, the scale they chose for a timeline (D-063), the rows whose sub-items they
// opened (D-064), folded at first, and the sections and the side they folded on its rows' pages (D-070). A reader's
// own, never the document's: another member, or the same member in another browser, sees the database as they left it
// there. A storage that throws or is full keeps nothing, and the view then opens on its first view with every group open.

const SEEN_PREFIX = 'titus:db-seen:';
const FOLDS_PREFIX = 'titus:db-folds:';
const OPEN_PREFIX = 'titus:db-open:';

function read(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

function write(key: string, value: string | null): void {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		/* A full or blocked storage keeps nothing: the next visit starts afresh. */
	}
}

/** The view `member` last opened in `database`, if this browser kept one. */
export function seenView(member: string, database: string): string | null {
	return read(`${SEEN_PREFIX}${member}:${database}`);
}

/** Keep `view` as the one `member` last opened in `database`. */
export function keepSeenView(member: string, database: string, view: string): void {
	write(`${SEEN_PREFIX}${member}:${database}`, view);
}

/** The strings kept under `key` as a list; a kept value of no known shape reads as none. */
function readSet(key: string): Set<string> {
	const raw = read(key);
	if (raw === null) return new Set();
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return new Set();
	}
	return new Set(Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : []);
}

/** The keys of the groups `member` folded in `view` of `database`. */
export function foldedGroups(member: string, database: string, view: string): Set<string> {
	return readSet(`${FOLDS_PREFIX}${member}:${database}:${view}`);
}

/** Keep `folded` as the groups `member` folded in `view` of `database`; none folded leaves nothing kept. */
export function keepFolded(member: string, database: string, view: string, folded: ReadonlySet<string>): void {
	write(`${FOLDS_PREFIX}${member}:${database}:${view}`, folded.size === 0 ? null : JSON.stringify([...folded]));
}

const SCALE_PREFIX = 'titus:db-scale:';

/** The scale `member` chose for the timeline `view` of `database` with the buttons over it (D-063), as kept: any
 * string; the caller reads it as a scale or none. */
export function seenScale(member: string, database: string, view: string): string | null {
	return read(`${SCALE_PREFIX}${member}:${database}:${view}`);
}

/** Keep `scale` as the one `member` chose for the timeline `view` of `database`. */
export function keepScale(member: string, database: string, view: string, scale: string): void {
	write(`${SCALE_PREFIX}${member}:${database}:${view}`, scale);
}

/** The rows whose sub-items `member` opened in `view` of `database`. */
export function openRows(member: string, database: string, view: string): Set<string> {
	return readSet(`${OPEN_PREFIX}${member}:${database}:${view}`);
}

/** Keep `open` as the rows whose sub-items `member` opened in `view` of `database`; none leaves nothing kept. */
export function keepOpen(member: string, database: string, view: string, open: ReadonlySet<string>): void {
	write(`${OPEN_PREFIX}${member}:${database}:${view}`, open.size === 0 ? null : JSON.stringify([...open]));
}

const SECTIONS_PREFIX = 'titus:db-sections:';
const SIDE_PREFIX = 'titus:db-side:';

/** The sections of a row's page `member` folded in `database` (D-070), for every row of it. */
export function foldedSections(member: string, database: string): Set<string> {
	return readSet(`${SECTIONS_PREFIX}${member}:${database}`);
}

/** Keep `folded` as the sections `member` folded in `database`; none folded leaves nothing kept. */
export function keepFoldedSections(member: string, database: string, folded: ReadonlySet<string>): void {
	write(`${SECTIONS_PREFIX}${member}:${database}`, folded.size === 0 ? null : JSON.stringify([...folded]));
}

/** Whether `member` folded away the properties standing at the side of `database`'s rows' pages. */
export function sideFolded(member: string, database: string): boolean {
	return read(`${SIDE_PREFIX}${member}:${database}`) === '1';
}

/** Keep whether `member` folded away the properties at the side of `database`'s rows' pages. */
export function keepSideFolded(member: string, database: string, folded: boolean): void {
	write(`${SIDE_PREFIX}${member}:${database}`, folded ? '1' : null);
}
