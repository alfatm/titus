/**
 * The topbar's lock badge (D-039): the open page's view says whether the badge stands and what a click on it does, and
 * the shell draws it left of the star. One view at a time fills it; the answer of `showLockBadge` takes exactly that
 * badge back, so a page opened after leaves the newer one standing.
 */

/** What the badge shows: the page is locked (a click unlocks), or was just unlocked from it (a click locks again). */
export interface LockBadge {
	relock: boolean;
	click: () => void;
}

class PageLockBadge {
	/** What the topbar draws; null: no badge. */
	badge: LockBadge | null = $state.raw(null);
}

export const pageLock: PageLockBadge = new PageLockBadge();

/** Stand `badge` in the topbar; the answer takes it back unless another has replaced it since. */
export function showLockBadge(badge: LockBadge): () => void {
	pageLock.badge = badge;
	return () => {
		if (pageLock.badge === badge) pageLock.badge = null;
	};
}
