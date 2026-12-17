// One open page in this tab: the page's live document, the model and undo over it, and the provider
// keeping it in step with the room (D-013: the doc in the tab is the truth; nothing here throws an
// edit away). There is no offline storage yet — an edit the server has not stored lives only here —
// so this module also answers the two questions the page route asks around it: what the provider's
// `check()` should answer after an attempt that closed without opening, and whether a navigation
// away must be stopped. `LivePageView.svelte` mounts it; the view reads `status`, `ready` and `title`.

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
	return `${secure ? 'wss' : 'ws'}://${loc.host}/v1/collab/${id}`;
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
 * Whether a navigation must be stopped: `type` is SvelteKit's navigation type, `ask` shows the
 * confirm. Nothing stops without unsaved edits; a `leave` (tab close, reload, outside link) is
 * cancelled so the browser asks natively; an in-app navigation goes only past the confirm.
 */
export function leaveBlocked(unsaved: boolean, type: string, ask: () => boolean): boolean {
	if (!unsaved) return false;
	if (type === 'leave') return true;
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

	private readonly deps: LivePageDeps;
	private readonly titleText: Y.Text;
	private readonly onTitle = (): void => {
		this.title = this.titleText.toString();
	};
	private provider: CollabProvider;
	/** An edit the replaced provider held at reconnect: unsaved until the new connection's first
	 * `synced` (D-013 — the new provider sends the doc's difference over the same doc). */
	private carried = false;
	private destroyed = false;

	constructor(id: string, deps: LivePageDeps = {}) {
		this.id = id;
		this.deps = deps;
		this.doc = new Y.Doc();
		this.model = new PageModel(this.doc);
		this.undo = new PageUndo(this.model);
		// The constructor writes nothing to the doc, so this only reads where the title stands.
		this.titleText = this.doc.getText('title');
		this.title = this.titleText.toString();
		this.titleText.observe(this.onTitle);
		this.provider = this.openProvider();
	}

	/** An edit is unsaved: this connection holds one no `Stored` covered, or a reconnect carried one
	 * over that the new connection has not yet reported as saved. */
	unsaved(): boolean {
		return this.provider.hasUnsaved() || this.carried;
	}

	/** Sign in happened elsewhere: start a fresh provider over the same doc. Only the `signed-out`
	 * stop offers it — every other status recovers (or refuses) on its own. */
	reconnect(): void {
		if (this.destroyed) return;
		const signedOut = this.status.kind === 'signed-out';
		if (!signedOut) return;
		const held = this.provider.hasUnsaved();
		this.provider.destroy();
		if (held) this.carried = true;
		this.provider = this.openProvider();
	}

	/** Close the page: the provider is destroyed and the title observer removed. Idempotent. */
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.provider.destroy();
		this.titleText.unobserve(this.onTitle);
	}

	// ---- internals ---------------------------------------------------------------------

	/** The provider for this page, started at once. */
	private openProvider(): CollabProvider {
		const url = collabUrl(this.id, this.deps.loc ?? location);
		const check = this.deps.check ?? (() => pageCheck(this.id));
		const provider = new CollabProvider({
			doc: this.doc,
			url,
			open: this.deps.open,
			check,
			onStatus: (status) => this.onStatus(status)
		});
		provider.start();
		return provider;
	}

	private onStatus(status: CollabStatus): void {
		this.status = status;
		if (status.kind === 'synced' || status.kind === 'saving') this.ready = true;
		// The room has caught up with this tab: whatever a reconnect carried over is stored now.
		if (status.kind === 'synced') this.carried = false;
	}
}
