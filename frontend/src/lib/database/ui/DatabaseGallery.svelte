<!--
	@component
	A database's gallery (D-062, offidia's `galleryView`, db-view-list-gallery.js): a card a row (`GalleryCard`), as many
	in a line as fit at the view's card size, one when two do not; when grouped, each group's heading that folds, its
	cards and its *+ New* card last; *+ New* last of all otherwise; the empty view's words as the table's. It shows what
	it is given and calls back: the owner searches, filters, sorts, groups, stores and reads the previews. Only the lines
	of cards near the window are drawn (`LinesWindow`), and only their rows' previews are wanted (`onwant`).

	A press on a card opens its row; a drag moves it (`dragItem`), as a list's row: behind the card it lands after where
	no sort stands, into another group by `movedCells` (in two levels each level whose group changes, as one step), onto
	a folded heading into that group alone; a group that takes no
	row says why in its heading's title. The keyboard: one Tab stop, the arrows walking the cards as they are laid out
	(`walk`), Home End PageUp PageDown; Enter opens a row, folds a heading, makes a row on *+ New*; the menu key or
	Shift+F10 opens the row's menu; Alt+arrows move the row a place, said in a live region. Where rows are ticked, a
	card's checkbox ticks its row (with Shift, the rows between) and so does Shift+Space; the owner keeps the ticks.
-->
<script lang="ts">
	import { flushSync, onDestroy, onMount, tick, untrack } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { cardColumns, cardMetrics, cardPreview, galleryLines, keyAt, placeOf, readsPages, rowsOf, walk } from '../gallery';
	import type { Card, GalleryLine, PagePreview, WalkKey } from '../gallery';
	import { SUB_MARK, leavesOf, levelsOf } from '../group';
	import type { Group } from '../group';
	import { TITLE, fieldOf } from '../types';
	import type { Database, Field, ReadWords, Row, Value, View } from '../types';
	import { dragItem, onDragEnd } from './drag-items';
	import GalleryCard from './gallery/GalleryCard.svelte';
	import { locateCard } from './gallery/drop';
	import { leafLabel } from './group-label';
	import GroupHead from './GroupHead.svelte';
	import { kindLabel } from './labels';
	import { LINE_HEIGHT, viewLines } from './lines';
	import type { LineCache } from './lines';
	import { LinesWindow } from './lines-window.svelte';
	import { faultsOf, refusalOf, rowFields, rowMove, rowStep } from './view-rows';
	import type { MoveScope } from './view-rows';

	interface Props {
		database: Database;
		view: View;
		/** Already searched, filtered and sorted; a row unchanged keeps its identity. */
		rows: readonly Row[];
		/** `groupRows` of them; empty: not grouped. */
		groups: readonly Group[];
		/** The rows of the database: *No rows match* apart from *No rows yet*. */
		total: number;
		words: ReadWords;
		/** In the trash: nothing changes, rows open. */
		readonly?: boolean;
		/** By row, then property: the fault in words, null while on its way. */
		unstored?: ReadonlyMap<string, ReadonlyMap<string, { fault: string | null }>>;
		/** Group keys. */
		folded: ReadonlySet<string>;
		onfold(key: string, folded: boolean): void;
		/** A row dragged or moved by the keys into another group: the value of the property grouped by. */
		onset(cells: ReadonlyArray<{ row: string; field: Field; value: Value | null }>): void;
		/** A row dragged or moved by the keys: its place among the rows, after `after` (null: first). */
		onplace(row: string, after: string | null): void;
		/** A sort stands (the member's own included): a row keeps its place, a grouped row still changes its group. */
		sorted: boolean;
		/** *+ New*: the owner makes the row and answers its id; the gallery focuses its card once it shows. */
		onadd(group: Group | null): string | null;
		/** A press on a card, Enter. */
		onopen(row: string): void;
		/** The row's menu: its ⋯, a right click, the menu key. */
		rowEntries(row: string): MenuEntry[];
		onretry(row: string, prop: string): void;
		ongiveup(row: string, prop: string): void;
		/** The row the focus is in: the owner keeps it shown though a filter or a sort would move it. */
		onhold(row: string | null): void;
		/** What the server read of a row's page; undefined until it has. */
		preview(row: string): PagePreview | undefined;
		/** The rows whose cards are drawn and preview their pages: the owner asks for what it lacks. */
		onwant(rows: readonly Row[]): void;
		/** The rows ticked, by id; with `ontick`, each card has its checkbox. */
		ticked?: ReadonlySet<string>;
		/** A card's tick pressed or Shift+Space; `run`: with Shift, the rows between. */
		ontick?(row: string, run: boolean): void;
		/** A row's sub-items and how many are done (D-064); null: it has none, or sub-items are off. */
		subOf?(row: string): { done: number | null; total: number } | null;
	}

	let {
		database,
		view,
		rows,
		groups,
		total,
		words,
		readonly = false,
		unstored,
		folded,
		onfold,
		onset,
		onplace,
		sorted,
		onadd,
		onopen,
		rowEntries,
		onretry,
		ongiveup,
		onhold,
		preview,
		onwant,
		ticked = new Set<string>(),
		ontick,
		subOf = () => null
	}: Props = $props();

	let root = $state<HTMLElement | undefined>(undefined);
	let body = $state<HTMLElement | undefined>(undefined);
	let width = $state(0);

	// ---- What is drawn ---------------------------------------------------------------------------------------------

	const fields = $derived(rowFields(database, view, view.cover));
	const titleField = $derived(fieldOf(database, TITLE) as Field);
	const groupLevels = $derived(levelsOf(view, database, words));
	/** The properties grouped by at each level. */
	const groupFields = $derived(groupLevels.map((level) => level.field));
	/** The groups that hold rows, in order: each group's own in two levels (D-072). */
	const leaves = $derived(leavesOf(groups));

	/** Where a row of group `group` (null: none) is focused while it is folded away: on its group's heading, or on the
	 * heading of the group of the first level it stands within (D-072); undefined while it is drawn. */
	function headOf(group: string | null): ReturnType<typeof placeOf> {
		if (group === null) return undefined;
		if (folded.has(group)) return placeOf(lines, `h:${group}`);
		const top = group.split(SUB_MARK)[0];
		return top !== undefined && top !== group && folded.has(top) ? placeOf(lines, `h:${top}`) : undefined;
	}
	const metrics = $derived(cardMetrics(view.card));
	const columns = $derived(cardColumns(width, view.card));
	const cache: LineCache = new Map();
	const cardsCache = new Map<string, GalleryLine & { kind: 'cards' }>();
	const flat = $derived(viewLines(rows, groups, folded, { add: !readonly, groupFoot: false, foot: false }, cache));
	const lines = $derived(galleryLines(flat, columns, cardsCache));

	// ---- The one Tab stop ------------------------------------------------------------------------------------------

	/** The stop that takes Tab, by its key, and its place, kept for when it is gone. */
	let active = $state<{ key: string; line: number; col: number }>({ key: '', line: 0, col: 0 });
	const at = $derived.by(() => {
		const found = placeOf(lines, active.key);
		if (found !== undefined) return found;
		// Its stop is gone: the one standing at its place now, else the first.
		const there = { line: Math.min(active.line, lines.length - 1), col: active.col };
		if (keyAt(lines, there) !== undefined) return there;
		return walk(lines, { line: 0, col: 0 }, 'Home');
	});
	const activeKey = $derived(at === undefined ? '' : (keyAt(lines, at) ?? ''));
	/** Whether the focus is in the gallery. */
	let inside = $state(false);

	const win = new LinesWindow<GalleryLine>({
		lines: () => lines,
		estimate: (line) => (line.kind === 'cards' ? metrics.preview + 48 + metrics.gap : LINE_HEIGHT[line.kind]),
		pinned: () => (at === undefined ? [] : [at.line]),
		layout: () => `${columns}:${view.card ?? ''}:${view.cover ?? ''}:${fields.map((f) => f.id).join(',')}`,
		host: () => root,
		body: () => body,
		// A medium card's line, for how many lines a page is: near enough at any size.
		lineHeight: cardMetrics(undefined).preview + 48
	});
	const items = $derived(win.items);

	onMount(() => win.attach());

	// The previews of the cards drawn, asked once they are drawn; nothing when no page is previewed.
	$effect(() => {
		const drawn = items;
		if (!readsPages(view)) return;
		const wanted = rowsOf(drawn.flatMap((item) => (item.kind === 'line' ? [item.line] : [])));
		if (wanted.length > 0) untrack(() => onwant(wanted));
	});

	/** The element of stop `key` that takes the focus. */
	function stopEl(key: string): HTMLElement | null {
		return body?.querySelector<HTMLElement>(`[data-item="${CSS.escape(key)}"], [data-line="${CSS.escape(key)}"]`) ?? null;
	}

	/** Make the stop at `place` the Tab stop, draw it, focus it. */
	function focusAt(place: { line: number; col: number }): void {
		const key = keyAt(lines, place);
		if (key === undefined) return;
		active = { key, line: place.line, col: place.col };
		flushSync();
		const el = stopEl(key);
		el?.focus();
		el?.scrollIntoView({ block: 'nearest' });
	}

	/** Focus the card of `row`, drawing it and scrolling to it; false when it is not in this gallery. */
	export function focusRow(row: string): boolean {
		for (const [i, line] of lines.entries()) {
			if (line.kind !== 'cards') continue;
			const col = line.cards.findIndex((c) => c.kind === 'row' && c.row.id === row);
			if (col < 0) continue;
			focusAt({ line: i, col });
			return true;
		}
		return false;
	}

	// ---- The row held ----------------------------------------------------------------------------------------------

	const holdRow = $derived.by(() => {
		if (!inside || at === undefined) return null;
		const line = lines[at.line];
		const card = line?.kind === 'cards' ? line.cards[at.col] : undefined;
		return card?.kind === 'row' ? card.row.id : null;
	});
	let held: string | null = null;
	$effect(() => {
		const row = holdRow;
		if (row === held) return;
		held = row;
		untrack(() => onhold(row));
	});

	// A value's links are Tab stops on the card that is the gallery's stop alone.
	$effect(() => {
		void items;
		const stop = activeKey;
		for (const a of body?.querySelectorAll<HTMLElement>('[data-gallery-card] a[href]') ?? []) {
			a.tabIndex = a.closest<HTMLElement>('[data-item]')?.dataset.item === stop ? 0 : -1;
		}
	});

	// ---- Rows made, moved and focused once drawn -------------------------------------------------------------------

	/** A row to focus once its card is drawn: in `group` when given, or on that group's heading when folded. */
	let pending = $state<{ row: string; group?: string | null } | null>(null);
	$effect(() => {
		const p = pending;
		if (p === null) return;
		let found: { line: number; col: number } | undefined;
		if (p.group === undefined) {
			for (const [i, line] of lines.entries()) {
				const col = line.kind === 'cards' ? line.cards.findIndex((c) => c.kind === 'row' && c.row.id === p.row) : -1;
				if (col >= 0) {
					found = { line: i, col };
					break;
				}
			}
		} else {
			const key = p.group === null ? `r:${p.row}` : `g:${p.group}:r:${p.row}`;
			found = placeOf(lines, key) ?? headOf(p.group);
		}
		if (found === undefined) return;
		const place = found;
		untrack(() => (pending = null));
		void tick().then(() => focusAt(place));
	});

	function add(group: Group | null): void {
		if (readonly) return;
		const id = onadd(group);
		if (id !== null) pending = { row: id };
	}

	/** What the live region says. */
	let said = $state('');
	function say(text: string): void {
		// The same words twice are said twice: the region is emptied first.
		said = '';
		void tick().then(() => (said = text));
	}

	const moveScope = $derived<MoveScope>({ rows, groups: leaves, levels: groupLevels, sorted });
	/** Cards are dragged: not in the trash, nor where a sort stands and nothing is grouped. */
	const movable = $derived(!readonly && (groups.length > 0 || !sorted));
	/** The row being dragged and its group, once the drag has begun. */
	let dragging = $state<{ row: Row; from: string | null } | null>(null);
	/** What ends the drag under way. */
	let endDrag: (() => void) | null = null;
	onDestroy(() => endDrag?.());

	/** Whether `row` of group `from` may land in group `to`. */
	function takes(row: Row, from: string | null, to: string): boolean {
		return groupLevels.length > 0 && refusalOf(moveScope, row, from, to, 'row') === undefined;
	}

	/** Hand the owner what moving `row` from `from` to `to` at `index` writes; answers what came of it. */
	function moveRow(row: Row, from: string | null, to: string | null, index: number | null): 'moved' | 'refused' | null {
		const move = rowMove(moveScope, row, from, to, index);
		if (move === null || move === 'refused') return move;
		if (move.cells !== undefined && move.cells.length > 0) onset(move.cells.map((cell) => ({ row: row.id, ...cell })));
		if (move.after !== undefined) onplace(row.id, move.after);
		return 'moved';
	}

	/** A press on card `card`: a drag past 5 px moves it, else it opens. */
	function cardDown(event: PointerEvent, card: Card & { kind: 'row' }): void {
		const b = body;
		if (event.target instanceof Element && event.target.closest('input') !== null) return;
		if (!movable || b === undefined) return;
		endDrag?.();
		const item = event.currentTarget as HTMLElement;
		const { row, group: from } = card;
		endDrag = dragItem<{ group: string | null; index: number | null } | null>(event, {
			ghost: row.title === '' ? words.untitled : row.title,
			scroller: win.scroller,
			locate: (x, y) => {
				if (dragging === null) dragging = { row, from };
				return locateCard({ body: b, lines, rows, groups: leaves, sorted, takes: (to) => takes(row, from, to) }, row, x, y);
			},
			drop: (target) => {
				if (target !== null) moveRow(row, from, target.group, target.index);
			},
			click: () => onopen(row.id)
		});
		onDragEnd(() => {
			dragging = null;
			endDrag = null;
		});
		const place = placeOf(lines, card.key);
		if (place !== undefined) active = { key: card.key, ...place };
		const own = event.target instanceof Element ? event.target.closest('a, button') : null;
		if (own === null) item.focus({ preventScroll: true });
	}

	/** A click on card `card`: it opens where nothing drags it (a drag's own press opens it otherwise), and by a screen
	 * reader's own click, which no pointer made (`detail` 0); a value's link and a button answer their own. */
	function cardClick(event: MouseEvent, card: Card & { kind: 'row' }): void {
		if ((movable && event.detail !== 0) || (event.target instanceof Element && event.target.closest('a, button, input') !== null)) return;
		onopen(card.row.id);
	}

	/** Alt+an arrow on card `card`: the row one place back or on, or into the next group. */
	function keyMove(card: Card & { kind: 'row' }, dir: -1 | 1): void {
		const step = rowStep(moveScope, card.row, card.group, dir);
		if (step === null) return;
		const done = moveRow(card.row, card.group, step.to, step.index);
		if (done === 'refused') say(refusalOf(moveScope, card.row, card.group, step.to ?? '', 'row') ?? m.db_row_drop_none());
		if (done !== 'moved') return;
		pending = { row: card.row.id, group: step.to };
		const group = step.to === null ? undefined : leaves.find((g) => g.key === step.to);
		if (group === undefined) say(m.db_row_moved_place({ n: (step.index ?? 0) + 1, count: rows.length }));
		else if (step.to !== card.group) say(m.db_board_moved({ group: leafLabel(group, groupFields) }));
		else say(m.db_board_moved_place({ n: (step.index ?? 0) + 1, count: group.rows.length, group: leafLabel(group, groupFields) }));
	}

	function openRowMenu(row: string, anchor: HTMLElement | { x: number; y: number }): void {
		const entries = rowEntries(row);
		if (entries.length > 0) openMenu(anchor, entries);
	}

	// ---- Events of the gallery -------------------------------------------------------------------------------------

	const WALK_KEYS: ReadonlySet<string> = new Set<WalkKey>(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

	function onKeydown(event: KeyboardEvent): void {
		const el = event.target;
		if (!(el instanceof HTMLElement) || body?.contains(el) !== true) return;
		const key = el.dataset.item ?? el.dataset.line;
		if (key === undefined || event.isComposing || event.keyCode === 229) return;
		const place = placeOf(lines, key);
		if (place === undefined) return;
		const line = lines[place.line];
		const card = line?.kind === 'cards' ? line.cards[place.col] : undefined;
		const altGraph = event.getModifierState('AltGraph');
		const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight';
		if (event.altKey && !altGraph && !event.ctrlKey && !event.metaKey && !event.shiftKey && arrow) {
			event.preventDefault();
			if (card?.kind === 'row' && movable) keyMove(card, event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1);
			return;
		}
		if (event.altKey || event.ctrlKey || event.metaKey) return;
		if (card?.kind === 'row' && ontick !== undefined && event.shiftKey && event.key === ' ') {
			event.preventDefault();
			ontick(card.row.id, false);
			return;
		}
		if (card?.kind === 'row' && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
			event.preventDefault();
			openRowMenu(card.row.id, el);
			return;
		}
		if (event.shiftKey) return;
		if (event.key === 'Enter' || event.key === ' ') {
			if (card?.kind === 'row' && event.key === 'Enter') onopen(card.row.id);
			else if (line?.kind === 'head') onfold(line.group.key, !line.folded);
			else if (card?.kind === 'add') add(card.group);
			else return;
			event.preventDefault();
			return;
		}
		if (!WALK_KEYS.has(event.key)) return;
		event.preventDefault();
		const to = walk(lines, place, event.key as WalkKey, win.pageLines);
		if (to !== undefined) focusAt(to);
	}

	function onFocusin(event: FocusEvent): void {
		inside = true;
		const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-item], [data-line]') : null;
		const key = target?.dataset.item ?? target?.dataset.line;
		const place = key === undefined ? undefined : placeOf(lines, key);
		if (key !== undefined && place !== undefined && key !== activeKey) active = { key, ...place };
	}

	function onFocusout(event: FocusEvent): void {
		const to = event.relatedTarget;
		if (!(to instanceof Node) || root?.contains(to) !== true) inside = false;
	}

	function onContextmenu(event: MouseEvent): void {
		const card = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-gallery-card]') : null;
		if (card === null || body?.contains(card) !== true) return;
		event.preventDefault();
		openRowMenu(card.dataset.row ?? '', { x: event.clientX, y: event.clientY });
	}

	const label = $derived(view.name === '' ? kindLabel(view.kind) : view.name);
</script>

<div class="dbg" bind:this={root}>
	<div
		bind:this={body}
		bind:clientWidth={width}
		class="body"
		role="grid"
		aria-label={label}
		aria-rowcount={lines.length}
		aria-colcount={columns}
		aria-readonly="true"
		aria-multiselectable={ontick === undefined ? undefined : 'true'}
		tabindex="-1"
		data-database-gallery
		data-card={view.card ?? 'medium'}
		data-columns={columns}
		data-ticking={ticked.size > 0 ? '' : undefined}
		onkeydown={onKeydown}
		onfocusin={onFocusin}
		onfocusout={onFocusout}
		oncontextmenu={onContextmenu}
	>
		{#each items as item (item.key)}
			{#if item.kind === 'gap'}
				<div class="gap" style:height={`${item.height}px`} aria-hidden="true"></div>
			{:else}
				{@const line = item.line}
				{@const refuses = dragging !== null && line.kind === 'head' && groupLevels.length > 0 && !takes(dragging.row, dragging.from, line.group.key)}
				<div
					class="ln"
					class:cards={line.kind === 'cards'}
					role="none"
					data-chunk={item.chunk}
					data-key={item.key}
					data-refuses={refuses ? '' : undefined}
					title={refuses && dragging !== null ? refusalOf(moveScope, dragging.row, dragging.from, line.group.key, 'row') : undefined}
				>
					{#if line.kind === 'cards'}
						<div role="row" class="grid" aria-rowindex={item.index + 1} style:grid-template-columns={`repeat(${columns}, minmax(0, 1fr))`} style:gap={`${metrics.gap}px`}>
							{#each line.cards as card, col (card.key)}
								{#if card.kind === 'row'}
									<GalleryCard
										row={card.row}
										item={card.key}
										index={col + 1}
										{fields}
										{titleField}
										{words}
										faults={faultsOf(unstored, database, card.row.id)}
										preview={cardPreview(database, view, card.row, preview(card.row.id))}
										height={metrics.preview}
										active={card.key === activeKey}
										{readonly}
										onpointerdown={(event) => cardDown(event, card)}
										onclick={(event) => cardClick(event, card)}
										onmenu={(anchor) => openRowMenu(card.row.id, anchor)}
										onretry={(prop) => onretry(card.row.id, prop)}
										ongiveup={(prop) => ongiveup(card.row.id, prop)}
										ticked={ontick === undefined ? null : ticked.has(card.row.id)}
										ontick={(run) => ontick?.(card.row.id, run)}
										sub={subOf(card.row.id)}
									/>
								{:else}
									{@const group = card.group}
									<div role="gridcell" class="add" aria-colindex={col + 1} tabindex={card.key === activeKey ? 0 : -1} data-item={card.key} data-gallery-add>
										<button
											type="button"
											tabindex="-1"
											aria-label={group === null ? m.db_new() : m.db_new_in({ name: leafLabel(group, groupFields) })}
											onclick={() => add(group)}>+ {m.db_new()}</button
										>
									</div>
								{/if}
							{/each}
						</div>
					{:else if line.kind === 'head'}
						<GroupHead {line} field={groupFields[line.depth ?? 0]} {words} index={item.index + 1} span={columns} active={line.key === activeKey} {onfold} gutter={false} />
					{:else}
						<div role="row" class="tr" aria-rowindex={item.index + 1}>
							<div role="gridcell" class="empty" aria-colspan={columns}>{total > 0 ? m.db_rows_no_match() : m.db_rows_none()}</div>
						</div>
					{/if}
				</div>
			{/if}
		{/each}
	</div>
	<div class="sr-only" aria-live="polite" data-gallery-said>{said}</div>
</div>

<style>
	/* offidia's gallery (db-view-gallery.css). */
	.dbg {
		font-size: 14px;
		min-width: 0;
	}

	.body {
		position: relative;
		overflow-anchor: none;
		padding: 4px 0;
		outline: none;
	}

	.gap {
		width: 1px;
	}

	.ln.cards {
		padding: 6px 0;
	}

	.grid {
		display: grid;
		align-items: start;
	}

	/* A row dragged over a group's heading: the group it lands in; one that takes no row is crossed by a dashed edge, not
	 * by a colour alone, and its title says why. */
	.ln:global([data-drop-on]) :global(.ghc) {
		background: var(--hover);
	}

	.ln[data-refuses]:global([data-drop-on]) :global(.ghc) {
		background: none;
		outline: 2px dashed var(--line);
		outline-offset: -2px;
		cursor: not-allowed;
	}

	.body :global(.ghc) {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 12px 0 4px;
		font-weight: 500;
		outline: none;
		border-radius: 4px;
	}

	.body :global(.ghc:focus) {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.body :global(.ghc .tg) {
		display: inline-grid;
		place-items: center;
		width: 22px;
		height: 22px;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		cursor: pointer;
	}

	.body :global(.ghc .tg:hover) {
		background: var(--hover);
		color: var(--fg);
	}

	.body :global(.ghc .gl.faint),
	.body :global(.ghc .cnt) {
		color: var(--faint);
	}

	.body :global(.ghc .cnt) {
		font-size: 13px;
		font-weight: 400;
	}

	/* offidia's `.db-gcard.add`: an empty frame as tall as a short card. */
	.add {
		display: grid;
		min-height: 120px;
		border-radius: 6px;
		box-shadow: inset 0 0 0 1px var(--line);
		outline: none;
	}

	.add:focus {
		box-shadow: inset 0 0 0 2px var(--accent);
	}

	.add button {
		border: 0;
		border-radius: 6px;
		background: none;
		color: var(--faint);
		font: inherit;
		cursor: pointer;
		user-select: none;
	}

	.add button:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.empty {
		padding: 14px 6px;
		color: var(--faint);
	}

	@media print {
		.body :global(.ghc .tg),
		.add {
			display: none !important;
		}
	}
</style>
