/**
 * The block a URL hash names: "Copy link to block" writes `/p/<pageId>#<blockId>`, and a hash that
 * matches a block id — a uuid, in any case — asks the page's view to reveal that block.
 */

/** A hash naming a block: `#<uuid>`, uuids compared case-insensitively but returned as written. */
const BLOCK_HASH = /^#([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** The block id a URL hash names (`#<uuid>`, case-insensitive), or null for any other hash (empty, `#`, a
 * heading slug, a uuid with extra characters). */
export function blockIdOf(hash: string): string | null {
	const match = BLOCK_HASH.exec(hash);
	return match === null ? null : (match[1] as string);
}
