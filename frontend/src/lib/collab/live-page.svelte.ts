// One open page in this tab: the page's live document, the model and undo over it, and the provider
// keeping it in step with the room (D-013: the doc in the tab is the truth; nothing here throws an
// edit away). There is no offline storage yet — an edit the server has not stored lives only here —
// so this module also answers the two questions the page route asks around it: what the provider's
// `check()` should answer after an attempt that closed without opening, and whether a navigation
// away must be stopped. `LivePageView.svelte` mounts it; the view reads `status`, `ready`, `title`,
// `icon`, and `commentsAsk`, which tells it when to read the page's comments (D-035).

import * as Y from 'yjs';

import { api } from '#lib/api';
import { RpcError } from '#lib/api/generated';
import { PageModel } from '#lib/editor/model/page';
import { PageUndo } from '#lib/editor/model/undo';
import { CollabProvider } from './provider';
import type { CollabStatus, SocketLike } from './provider';

/** What `check()` answers: try again, the session is over, or the page is gone. */
export type CheckAnswer = 'retry' | 'signed-out' | 'gone';

/** The page's socket address on this origin; under `vite dev` the `/v1` proxy carries the upgrade. */
export function collabUrl(id: string, loc: { protocol: string; host: string } = location): string {
	const secure = loc.protocol === 'https:';
	return `${secure ? 'wss' : 'ws'}://${loc.host}/v1/collab/${encodeURIComponent(id)}`;
}

/**
 * The provider's `check()` for one page, from one plain `tree()` call — never through the query
 * cache: a cached query failing `unauthorized` makes the session gate take the page, and the tab's
 * unsaved edits, down. The page in the tree (live, reachable) retries; absent from it — unknown,
 * malformed, trashed or hidden under a trashed page — is `'gone'`; a session the server refuses is
 * `'signed-out'`; anything else the call throws (a dropped network included) is `'retry'`.
 */
export async function pageCheck(id: string, tree?: () => Promise<{ id: string }[]>): Promise<CheckAnswer> {
	const read = tree ?? (() => api.pagesservice.tree.call());
	let pages: { id: string }[];
	try {
		pages = await read();
	} catch (error) {
		const refused = error instanceof RpcError && error.is('unauthorized');
		return refused ? 'signed-out' : 'retry';
	}
	const held = pages.some((page) => page.id === id);
	return held ? 'retry' : 'gone';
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
	/** Grows each time this page's comments must be read (again): once this tab has joined the room, on every change a
	 * member makes, and after each rejoin. 0 before the first join. */
	commentsAsk = $state(0);

	private readonly deps: LivePageDeps;
	private readonly titleText: Y.Text;
	private readonly onTitle = (): void => {
		this.title = this.titleText.toString();
	};
	private readonly onIcon = (): void => {
		this.icon = this.model.icon();
	};
	private readonly stopIcon: () => void;
	private readonly provider: CollabProvider;
	private destroyed = false;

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
		this.provider = this.openProvider();
	}

	/** An edit is unsaved: the provider holds one no `Stored` covered, or the server refused what this
	 * tab holds (`refused`: the doc has something the room will not take, kept edits or not). */
	unsaved(): boolean {
		return this.provider.hasUnsaved() || this.status.kind === 'refused';
	}

	/** Sign in happened elsewhere, or a restore brought the page back: the provider connects again with
	 * every edit it kept. A `signed-out` or a `gone` stop offers it — if the page is still gone, the
	 * next `check()` answers `gone` again and the provider stops again; every other status recovers
	 * (or refuses) on its own. */
	reconnect(): void {
		if (this.destroyed) return;
		this.provider.resume();
	}

	/** Close the page: the provider is destroyed and the title and icon observers are removed. Idempotent. */
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.provider.destroy();
		this.titleText.unobserve(this.onTitle);
		this.stopIcon();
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
			}
		});
		provider.start();
		return provider;
	}

	private onStatus(status: CollabStatus): void {
		this.status = status;
		if (status.kind === 'synced' || status.kind === 'saving') this.ready = true;
	}
}
