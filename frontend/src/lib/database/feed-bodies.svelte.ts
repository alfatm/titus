// The pages' text a feed shows on its cards (D-068). Each row's page is read as the history and the trash read a page:
// its newest stored version (`version/list`, then `version/get`) into a fresh document nothing connects to the room, so
// a card opens no socket. A body is read only when its card comes near the window, at most three at once, and kept by
// the row's last edit: a row edited since is read again, its old body shown meanwhile. What a card draws of it is cut
// to its first sixty blocks, and a database, an embed or a video inside stands as a line with its name.

import { SvelteMap } from 'svelte/reactivity';

import { api } from '#lib/api';
import type { Page } from '#lib/api/generated';
import { queryClient } from '#lib/api/query-client';
import type { PageModel } from '#lib/editor/model/page';
import type { BlockView, NewBlock } from '#lib/editor/model/schema';
import { TEXT_TYPES } from '#lib/editor/model/schema';
import { PageUndo } from '#lib/editor/model/undo';
import type { HistoryApi } from '#lib/history/history';
import { historyApi } from '#lib/history/history';
import { versionModel } from '#lib/history/version-doc';
import * as m from '#lib/paraglide/messages.js';

/** The most blocks a card draws of its page. */
export const FEED_MAX_BLOCKS = 60;
/** The most pages read at once. */
export const FEED_READS = 3;

/** A card's body: on its way, failed, nothing to show (a page with no text), or the page to draw; `cut`, it holds more
 * than is drawn. */
export type FeedBody = { state: 'reading' } | { state: 'failed' } | { state: 'none' } | { state: 'ready'; model: PageModel; undo: PageUndo; cut: boolean };

export interface FeedDeps {
	history: Pick<HistoryApi, 'list' | 'get'>;
	/** The title of a page the tree holds; null when it holds none. */
	titleOf(page: string): string | null;
}

const DEPS: FeedDeps = {
	history: historyApi,
	titleOf: (page) => queryClient.getQueryData<Page[]>(api.pagesservice.tree.queryKey())?.find((one) => one.id === page)?.title ?? null
};

/** What is known of a row's read: the last edit it reads or read, and how far it is. */
interface Known {
	editedAt: string;
	status: 'queued' | 'reading' | 'done' | 'failed';
	controller: AbortController | null;
}

function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The line a block a card does not draw stands as: its kind's mark and its name. */
function namedLine(block: BlockView, titleOf: FeedDeps['titleOf']): string {
	if (block.type === 'database') {
		const title = block.page === undefined ? null : titleOf(block.page);
		return `🗂 ${title !== null && title !== '' ? title : m.db_feed_database()}`;
	}
	const name = block.name !== undefined && block.name !== '' ? block.name : (block.src ?? '');
	if (block.type === 'video') return `🎞 ${name !== '' ? name : m.db_feed_video()}`;
	return `🔗 ${name !== '' ? name : m.db_feed_embed()}`;
}

/** Whether a block says nothing: a text block holding no text, or a divider. */
function blank(block: BlockView): boolean {
	if (block.type === 'divider') return true;
	if (!TEXT_TYPES.has(block.type)) return false;
	const text = (block.html ?? block.text ?? '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ');
	return text.trim() === '';
}

/** Cut `model`, a fresh document of the feed's own, to what a card draws: its first `FEED_MAX_BLOCKS` blocks, a database,
 * an embed or a video among them a line with its name. Answers whether anything was cut, or null when the page holds
 * no text to show. */
export function cutForFeed(model: PageModel, titleOf: FeedDeps['titleOf']): { cut: boolean } | null {
	const blocks = model.blocks();
	const cut = blocks.length > FEED_MAX_BLOCKS;
	const kept = blocks.slice(0, FEED_MAX_BLOCKS);
	if (kept.every(blank)) return null;
	if (cut) model.remove(blocks.slice(FEED_MAX_BLOCKS).map((block) => block.id));
	for (const block of kept) {
		if (block.type !== 'database' && block.type !== 'embed' && block.type !== 'video') continue;
		const line: NewBlock = { type: 'p', indent: block.indent, html: escapeHtml(namedLine(block, titleOf)) };
		if (block.col !== undefined) line.col = block.col;
		if (block.colw !== undefined) line.colw = block.colw;
		model.insert({ before: block.id }, [line]);
		model.remove([block.id]);
	}
	return { cut };
}

/** The bodies of one feed's cards, read as they are wanted. */
export class FeedBodies {
	readonly #shown = new SvelteMap<string, FeedBody>();
	readonly #known = new Map<string, Known>();
	readonly #heights = new Map<string, number>();
	readonly #deps: FeedDeps;
	#queue: string[] = [];
	#running = 0;
	#destroyed = false;

	constructor(deps: Partial<FeedDeps> = {}) {
		this.#deps = { ...DEPS, ...deps };
	}

	/** What row `row`'s card draws; undefined until it is wanted. */
	body(row: string): FeedBody | undefined {
		return this.#shown.get(row);
	}

	/** The height row `row`'s body last took, in px; undefined when never drawn. */
	height(row: string): number | undefined {
		return this.#heights.get(row);
	}

	/** Row `row`'s body took `px`: what its card keeps while it is read again. */
	measured(row: string, px: number): void {
		this.#heights.set(row, px);
	}

	/** Row `row`'s card is near the window, its row last edited at `editedAt`: its body is read unless it was at that
	 * edit, or is on its way to it, or failed there (*Try again* asks again). */
	want(row: string, editedAt: string): void {
		if (this.#destroyed) return;
		const known = this.#known.get(row);
		if (known !== undefined && known.editedAt === editedAt) return;
		known?.controller?.abort();
		this.#known.set(row, { editedAt, status: 'queued', controller: null });
		const shown = this.#shown.get(row);
		if (shown === undefined || shown.state === 'failed') this.#shown.set(row, { state: 'reading' });
		this.#queue = [...this.#queue.filter((one) => one !== row), row];
		this.#pump();
	}

	/** Read row `row`'s body again after a failure. */
	retry(row: string): void {
		const known = this.#known.get(row);
		if (known === undefined || known.status !== 'failed') return;
		this.#known.delete(row);
		this.want(row, known.editedAt);
	}

	/** Stop every read and let every document go. */
	destroy(): void {
		this.#destroyed = true;
		for (const known of this.#known.values()) known.controller?.abort();
		for (const body of this.#shown.values()) if (body.state === 'ready') this.#drop(body);
		this.#queue = [];
		this.#known.clear();
		this.#shown.clear();
	}

	#drop(body: FeedBody & { state: 'ready' }): void {
		body.undo.destroy();
		body.model.doc.destroy();
	}

	#pump(): void {
		while (this.#running < FEED_READS && this.#queue.length > 0) {
			const row = this.#queue.shift() as string;
			const known = this.#known.get(row);
			if (known === undefined || known.status !== 'queued') continue;
			known.status = 'reading';
			known.controller = new AbortController();
			this.#running += 1;
			void this.#read(row, known).finally(() => {
				this.#running -= 1;
				this.#pump();
			});
		}
	}

	async #read(row: string, known: Known): Promise<void> {
		const signal = (known.controller as AbortController).signal;
		let next: FeedBody;
		try {
			const versions = await this.#deps.history.list({ id: row }, { signal });
			const newest = versions.versions[0];
			if (newest === undefined) {
				next = { state: 'none' };
			} else {
				const doc = await this.#deps.history.get({ id: row, seq: newest.seq }, { signal });
				const model = versionModel(doc.update);
				const cut = cutForFeed(model, this.#deps.titleOf);
				if (cut === null) {
					model.doc.destroy();
					next = { state: 'none' };
				} else {
					next = { state: 'ready', model, undo: new PageUndo(model), cut: cut.cut };
				}
			}
		} catch (error) {
			if (this.#destroyed || this.#known.get(row) !== known) return;
			console.warn('could not read a page for its card', error);
			known.status = 'failed';
			known.controller = null;
			// a body read before stays shown; only a card with nothing to show says so
			if (this.#shown.get(row)?.state === 'reading') this.#shown.set(row, { state: 'failed' });
			return;
		}
		if (this.#destroyed || this.#known.get(row) !== known) {
			if (next.state === 'ready') this.#drop(next);
			return;
		}
		known.status = 'done';
		known.controller = null;
		const old = this.#shown.get(row);
		this.#shown.set(row, next);
		if (old !== undefined && old.state === 'ready') this.#drop(old);
	}
}
