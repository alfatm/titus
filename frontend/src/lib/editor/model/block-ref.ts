// A block address (D-034): the page and block one names, read the way the server's `model::link` reads it — a
// page id is a uuid in either case, written back lower case; a block id is 1 to 64 ASCII letters, digits, `-`, `_`.

/** A block, named by its page and its id. */
export interface BlockRef {
	pageId: string;
	blockId: string;
}

/** The longest block id an address names: the server's `BLOCK_ID_MAX`. */
export const BLOCK_ID_MAX = 64;

/** A page id as the server reads one: a hyphenated uuid, either case. */
export const PAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A block id as the server reads one. */
const BLOCK_ID = new RegExp(`^[A-Za-z0-9_-]{1,${BLOCK_ID_MAX}}$`);

/** The ref `page` and `block` name, the page written lower case; null when either is not an id. */
function refOf(page: string, block: string): BlockRef | null {
	if (!PAGE_ID.test(page) || !BLOCK_ID.test(block)) return null;
	return { pageId: page.toLowerCase(), blockId: block };
}

/** The block a block mention's href names — exactly `#p/<page>/b/<block>` — or null. */
export function blockMentionRef(href: string): BlockRef | null {
	const m = /^#p\/([^/]*)\/b\/(.*)$/.exec(href);
	return m === null ? null : refOf(m[1] ?? '', m[2] ?? '');
}

/** The block a pasted plain text names, or null: the text trimmed is `#p/<page>/b/<block>`, or `<origin>/p/<page>#<block>`
 * with exactly `origin` (this tab's `location.origin`). Anything else — another origin, a bare path, a page alone, a
 * query, a trailing slash — is null. */
export function pastedBlockRef(text: string, origin: string): BlockRef | null {
	const t = text.trim();
	if (t.startsWith('#')) return blockMentionRef(t);
	const prefix = origin + '/p/';
	if (origin === '' || !t.startsWith(prefix)) return null;
	const m = /^([^/?#]*)#(.*)$/.exec(t.slice(prefix.length));
	return m === null ? null : refOf(m[1] ?? '', m[2] ?? '');
}

/** The stored href of a block mention: `#p/<page>/b/<block>`. */
export function blockMentionHref(ref: BlockRef): string {
	return `#p/${ref.pageId}/b/${ref.blockId}`;
}
