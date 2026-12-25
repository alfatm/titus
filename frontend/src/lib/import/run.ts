// Making what an import read (D-051): the files its pages show uploaded one at a time, then its pages made one at a
// time, parents first, each sibling after the one before it, under one new page when the import holds more than one
// page at its top. Nothing made is ever taken back here: a cancel, a refusal or a lost network leaves what stands
// standing, and the outcome names everything that was not made, uploaded or written whole, with why.

import type { PageBlocksCreated, PageBlocksCreateInput, PageFilledCreateInput } from '#lib/api/generated';
import { RpcError } from '#lib/api/generated';
import type { UploadedAsset } from '#lib/editor/media/upload';
import * as Y from 'yjs';
import { pasteTooLarge } from '#lib/editor/paste-blocks';
import type { BlockData } from '#lib/editor/model/page';
import { PageModel } from '#lib/editor/model/page';
import type { NewBlock } from '#lib/editor/model/schema';
import { baseOf, extOf, resolvePlan } from './links';
import type { ImportPlan, ImportSkipWhy } from './types';

/** Why something of the import is not in the workspace as it was read: a reason reading gave (`ImportSkipWhy`), or
 * one of the run's — a file past the install's upload limit or refused, a page refused, standing under a page that
 * was not made, whose place went, cut short by a refusal, perhaps cut short when the run could not tell, or not made
 * because the run ended first. */
export type ImportProblemWhy =
	| ImportSkipWhy
	| 'upload_too_large'
	| 'upload_failed'
	| 'refused'
	| 'no_parent'
	| 'gone'
	| 'cut_short'
	| 'maybe_cut_short'
	| 'not_made';

export interface ImportProblem {
	/** The file's path, or the page's key (its path inside the import, without the extension). */
	path: string;
	why: ImportProblemWhy;
	/** The server's code when it refused, or the name of the tab's own error. */
	code?: string;
}

/** What the run is doing: uploading files, or making pages. */
export type RunStep = 'upload' | 'pages';

/** How a run ended: everything tried; cancelled by the member after the page under way; stopped, because the network
 * stayed lost (`offline`), the place the import goes to went (`gone`), the session ended (`signed_out`), a page's
 * write could not be told landed or not (`unsure`), or the page that was to hold the import was refused (`refused`). */
export interface ImportOutcome {
	end: 'done' | 'cancelled' | 'stopped';
	stop?: 'offline' | 'gone' | 'signed_out' | 'unsure' | 'refused';
	/** The page that holds the import — its own page, or its single top page — once made; null while none is. */
	top: string | null;
	/** The import's pages made, its own page not counted. */
	made: number;
	/** The import's pages read. */
	total: number;
	/** What reading left out first, then what the run could not do, in the order met. */
	problems: ImportProblem[];
}

export interface RunDeps {
	createFilled(input: PageFilledCreateInput): Promise<unknown>;
	createBlocks(input: PageBlocksCreateInput): Promise<PageBlocksCreated>;
	upload(file: File): Promise<UploadedAsset>;
	/** The largest file the install takes (D-025). */
	uploadLimit(): Promise<number>;
	/** How many blocks page `id` holds at its newest stored edit. */
	blockCount(id: string): Promise<number>;
	newId(): string;
	wait(ms: number): Promise<void>;
}

export interface RunOptions {
	plan: ImportPlan;
	/** Where the import goes: under this page, null at the top level. */
	parentId: string | null;
	/** The sibling it stands after there; null: first. */
	afterId: string | null;
	/** The title of the page that holds an import of several top pages. */
	rootTitle: string;
	/** Aborted: the run ends after the upload or the page under way. */
	signal: AbortSignal;
	progress(step: RunStep, done: number, total: number): void;
}

/** The waits between the tries of a request the network lost: four tries in all, then the run stops. */
export const RETRY_WAITS: readonly number[] = [1000, 3000, 9000];

/** What a failed request means to the run. */
type Fault = 'network' | 'gone' | 'signed_out' | 'refused';

function faultOf(error: unknown): Fault {
	if (error instanceof RpcError) {
		if (error.is('unauthorized')) return 'signed_out';
		if (error.is('not_found') || error.is('page_trashed')) return 'gone';
		return error.status >= 500 ? 'network' : 'refused';
	}
	// `fetch` rejects with a TypeError when no server answered
	return error instanceof TypeError ? 'network' : 'refused';
}

/** What a request that failed on its last try means: a server that answers `500` each time is there and cannot take this
 * one thing, which is named as refused; the rest goes on. */
function lastFaultOf(error: unknown): Fault {
	return error instanceof RpcError && error.status === 500 ? 'refused' : faultOf(error);
}

/** The server's code, or the name of an error of this tab's own. */
function codeOf(error: unknown): string | undefined {
	if (error instanceof RpcError) return error.errors[0]?.code;
	return error instanceof Error ? error.name : undefined;
}

/** The types the server takes only from the browser's word (an SVG), or that the client shows by type (a PDF); any
 * other file goes with no type, and the server tells it by its bytes (D-025). */
const TYPE_OF: Readonly<Record<string, string>> = { svg: 'image/svg+xml', pdf: 'application/pdf' };

/** A request sent again while the network loses it, as `RETRY_WAITS` says; throws the last error, or the first that
 * is not the network's. Only for a request whose second sending makes nothing a first did not. */
async function tried<T>(deps: RunDeps, send: () => Promise<T>): Promise<T> {
	for (let attempt = 0; ; attempt++) {
		try {
			return await send();
		} catch (error) {
			const wait = RETRY_WAITS[attempt];
			if (faultOf(error) !== 'network' || wait === undefined) throw error;
			await deps.wait(wait);
		}
	}
}

/** A page made by `createFilled`, sent again while the network loses it (`tried`): the same id makes one page. A
 * `page_exists` answered to a second sending is the first one's page, standing from this run: made. */
async function makePage(deps: RunDeps, input: PageFilledCreateInput): Promise<void> {
	let sent = 0;
	try {
		await tried(deps, () => {
			sent += 1;
			return deps.createFilled(input);
		});
	} catch (error) {
		const ours = sent > 1 && error instanceof RpcError && error.is('page_exists');
		if (!ours) throw error;
	}
}

/** The blocks in parts each one update holds beside `extra` bytes (`pasteTooLarge`), in order: the largest that fits
 * from each start, by halving; a part holds one block at least (reading cut every block to fit alone). */
export function splitParts(blocks: readonly NewBlock[], extra = 0): NewBlock[][] {
	const parts: NewBlock[][] = [];
	let at = 0;
	while (at < blocks.length) {
		let low = at + 1;
		let high = blocks.length;
		if (pasteTooLarge(blocks.slice(at, high), extra)) {
			while (high - low > 1) {
				const mid = Math.floor((low + high) / 2);
				const over = pasteTooLarge(blocks.slice(at, mid), extra);
				if (over) high = mid;
				else low = mid;
			}
			high = low;
		}
		parts.push(blocks.slice(at, high));
		at = high;
	}
	return parts;
}

/** The blocks as the editor stores them and the server takes them: put into a throwaway page and read back as another
 * page's room takes blocks (`blockData`), each at its own depth — a code block's text escaped, inline HTML sanitised. */
export function wireBlocks(blocks: readonly NewBlock[]): BlockData[] {
	const doc = new Y.Doc();
	try {
		const model = new PageModel(doc);
		const ids = model.insert({}, [...blocks]);
		const depth = new Map(model.blocks().map((b) => [b.id, b.indent]));
		return model.blockData(ids).map((data, i) => ({ ...data, indent: depth.get(ids[i] ?? '') ?? data.indent }));
	} finally {
		doc.destroy();
	}
}

/** How writing one further part of a page ended. */
type Append = { ok: true } | { ok: false; fault: Fault | 'unsure'; code?: string };

/**
 * One further part written at the end of page `id`, which holds `before` blocks. A write is not sent twice blindly:
 * when its answer is lost, the page is read back — `before` plus the part's blocks, it landed; `before`, it did not and
 * is sent again; anything else, or no read, the run cannot tell (`unsure`).
 */
async function appendPart(deps: RunDeps, id: string, blocks: BlockData[], before: number): Promise<Append> {
	for (let attempt = 0; ; attempt++) {
		try {
			await deps.createBlocks({ id, blocks });
			return { ok: true };
		} catch (error) {
			const fault = faultOf(error);
			if (fault !== 'network') return { ok: false, fault, code: codeOf(error) };
			let count: number;
			try {
				count = await tried(deps, () => deps.blockCount(id));
			} catch {
				return { ok: false, fault: 'unsure' };
			}
			if (count === before + blocks.length) return { ok: true };
			if (count !== before) return { ok: false, fault: 'unsure' };
			const wait = RETRY_WAITS[attempt];
			if (wait === undefined) return { ok: false, fault: lastFaultOf(error), code: codeOf(error) };
			await deps.wait(wait);
		}
	}
}

const STOPS: Readonly<Record<Fault, NonNullable<ImportOutcome['stop']>>> = {
	network: 'offline',
	gone: 'gone',
	signed_out: 'signed_out',
	refused: 'refused'
};

/**
 * The run: the plan's files uploaded, one at a time, each past `uploadLimit` or refused named and its blocks left to
 * `resolvePlan` (the file's name in its place); then, when the plan holds more than one top page, the page
 * `rootTitle` that holds them, at the place asked; then each page, parents first, by `createFilled` (`makePage`) with
 * its first part, and `createBlocks` for each further part (`appendPart`). A page refused is named, and so is every page
 * under it, never made elsewhere; a server's repeated `500` to one page or file, and a page this tab cannot write out,
 * are refusals of that one alone. The run stops when the network stays lost, the session ends, a part's landing cannot
 * be told, or a top page's place goes; the pages not reached are named `not_made`. The signal ends the run after the
 * upload or the page under way.
 */
export async function runImport(options: RunOptions, deps: RunDeps): Promise<ImportOutcome> {
	const { plan, signal, progress } = options;
	const problems: ImportProblem[] = plan.skipped.map((s) => ({ path: s.path, why: s.why }));
	const total = plan.pages.length;
	const outcome = (end: ImportOutcome['end'], top: string | null, made: number, stop?: ImportOutcome['stop']): ImportOutcome => ({
		end,
		...(stop === undefined ? {} : { stop }),
		top,
		made,
		total,
		problems
	});
	const notMade = (from: number): void => {
		for (const page of plan.pages.slice(from)) problems.push({ path: page.key, why: 'not_made' });
	};

	// 1. the files, one at a time: one file's bytes held beyond the browser's own
	const assets = new Map<string, string>();
	const files = [...plan.files];
	let limit = Infinity;
	if (files.length > 0) {
		try {
			limit = await tried(deps, () => deps.uploadLimit());
		} catch {
			limit = Infinity; // the server refuses a file past its limit itself
		}
	}
	progress('upload', 0, files.length);
	for (const [index, [path, file]] of files.entries()) {
		if (signal.aborted) {
			notMade(0);
			return outcome('cancelled', null, 0);
		}
		if (file.size > limit) {
			problems.push({ path, why: 'upload_too_large' });
			progress('upload', index + 1, files.length);
			continue;
		}
		let bytes: Uint8Array;
		try {
			bytes = await file.bytes();
		} catch {
			problems.push({ path, why: 'unreadable' });
			progress('upload', index + 1, files.length);
			continue;
		}
		const type = TYPE_OF[extOf(path)] ?? '';
		const body = new File([bytes as Uint8Array<ArrayBuffer>], baseOf(path), { type });
		try {
			const asset = await tried(deps, () => deps.upload(body));
			assets.set(path, asset.src);
		} catch (error) {
			const fault = lastFaultOf(error);
			if (fault === 'network' || fault === 'signed_out') {
				problems.push({ path, why: 'upload_failed', code: codeOf(error) });
				notMade(0);
				return outcome('stopped', null, 0, STOPS[fault]);
			}
			problems.push({ path, why: 'upload_failed', code: codeOf(error) });
		}
		progress('upload', index + 1, files.length);
	}

	// 2. the ids, drawn now so that pages link to pages not yet made
	const ids = new Map(plan.pages.map((p) => [p.key, deps.newId()]));
	const failed = new Set<string>();
	const tops = plan.pages.filter((p) => p.parent === null);
	let root: string | null = null;
	if (tops.length > 1) {
		const id = deps.newId();
		try {
			await makePage(deps, { id, parent_id: options.parentId, after_id: options.afterId, title: options.rootTitle, blocks: [] });
		} catch (error) {
			notMade(0);
			return outcome('stopped', null, 0, STOPS[faultOf(error)]);
		}
		root = id;
	}

	// 3. the pages, parents first, each after the sibling made before it
	const idOf = (key: string): string | undefined => (failed.has(key) ? undefined : ids.get(key));
	const assetOf = (path: string): string | undefined => assets.get(path);
	const lastOf = new Map<string | null, string>();
	let top = root;
	let made = 0;
	progress('pages', 0, total);
	for (const [index, page] of plan.pages.entries()) {
		if (signal.aborted) {
			notMade(index);
			return outcome('cancelled', top, made);
		}
		const id = ids.get(page.key) as string;
		if (page.parent !== null && failed.has(page.parent)) {
			failed.add(page.key);
			problems.push({ path: page.key, why: 'no_parent' });
			progress('pages', index + 1, total);
			continue;
		}
		const atTop = page.parent === null;
		const parentId = atTop ? (root ?? options.parentId) : (ids.get(page.parent as string) as string);
		const afterId = lastOf.get(page.parent) ?? (atTop && root === null ? options.afterId : null);
		let first: BlockData[];
		let rest: BlockData[][];
		try {
			// a page this tab cannot write out is one page lost, named, and not the end of the run
			const resolved = resolvePlan(page, idOf, assetOf);
			const extra = new TextEncoder().encode(JSON.stringify([resolved.title, resolved.icon, resolved.tags])).length;
			[first = [], ...rest] = splitParts(resolved.blocks, extra).map(wireBlocks);
			const input = { id, parent_id: parentId, after_id: afterId, title: resolved.title, icon: resolved.icon, tags: resolved.tags };
			await makePage(deps, { ...input, blocks: first });
		} catch (error) {
			const fault = lastFaultOf(error);
			if (fault === 'network' || fault === 'signed_out' || (fault === 'gone' && atTop)) {
				notMade(index);
				return outcome('stopped', top, made, STOPS[fault]);
			}
			failed.add(page.key);
			problems.push({ path: page.key, why: fault === 'gone' ? 'gone' : 'refused', code: codeOf(error) });
			progress('pages', index + 1, total);
			continue;
		}
		made += 1;
		top ??= id;
		lastOf.set(page.parent, id);
		let held = first.length;
		for (const part of rest) {
			const wrote = await appendPart(deps, id, part, held);
			if (wrote.ok) {
				held += part.length;
				continue;
			}
			if (wrote.fault === 'unsure') {
				problems.push({ path: page.key, why: 'maybe_cut_short' });
				notMade(index + 1);
				return outcome('stopped', top, made, 'unsure');
			}
			problems.push({ path: page.key, why: 'cut_short', ...(wrote.code === undefined ? {} : { code: wrote.code }) });
			if (wrote.fault === 'network' || wrote.fault === 'signed_out') {
				notMade(index + 1);
				return outcome('stopped', top, made, STOPS[wrote.fault]);
			}
			break;
		}
		progress('pages', index + 1, total);
	}
	return outcome('done', top, made);
}
