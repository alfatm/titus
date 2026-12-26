// One open page in this tab: the page's live document, the model and undo over it, and the provider
// keeping it in step with the room (D-013: the doc in the tab is the truth; nothing here throws an
// edit away). There is no offline storage yet — an edit the server has not stored lives only here —
// so this module also answers the two questions the page route asks around it: what the provider's
// `check()` should answer after an attempt that closed without opening, and whether a navigation
// away must be stopped. `LivePageView.svelte` mounts it; the view reads `status`, `ready`, `title`,
// `icon`, `look` (D-039), `commentsAsk`, which tells it when to read the page's comments (D-035), and `inboxAsk`, when to read the
// member's Inbox (D-036); a comment on selected text
// waits on `saved` for this tab's own edits to be stored; once this tab's change to the cover or the blocks is stored,
// `stored-pages` is told, so a gallery showing the page as a card asks its preview again (D-062).

import * as Y from 'yjs';

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import { PAGE_ID } from '#lib/editor/model/block-ref';
import { PageModel } from '#lib/editor/model/page';
import type { PageLook } from '#lib/editor/model/page';
import { PageUndo } from '#lib/editor/model/undo';
import { CollabProvider, REMOTE } from './provider';
import type { CollabStatus, SocketLike } from './provider';
import { pageStored } from './stored-pages';

/** The keys of the root map `page` a gallery's card previews (D-062). */
const PREVIEW_KEYS: readonly string[] = ['cover', 'coverPos'];

/** What `check()` answers: try again, the session is over, or the page is gone. */
export type CheckAnswer = 'retry' | 'signed-out' | 'gone';

/** The page's socket address on this origin; under `vite dev` the `/v1` proxy carries the upgrade. */
export function collabUrl(id: string, loc: { protocol: string; host: string } = location): string {
	const secure = loc.protocol === 'https:';
	return `${secure ? 'wss' : 'ws'}://${loc.host}/v1/collab/${encodeURIComponent(id)}`;
}

/**
 * The provider's `check()` for one page, from one plain `places()` call for it — never through the
 * query cache: a cached query failing `unauthorized` makes the session gate take the page, and the
 * tab's unsaved edits, down. A page that stands retries, wherever it stands — in the tree, a template,
 * a row of a database; one not answered (unknown) or not standing (trashed, or hidden under a
 * trashed page) is `'gone'`; a session the server refuses is `'signed-out'`; anything else the call
 * throws (a dropped network included) is `'retry'`. An address that is no page id (`/p/hello`) is `'gone'` unasked:
 * the server refuses to read it, which would retry for ever.
 */
export async function pageCheck(
	id: string,
	places?: (ids: string[]) => Promise<{ page: { id: string }; standing: boolean }[]>
): Promise<CheckAnswer> {
	if (!PAGE_ID.test(id)) return 'gone';
	const read = places ?? ((ids: string[]) => api.pagesservice.places.call({ ids }));
	let placed: { page: { id: string }; standing: boolean }[];
	try {
		placed = await read([id]);
	} catch (error) {
		const refused = error instanceof RpcError && error.is('unauthorized');
		return refused ? 'signed-out' : 'retry';
	}
	const stands = placed.some((place) => place.page.id === id.toLowerCase() && place.standing);
	return stands ? 'retry' : 'gone';
}

/**
 * Whether a navigation must be stopped: `type` is SvelteKit's navigation type, `stays` says the
 * destination is this same page (a hash or a query change: the page stays open), `ask` shows the
 * confirm. Nothing stops without unsaved edits; a `leave` (tab close, reload, outside link) is
 * cancelled so the browser asks natively; a move within the page goes; any other in-app navigation
 * goes only past the confirm.
 */
export function leaveBlocked(unsaved: boolean, type: string, stays: boolean, ask: () => boolean): boolean {
	if (!unsaved) return false;
	if (type === 'leave') return true;
	if (stays) return false;
	return !ask();
}

export interface LivePageDeps {
	/** Opens the socket; default: the provider's own browser `WebSocket`. */
	open?: (url: string) => SocketLike;
	/** Answers the provider's `check()`; default: `pageCheck(id)`. */
	check?: () => Promise<CheckAnswer>;
	/** The origin the socket address is built from; default: `location`. */
	loc?: { protocol: string; host: string };
}

/** One open page: its doc, model and undo, the provider over them, and what the view reads. */
export class LivePage {
	readonly id: string;
	readonly doc: Y.Doc;
	readonly model: PageModel;
	readonly undo: PageUndo;
	/** What the page shows; every status the provider can report arrives here. */
	status = $state<CollabStatus>({ kind: 'connecting' });
	/** False until the first `synced` or `saving` status — no empty editor that fills in a second
	 * later, which would invite typing the page again. Never false again. */
	ready = $state(false);
	/** The document's title text, kept live through the title's `Y.Text` observer. */
	title = $state('');
	/** The document's icon, or null while the page has none, kept live through the icon's observer. */
	icon = $state<string | null>(null);
	/** The page's look and lock (D-039), kept live through the look's observer. */
	look = $state.raw<PageLook>({});
	/** Grows each time this page's comments must be read (again): once this tab has joined the room, on every change a
	 * member makes, and after each rejoin. 0 before the first join. */
	commentsAsk = $state(0);
	/** Grows each time the room says this member's Inbox changed (D-036), on whatever page it was told. 0 before. */
	inboxAsk = $state(0);
	/** Told when rows of the database this page is may have changed (D-052): their ids, or null for all of them, as on
	 * every join. Set by whoever shows the rows; nothing else of the page waits on it. */
	onRows: ((ids: string[] | null) => void) | null = null;

	private readonly deps: LivePageDeps;
	private readonly titleText: Y.Text;
	private readonly onTitle = (): void => {
		this.title = this.titleText.toString();
	};
	private readonly onIcon = (): void => {
		this.icon = this.model.icon();
	};
	private readonly stopIcon: () => void;
	private readonly stopLook: () => void;
	private readonly provider: CollabProvider;
	private destroyed = false;
	/** Who waits in `saved`, each answered once. */
	private readonly waiters = new Set<(stored: boolean) => void>();
	/** This tab changed what a card previews of the page (its cover, its blocks) since the last time all was stored. */
	private previewChanged = false;
	/** The roots `page` and `blocks`, held as what `Transaction` names them by. */
	private readonly pageRoot: unknown;
	private readonly blocksRoot: unknown;
	private readonly onChange = (tr: Y.Transaction): void => {
		if (tr.origin === REMOTE) return;
		const keys = [...tr.changed].find(([type]) => type === this.pageRoot)?.[1] ?? new Set<string | null>();
		const cover = [...keys].some((key) => key !== null && PREVIEW_KEYS.includes(key));
		// a block's own change marks its parents too, up to the root `blocks`
		const blocks = [...tr.changedParentTypes.keys()].some((type) => type === this.blocksRoot);
		if (cover || blocks) this.previewChanged = true;
	};

	constructor(id: string, deps: LivePageDeps = {}) {
		this.id = id;
		this.deps = deps;
		this.doc = new Y.Doc();
		this.model = new PageModel(this.doc);
		this.undo = new PageUndo(this.model);
		// The constructor writes nothing to the doc, so this only reads where the title and the icon stand.
		this.titleText = this.doc.getText('title');
		this.title = this.titleText.toString();
		this.titleText.observe(this.onTitle);
		this.icon = this.model.icon();
		this.stopIcon = this.model.observeIcon(this.onIcon);
		this.look = this.model.look();
		this.stopLook = this.model.observeLook(() => {
			this.look = this.model.look();
		});
		this.pageRoot = this.doc.getMap('page');
		this.blocksRoot = this.doc.getMap('blocks');
		this.doc.on('afterTransaction', this.onChange);
		this.provider = this.openProvider();
	}

	/** An edit is unsaved: the provider holds one no `Stored` covered, or the server refused what this
	 * tab holds (`refused`: the doc has something the room will not take, kept edits or not). */
	unsaved(): boolean {
		return this.provider.hasUnsaved() || this.status.kind === 'refused';
	}

	/** This tab cannot reach the server now: its socket waits between two attempts, or the browser says it is offline. */
	offline(): boolean {
		return this.status.kind === 'offline' || navigator.onLine === false;
	}

	/** Whether everything typed here is stored: at once when nothing waits, else once it is; false after `ms`, and at
	 * once when the provider has stopped (`signed-out`, `gone`, `refused`) or the page is closed. */
	saved(ms = 5000): Promise<boolean> {
		const verdict = this.verdict();
		if (verdict !== null) return Promise.resolve(verdict);
		return new Promise<boolean>((resolve) => {
			const answer = (stored: boolean): void => {
				clearTimeout(timer);
				this.waiters.delete(answer);
				resolve(stored);
			};
			const timer = setTimeout(() => answer(false), ms);
			this.waiters.add(answer);
		});
	}

	/** Sign in happened elsewhere, or a restore brought the page back: the provider connects again with
	 * every edit it kept. A `signed-out` or a `gone` stop offers it — if the page is still gone, the
	 * next `check()` answers `gone` again and the provider stops again; every other status recovers
	 * (or refuses) on its own. */
	reconnect(): void {
		if (this.destroyed) return;
		this.provider.resume();
	}

	/** Close the page: the provider is destroyed and the title, icon and look observers are removed. Idempotent. */
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.provider.destroy();
		this.doc.off('afterTransaction', this.onChange);
		this.titleText.unobserve(this.onTitle);
		this.stopIcon();
		this.stopLook();
		this.answerWaiters(false);
	}

	// ---- internals ---------------------------------------------------------------------

	/** The page's one provider, started at once. */
	private openProvider(): CollabProvider {
		const url = collabUrl(this.id, this.deps.loc ?? location);
		const check = this.deps.check ?? (() => pageCheck(this.id));
		const provider = new CollabProvider({
			doc: this.doc,
			url,
			open: this.deps.open,
			check,
			onStatus: (status) => this.onStatus(status),
			onComments: () => {
				this.commentsAsk += 1;
			},
			onInbox: () => {
				this.inboxAsk += 1;
			},
			onRows: (ids) => {
				if (this.onRows !== null) this.onRows(ids);
			}
		});
		provider.start();
		return provider;
	}

	private onStatus(status: CollabStatus): void {
		this.status = status;
		if (status.kind === 'synced' || status.kind === 'saving') this.ready = true;
		// all this tab changed is stored: a card showing this page asks its preview again (D-062)
		if (status.kind === 'synced' && this.previewChanged) {
			this.previewChanged = false;
			pageStored(this.id);
		}
		// The first status arrives while the provider is still being made, and nobody can wait yet.
		if (this.waiters.size === 0) return;
		const verdict = this.verdict();
		if (verdict !== null) this.answerWaiters(verdict);
	}

	/** What `saved` can answer now: false once closed or stopped, true with nothing waiting to be stored; null while
	 * an edit is on its way. */
	private verdict(): boolean | null {
		if (this.destroyed) return false;
		const kind = this.status.kind;
		if (kind === 'signed-out' || kind === 'gone' || kind === 'refused') return false;
		return this.provider.hasUnsaved() ? null : true;
	}

	/** Every waiter of `saved` answered `stored`. */
	private answerWaiters(stored: boolean): void {
		for (const answer of [...this.waiters]) answer(stored);
	}
}
