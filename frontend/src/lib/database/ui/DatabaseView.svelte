<!--
	A database where its page's blocks would stand (D-052, offidia's `renderDb`): the bar — the views as tabs, *Add a
	view*, the filter, the sort, the search box behind its mark, *Automations*, the view's settings and *New*, what does not fit folded
	into a ⋯ at its right — the chips of the filter and sorts this member sees, then the view: a table, a board, a list,
	a calendar or a timeline, as the view's kind says. The month a calendar shows and the place a timeline looks at are kept for
	its view while the page stands; the scale a timeline shows by its buttons is this member's own, kept in this browser.

	The rows are the page's (`PageRows`, made by the page, which outlives this view: a lock remakes the editor and this
	view with it, and what was typed must not go with them). What this member sees is worked out here, each step only
	when what it reads changed: searched, filtered and sorted by their own filter and sorts (D-054), then grouped. The
	row the focus or an editor is in stays where it stood though a filter or a sort would take it elsewhere, and a row
	just made shows though the filter would hide it, until the focus leaves it.

	The view shown is the one this member last opened here, kept in this browser, unless the address names one
	(`?v=`); a tab chosen goes into the address. Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y take back and make again this member's
	last change here, a cell's or a property's or a view's (D-006), when no field is being typed in; a property, an
	option or a view deleted says so with *Undo*, which brings back exactly that. A row opens in the side panel beside the
	database, marked here while it stands there, or as a page from its menu; in a new tab with Ctrl or a middle press. A
	database shown in the panel itself opens its row beside it in place of the page behind. In the trash (`readonly`) nothing
	is written: rows open as pages and the view exports as a CSV, and that is all.

	Shown in a block of another page (`host`, D-056), it shows the views of the block's place (`set`, the database's own
	without one) and changes only those; the view last opened is kept for that place, never taken from the address nor
	written there, and a row opens in the side panel beside that page, whose previous and next walk this view.

	Rows ticked in a table or a list are this tab's, kept here by id until another view is shown or Escape clears them:
	`RowsBar` stands over the view and acts on the ticked rows shown alone, one the filter hides counted apart. A value
	set from it is one step of Ctrl+Z; duplicating and trashing are `PageRows`', each answered once for all the rows.

	Automations (D-069) act in this member's step: what a cell, a paste, *Set a property*, a drag or a date moved writes
	sets them off, and what they write is part of the same step; a row made by *New*, *New sub-item* or from a template is
	made with what they set. A CSV, an undo, a peer's edit and the rows a paste lays past the last set none off.
-->
<script lang="ts" module>
	import { FileUploads } from '../file-uploads.svelte';
	import type { FormFill } from '../form-fill.svelte';
	import { DatabaseRows } from '../rows.svelte';
	import type { RowRefused } from '../rows.svelte';
	import { rowsCalls } from '../rows-api';
	import type { Fault, RowsCalls } from '../rows-api';
	import type { HolderFault, RelatedDatabases } from '../related.svelte';
	import { faultText } from './fault-text';
	import { toast } from '#lib/ui/toast.svelte';
	import * as msg from '#lib/paraglide/messages.js';

	/** What a cell of the other side says of the holder's change behind it, the holder named by its title; null while
	 * the change is on its way. A view's cell and a row's page say it alike. */
	export function mirrorFaultText(one: HolderFault, related: RelatedDatabases, untitled: string): string | null {
		if (one.fault === null) return null;
		const title = related.row(one.target, one.holder)?.title ?? '';
		return msg.db_mirror_fault({ title: title === '' ? untitled : title, fault: faultText(one.fault) });
	}

	type Act = 'create' | 'trash' | 'restore' | 'copy' | 'place';

	/** What a refused act on whole rows says. */
	function refusedText(what: Act, fault: Fault): string {
		const said = faultText(fault);
		switch (what) {
			case 'create':
				return msg.db_refused_create({ fault: said });
			case 'trash':
				return msg.db_refused_trash({ fault: said });
			case 'restore':
				return msg.db_refused_restore({ fault: said });
			case 'copy':
				return msg.db_refused_copy({ fault: said });
			case 'place':
				return msg.db_refused_place({ fault: said });
		}
	}

	/** What a refused act on many rows says: how many, and each reason, with how many it stopped when there are more. */
	export function refusedManyText(what: 'trash' | 'restore' | 'copy', refused: readonly RowRefused[]): string {
		const by = new Map<Fault, number>();
		for (const one of refused) by.set(one.fault, (by.get(one.fault) ?? 0) + 1);
		const reasons = [...by].map(([fault, n]) => (by.size === 1 ? faultText(fault) : msg.db_refused_reason({ fault: faultText(fault), n }))).join('; ');
		const said = { n: refused.length, reasons };
		return what === 'trash' ? msg.db_refused_trash_many(said) : what === 'restore' ? msg.db_refused_restore_many(said) : msg.db_refused_copy_many(said);
	}

	/** Rows whose creation was refused: what was typed into them lives only in `again`; `plain`, for a row whose template
	 * is gone (D-060), makes it empty instead. `rows`: the ids they are made under again. */
	export interface Refusal {
		id: number;
		fault: Fault;
		again: () => void;
		plain?: () => void;
		rows: readonly string[];
	}

	/** What a refused creation says: a template gone in words of its own. */
	export function refusalText(refusal: Pick<Refusal, 'fault' | 'plain'>): string {
		return refusal.plain === undefined ? msg.db_refused_create({ fault: faultText(refusal.fault) }) : msg.db_tpl_gone();
	}

	/**
	 * The rows of one database's page, for as long as the page stands: the store, and the creations it was refused. A
	 * refused creation takes its rows away, and what was typed into them lives only in its `again`: a toast says it, and
	 * a line of the view with *Try again* and *Give up* stands until it is answered, the page holding it as unsaved
	 * meanwhile. Any other refused act is a toast with *Try again*: the row is back as it was. An act on many rows is
	 * answered once all of them are, its refusals one toast with their count and reasons, *Try again* for those alone;
	 * the page holds as unsaved until then.
	 */
	export class PageRows {
		readonly store: DatabaseRows;
		/** The uploads into the rows' files in this tab: they outlive the view, as what was typed does. */
		readonly files = new FileUploads();
		/** Each form's filling in this tab, by view (D-067): it outlives the view, as what was typed does. */
		readonly forms = new Map<string, FormFill>();
		#refusals = $state.raw<readonly Refusal[]>([]);
		#next = 0;

		constructor(database: string, calls: RowsCalls = rowsCalls(database)) {
			this.store = new DatabaseRows({ ...calls, refused: (what, fault, again, plain, ids) => this.refuse(what, fault, again, plain, ids) });
		}

		/** The creations refused and not yet tried again or given up. */
		get refusals(): readonly Refusal[] {
			return this.#refusals;
		}

		/** Anything typed here and not stored: a cell, an act on a row not answered, a refused creation. */
		unsaved(): boolean {
			return this.store.unsaved() || this.#refusals.length > 0 || this.files.unsaved();
		}

		/** Make the refused rows `id` anew, with all that was typed into them. */
		retry(id: number): void {
			const one = this.#refusals.find((r) => r.id === id);
			if (one === undefined) return;
			this.#refusals = this.#refusals.filter((r) => r.id !== id);
			one.again();
		}

		/** Send `ids` to the trash: one toast with their number and *Undo*, which brings all of them back; `left`, the
		 * sub-items they leave at the top level (D-064), said with it. */
		trashMany(ids: readonly string[], left = 0): void {
			if (ids.length === 0) return;
			const all = [...ids];
			const said = left > 0 ? msg.db_sub_trashed_many({ n: all.length, left }) : msg.db_rows_trashed({ n: all.length });
			toast(said, { action: { label: msg.toast_undo(), run: () => this.restoreMany(all) } });
			void this.store.trashMany(all).then((refused) => this.refuseMany('trash', refused, (again) => this.trashMany(again)));
		}

		/** Bring `ids` back from the trash. */
		restoreMany(ids: readonly string[]): void {
			if (ids.length === 0) return;
			void this.store.restoreMany(ids).then((refused) => this.refuseMany('restore', refused, (again) => this.restoreMany(again)));
		}

		/** Duplicate `ids`, each copy after its original; the copies are read once made, and their number said. */
		copyMany(ids: readonly string[]): void {
			if (ids.length === 0) return;
			void this.store.copyMany(ids).then(({ copies, refused }) => {
				if (copies.size > 0) this.store.ask([...copies.values()]);
				if (refused.length === 0) toast(msg.db_rows_duplicated({ n: copies.size }));
				this.refuseMany('copy', refused, (again) => this.copyMany(again));
			});
		}

		/** Make the refused rows `id` empty, with all that was typed into them: their template is gone. */
		plain(id: number): void {
			const one = this.#refusals.find((r) => r.id === id);
			if (one?.plain === undefined) return;
			this.#refusals = this.#refusals.filter((r) => r.id !== id);
			one.plain();
		}

		/** Give up the refused rows `id`, and what was typed into them. */
		giveUp(id: number): void {
			this.#refusals = this.#refusals.filter((r) => r.id !== id);
		}

		destroy(): void {
			this.store.destroy();
		}

		/** One toast for what an act on many rows was refused, *Try again* doing it anew for those alone. */
		private refuseMany(what: 'trash' | 'restore' | 'copy', refused: readonly RowRefused[], again: (ids: string[]) => void): void {
			if (refused.length === 0) return;
			const ids = refused.map((one) => one.row);
			toast(refusedManyText(what, refused), { action: { label: msg.db_cell_retry(), run: () => again(ids) } });
		}

		private refuse(what: Act, fault: Fault, again: () => void, plain?: () => void, ids: readonly string[] = []): void {
			const said = refusedText(what, fault);
			if (what !== 'create') {
				toast(said, { action: { label: msg.db_cell_retry(), run: again } });
				return;
			}
			const id = ++this.#next;
			const refusal: Refusal = { id, fault, again, plain, rows: ids };
			this.#refusals = [...this.#refusals, refusal];
			toast(refusalText(refusal));
		}
	}
</script>

<script lang="ts">
	import { goto, replaceState } from '$app/navigation';
	import { ArrowUpDown, ArrowUpRight, Ban, ChevronDown, Copy, CornerDownRight, Ellipsis, LayoutTemplate, Link, ListFilter, PanelRight, Pencil, Search, Settings2, Star, Table2, Trash2, Zap } from '@lucide/svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { onDestroy, tick, untrack } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import type * as Y from 'yjs';

	import { api } from '#lib/api';
	import type { Page } from '#lib/api/generated';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { useMember } from '#lib/session/session.svelte';
	import { askAgain } from '#lib/session/unsaved';
	import { places } from '#lib/shell/places.svelte';
	import { openInPanel, panelRows, panelShown } from '#lib/shell/row-panel.svelte';
	import { copyText } from '#lib/ui/clipboard';
	import type { MenuEntry } from '#lib/ui/menu';
	import { openMenu } from '#lib/ui/menu-state.svelte';
	import { download } from '#lib/export/download';
	import { pickFile } from '#lib/editor/media/pick';
	import { monthOf, nowOf, todayOf } from '../calendar';
	import { addedValues, acting as actingCount, readAutomations, withAutomations } from '../automations';
	import type { Acting } from '../automations';
	import { csvFileName, groupedOnce, toCsv } from '../csv';
	import { readCsvFile, writeInto } from '../csv-into';
	import { FIRST_CHOICES, planCsv } from '../csv-merge';
	import type { CsvChoices, CsvPlan } from '../csv-merge';
	import { DatabaseEdit } from '../edit';
	import { applyFilter } from '../filter';
	import { allGroups, groupRows, groupWait, laneKey, leavesOf, levelsOf } from '../group';
	import type { Group, Level } from '../group';
	import { presetValues } from '../group-move';
	import { OwnView } from '../own-view.svelte';
	import { RowPreviews } from '../previews.svelte';
	import { observeDatabase, readDatabase, viewsOf } from '../read';
	import { defaultOf, observeRowTemplate, readRowTemplate, rowTemplatesOptions, templateActs } from '../row-templates';
	import type { CellSet } from '../rows.svelte';
	import type { CellChange } from '../changes';
	import { searchRows } from '../search';
	import { applySorts } from '../sort';
	import { ROWS_MAX, fieldMap, fieldOf, isComputed, TITLE } from '../types';
	import type { Database, Field, FileRef, ReadWords, Row, Sort, Value } from '../types';
	import { rowValue, sameValue } from '../values';
	import type { CellAsk } from './cell-ask';
	import CellEditor from './CellEditor.svelte';
	import { DatabaseUndo } from '../undo';
	import type { MirrorFault } from '../related';
	import { FormulaClock, clockOf } from '../formula/clock.svelte';
	import { formulasOf } from '../formula/columns';
	import { DatabaseWork } from '../worked';
	import { cellsRouter, giveUpMirrors, mirrorFaults, mirrorsOf, relationsOf, retryMirrors, setCells, undoOnce, withRows } from '../related.svelte';
	import { readScale, scaleShown } from '../timeline';
	import type { Place, Scale } from '../timeline';
	import { foldedGroups, keepFolded, keepOpen, keepScale, keepSeenView, openRows, seenScale, seenView } from '../views-seen';
	import { NO_TREE, doneField, doneOf, parentProperty, pickRule, subLines, treeOf } from '../sub-items';
	import { NO_GRAPH, blockedByProperty, blockersOf, closesLoop, depDates, depGraph, depRule, depSettings, follow, rowsOf } from '../dependencies';
	import type { FollowInput } from '../dependencies';
	import type { SubLine } from '../sub-items';
	import type { SubView } from './sub-rows';
	import CsvIntoDatabase from './CsvIntoDatabase.svelte';
	import RowLayoutDialog from './RowLayoutDialog.svelte';
	import { observeRowLayout, readRowLayout } from '../row-layout';
	import DatabaseBoard, { focusCard } from './DatabaseBoard.svelte';
	import DatabaseCalendar from './DatabaseCalendar.svelte';
	import DatabaseChart from './chart/DatabaseChart.svelte';
	import DatabaseGallery from './DatabaseGallery.svelte';
	import DatabaseList from './DatabaseList.svelte';
	import DatabaseTable from './DatabaseTable.svelte';
	import DatabaseTimeline from './DatabaseTimeline.svelte';
	import { Deletions } from './deleted';
	import { SLOP } from './drag-items';
	import type { Landed } from '../file-uploads.svelte';
	import { withFiles } from '../files';
	import { cellUnder, fileDrops, setRowFiles } from './files-context';
	import type { RowFiles } from './files-context';
	import { filterBy } from './filter-edit';
	import { withFaults } from './formula-words';
	import { fieldName, kindLabel, relatedTargets, wordsOf } from './labels';
	import AutomationsMenu from './AutomationsMenu.svelte';
	import RowsBar from './RowsBar.svelte';
	import { duplicateRowTemplate, makeRowTemplate, templateName, trashRowTemplate } from './row-template-acts';
	import RowTemplatesMenu from './RowTemplatesMenu.svelte';
	import ViewChips from './ViewChips.svelte';
	import ViewMenu from './ViewMenu.svelte';
	import ViewTabs from './ViewTabs.svelte';
	import { FormFill as Filling } from '../form-fill.svelte';
	import { draftKey } from '../form-answers';
	import type { Checked } from '../form-answers';
	import DatabaseForm from './form/DatabaseForm.svelte';
	import { FeedBodies } from '../feed-bodies.svelte';
	import DatabaseFeed from './feed/DatabaseFeed.svelte';
	import { PRESS_ASK, PRESS_MAX, planPress } from '../buttons';
	import type { PressPart } from '../buttons';
	import type { RelatedState } from '../types';
	import { setRowButtons } from './button-context';
	import type { PressQuestion } from './button-context';
	import { buttonHint, faultWords } from './button-words';
	import type { ButtonWords } from './button-words';
	import ButtonAsk from './ButtonAsk.svelte';

	let {
		doc,
		id,
		rows,
		related,
		locked = false,
		readonly = false,
		today,
		panel = false,
		host,
		set: blockSet
	}: {
		/** The database page's document: the live one, or the trash's version read-only. */
		doc: Y.Doc;
		/** The database page's id. */
		id: string;
		rows: PageRows;
		/** The databases its relations name, kept by the page beside `rows`. */
		related: RelatedDatabases;
		/** The page is locked (D-039): its properties and shared views do not change; rows and cells still do. */
		locked?: boolean;
		/** The trash's version: nothing is written. */
		readonly?: boolean;
		/** The present day dates are worded against. */
		today: Date;
		/** Shown in the side panel: the rows of the page behind are not this view's to keep. */
		panel?: boolean;
		/** Shown in a block of this page (D-056); absent on the database's own page. */
		host?: string;
		/** The block's place among the database's views; absent, the database's own. */
		set?: string;
	} = $props();

	// Bound to the initial document: the page remakes this view for another one.
	// svelte-ignore state_referenced_locally
	const source = doc;
	// Bound to the initial place: the block remakes this view for another one.
	// svelte-ignore state_referenced_locally
	const place = blockSet;
	// svelte-ignore state_referenced_locally
	const inBlock = host !== undefined;
	/** The page the side panel stands beside: the database's own, or the page holding the block. */
	// svelte-ignore state_referenced_locally
	const besideOf = host ?? id;
	/** Under which this browser keeps the view last opened: the database's, or one block's place in it. */
	// svelte-ignore state_referenced_locally
	const seenKey = place === undefined ? id : `${id}:${place}`;
	// svelte-ignore state_referenced_locally
	const edit = readonly || locked ? null : new DatabaseEdit(source, place);
	// svelte-ignore state_referenced_locally
	const undo = readonly ? null : new DatabaseUndo(source, cellsRouter(rows.store, related));
	const store = $derived(rows.store);

	/** The database as its document holds it; `database` is as its readers see it, each formula under its result's type. */
	let raw = $state.raw(viewsOf(readDatabase(source), place));
	const stopDatabase = observeDatabase(source, () => {
		raw = viewsOf(readDatabase(source), place);
	});

	const member = useMember();
	// svelte-ignore state_referenced_locally
	const memberId = member.member?.id ?? '';
	// svelte-ignore state_referenced_locally
	const own = new OwnView(memberId, id);

	// ---- Automations (D-069) ------------------------------------------------------------------------------------------

	/** The database's automations, read against its properties as stored. */
	const automations = $derived(readAutomations(source, raw));
	/** Who acts here and on which day: what *Whoever acted* and *Today* write. */
	function acted(): Acting {
		return { actor: memberId, today: todayOf(new Date()) };
	}
	/** Where the list of automations stands open; null while closed. */
	let automationsAt = $state<HTMLElement | null>(null);

	// ---- The layout of the rows' pages (D-070) -----------------------------------------------------------------------

	let rowLayout = $state.raw(readRowLayout(source));
	const stopLayout = observeRowLayout(source, () => {
		rowLayout = readRowLayout(source);
	});
	/** Its dialog, from the view's settings. */
	let layoutOpen = $state(false);

	// ---- Row templates (D-060) ----------------------------------------------------------------------------------------

	const client = useQueryClient();
	/** The default as the database's document names it, standing or not. */
	let namedTemplate = $state(readRowTemplate(source));
	const stopTemplate = observeRowTemplate(source, () => {
		namedTemplate = readRowTemplate(source);
	});
	/** The list was asked for: it is read from then on, and again each time it is shown. */
	let templatesWanted = $state(false);
	/** The database's templates that stand: read while a default is named, which may no longer stand, or once the list was
	 * asked for. */
	// svelte-ignore state_referenced_locally
	const templatesQuery = createQuery(() => ({ ...rowTemplatesOptions(id), enabled: !readonly && (namedTemplate !== null || templatesWanted) }));
	/** The default that stands: every *New* starts from it. */
	const defaultTemplate = $derived(defaultOf(namedTemplate, templatesQuery.data));
	/** Where the list beside *New* stands open; null while closed. */
	let templatesAt = $state<HTMLElement | null>(null);

	/** The list beside *New*, read again as it opens. */
	function openTemplates(anchor: HTMLElement): void {
		templatesWanted = true;
		void client.invalidateQueries({ queryKey: api.databasesservice.rowTemplates.queryKey({ database_id: id }) });
		templatesAt = anchor;
	}

	/** *New template*: an empty one, opened beside the database with its title to be typed. */
	async function newTemplate(): Promise<void> {
		const made = await makeRowTemplate(client, id);
		if (made !== null) openRow(made.id, 'panel', true);
	}

	/** *Save as template* on a row: a copy of it with what stands under it, titled as the row; the toast opens it. */
	async function saveAsTemplate(row: string): Promise<void> {
		const made = await makeRowTemplate(client, id, row);
		if (made === null) return;
		toast(m.db_tpl_saved({ name: templateName(made) }), { action: { label: m.tpl_edit(), run: () => openRow(made.id, 'panel') } });
	}

	/** A template's ⋯: *Edit*, *Duplicate*, *Set as default* or *Not the default*, *Move to trash*; under the lock only what
	 * makes no template and changes no default. */
	function templateMenu(template: Page, at: DOMRectReadOnly): void {
		const entries: MenuEntry[] = [];
		for (const act of templateActs(edit === null)) {
			if (act === 'edit') entries.push({ label: m.tpl_edit(), icon: Pencil, action: () => openRow(template.id, 'panel') });
			else if (act === 'duplicate') entries.push({ label: m.tree_duplicate(), icon: Copy, action: () => void duplicateRowTemplate(client, id, template) });
			else if (act === 'default') {
				const isDefault = template.id === defaultTemplate;
				entries.push(
					isDefault
						? { label: m.db_tpl_not_default(), icon: Star, action: () => edit?.setRowTemplate(null) }
						: { label: m.db_tpl_set_default(), hint: m.db_tpl_set_default_hint(), icon: Star, action: () => edit?.setRowTemplate(template.id) }
				);
			} else entries.push({ label: m.tree_move_to_trash(), icon: Trash2, danger: true, action: () => void trashRowTemplate(client, id, template) });
		}
		openMenu(at, entries);
	}

	const membersQuery = createQuery(() => api.membersservice.list.queryOptions());
	const members = $derived((membersQuery.data ?? []).map((one) => ({ id: one.id, name: one.name })));

	/** What its readers see, worked out in one order (the relations, the rollups, the formulas) and kept between changes. */
	const work = new DatabaseWork<ReadWords>();
	/** The words of the world, given which other sides cannot be read; made anew, and everything worked out again, when a
	 * related database changes. */
	const worldWords = $derived.by(() => {
		for (const p of raw.properties) if (p.type === 'relation' && p.target !== undefined) void related.source(p.target)?.rows;
		const base = wordsOf(members, today, getLocale());
		return (faults: ReadonlyMap<string, MirrorFault>) => withRows(base, related, faults);
	});
	/** A formula naming `now` or `today` is worked out again as the clock moves (D-057). */
	const clockNeed = $derived(clockOf(formulasOf(raw)));
	const clock = new FormulaClock(() => clockNeed);
	const worked = $derived(
		work.work({
			id,
			database: raw,
			rows: store.rows,
			source: (target) => related.source(target),
			row: (target, row) => related.row(target, row),
			words: worldWords,
			now: clockNeed === null ? undefined : clock.now
		})
	);
	const database = $derived(worked.database);
	const words = $derived(withWaiting(withFaults(worked.words, worked.columns, raw)));
	const all = $derived(worked.rows);

	// ---- The view shown ----------------------------------------------------------------------------------------------

	/** The view asked for: the address's, else the one last opened here; one that no longer stands gives way to the first.
	 * The address names the view of the page's database, never of one shown in the panel or in a block. */
	// svelte-ignore state_referenced_locally
	let chosen = $state<string | null>((panel || inBlock ? null : new URL(location.href).searchParams.get('v')) ?? seenView(memberId, seenKey));
	const view = $derived(database.views.find((one) => one.id === chosen) ?? database.views[0]);
	const shown = $derived(own.effective(view, database));

	/** Show view `viewId`: what an open editor holds is written first, the choice kept here and put in the address. An
	 * editor holding what is no value keeps the view. */
	function select(viewId: string): void {
		const written = settle();
		if (!written) return;
		opening = null;
		if (viewId !== view.id) clearTicks();
		chosen = viewId;
		keepSeenView(memberId, seenKey, viewId);
		if (panel || inBlock) return;
		const url = new URL(location.href);
		url.searchParams.set('v', viewId);
		try {
			replaceState(url, {});
		} catch {
			/* Before the router has started there is no address to follow. */
		}
	}

	// ---- The rows this member sees -----------------------------------------------------------------------------------

	let query = $state('');
	/** The row the focus or an editor is in, and the order shown when it took it. */
	let held = $state<string | null>(null);
	let heldOrder: string[] | null = null;
	/** Rows made here that show though the filter would hide them, until the focus leaves them. */
	const made = new SvelteSet<string>();

	// The databases its relations name are read beside it while it stands.
	$effect(() => {
		if (!readonly) related.follow(raw);
	});
	/** The property that says a row's parent (D-064); undefined: sub-items are off. */
	const parentField = $derived(parentProperty(database, id));
	/** The tree of every row standing: worked out once a change. */
	const tree = $derived(parentField === undefined ? NO_TREE : treeOf(all, parentField.id));
	/** How this view shows sub-items; with them off, every row flat. */
	const subMode = $derived(parentField === undefined ? 'flat' : (view.sub ?? 'nested'));
	const searched = $derived(searchRows(all, query, database, words));
	const passed = $derived(applyFilter(searched, shown.filter, database, words));
	// a view of parent items alone shows the rows without a parent: in its counts, calculations, CSV and panel too
	const filtered = $derived(subMode === 'parents' ? passed.filter((row) => !tree.parent.has(row.id)) : passed);
	const kept = $derived.by(() => {
		const keep = [...made];
		if (held !== null) keep.push(held);
		if (keep.length === 0) return filtered;
		const inIt = new Set(filtered.map((row) => row.id));
		const extra = all.filter((row) => keep.includes(row.id) && !inIt.has(row.id));
		return extra.length === 0 ? filtered : [...filtered, ...extra];
	});
	const sorted = $derived(applySorts(kept, shown.sorts, database, words));
	const list = $derived(holdPlace(sorted, held, heldOrder));
	// A calendar lays its rows by their dates, a chart counts them by its own settings (D-066): a grouping stored for another
	// kind stays stored and groups nothing here.
	const grouped = $derived(view.kind !== 'calendar' && view.kind !== 'chart' && (view.kind === 'board' || view.group !== undefined));
	const groups = $derived(grouped ? groupRows(list, view, database, words) : []);
	// ---- How the view groups (D-072) ----
	/** The levels the view groups by, as they read against the database: none, one, or two. */
	const groupLevels = $derived(grouped ? levelsOf(view, database, words) : []);
	/** The groups that hold rows, in order: each group's own groups in two levels. */
	const leaves = $derived(leavesOf(groups));
	/** Where a related database grouped by stands while it is not read: the view says so in place of its groups. */
	const groupWaits = $derived(groupWait(groupLevels, database, words));
	/** Every group of the rows this member sees at each level, hidden and empty ones too, with their counts: the view's
	 * settings list them. Worked out only while the settings are open. */
	const groupsAll = $derived(groupLevels[0] === undefined ? [] : allGroups(list, groupLevels[0], words, view.kind === 'board'));
	const subgroupsAll = $derived(groupLevels[1] === undefined ? [] : allGroups(list, groupLevels[1], words));
	/** What a row made in `group` is given by the view's levels: its key at each. */
	function groupPresets(group: Group | null): Array<{ level: Level; key: string }> {
		if (group === null) return [];
		return groupLevels.flatMap((level, i) => {
			const key = group.path[i];
			return key === undefined ? [] : [{ level, key }];
		});
	}
	/** Whether `group` is folded, or stands within a folded one; on a board, whether it stands in a folded lane. */
	function shut(group: Group): boolean {
		const sub = group.path[1];
		if (view.kind === 'board') return sub !== undefined && folded.has(laneKey(sub));
		return folded.has(group.key) || (group.within !== undefined && folded.has(group.within.key));
	}

	/** `rows` with the held row put back after the row it followed when it was taken, or first. */
	function holdPlace(rowsNow: Row[], row: string | null, order: string[] | null): Row[] {
		if (row === null || order === null) return rowsNow;
		const at = rowsNow.findIndex((one) => one.id === row);
		const was = order.indexOf(row);
		if (at < 0 || was < 0) return rowsNow;
		const rest = rowsNow.filter((one) => one.id !== row);
		const before = new Set(order.slice(0, was));
		let to = 0;
		for (let i = rest.length - 1; i >= 0; i -= 1) {
			if (before.has(rest[i].id)) {
				to = i + 1;
				break;
			}
		}
		return [...rest.slice(0, to), rowsNow[at], ...rest.slice(to)];
	}

	/** The row the focus or an editor is in now; a row made here leaves the filter's way once the focus leaves it. */
	function hold(row: string | null): void {
		if (row === held) return;
		if (held !== null) made.delete(held);
		heldOrder = row === null ? null : list.map((one) => one.id);
		held = row;
	}

	/** What is not stored, by row and property, its fault in words. */
	const unstored = $derived.by(() => {
		const out = new Map<string, Map<string, { fault: string | null }>>();
		for (const [row, cells] of store.unstored) {
			const said = new Map<string, { fault: string | null }>();
			for (const [prop, cell] of cells) said.set(prop, { fault: cell.fault === null ? null : faultText(cell.fault) });
			out.set(row, said);
		}
		// A cell of the other side wears the fault of the holder's cell behind it, the holder named by its title.
		for (const [row, props] of mirrorFaults(related, mirrors)) {
			const said = out.get(row) ?? new Map<string, { fault: string | null }>();
			for (const [prop, one] of props) said.set(prop, { fault: mirrorFaultText(one, related, words.untitled) });
			out.set(row, said);
		}
		return out;
	});

	/** Show what is stored instead of what was typed, in the row and in the holders behind its other sides. */
	function giveUpCell(row: string, prop?: string): void {
		giveUpMirrors(related, mirrors, row, prop);
		store.giveUp(row, prop);
	}

	// ---- Folds ------------------------------------------------------------------------------------------------------

	const folds = new SvelteMap<string, ReadonlySet<string>>();
	const folded = $derived(folds.get(view.id) ?? foldedGroups(memberId, id, view.id));

	function fold(key: string, shut: boolean): void {
		const next = new Set(folded);
		if (shut) next.add(key);
		else next.delete(key);
		folds.set(view.id, next);
		keepFolded(memberId, id, view.id, next);
	}

	// ---- Sub-items (D-064) --------------------------------------------------------------------------------------------

	/** A table, a list and a timeline nest; a board, a gallery and a calendar show every row. */
	const nesting = $derived(subMode === 'nested' && (view.kind === 'table' || view.kind === 'list' || view.kind === 'timeline'));

	/** The rows whose sub-items this member opened, by view: kept in this browser, folded at first. */
	const opens = new SvelteMap<string, ReadonlySet<string>>();
	const opened = $derived(opens.get(view.id) ?? openRows(memberId, id, view.id));

	function setOpen(next: ReadonlySet<string>): void {
		opens.set(view.id, next);
		keepOpen(memberId, id, view.id, next);
	}

	function toggleRow(row: string, open: boolean): void {
		if (opened.has(row) === open) return;
		const next = new Set(opened);
		if (open) next.add(row);
		else next.delete(row);
		setOpen(next);
	}

	/** *Expand all*, *Collapse all*. */
	function openAll(open: boolean): void {
		setOpen(open ? new Set(tree.children.keys()) : new Set());
	}

	const rowsById = $derived(new Map(all.map((row) => [row.id, row])));
	/** Each parent's sub-items and how many are done, for the cards of a board and a gallery: worked out once a change. */
	const badges = $derived.by(() => {
		const out = new Map<string, { done: number | null; total: number }>();
		if (parentField === undefined || (view.kind !== 'board' && view.kind !== 'gallery')) return out;
		const field = doneField(database);
		for (const [parent, ids] of tree.children) {
			const children = ids.map((child) => rowsById.get(child)).filter((row): row is Row => row !== undefined);
			out.set(parent, doneOf(children, field));
		}
		return out;
	});
	const badgeOf = (row: string): { done: number | null; total: number } | null => badges.get(row) ?? null;
	/** The nested lines, by group (null: not grouped): a grouped view brings in no parent from elsewhere; everything is
	 * open while the search box holds words. */
	const nest = $derived.by((): ReadonlyMap<string | null, readonly SubLine[]> | null => {
		if (!nesting) return null;
		const base = { rows: rowsById, tree, open: query.trim() === '' ? opened : ('all' as const), add: !readonly };
		const out = new Map<string | null, readonly SubLine[]>();
		if (!grouped) out.set(null, subLines({ ...base, shown: list, dim: true }));
		else for (const group of leaves) out.set(group.key, subLines({ ...base, shown: group.rows, dim: false }));
		return out;
	});

	/** *+ New sub-item* under `parent`: after its last child, with what the filter and `group` say, on `day` when a timeline
	 * gives one, the parent opened. */
	function addSub(parent: string, group: Group | null, day?: string): string | null {
		const kids = tree.children.get(parent) ?? [];
		const row = addRow(group, false, day, defaultTemplate, { parent, after: kids.at(-1) ?? parent });
		if (row !== null) toggleRow(parent, true);
		return row;
	}

	const subView = $derived<SubView | null>(
		nest === null || parentField === undefined ? null : { lines: nest, tree, field: parentField, toggle: toggleRow, add: addSub }
	);

	/** *New sub-item* from a row's menu: its title then typed where the view nests, else the row opened once stored. */
	function newSubFromMenu(parent: string): void {
		const row = addSub(parent, null);
		if (row === null) return;
		if (nesting && view.kind === 'list') {
			void tick().then(() => listView?.focusRow(row));
			return;
		}
		if (!nesting || view.kind !== 'table') {
			opening = row;
			return;
		}
		void tick().then(() => {
			if (table?.focusCell(row, TITLE) !== true) return;
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		});
	}

	/** The sub-items `gone` leave at the top level: their children not among them. */
	function leftBy(gone: readonly string[]): number {
		const set = new Set(gone);
		let n = 0;
		for (const row of gone) for (const child of tree.children.get(row) ?? []) if (!set.has(child)) n++;
		return n;
	}

	// ---- Dependencies (D-065) -----------------------------------------------------------------------------------------

	/** The property that says what a row waits for; undefined: dependencies are off. */
	const blockedBy = $derived(blockedByProperty(database, id));
	/** The links of every row standing: worked out once a change. */
	const links = $derived(blockedBy === undefined ? NO_GRAPH : depGraph(all, blockedBy.id));
	/** The database's own views, whatever place this one shows: the date the plan moves is read from them. */
	const ownViews = $derived.by(() => {
		void raw;
		return readDatabase(source).views.filter((v) => v.set === undefined);
	});
	/** The titles of what each row still waits for, by row: none while nothing says done. */
	const waiting = $derived.by(() => {
		const out = new Map<string, readonly string[]>();
		const done = doneField(database);
		if (blockedBy === undefined || done === undefined) return out;
		for (const rowId of links.preds.keys()) {
			const row = rowsById.get(rowId);
			const blockers = row === undefined ? [] : blockersOf(links, rowsById, done, row);
			if (blockers.length > 0) out.set(rowId, blockers.map((one) => (one.title === '' ? worked.words.untitled : one.title)));
		}
		return out;
	});
	const NONE: readonly string[] = [];

	/** `base` saying what each row waits for, while dependencies are on: read as the rows change, the words kept. */
	function withWaiting(base: ReadWords): ReadWords {
		return blockedBy === undefined ? base : { ...base, blockers: (row: Row) => waiting.get(row.id) ?? NONE };
	}

	/** What an act in this view moves along (`follow`): undefined when nothing moves, the plan's date unknown or worked out. */
	function plan(): Omit<FollowInput, 'rows' | 'changes'> | undefined {
		if (blockedBy === undefined) return undefined;
		const settings = depSettings(blockedBy);
		const dates = settings.shift === 'none' ? undefined : depDates(database, settings, ownViews);
		return dates === undefined ? undefined : { blockedBy, settings, dates };
	}

	/** The rows waiting for what `changes` moved or linked, moved along, their changes for the same step; said by count. */
	function followed(steps: Omit<FollowInput, 'rows' | 'changes'>, before: ReadonlyMap<string, Row>, changes: readonly CellChange[]): CellChange[] {
		const moved = follow({ ...steps, rows: before, changes });
		if (moved.cells.length === 0) return [];
		const more = setCells(store, related, moved.cells).changes;
		toast(m.db_dep_moved({ n: moved.moved }));
		return more;
	}

	/** `to` waits for `from` from now on: refused in words when it does already or it would close a loop. One step, what
	 * waits for `to` moving along. */
	function link(from: string, to: string): void {
		const held = blockedBy;
		if (held === undefined || from === to || readonly) return;
		const now = rowsOf(store.stored(to, held.id));
		if (now.includes(from)) toast(m.db_dep_already());
		else if (closesLoop(links, from, to)) toast(m.db_dep_loop());
		else if (now.length >= ROWS_MAX) toast(m.db_relation_full_plain({ max: ROWS_MAX }));
		else set([{ row: to, field: held, value: { rows: [...now, from] } }]);
	}

	/** `to` no longer waits for `from`: one step, said with *Undo*. */
	function unlink(from: string, to: string): void {
		const held = blockedBy;
		if (held === undefined || readonly) return;
		const rest = rowsOf(store.stored(to, held.id)).filter((one) => one !== from);
		const changes = set([{ row: to, field: held, value: rest.length === 0 ? null : { rows: rest } }]);
		if (changes.length === 0) return;
		const back = undoOnce(cellsRouter(store, related), changes);
		toast(m.db_dep_unlinked({ from: titleOf(from), to: titleOf(to) }), { action: { label: m.toast_undo(), run: () => void back() } });
	}

	/** What a timeline is given to draw and make the links; null while they are off or it shows no arrows. */
	const timelineDeps = $derived(blockedBy === undefined || view.noDeps === true ? null : { field: blockedBy, link, unlink });

	/** *Blocked by…* from a row's menu: that relation's picker for the row, where the row stands. */
	let waitPick = $state<{ row: string; anchor: HTMLElement; seq: number } | null>(null);
	let waitSeq = 0;

	function pickWaiting(row: string): void {
		const active = document.activeElement;
		const anchor = active instanceof HTMLElement && rootEl?.contains(active) === true ? active : (rootEl?.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"]`) ?? rootEl);
		if (anchor === undefined || anchor === null) return;
		waitPick = { row, anchor, seq: ++waitSeq };
	}

	function askWaiting(row: string, anchor: HTMLElement, first: Field): CellAsk {
		const field = (): Field => blockedBy ?? first;
		return {
			get field() {
				return field();
			},
			get value() {
				const one = rowsById.get(row);
				return one === undefined ? undefined : rowValue(field(), one);
			},
			get words() {
				return words;
			},
			get members() {
				return members;
			},
			get edit() {
				return edit;
			},
			get related() {
				return relations;
			},
			get unseen() {
				return relations?.unseen(field(), [row]) ?? 0;
			},
			get rule() {
				return relations?.rule(field(), [row]);
			},
			set: (value) => void set([{ row, field: field(), value }]),
			close: () => {
				waitPick = null;
				void tick().then(() => anchor.focus());
			},
			row
		};
	}
	const waitAsk = $derived(waitPick === null || blockedBy === undefined ? null : askWaiting(waitPick.row, waitPick.anchor, blockedBy));

	// Dependencies turned off, or the row gone, while the picker stands: it closes.
	$effect(() => {
		const pick = waitPick;
		if (pick !== null && (blockedBy === undefined || !rowsById.has(pick.row))) untrack(() => (waitPick = null));
	});

	// ---- Writing ------------------------------------------------------------------------------------------------------

	/** One step of cells, recorded for Ctrl+Z: the other side of a relation is written into the rows that hold it, and a
	 * holder that cannot take one more row is named. With `acts` (an act of this member's here, not an import), what the
	 * automations write is one with the act (D-069), and the rows waiting for what it moved or linked move along in the
	 * same step (D-065). The changes recorded. */
	function set(cells: readonly CellSet[], acts = true): CellChange[] {
		if (readonly) return [];
		const steps = acts ? plan() : undefined;
		const before = rowsById;
		const step = acts ? withAutomations(automations, raw, cells, (row, prop) => store.stored(row, prop), acted()) : cells;
		const { changes, full } = setCells(store, related, step);
		const more = steps === undefined ? [] : followed(steps, before, changes);
		const recorded = more.length === 0 ? changes : [...changes, ...more];
		undo?.record(recorded);
		for (const one of full) toast(m.db_mirror_full({ title: relatedTitle(one.target, one.row) }));
		return recorded;
	}

	/** An upload into a row's files that landed: added to the value as it stands now, one step of Ctrl+Z; dropped when the
	 * row left (to the trash) or the property is no row's files any more (D-059). Asked of the properties as stored: a
	 * rollup of files is seen as files and holds none (D-061). */
	function landFile(row: string, prop: string, file: FileRef): Landed {
		const field = fieldOf(raw, prop);
		if (readonly || field?.type !== 'files' || !store.rows.some((one) => one.id === row)) return 'gone';
		const next = withFiles(store.stored(row, prop), [file]);
		if (next === 'full') return 'full';
		if (next !== null) set([{ row, field, value: next }]);
		return 'added';
	}

	// svelte-ignore state_referenced_locally
	const rowFiles: RowFiles = {
		uploads: rows.files,
		takes: (row, prop) => !readonly && fieldOf(raw, prop)?.type === 'files' && store.has(row),
		add: (row, prop, files) => void rows.files.start(row, prop, files, landFile)
	};
	setRowFiles(rowFiles);
	const drops = fileDrops(rowFiles, cellUnder);

	// ---- Buttons (D-071) ----------------------------------------------------------------------------------------------

	/** The presses running here, by `row prop`: a second press of one does nothing while it runs. */
	let pressing = $state.raw<ReadonlySet<string>>(new Set());
	/** The question a press asks now; null while none. */
	let pressAsk = $state<PressQuestion | null>(null);

	/** Ask `question` and wait for the answer: true for its yes. */
	function askPress(question: Omit<PressQuestion, 'answer'>): Promise<boolean> {
		return new Promise((done) => {
			pressAsk = {
				...question,
				answer: (yes) => {
					pressAsk = null;
					done(yes);
				}
			};
		});
	}

	/** What the words of this database's buttons read. */
	const buttonWords = $derived<ButtonWords>({
		database: raw,
		id,
		other: (db) => related.database(db),
		title: (db) => (db === null || db === id ? m.db_btn_this_db() : (targets?.find((one) => one.id === db)?.title ?? words.untitled)),
		words
	});

	/** Another database as a press reads it: its properties once read, else where it stands. */
	function standing(db: string): Database | RelatedState {
		if (db === id) return raw;
		const state = related.state(db);
		const read = related.database(db);
		return state === 'ready' && read !== undefined ? read : state === 'ready' ? 'reading' : state;
	}

	/** Press `row`'s button `prop`: worked out whole first, refused whole when a step is at fault or a database it needs
	 * cannot be read; asked first past `PRESS_ASK` rows, refused past `PRESS_MAX`; then each part between two questions
	 * written as one step of Ctrl+Z, what follows a question refused left undone. */
	async function pressButton(row: string, prop: string): Promise<void> {
		const key = `${row} ${prop}`;
		const button = raw.properties.find((p) => p.id === prop)?.button;
		const pressed = all.find((one) => one.id === row);
		if (readonly || pressing.has(key) || button === undefined || pressed === undefined) return;
		const name = fieldName(fieldOf(raw, prop) ?? { id: prop, name: '', type: 'button', options: [] });
		const worked = planPress(button, {
			id,
			database: raw,
			seen: database,
			other: standing,
			row: pressed,
			rows: (db) => (db === id ? all : related.source(db)?.rows),
			automations,
			acted: { ...acted(), now: nowOf(new Date()) },
			words,
			newRow: () => crypto.randomUUID()
		});
		if ('fault' in worked) {
			toast(m.db_btn_refused({ n: worked.step + 1, why: faultWords(worked.fault, undefined, buttonWords) }));
			return;
		}
		if (worked.changes > PRESS_MAX) {
			toast(m.db_btn_too_many({ name, n: worked.changes }));
			return;
		}
		pressing = new Set([...pressing, key]);
		try {
			if (worked.changes > PRESS_ASK) {
				const yes = await askPress({ title: m.db_btn_many_title({ n: worked.changes }), text: m.db_btn_many_body({ name, n: worked.changes }), ok: m.db_btn_many_ok(), cancel: '' });
				if (!yes) return;
			}
			const madeRows = new Map<string, string[]>();
			for (let i = 0; i < worked.parts.length; i++) {
				if (i > 0) {
					const ask = worked.asks[i - 1];
					const yes = await askPress({ title: name, text: ask.text === '' ? m.db_btn_ask_default() : ask.text, ok: ask.ok, cancel: ask.cancel });
					if (!yes) break;
				}
				writePart(worked.parts[i], madeRows);
			}
			const madeIds = [...madeRows.values()].flat();
			if (madeIds.length > 0) {
				toast(m.db_btn_made({ n: madeIds.length }), {
					action: {
						label: m.toast_undo(),
						run: () => {
							for (const [db, ids] of madeRows) void (db === id ? store : related.store(db))?.trashMany(ids);
						}
					}
				});
			}
		} finally {
			const next = new Set(pressing);
			next.delete(key);
			pressing = next;
		}
	}

	/** Write one part of a press: its cells as one step of Ctrl+Z, wherever their rows stand (this database's as a cell
	 * written by hand, its automations and what waits moving along; another's as they are), its rows made, its icons
	 * set, then what it opens. */
	function writePart(part: PressPart, madeRows: Map<string, string[]>): void {
		const mine = part.writes.filter((w) => w.db === id).map((w) => ({ row: w.row, field: w.field, value: w.value }));
		const steps = plan();
		const before = rowsById;
		const step = withAutomations(automations, raw, mine, (row, p) => store.stored(row, p), acted());
		const { changes, full } = setCells(store, related, step);
		const more = steps === undefined ? [] : followed(steps, before, changes);
		const theirs: CellChange[] = [];
		const byDb = new Map<string, CellSet[]>();
		for (const w of part.writes) {
			if (w.db === id) continue;
			byDb.set(w.db, [...(byDb.get(w.db) ?? []), { row: w.row, field: w.field, value: w.value }]);
		}
		for (const [db, cells] of byDb) theirs.push(...(related.store(db)?.set(cells, (target, one) => related.row(target, one)) ?? []));
		undo?.record([...changes, ...more, ...theirs]);
		for (const one of full) toast(m.db_mirror_full({ title: relatedTitle(one.target, one.row) }));
		for (const one of part.made) {
			const into = one.db === id ? store : related.store(one.db);
			const made = into?.create(into.rows.at(-1)?.id ?? null, [{ id: one.id, title: one.title, icon: null, values: one.values }]) ?? [];
			madeRows.set(one.db, [...(madeRows.get(one.db) ?? []), ...made]);
		}
		void setIcons(part.icons);
		for (const open of part.opens) {
			if ('url' in open) window.open(open.url, '_blank', 'noopener');
			else openRow(open.row, open.page || open.db === null ? 'page' : 'panel');
		}
	}

	/** Set each row's icon, at most six at once; a refusal said once with how many. Not taken back by Ctrl+Z. */
	async function setIcons(icons: PressPart['icons']): Promise<void> {
		let refused = 0;
		const queue = [...icons];
		const next = async (): Promise<void> => {
			for (let one = queue.shift(); one !== undefined; one = queue.shift()) {
				try {
					await api.pagesservice.setHeader.call({ id: one.row, icon: one.icon });
				} catch {
					refused++;
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(6, queue.length) }, next));
		if (refused > 0) toast(m.db_btn_icons_refused({ n: refused }));
	}

	// svelte-ignore state_referenced_locally
	setRowButtons({
		off: (row, prop) => (readonly ? m.db_btn_off_trash() : pressing.has(`${row} ${prop}`) ? m.db_btn_off_running() : undefined),
		press: (row, prop) => void pressButton(row, prop),
		hint: (prop) => buttonHint(raw.properties.find((p) => p.id === prop)?.button, buttonWords)
	});

	/** A related row's title as it shows, the untitled word for none. */
	function relatedTitle(target: string, row: string): string {
		const title = related.row(target, row)?.title ?? '';
		return title === '' ? words.untitled : title;
	}

	/** The databases a relation may name, from the tree. */
	// only where a relation can be made: a view in the trash asks nothing of the tree, whose answers tell the page it is back
	const treeQuery = createQuery(() => ({ ...api.pagesservice.tree.queryOptions(), enabled: !readonly }));
	const targets = $derived(treeQuery.data === undefined ? undefined : relatedTargets(treeQuery.data, id, words.untitled));
	/** What a relation's picker and its making are given: the related rows, what each row keeps unseen as it stands
	 * here, and the databases. */
	// svelte-ignore state_referenced_locally
	const relations = readonly
		? null
		: {
				...relationsOf(related, (row, prop) => store.stored(row, prop), () => targets),
				// a row is never offered as its own parent, nor what stands under it (D-064), nor one that would close a loop of dependencies (D-065)
				rule: (field: Field, rows: readonly string[]) => pickRule(tree, parentField, field, rows) ?? depRule(links, blockedBy, field, rows)
			};

	/** The other sides of relations among the properties. */
	const mirrors = $derived(mirrorsOf(database.properties));

	/** A new row with what the filter shown and its group say, and on a calendar its `day`: after the group's last row,
	 * after the last row, or first from the bar; made from the row template `from` (the default unless said), those values
	 * standing over the template's (D-060). Its id; null when none is made. */
	function addRow(group: Group | null, first: boolean, day?: string, from: string | null = defaultTemplate, under?: { parent: string; after: string }): string | null {
		if (readonly) return null;
		const values = presetValues(shown.filter, groupPresets(group), database);
		if (under !== undefined && parentField !== undefined) values.set(parentField.id, { rows: [under.parent] });
		const dated = view.date === undefined ? undefined : fieldOf(database, view.date);
		// a date worked out (a formula's) is nobody's to write: the row is made with nothing of it
		if (day !== undefined && dated !== undefined && !isComputed(dated)) values.set(dated.id, { date: day });
		let after: string | null = null;
		if (!first) after = under?.after ?? (group?.rows ?? list).at(-1)?.id ?? all.at(-1)?.id ?? null;
		const icon = from === null ? null : (templatesQuery.data?.find((one) => one.id === from)?.icon ?? null);
		// what the automations of a row added set stands over the view's values and the template's (D-069)
		const given = addedValues(automations, raw, values, acted());
		const row = from === null ? store.create(after, [{ title: '', icon: null, values: given }])[0] : store.createFrom(from, after, { title: '', icon, values: given });
		if (row === undefined || row === null) return null;
		made.add(row);
		return row;
	}

	/** Rows a paste lays past the table's last, in one creation after it: what the filter and `group` say, under what
	 * was pasted. */
	function addRows(group: Group | null, made: ReadonlyArray<{ title: string; values: ReadonlyMap<string, Value> }>): void {
		if (readonly || made.length === 0) return;
		const preset = presetValues(shown.filter, groupPresets(group), database);
		const after = (group?.rows ?? list).at(-1)?.id ?? all.at(-1)?.id ?? null;
		store.create(
			after,
			made.map((one) => ({ title: one.title, icon: null, values: new Map([...preset, ...one.values]) }))
		);
	}

	/** A board's new row: made, then opened once it is stored, its title to be typed. */
	let opening = $state<string | null>(null);
	$effect(() => {
		const row = opening;
		if (row === null) return;
		const shows = all.some((one) => one.id === row);
		const made = shows && store.made(row);
		if (shows && !made) return;
		untrack(() => {
			opening = null; // a row refused is gone from the view: tried again later, it opens nothing unasked
			if (made) openRow(row, 'panel', true);
		});
	});

	/** *New* in the bar: a row first, from the default template or `from` (null: empty); the table edits its title, a list
	 * focuses its line, a gallery and a feed its card, a board and a chart open it, and a calendar opens it on today in its month, else on the first
	 * day of the month shown. */
	function newFromBar(from: string | null = defaultTemplate): void {
		const day = view.kind === 'calendar' ? calendar?.dayForNew() : view.kind === 'timeline' ? todayOf(today) : undefined;
		const row = addRow(null, true, day, from);
		if (row === null) return;
		if (view.kind === 'board' || view.kind === 'calendar' || view.kind === 'timeline' || view.kind === 'chart') {
			opening = row;
			return;
		}
		if (view.kind === 'list' || view.kind === 'gallery' || view.kind === 'feed') {
			void tick().then(() => focusRow(row));
			return;
		}
		void tick().then(() => {
			if (table?.focusCell(row, TITLE) !== true) return;
			document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
		});
	}

	// A row whose title or icon changed shows so in a mention and in the breadcrumbs too.
	let named = new Map<string, Row>();
	$effect(() => {
		const now = all;
		untrack(() => {
			const was = named;
			named = new Map(now.map((row) => [row.id, row]));
			if (was.size === 0) return;
			for (const row of now) {
				const before = was.get(row.id);
				if (before === undefined || (before.title === row.title && before.icon === row.icon)) continue;
				places.put(pageOf(row));
			}
		});
	});

	/** A row as the page it is. */
	function pageOf(row: Row): Page {
		return {
			id: row.id,
			parent_id: id,
			position: row.position,
			title: row.title,
			icon: row.icon,
			template: false,
			database: false,
			created_by: { id: row.createdBy, name: words.member(row.createdBy) },
			created_at: row.createdAt,
			edited_by: { id: row.editedBy, name: words.member(row.editedBy) },
			edited_at: row.editedAt
		};
	}

	// ---- Rows' menu and opening -------------------------------------------------------------------------------------

	/** The last press in the view: Ctrl or ⌘ with it opens a row in a new tab. */
	let press: { newTab: boolean; at: number } | null = null;

	/** Open `row` beside the database, as its page, or in a new tab; `title`: with its title to be typed. The trash's
	 * version opens rows as pages only. */
	function openRow(row: string, where: 'panel' | 'page' | 'tab', title = false): void {
		const path = `/p/${encodeURIComponent(row)}`;
		if (where === 'tab') {
			window.open(path, '_blank', 'noopener');
			return;
		}
		// The leave guards settle an open editor and ask when something would be lost.
		if (where === 'page' || readonly) {
			void goto(path);
			return;
		}
		// a block in a page shown in the panel opens its row in the panel's place, beside the page behind
		const beside = inBlock && panel ? (panelShown.database ?? besideOf) : besideOf;
		// from now on the panel walks this view's rows, whichever block of the page kept them; from a block in the panel the
		// rows stay those of the page behind
		if (inBlock && besidePanel) panelRows.claim(besideOf, drawnOrder, backTo, owner);
		void openInPanel(beside, row, { title });
	}

	function onopen(row: string): void {
		const last = press;
		press = null;
		openRow(row, last !== null && last.newTab && Date.now() - last.at < 1000 ? 'tab' : 'panel');
	}

	/** A plain press on a related row's link opens it as a row of this view opens: beside the page shown, whichever
	 * database holds it; with Ctrl, Shift or a middle press the link is the browser's (a new tab or window). */
	function onRelatedPress(event: MouseEvent): void {
		if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		const link = event.target instanceof Element ? event.target.closest<HTMLElement>('a[data-related-row]') : null;
		const row = link?.dataset.relatedRow;
		if (row === undefined) return;
		event.preventDefault();
		openRow(row, 'panel');
	}

	/** A middle press on a row's *Open* or a card opens it in a new tab. */
	function onAuxclick(event: MouseEvent): void {
		if (event.button !== 1 || !(event.target instanceof Element)) return;
		const opener = event.target.closest('.open, [data-board-card], [data-timeline-bar]');
		const row = opener?.closest<HTMLElement>('[data-row]')?.dataset.row;
		if (row === undefined) return;
		event.preventDefault();
		openRow(row, 'tab');
	}

	function titleOf(row: string): string {
		const one = all.find((r) => r.id === row);
		return one === undefined || one.title === '' ? words.untitled : one.title;
	}

	function rowEntries(row: string): MenuEntry[] {
		const entries: MenuEntry[] = [
			{ label: m.db_open(), icon: readonly ? ArrowUpRight : PanelRight, action: () => openRow(row, 'panel') },
			...(readonly ? [] : [{ label: m.row_panel_open_page(), icon: ArrowUpRight, action: () => openRow(row, 'page') }]),
			{ label: m.tree_copy_link(), icon: Link, action: () => void copyText(`${location.origin}/p/${row}`, m.toast_link_copied()) }
		];
		if (readonly) return entries;
		entries.push(
			{
				label: m.tree_duplicate(),
				icon: Copy,
				action: () => {
					void store.copy(row).then((copy) => {
						if (copy !== null) store.ask([copy]);
					});
				}
			},
			...(parentField === undefined ? [] : [{ label: m.db_sub_new(), icon: CornerDownRight, action: () => newSubFromMenu(row) }]),
			...(blockedBy === undefined ? [] : [{ label: m.db_dep_menu(), icon: Ban, action: () => pickWaiting(row) }]),
			// a template is made of a row the server holds, and under the lock none is made (D-060)
			...(edit === null || !store.made(row) ? [] : [{ label: m.tpl_save_as(), icon: LayoutTemplate, action: () => void saveAsTemplate(row) }]),
			{
				label: m.tree_move_to_trash(),
				icon: Trash2,
				danger: true,
				action: () => {
					const title = titleOf(row);
					const left = leftBy([row]);
					store.trash(row);
					const said = left > 0 ? m.db_sub_trashed_one({ title, n: left }) : m.toast_trashed_one({ title });
					toast(said, { action: { label: m.toast_undo(), run: () => store.restore(row) } });
				}
			}
		);
		return entries;
	}

	// ---- Properties, options and views deleted -----------------------------------------------------------------------

	// svelte-ignore state_referenced_locally
	const deletions = new Deletions(source);

	function deleted(name: string): void {
		deletions.say(name);
	}

	// ---- The bar ------------------------------------------------------------------------------------------------------

	let chips = $state<'filter' | 'sort' | null>(null);
	let chipsAnchor = $state<HTMLElement | undefined>(undefined);
	let settingsAt = $state<HTMLElement | null>(null);
	let searchEl = $state<HTMLInputElement | undefined>(undefined);
	let moreEl = $state<HTMLButtonElement | undefined>(undefined);
	const chipsShown = $derived((view.kind !== 'chart' && shown.sorts.length > 0) || shown.filter !== null || own.differs(view));

	function openChips(kind: 'filter' | 'sort', anchor: HTMLElement | undefined): void {
		chipsAnchor = anchor;
		chips = kind;
	}

	function onSearchKey(event: KeyboardEvent): void {
		if (event.key !== 'Escape' || event.isComposing) return;
		event.stopPropagation();
		if (query !== '') query = '';
		else searchEl?.blur();
	}

	/** *Automations*, with how many act. */
	function automationsLabel(): string {
		const n = actingCount(automations);
		return n === 0 ? m.db_auto_title() : m.db_auto_title_n({ n });
	}

	/** The ⋯: what the bar folded away when it did not fit. */
	function openMore(anchor: HTMLElement): void {
		const settings = { label: m.db_view_settings(), icon: Settings2, action: () => openSettings(moreEl ?? null) };
		const acting = readonly || edit === null ? [] : [{ label: automationsLabel(), icon: Zap, action: () => (automationsAt = moreEl ?? null) }];
		// a form draws no rows: no filter or sort (D-067)
		if (view.kind === 'form') {
			openMenu(anchor, [...acting, settings]);
			return;
		}
		openMenu(anchor, [
			{ label: m.db_filter_label(), icon: ListFilter, action: () => openChips('filter', moreEl) },
			// a chart sorts nothing; its figures show as a table instead (D-066)
			view.kind === 'chart'
				? { label: m.db_chart_show_table(), icon: Table2, action: () => (chartTable = !chartTable) }
				: { label: m.db_sort_label(), icon: ArrowUpDown, action: () => openChips('sort', moreEl) },
			...acting,
			settings
		]);
	}

	function sortBy(sort: Sort): void {
		own.set(view, shown.filter, [sort]);
	}

	function filterOn(prop: string): void {
		const field = fieldOf(database, prop);
		if (field === undefined) return;
		own.set(view, filterBy(shown.filter, field, database), shown.sorts);
		openChips('filter', undefined);
	}

	// ---- CSV ----------------------------------------------------------------------------------------------------------

	/** *Export as CSV*: the rows as this member sees them now (their search, filter and sorts, a group's order), the
	 * view's shown columns under the names they show; read from nothing but this tab, so what is typed and not stored
	 * is in it. */
	function exportCsv(): void {
		const named: Database = {
			...database,
			titleName: fieldName({ id: TITLE, name: database.titleName, type: 'title', options: [] }),
			properties: database.properties.map((p) => ({ ...p, name: fieldName(p) }))
		};
		const text = toCsv(grouped ? groupedOnce(leaves) : list, view, named, words);
		const viewName = view.name.trim() === '' ? kindLabel(view.kind) : view.name;
		download(new Blob([text], { type: 'text/csv;charset=utf-8' }), csvFileName(source.getText('title').toString(), viewName, words.untitled));
	}

	/** The file *Import CSV…* read, while its dialog asks. */
	let csvFile = $state.raw<{ name: string; table: string[][] } | null>(null);
	/** What the member chose in its dialog. */
	let csvChoices = $state.raw<CsvChoices>(FIRST_CHOICES);
	/** What the file comes to in the database as it stands now: a property another member adds, renames or deletes, a lock
	 * and rows made or changed meanwhile show in the dialog, and *Import* makes what it shows. Nothing is matched against
	 * rows not all read yet. */
	const csvPlan = $derived(
		csvFile === null || !store.loaded
			? null
			: planCsv(csvFile.name, csvFile.table, database, all, new Set(list.map((row) => row.id)), csvChoices, words, edit === null)
	);

	/** *Import CSV…*: a file picked and read as an import reads one; a file past the limit, unreadable or empty is said
	 * and nothing follows; else the dialog asks. A locked database takes no new property or option. */
	async function importCsv(): Promise<void> {
		const file = await pickFile('.csv,.tsv');
		if (file === null) return;
		const read = await readCsvFile(file);
		if ('fault' in read) {
			const said = { name: file.name };
			toast(read.fault === 'too_large' ? m.db_csv_too_large(said) : read.fault === 'unreadable' ? m.db_csv_unreadable(said) : m.db_csv_empty(said));
			return;
		}
		csvChoices = FIRST_CHOICES;
		csvFile = { name: file.name, table: read.table };
	}

	/** *Import* in its dialog: the new properties and options and the cells of the rows updated in one step of undo, the
	 * titles among the cells; then the rows added after the last row. What follows (each row's writes in turn, at most
	 * the store's six requests at once, a refusal, *Try again*, the page unsaved until all are answered) is the store's. */
	function importRows(plan: CsvPlan): void {
		csvFile = null;
		let rows: ReturnType<typeof writeInto>['rows'] = [];
		const step = (): void => {
			const written = writeInto(plan, edit, source);
			rows = written.rows;
			const fields = fieldMap(readDatabase(source));
			const cells = written.cells.flatMap(({ row, prop, value }) => {
				const field = fields.get(prop);
				return field === undefined ? [] : [{ row, field, value }];
			});
			if (cells.length > 0) set(cells, false);
		};
		if (undo === null) step();
		else undo.together(step);
		const made = rows.length === 0 ? [] : store.create(all.at(-1)?.id ?? null, rows);
		toast(plan.updates.length === 0 ? m.db_csv_added({ n: made.length }) : m.db_csv_merged({ added: made.length, updated: plan.updates.length }));
	}

	// ---- Keys ---------------------------------------------------------------------------------------------------------

	/** Whether `target` takes typing: there the browser's own undo stands. */
	function typing(target: EventTarget | null): boolean {
		if (!(target instanceof HTMLElement)) return false;
		return target.isContentEditable || target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !['checkbox', 'radio', 'button'].includes(target.type));
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.key === 'Escape' && ticked.size > 0 && !event.isComposing && !event.defaultPrevented && !typing(event.target)) {
			event.preventDefault();
			clearTicks();
			return;
		}
		if (undo === null || event.isComposing || event.defaultPrevented || typing(event.target)) return;
		if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
		const key = event.key.toLowerCase();
		if (key !== 'z' && key !== 'y') return;
		// Taken here though nothing is left to take back: the page's own undo is the title's, never the view's.
		event.preventDefault();
		if (key === 'y' || event.shiftKey) undo.redo();
		else undo.undo();
	}

	// ---- Rows ticked ---------------------------------------------------------------------------------------------------

	/** The rows ticked in this tab, by id: one the filter hides stays ticked, counted apart, and no act touches it. Another
	 * view shown clears them; a board and a calendar tick nothing. */
	let ticked = $state.raw<ReadonlySet<string>>(new Set());
	/** The row the last tick without Shift was on: a tick with Shift runs from it. */
	let tickFrom: string | null = null;
	const ticking = $derived(view.kind === 'table' || view.kind === 'list' || view.kind === 'gallery' || view.kind === 'feed');
	/** The rows ticks act on: those shown, and where the view nests, only those drawn (a folded row's sub-items are not). */
	const tickable = $derived.by(() => {
		if (nest === null) return list;
		const drawn = new Set(drawnOrder);
		return list.filter((row) => drawn.has(row.id));
	});
	/** The ticked rows shown, in their order: what every act touches. */
	const tickedShown = $derived(ticked.size === 0 ? [] : tickable.filter((row) => ticked.has(row.id)).map((row) => row.id));
	/** The ticked rows the filter or the search hides, those gone left out. */
	const tickedHidden = $derived.by(() => {
		if (ticked.size === 0) return 0;
		const ids = new Set(all.map((row) => row.id));
		let n = 0;
		for (const id of ticked) if (ids.has(id)) n++;
		return n - tickedShown.length;
	});
	const allTicked = $derived(tickable.length > 0 && tickedShown.length === tickable.length);

	/** Tick or untick `row`; `run`: tick every row drawn from the last one ticked without Shift to it. */
	function tickRow(row: string, run: boolean): void {
		const next = new Set(ticked);
		const order = drawnOrder;
		const from = run && tickFrom !== null ? order.indexOf(tickFrom) : -1;
		const to = order.indexOf(row);
		if (from >= 0 && to >= 0) {
			for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(order[i]);
		} else {
			if (next.has(row)) next.delete(row);
			else next.add(row);
			tickFrom = row;
		}
		ticked = next;
	}

	/** The header's tick: every row shown ticked, or, when all of them are, none of them; `only`: never untick. */
	function tickAll(only = false): void {
		const next = new Set(ticked);
		const untick = !only && allTicked;
		for (const row of tickable) {
			if (untick) next.delete(row.id);
			else next.add(row.id);
		}
		ticked = next;
		tickFrom = null;
	}

	function clearTicks(): void {
		if (ticked.size > 0) ticked = new Set();
		tickFrom = null;
		bulk = null;
	}

	/** The properties a value may be set in for many rows at once: neither the title nor a computed one. */
	const writable = $derived(database.properties.filter((p) => !isComputed(p)));

	/** *Move to trash* in the bar: the ticked rows shown leave the ticks, those hidden stay. */
	function trashTicked(): void {
		const gone = tickedShown;
		const next = new Set(ticked);
		for (const id of gone) next.delete(id);
		ticked = next;
		rows.trashMany(gone, leftBy(gone));
	}

	function copyLinks(): void {
		const ids = tickedShown;
		void copyText(ids.map((row) => `${location.origin}/p/${row}`).join('\n'), m.db_rows_links_copied({ n: ids.length }));
	}

	/** A checkbox ticked or not in every ticked row shown: one step of undo. */
	function setCheck(field: Field, on: boolean): void {
		set(tickedShown.map((row) => ({ row, field, value: on ? { check: true } : null })));
	}

	/** The editor of a property opened from the bar: what it hands goes to every ticked row shown, one step of undo. */
	let bulk = $state<{ field: Field; anchor: HTMLElement; seq: number } | null>(null);
	let bulkSeq = 0;
	/** The value every ticked row shown holds in the property edited; none when they differ. */
	const bulkValue = $derived.by((): Value | undefined => {
		const b = bulk;
		if (b === null) return undefined;
		const field = fieldOf(database, b.field.id) ?? b.field;
		const ids = new Set(tickedShown);
		let first: Value | undefined;
		let seen = false;
		for (const row of list) {
			if (!ids.has(row.id)) continue;
			const value = rowValue(field, row);
			if (!seen) {
				first = value;
				seen = true;
			} else if (!sameValue(first, value)) return undefined;
		}
		return first;
	});
	const bulkAsk = $derived(bulk === null ? null : askMany(bulk.field, bulk.anchor));

	function askMany(first: Field, anchor: HTMLElement): CellAsk {
		let field = first;
		return {
			get field() {
				field = fieldOf(database, first.id) ?? field;
				return field;
			},
			get value() {
				return bulkValue;
			},
			get words() {
				return words;
			},
			get members() {
				return members;
			},
			get edit() {
				return edit;
			},
			get related() {
				return relations;
			},
			get unseen() {
				return relations?.unseen(fieldOf(database, first.id) ?? field, tickedShown) ?? 0;
			},
			get rule() {
				return relations?.rule(fieldOf(database, first.id) ?? field, tickedShown);
			},
			set: (value) => {
				const now = fieldOf(database, first.id) ?? field;
				set(tickedShown.map((row) => ({ row, field: now, value })));
			},
			close: () => {
				bulk = null;
				void tick().then(() => anchor.focus());
			}
		};
	}

	// A property deleted while its editor stands, or no ticked row left shown: the editor closes.
	$effect(() => {
		const b = bulk;
		if (b !== null && (fieldOf(database, b.field.id) === undefined || tickedShown.length === 0)) untrack(() => (bulk = null));
	});

	// ---- A feed (D-068) --------------------------------------------------------------------------------------------

	let feedView = $state<DatabaseFeed | undefined>(undefined);
	/** The pages' text a feed's cards show, read as the cards come near the window, kept while the view stands. */
	const bodies = new FeedBodies();
	onDestroy(() => bodies.destroy());

	// ---- A form (D-067) --------------------------------------------------------------------------------------------

	/** The database's title: what an untitled form shows. */
	// svelte-ignore state_referenced_locally
	const titleText = source.getText('title');
	let pageTitle = $state(titleText.toString());
	const onTitle = (): void => {
		pageTitle = titleText.toString();
	};
	titleText.observe(onTitle);
	onDestroy(() => titleText.unobserve(onTitle));

	/** This member's filling of form `viewId` in this tab, kept by the page. */
	function fillOf(viewId: string): FormFill {
		const kept = rows.forms.get(viewId);
		if (kept !== undefined) return kept;
		const made = new Filling(draftKey(memberId, id, viewId));
		rows.forms.set(viewId, made);
		return made;
	}

	const formFill = $derived(view.kind === 'form' ? fillOf(view.id) : null);
	/** The creation refused for the row the form sent, while it stands refused. */
	const formRefusal = $derived.by(() => {
		const sent = formFill?.sent ?? null;
		return sent === null ? undefined : rows.refusals.find((one) => one.rows.includes(sent.row));
	});
	const formSending = $derived((formFill?.sent ?? null) !== null && formRefusal === undefined);

	/** The answers checked: one row, made as *New* makes one from the default template, which fills only what was not
	 * answered, and never with the filter's values. A press while the row sent is on its way makes none; after a refusal,
	 * answers left as they were send that same row again, answers changed give it up and send anew. */
	function submitForm(form: FormFill, checked: Checked): void {
		if (readonly) return;
		const sent = form.sent;
		if (sent !== null) {
			const refusal = rows.refusals.find((one) => one.rows.includes(sent.row));
			if (refusal === undefined && store.has(sent.row)) return;
			if (refusal !== undefined && form.unchanged()) {
				rows.retry(refusal.id);
				return;
			}
			if (refusal !== undefined) rows.giveUp(refusal.id);
			form.unsend();
		}
		const after = all.at(-1)?.id ?? null;
		const from = defaultTemplate;
		const icon = from === null ? null : (templatesQuery.data?.find((one) => one.id === from)?.icon ?? null);
		// an answer sent is a row added: what the automations set stands over the answers and the template (D-069)
		const values = addedValues(automations, raw, checked.values, acted());
		const row = from === null ? store.create(after, [{ title: checked.title, icon: null, values }])[0] : store.createFrom(from, after, { title: checked.title, icon, values });
		if (row !== undefined && row !== null) form.send(row);
	}

	// A row a form sent: once the server took it, its files are uploaded into it as a drop is (D-059) and the draft goes;
	// given up, the answers stand as typed. A form not shown now settles too: the page keeps it.
	$effect(() => {
		void store.rows;
		void rows.refusals;
		for (const form of rows.forms.values()) {
			const sent = form.sent;
			if (sent === null) continue;
			untrack(() => {
				if (store.made(sent.row)) {
					for (const [prop, files] of form.taken()) if (files.length > 0) rowFiles.add(sent.row, prop, files);
				} else if (!store.has(sent.row) && !rows.refusals.some((one) => one.rows.includes(sent.row))) form.unsend();
			});
		}
	});

	// ---- What the page asks ---------------------------------------------------------------------------------------------

	let table = $state<DatabaseTable | undefined>(undefined);
	let listView = $state<DatabaseList | undefined>(undefined);
	let galleryView = $state<DatabaseGallery | undefined>(undefined);
	// What a gallery's cards show of their rows' pages (D-062), read by the server for the cards drawn.
	// svelte-ignore state_referenced_locally
	const previews = new RowPreviews(() => id, (database, ids) => api.databasesservice.rowPreviews.call({ database_id: database, ids }));
	// A chart (D-066): the rows of the mark a row was last opened from, which the panel then walks, and whether its figures
	// show as a table, this member's own choice while the page stands.
	let chartWalk = $state.raw<{ view: string; rows: string[] } | null>(null);
	let chartTable = $state(false);

	/** A row opened from a chart's mark: the panel walks the mark's rows. */
	function openFromChart(row: string, rows: string[], newTab: boolean): void {
		chartWalk = { view: view.id, rows };
		openRow(row, newTab ? 'tab' : 'panel');
	}
	let calendar = $state<DatabaseCalendar | undefined>(undefined);
	/** The month each calendar shows, by its view: kept while the page stands, never stored or shared. */
	const months = new SvelteMap<string, string>();

	// ---- A timeline (D-063) ---------------------------------------------------------------------------------------------

	let timelineView = $state<DatabaseTimeline | undefined>(undefined);
	/** The place each timeline looks at, by its view: written by the timeline as it scrolls, kept while the page stands. */
	const timelinePlaces = new Map<string, Place>();
	/** The scale this member chose by a timeline's buttons, by its view; absent: what this browser kept. */
	const ownScales = new SvelteMap<string, Scale | null>();
	const timelineScale = $derived(scaleShown(ownScales.has(view.id) ? (ownScales.get(view.id) ?? null) : readScale(seenScale(memberId, id, view.id)), view.scale));

	function placeOf(viewId: string): Place {
		let place = timelinePlaces.get(viewId);
		if (place === undefined) {
			place = {};
			timelinePlaces.set(viewId, place);
		}
		return place;
	}

	/** A scale's button: this member's own for the view from now on, in this browser; nothing is written. */
	function chooseScale(scale: Scale): void {
		ownScales.set(view.id, scale);
		keepScale(memberId, id, view.id, scale);
	}

	/** What stands in an open editor is written now; false: it is no value, and the editor stays open on it. */
	export function settle(): boolean {
		return table?.settle() !== false && timelineView?.settle() !== false;
	}

	/** Whether an editor of a cell is open: it may hold what was typed and not yet handed on. */
	export function editing(): boolean {
		return table?.isEditing() === true || timelineView?.isEditing() === true;
	}

	/** The view's settings at `anchor`, its kind among them: an editor holding what is no value stays instead. */
	function openSettings(anchor: HTMLElement | null): void {
		const written = settle();
		if (written) settingsAt = anchor;
	}

	/** Send a kept cell again. One kept for want of a session goes once the page's gate has seen the same member. */
	function retryCell(row: string, prop?: string): void {
		const mirrorsSignedOut = retryMirrors(related, mirrors, row, prop);
		store.retry(row, prop);
		const cells = [...(store.unstored.get(row)?.values() ?? [])];
		if (mirrorsSignedOut || cells.some((cell) => cell.fault === 'signed-out')) askAgain();
	}

	/** The focus to the view's first cell, or its first card; false when it holds none. */
	export function focusFirst(): boolean {
		const first = list[0];
		if (view.kind === 'calendar') return calendar?.focusFirst() === true;
		if (view.kind === 'timeline') return timelineView?.focusFirst() === true;
		if (first === undefined) return false;
		if (view.kind === 'board') {
			const card = leaves.find((g) => g.rows.length > 0)?.rows[0];
			return card !== undefined && focusCard(card.id);
		}
		return focusRow(first.id);
	}

	/** The focus to `row`'s first cell, its line or its card; false when the view does not show it. */
	function focusRow(row: string): boolean {
		if (view.kind === 'board') return focusCard(row);
		if (view.kind === 'list') return listView?.focusRow(row) === true;
		if (view.kind === 'gallery') return galleryView?.focusRow(row) === true;
		if (view.kind === 'feed') return feedView?.focusRow(row) === true;
		if (view.kind === 'calendar') return calendar?.focusRow(row) === true;
		if (view.kind === 'timeline') return timelineView?.focusRow(row) === true;
		const column = view.columns.find((c) => !c.hidden)?.prop ?? TITLE;
		return table?.focusCell(row, column) === true;
	}

	// ---- The side panel ---------------------------------------------------------------------------------------------

	/** The rows shown, in the order drawn, a folded group's left out, a calendar's in the month it shows, a chart's those of
	 * the mark a row was last opened from: what the panel's previous and next walk. */
	const drawnOrder = $derived.by(() => {
		if (view.kind === 'calendar') return calendar?.order() ?? [];
		if (view.kind === 'chart') return chartWalk?.view === view.id ? chartWalk.rows : list.map((row) => row.id);
		if (nest !== null) {
			const drawn: string[] = [];
			const byKey = new Map(leaves.map((g) => [g.key, g]));
			for (const [key, lines] of nest) {
				const group = key === null ? undefined : byKey.get(key);
				if (group !== undefined && shut(group)) continue;
				for (const one of lines) if (one.kind === 'row' && !one.dimmed) drawn.push(one.row.id);
			}
			return [...new Set(drawn)];
		}
		if (!grouped) return list.map((row) => row.id);
		const ids = new Set<string>();
		for (const group of leaves) {
			if (shut(group)) continue;
			for (const row of group.rows) ids.add(row.id);
		}
		return [...ids];
	});

	/** The live view the panel stands beside: the page's own database, or a block of the page. */
	// svelte-ignore state_referenced_locally
	const besidePanel = !readonly && !panel;
	/** This view, as it claims the panel's rows when a row is opened from it. */
	const owner = {};
	const backTo = (row: string): boolean => focusRow(row) || focusFirst();
	// The focus the panel gives back as it closes: to its row, or the view when the row is not shown.
	$effect(() => {
		if (besidePanel) panelRows.keep(besideOf, drawnOrder, backTo, inBlock ? owner : null);
	});

	let rootEl = $state<HTMLDivElement | undefined>();
	/** Where a press that has not ended began in the view. */
	let pressed: { x: number; y: number } | null = null;
	/** A drag draws what it moved (a column, a card) anew elsewhere, which leaves the focus on nothing: the view takes it
	 * then, so Ctrl+Z after a drag is the view's, never the page's around it. A press that moved nothing leaves the focus
	 * to what it opens. */
	function onPressEnd(event: PointerEvent): void {
		const from = pressed;
		pressed = null;
		if (from === null || Math.hypot(event.clientX - from.x, event.clientY - from.y) < SLOP) return;
		requestAnimationFrame(() => {
			if (document.activeElement === document.body) rootEl?.focus({ preventScroll: true });
		});
	}
	/** The row standing in the panel beside this database. */
	const current = $derived(besidePanel && panelShown.database === besideOf ? panelShown.row : null);
	// The row in the panel is marked wherever the view draws it, a row drawn later as the view scrolls too, and scrolled
	// to as it comes. The table, the board and the list each wear `data-row` on the element of a row.
	$effect(() => {
		const root = rootEl;
		const row = current;
		if (root === undefined) return;
		const mark = (): void => {
			for (const el of root.querySelectorAll<HTMLElement>('[data-row][aria-current]')) {
				if (el.dataset.row !== row) el.removeAttribute('aria-current');
			}
			if (row === null) return;
			for (const el of root.querySelectorAll<HTMLElement>(`[data-row="${CSS.escape(row)}"]`)) el.setAttribute('aria-current', 'true');
		};
		mark();
		const drawn = row === null ? null : root.querySelector<HTMLElement>(`[data-row="${CSS.escape(row)}"]`);
		(drawn?.querySelector<HTMLElement>('[data-prop="title"]') ?? drawn)?.scrollIntoView({ block: 'nearest' });
		const watch = new MutationObserver(mark);
		watch.observe(root, { childList: true, subtree: true });
		return () => watch.disconnect();
	});

	onDestroy(() => {
		if (besidePanel) panelRows.drop(besideOf, inBlock ? owner : null);
	});

	onDestroy(() => {
		stopDatabase();
		stopLayout();
		stopTemplate();
		deletions.destroy();
		undo?.destroy();
		own.close();
	});
</script>

<svelte:window onpointerup={onPressEnd} onpointercancel={() => (pressed = null)} />

<!-- svelte-ignore a11y_no_static_element_interactions: the view's own undo keys, and which press opened a row; every
     control inside keeps its own keys. -->
<div
	class="db"
	bind:this={rootEl}
	data-database={id}
	tabindex="-1"
	onkeydown={onKeydown}
	onpointerdowncapture={(event) => (pressed = { x: event.clientX, y: event.clientY })}
	onclickcapture={(event) => (press = { newTab: event.ctrlKey || event.metaKey, at: Date.now() })}
	onclick={onRelatedPress}
	onauxclick={onAuxclick}
	ondragover={drops.over}
	ondrop={drops.drop}
>
	<div class="db-bar">
		<ViewTabs views={database.views} current={view.id} {edit} onselect={select} onsettings={openSettings} />
		<div class="db-tools">
			<!-- a form draws no rows: no filter, sort or search (D-067) -->
			{#if view.kind !== 'form'}
			<button
				type="button"
				class="db-tool fold"
				class:on={shown.filter !== null}
				title={m.db_filter_label()}
				aria-label={m.db_filter_label()}
				aria-haspopup="dialog"
				aria-expanded={chips === 'filter'}
				onclick={(event) => openChips('filter', event.currentTarget)}><ListFilter size={15} aria-hidden="true" /></button
			>
			{#if view.kind !== 'chart'}
			<button
				type="button"
				class="db-tool fold"
				class:on={shown.sorts.length > 0}
				title={m.db_sort_label()}
				aria-label={m.db_sort_label()}
				aria-haspopup="dialog"
				aria-expanded={chips === 'sort'}
				onclick={(event) => openChips('sort', event.currentTarget)}><ArrowUpDown size={15} aria-hidden="true" /></button
			>
			{:else}
				<button
					type="button"
					class="db-tool fold"
					class:on={chartTable}
					title={m.db_chart_show_table()}
					aria-label={m.db_chart_show_table()}
					aria-pressed={chartTable}
					onclick={() => (chartTable = !chartTable)}
					data-chart-table-toggle><Table2 size={15} aria-hidden="true" /></button
				>
			{/if}
			<label class="db-sbox" class:on={query !== ''} title={m.db_search_label()}>
				<Search size={14} aria-hidden="true" />
				<input bind:this={searchEl} class="db-search" type="text" placeholder={m.db_search()} aria-label={m.db_search_label()} bind:value={query} onkeydown={onSearchKey} />
			</label>
			{/if}
			{#if !readonly && edit !== null}
				{@const n = actingCount(automations)}
				<button
					type="button"
					class="db-tool fold db-auto"
					class:on={n > 0}
					title={automationsLabel()}
					aria-label={automationsLabel()}
					aria-haspopup="dialog"
					aria-expanded={automationsAt !== null}
					onclick={(event) => (automationsAt = event.currentTarget)}
					data-automations-open><Zap size={15} aria-hidden="true" />{#if n > 0}<span>{n}</span>{/if}</button
				>
			{/if}
			<button
				type="button"
				class="db-tool fold"
				title={m.db_view_settings()}
				aria-label={m.db_view_settings()}
				aria-haspopup="dialog"
				onclick={(event) => openSettings(event.currentTarget)}><Settings2 size={15} aria-hidden="true" /></button
			>
			<button
				type="button"
				class="db-tool more"
				bind:this={moreEl}
				title={m.db_more()}
				aria-label={m.db_more()}
				aria-haspopup="menu"
				onclick={(event) => openMore(event.currentTarget)}><Ellipsis size={15} aria-hidden="true" /></button
			>
			{#if !readonly}
				{@const from = defaultTemplate === null ? undefined : templatesQuery.data?.find((one) => one.id === defaultTemplate)}
				<button
					type="button"
					class="db-new"
					title={from === undefined ? undefined : m.db_tpl_new_from_default({ name: templateName(from) })}
					onclick={() => newFromBar()}
					data-new>{m.db_new()}</button
				>
				<button
					type="button"
					class="db-new-more"
					title={m.db_tpl_list()}
					aria-label={m.db_tpl_list()}
					aria-haspopup="menu"
					aria-expanded={templatesAt !== null}
					onclick={(event) => openTemplates(event.currentTarget)}
					data-new-more><ChevronDown size={14} aria-hidden="true" /></button
				>
			{/if}
		</div>
	</div>

	<div class="chips" hidden={(!chipsShown && chips === null) || view.kind === 'form'}>
		<ViewChips {view} {own} {database} {words} {members} related={relations} {edit} bind:opened={chips} anchor={chipsAnchor} />
	</div>

	{#each rows.refusals as refusal (refusal.id)}
		<p class="db-line" role="alert" data-refused>
			<span>{refusalText(refusal)}</span>
			<button type="button" onclick={() => rows.retry(refusal.id)}>{m.db_cell_retry()}</button>
			{#if refusal.plain !== undefined}
				<button type="button" onclick={() => rows.plain(refusal.id)} data-refused-plain>{m.db_tpl_empty_row()}</button>
			{/if}
			<button type="button" onclick={() => rows.giveUp(refusal.id)}>{m.db_cell_giveup()}</button>
		</p>
	{/each}

	{#if store.readFault !== null}
		<p class="db-line" role="alert" data-read-failed>
			<span>{m.db_rows_read_failed({ fault: faultText(store.readFault) })}</span>
			<button type="button" onclick={() => store.ask(null)}>{m.db_cell_retry()}</button>
		</p>
	{/if}

	{#if store.loaded && ticking && tickedShown.length + tickedHidden > 0}
		<RowsBar
			count={tickedShown.length}
			hidden={tickedHidden}
			allShown={allTicked}
			{readonly}
			fields={writable}
			onall={() => tickAll(true)}
			onfield={(field, anchor) => (bulk = { field, anchor, seq: ++bulkSeq })}
			oncheck={setCheck}
			onduplicate={() => rows.copyMany(tickedShown)}
			onlinks={copyLinks}
			ontrash={trashTicked}
			onclear={clearTicks}
		/>
	{/if}

	{#if !store.loaded}
		{#if store.readFault === null}
			<div class="db-quiet" aria-busy="true" data-rows-reading>
				<span class="sr">{m.db_rows_reading()}</span>
				<i></i><i></i><i></i>
			</div>
		{/if}
	{:else if view.kind === 'form' && formFill !== null}
		{@const fill = formFill}
		<DatabaseForm
			{database}
			{view}
			title={pageTitle}
			total={all.length}
			{words}
			{members}
			{relations}
			{edit}
			{readonly}
			{fill}
			sending={formSending}
			refused={formRefusal === undefined ? null : { text: refusalText(formRefusal), plain: formRefusal.plain !== undefined }}
			onsubmit={(checked) => submitForm(fill, checked)}
			onplain={() => {
				if (formRefusal !== undefined) rows.plain(formRefusal.id);
			}}
			onopen={(row) => openRow(row, 'panel')}
			ondeleted={deleted}
		/>
	{:else if groupWaits !== undefined}
		<!-- the related database grouped by is not read: no group of *No …* stands for a moment in its place (D-072) -->
		{#if groupWaits === 'reading'}
			<div class="db-quiet" aria-busy="true" data-groups-reading>
				<span class="sr">{m.db_related_reading()}</span>
				<i></i><i></i><i></i>
			</div>
		{:else}
			<p class="db-unread" data-groups-unread>
				{groupWaits === 'trashed' ? m.db_related_trashed() : groupWaits === 'gone' ? m.db_related_gone() : m.db_related_refused()}
			</p>
		{/if}
	{:else if view.kind === 'board'}
		<DatabaseBoard
			{database}
			{view}
			{groups}
			{folded}
			onfold={fold}
			total={all.length}
			{words}
			{edit}
			{readonly}
			{unstored}
			onset={set}
			onplace={(row, after) => store.place(row, after)}
			sorted={shown.sorts.length > 0}
			onadd={(group) => {
				const row = addRow(group, false);
				if (row !== null) opening = row;
			}}
			{onopen}
			{rowEntries}
			onretry={retryCell}
			ongiveup={giveUpCell}
			ongroup={openSettings}
			subOf={badgeOf}
		/>
	{:else if view.kind === 'calendar'}
		<DatabaseCalendar
			bind:this={calendar}
			bind:month={() => months.get(view.id) ?? monthOf(todayOf(today)), (next) => months.set(view.id, next)}
			{database}
			{view}
			rows={list}
			total={all.length}
			{words}
			{edit}
			{readonly}
			{unstored}
			onset={set}
			onadd={(day) => {
				const row = addRow(null, false, day);
				if (row !== null) opening = row;
			}}
			{onopen}
			{rowEntries}
			onretry={retryCell}
			ongiveup={giveUpCell}
		/>
	{:else if view.kind === 'timeline'}
		{#key view.id}
			<DatabaseTimeline
				bind:this={timelineView}
				{database}
				{view}
				rows={list}
				{groups}
				total={all.length}
				{words}
				{members}
				{relations}
				{edit}
				{readonly}
				{unstored}
				{folded}
				onfold={fold}
				onset={set}
				onadd={(group, day) => {
					const row = addRow(group, false, day);
					if (row !== null) opening = row;
				}}
				{onopen}
				{rowEntries}
				onretry={retryCell}
				ongiveup={giveUpCell}
				onhold={hold}
				scale={timelineScale}
				onscale={chooseScale}
				deps={timelineDeps}
				sub={subView}
				onaddsub={(parent, group, day) => {
					const row = addSub(parent, group, day);
					if (row !== null) opening = row;
				}}
				onplace={(row, after) => store.place(row, after)}
				sorted={shown.sorts.length > 0}
				place={placeOf(view.id)}
				ondeleted={deleted}
			/>
		{/key}
	{:else if view.kind === 'chart'}
		<DatabaseChart
			{database}
			{view}
			rows={filtered}
			total={all.length}
			{words}
			table={chartTable}
			onopen={openFromChart}
			onsettings={edit === null ? undefined : openSettings}
		/>
	{:else if view.kind === 'feed'}
		<DatabaseFeed
			bind:this={feedView}
			{database}
			{view}
			rows={list}
			{groups}
			total={all.length}
			{words}
			{readonly}
			{unstored}
			{folded}
			onfold={fold}
			onplace={(row, after) => store.place(row, after)}
			sorted={shown.sorts.length > 0}
			onadd={(group) => addRow(group, false)}
			{onopen}
			{rowEntries}
			onretry={retryCell}
			ongiveup={giveUpCell}
			{bodies}
			{ticked}
			ontick={tickRow}
		/>
	{:else if view.kind === 'gallery'}
		<DatabaseGallery
			bind:this={galleryView}
			{database}
			{view}
			rows={list}
			{groups}
			total={all.length}
			{words}
			{readonly}
			{unstored}
			{folded}
			onfold={fold}
			onset={set}
			onplace={(row, after) => store.place(row, after)}
			sorted={shown.sorts.length > 0}
			onadd={(group) => addRow(group, false)}
			{onopen}
			{rowEntries}
			onretry={retryCell}
			ongiveup={giveUpCell}
			onhold={hold}
			preview={(row) => previews.get(row)}
			onwant={(wanted) => previews.want(wanted)}
			{ticked}
			ontick={tickRow}
			subOf={badgeOf}
		/>
	{:else if view.kind === 'list'}
		<DatabaseList
			bind:this={listView}
			{database}
			{view}
			rows={list}
			{groups}
			total={all.length}
			{words}
			{readonly}
			{unstored}
			{folded}
			onfold={fold}
			onset={set}
			onplace={(row, after) => store.place(row, after)}
			sorted={shown.sorts.length > 0}
			onadd={(group) => addRow(group, false)}
			{onopen}
			{rowEntries}
			onretry={retryCell}
			ongiveup={giveUpCell}
			onhold={hold}
			{ticked}
			ontick={tickRow}
			sub={subView}
		/>
	{:else}
		<DatabaseTable
			bind:this={table}
			{database}
			{view}
			rows={list}
			{groups}
			total={all.length}
			{words}
			{members}
			{relations}
			{edit}
			{readonly}
			{unstored}
			{folded}
			onfold={fold}
			onset={set}
			onplace={(row, after) => store.place(row, after)}
			sorted={shown.sorts.length > 0}
			onadd={(group) => addRow(group, false)}
			onaddrows={addRows}
			onstep={(write) => (undo === null ? write() : undo.together(write))}
			{onopen}
			{rowEntries}
			onretry={retryCell}
			ongiveup={giveUpCell}
			onsort={sortBy}
			onfilter={filterOn}
			ondeleted={deleted}
			onhold={hold}
			{ticked}
			ontick={tickRow}
			ontickall={() => tickAll()}
			onrange={clearTicks}
			sub={subView}
		/>
	{/if}
	{#if bulk !== null && bulkAsk !== null}
		{#key bulk.seq}
			<CellEditor ask={bulkAsk} anchor={bulk.anchor} ondeleted={deleted} />
		{/key}
	{/if}
	{#if waitPick !== null && waitAsk !== null}
		{#key waitPick.seq}
			<CellEditor ask={waitAsk} anchor={waitPick.anchor} ondeleted={deleted} />
		{/key}
	{/if}
</div>

{#if templatesAt !== null}
	<RowTemplatesMenu
		anchor={templatesAt}
		templates={templatesQuery.data}
		failed={templatesQuery.isError}
		defaultId={defaultTemplate}
		locked={edit === null}
		onpick={(template) => newFromBar(template.id)}
		onempty={() => newFromBar(null)}
		onnew={() => void newTemplate()}
		onmore={templateMenu}
		onclose={() => (templatesAt = null)}
	/>
{/if}

{#if settingsAt !== null}
	<ViewMenu
		{database}
		{view}
		{edit}
		anchor={settingsAt}
		onclose={() => (settingsAt = null)}
		ondeleted={deleted}
		onopen={select}
		oncsv={exportCsv}
		oncsvin={readonly ? undefined : () => void importCsv()}
		self={id}
		onopenall={nesting ? openAll : undefined}
		{ownViews}
		onlayout={() => (layoutOpen = true)}
		groups={groupsAll}
		subgroups={subgroupsAll}
	/>
{/if}

{#if layoutOpen && edit !== null}
	<RowLayoutDialog database={raw} layout={rowLayout} {edit} {undo} ondeleted={deleted} onclose={() => (layoutOpen = false)} />
{/if}

{#if automationsAt !== null && edit !== null}
	<AutomationsMenu
		database={raw}
		{automations}
		{edit}
		{words}
		{members}
		anchor={automationsAt}
		ondeleted={deleted}
		onclose={() => (automationsAt = null)}
	/>
{/if}

{#if csvFile !== null}
	<CsvIntoDatabase
		file={csvFile.name}
		plan={csvPlan}
		choices={csvChoices}
		{database}
		onchoose={(next) => (csvChoices = next)}
		onimport={importRows}
		oncancel={() => (csvFile = null)}
	/>
{/if}

{#if pressAsk !== null}
	{#key pressAsk}
		<ButtonAsk question={pressAsk} />
	{/key}
{/if}

<style>
	/* offidia's database (db-base.css `.db`, `.db-bar`, `.db-tools`, `.db-sbox`, `.db-new`). */
	.db {
		font-size: 14px;
		margin: 4px 0 10px;
		min-width: 0;
		outline: none;
	}

	.db-bar {
		container-type: inline-size;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		min-height: 38px;
		border-bottom: 1px solid var(--line);
	}

	.db-tools {
		display: flex;
		flex: none;
		align-items: center;
		gap: 2px;
	}

	.db-tool {
		display: grid;
		place-items: center;
		width: 29px;
		height: 29px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.db-tool:hover {
		background: var(--hover);
	}

	/* *Automations* with how many act beside its mark. */
	.db-tool.db-auto {
		display: flex;
		gap: 2px;
		width: auto;
		min-width: 29px;
		padding: 0 6px;
		font-size: 12.5px;
	}

	.db-tool.on {
		color: var(--accent);
		background: var(--sel);
	}

	.db-tool:focus-visible,
	.db-new:focus-visible,
	.db-new-more:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}

	/* What does not fit folds into the ⋯; the tabs keep the room they need first. */
	.db-tool.more {
		display: none;
	}

	@container (max-width: 560px) {
		.db-tool.fold {
			display: none;
		}

		.db-tool.more {
			display: grid;
		}
	}

	.db-sbox {
		display: flex;
		align-items: center;
		gap: 2px;
		height: 28px;
		padding: 0 6px;
		border-radius: 5px;
		color: var(--muted);
		cursor: text;
	}

	.db-sbox:hover {
		background: var(--hover);
	}

	.db-search {
		width: 0;
		padding: 0;
		border: 0;
		outline: none;
		background: none;
		color: var(--fg);
		font: inherit;
		transition: width 0.15s;
	}

	.db-sbox:focus-within .db-search,
	.db-sbox.on .db-search {
		width: 130px;
		padding: 0 4px;
	}

	.db-new {
		height: 28px;
		margin-left: 4px;
		padding: 4px 10px;
		border: 0;
		border-radius: 5px;
		background: var(--accent);
		color: #fff;
		font: inherit;
		font-weight: 500;
		cursor: pointer;
	}

	.db-new:hover,
	.db-new-more:hover {
		filter: brightness(1.08);
	}

	/* offidia's pair (db-linked-templates-csv.css `.db-new-more`): *New* and its ▾ as one button cut in two. */
	.db-new:has(+ .db-new-more) {
		border-radius: 5px 0 0 5px;
	}

	.db-new-more {
		display: grid;
		place-items: center;
		height: 28px;
		margin-left: 1px;
		padding: 0 6px;
		border: 0;
		border-radius: 0 5px 5px 0;
		background: var(--accent);
		color: #fff;
		cursor: pointer;
	}

	.chips {
		padding: 8px 0 2px;
	}

	.chips[hidden] {
		display: none;
	}

	/* The row standing in the side panel beside the database. */
	.db :global([data-row][aria-current='true']) {
		background: var(--sel);
	}

	/* A line that says what went wrong, with its way out. */
	.db-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		margin: 8px 0 0;
		color: var(--muted);
		font-size: 13px;
	}

	.db-line button {
		padding: 2px 10px;
		border: none;
		border-radius: 5px;
		background: var(--hover);
		color: var(--fg);
		font: inherit;
		cursor: pointer;
	}

	.db-unread {
		margin: 0;
		padding: 14px 8px;
		color: var(--muted);
	}

	/* offidia's quiet lines while the rows are on their way: faint bars where rows will stand, nothing to read. */
	.db-quiet {
		display: grid;
		gap: 10px;
		padding: 14px 8px;
	}

	.db-quiet i {
		display: block;
		height: 10px;
		border-radius: 4px;
		background: var(--hover);
	}

	.db-quiet i:nth-child(3) {
		width: 70%;
	}

	.db-quiet i:nth-child(4) {
		width: 45%;
	}

	.sr {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	@media print {
		.db-bar,
		.chips,
		.db-line {
			display: none;
		}
	}
</style>
