<!--
	A row's head (D-052): on the page of a row, under its title, the row's properties. Their values are read from the
	page's own live document and written into it, as its text is: live, offline too, each change one step of the page's
	Ctrl+Z, in the order made with the text. The database's properties come from the database's document, joined beside
	the page's (`RowDatabase`) for as long as the row's page stands: the page keeps it, since a lock remakes the editor and
	this head with it, and an edit of the database's properties not yet stored must not go with them.

	Until the database's document is here no room is kept for it and nothing is said; after a wait a member would notice,
	a quiet line says the properties are being read, and a room that refused or lost the database says they cannot be
	shown now. The row's text never waits for it. A locked database makes and changes no property, a locked row writes
	no value. In the trash (`readonly`) nothing is written, and a database that does not answer draws nothing and says
	nothing. On a row template (`template`, D-060) the same values are kept and edited, save what no template holds: the
	other side of a relation, which holds nothing, and the *ID*, which a row gets as it comes to stand.

	A value written here sets the database's automations off (D-069): what they write goes into the row's document in the
	same transaction, one step of the page's Ctrl+Z with the value; a sub-item added here is made with what they set. A
	template, which is no row, sets none off.

	The database's layout of its rows' pages (D-070) arranges the properties, a template's too; the sections this member
	folded are kept in this browser for every row of the database, and so is the side folded away. The groups stand at the
	side only on the page itself: in the panel beside a view, or while the comments stand open at the page's right, under
	the title. *Layout* opens its dialog while the database may be changed, its changes taken back by Ctrl+Z there, one
	step of the database's undo each.

	A button pressed here (D-071) writes the row's own values, its title too, into its document, one step of the page's
	Ctrl+Z with what the automations write after them; the other rows it changes as the other side of a relation is
	written from here, said with *Undo*. The databases its steps read are read when it is pressed, never as the page
	opens. It is off on the trash's version, on a template and on a locked row.
-->
<script lang="ts" module>
	import { FileUploads } from '#lib/database/file-uploads.svelte';
	import { observeDatabase, readDatabase } from '#lib/database/read';
	import { RelatedDatabases } from '#lib/database/related.svelte';
	import { mirrorFaultText, PageRows } from '#lib/database/ui/DatabaseView.svelte';
	import type { Database } from '#lib/database/types';
	import { NO_LAYOUT, observeRowLayout, readRowLayout } from '#lib/database/row-layout';
	import type { RowLayout } from '#lib/database/row-layout';
	import { LivePage } from './live-page.svelte';
	import type { LivePageDeps } from './live-page.svelte';

	/** The database's document joined beside a row's page, and what it reads, kept live; and the databases its relations
	 * name, read beside it (D-055). */
	export class RowDatabase {
		readonly id: string;
		readonly live: LivePage;
		readonly related: RelatedDatabases;
		/** The uploads into the row's files in this tab (D-059). */
		readonly files = new FileUploads();
		database = $state.raw<Database>({ titleName: '', properties: [], views: [] });
		/** The layout of the database's rows' pages (D-070). */
		layout = $state.raw<RowLayout>(NO_LAYOUT);
		readonly #stop: () => void;
		readonly #stopLayout: () => void;

		constructor(id: string, deps?: LivePageDeps) {
			this.id = id;
			this.live = new LivePage(id, deps);
			this.related = new RelatedDatabases(id, {
				page: (target) => new LivePage(target, deps),
				rows: (target) => new PageRows(target),
				own: { page: this.live },
				buttonsOnPress: true
			});
			const doc = this.live.doc;
			this.database = readDatabase(doc);
			this.related.follow(this.database);
			this.#stop = observeDatabase(doc, () => {
				this.database = readDatabase(doc);
				this.related.follow(this.database);
			});
			this.layout = readRowLayout(doc);
			this.#stopLayout = observeRowLayout(doc, () => {
				this.layout = readRowLayout(doc);
			});
		}

		/** An edit of the database made in this tab is not stored, or the room refused what the tab holds; or something typed
		 * into a related database is not stored. */
		unsaved(): boolean {
			return this.live.unsaved() || this.related.unsaved() || this.files.unsaved();
		}

		destroy(): void {
			this.#stop();
			this.#stopLayout();
			this.related.destroy();
			this.live.destroy();
		}
	}
</script>

<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { onDestroy } from 'svelte';
	import type * as Y from 'yjs';

	import { api } from '#lib/api';
	import type { Page } from '#lib/api/generated';
	import { addedValues, readAutomations, withAutomations } from '#lib/database/automations';
	import type { Acting } from '#lib/database/automations';
	import { nowOf, todayOf } from '#lib/database/calendar';
	import { DatabaseEdit } from '#lib/database/edit';
	import { observeRowValues, readRowValues, writeRowValue } from '#lib/database/row-doc';
	import { useMember } from '#lib/session/session.svelte';
	import { FormulaClock, clockOf } from '#lib/database/formula/clock.svelte';
	import { formulasOf } from '#lib/database/formula/columns';
	import type { MirrorFault } from '#lib/database/related';
	import { DatabaseWork } from '#lib/database/worked';
	import { cellsRouter, giveUpMirrors, mirrorFaults, mirrorsOf, relationsOf, retryMirrors, undoOnce, withRows, writeMirror } from '#lib/database/related.svelte';
	import type { Landed } from '#lib/database/file-uploads.svelte';
	import { withFiles } from '#lib/database/files';
	import { fieldOf } from '#lib/database/types';
	import type { Field, FileRef, ReadWords, Row, Value } from '#lib/database/types';
	import { setRowFiles } from '#lib/database/ui/files-context';
	import { Deletions } from '#lib/database/ui/deleted';
	import { withFaults } from '#lib/database/ui/formula-words';
	import { pageTargets, relatedTargets, wordsOf } from '#lib/database/ui/labels';
	import RowProperties from '#lib/database/ui/RowProperties.svelte';
	import RowBlocked from '#lib/database/ui/RowBlocked.svelte';
	import RowSubItems from '#lib/database/ui/RowSubItems.svelte';
	import { openInPanel, panelShown } from '#lib/shell/row-panel.svelte';
	import { openWithTitleSelect } from './title-select';
	import RowLayoutDialog from '#lib/database/ui/RowLayoutDialog.svelte';
	import { databaseUndo } from '#lib/database/edit';
	import { foldedSections, keepFoldedSections, keepSideFolded, sideFolded } from '#lib/database/views-seen';
	import { NO_TREE, doneField, parentProperty, pickRule, treeOf } from '#lib/database/sub-items';
	import { NO_GRAPH, blockedByProperty, blockersOf, depGraph, depRule } from '#lib/database/dependencies';
	import { LOCAL } from '#lib/editor/model/page';
	import { applyStringDiff } from '#lib/editor/model/text-diff';
	import { goto } from '$app/navigation';
	import type { PressWrite } from '#lib/database/buttons';
	import type { CellSet } from '#lib/database/rows.svelte';
	import type { CellChange } from '#lib/database/changes';
	import type { RelatedState } from '#lib/database/types';
	import { setRowButtons } from '#lib/database/ui/button-context';
	import { buttonHint, faultWords } from '#lib/database/ui/button-words';
	import type { ButtonWords } from '#lib/database/ui/button-words';
	import ButtonAsk from '#lib/database/ui/ButtonAsk.svelte';
	import { fieldName } from '#lib/database/ui/labels';
	import { ButtonPresses } from '#lib/database/ui/press.svelte';
	import type { PageUndo } from '#lib/editor/model/undo';
	import * as m from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { askAgain } from '#lib/session/unsaved';
	import { toast } from '#lib/ui/toast.svelte';

	/** How long the database's document may keep a row's properties away before a line says they are being read: the
	 * page's own status line says *Connecting…* at once, so a wait a member would notice. */
	const WAIT_MS = 2000;

	let {
		live,
		db,
		page,
		locked,
		today,
		readonly = false,
		template = false,
		beside = false,
		rightTaken = false
	}: {
		/** The row's page: its live one, or the trash's version (with no undo, `readonly`). */
		live: { id: string; doc: Y.Doc; undo: PageUndo | null; title: string; icon: string | null };
		/** The database's document, kept by the page. */
		db: RowDatabase;
		/** The row as the server last answered it: who made it and last edited it, when. */
		page: Page | undefined;
		/** The row's page is locked (D-039): no value is written. */
		locked: boolean;
		/** The present day dates are worded against. */
		today: Date;
		/** The trash's version: nothing is written, and a database that does not answer is not mentioned. */
		readonly?: boolean;
		/** The page is a row template of the database (D-060): no other side and no *ID*. */
		template?: boolean;
		/** The page stands in the panel beside a view: the properties stay under the title (D-070). */
		beside?: boolean;
		/** Something stands open at the page's right (the comments): the properties stay under the title. */
		rightTaken?: boolean;
	} = $props();

	// Bound to the initial documents: the page remakes this head for another row or another database.
	// svelte-ignore state_referenced_locally
	const doc = live.doc;
	// svelte-ignore state_referenced_locally
	const rowDb = db;

	let values = $state.raw(readRowValues(doc));
	const stopValues = observeRowValues(doc, () => {
		values = readRowValues(doc);
	});

	const membersQuery = createQuery(() => api.membersservice.list.queryOptions());
	const members = $derived((membersQuery.data ?? []).map((one) => ({ id: one.id, name: one.name })));
	const related = rowDb.related;

	/** The row's number (D-058): its page does not carry it, so the server is asked for it, and only while a property
	 * shows it. None is shown until it answers. */
	const numbered = $derived(!template && rowDb.database.properties.some((p) => p.type === 'row_number'));
	const numberQuery = createQuery(() => ({
		...api.databasesservice.rows.queryOptions({ database_id: rowDb.id, ids: [live.id] }),
		enabled: numbered
	}));
	const number = $derived(numberQuery.data?.[0]?.number ?? null);

	/** The row as its document holds it; `row` is as every reader sees it (D-055). */
	const held = $derived<Row>({
		id: live.id,
		title: live.title,
		icon: live.icon,
		position: page?.position ?? '',
		createdBy: page?.created_by.id ?? '',
		createdAt: page?.created_at ?? '',
		editedBy: page?.edited_by.id ?? '',
		editedAt: page?.edited_at ?? '',
		number,
		values
	});
	/** What its readers see, worked out in the database's one order (the relations, the rollups, the formulas). */
	const work = new DatabaseWork<ReadWords>();
	/** The words of the world, given which other sides cannot be read; made anew when a related database changes. */
	const worldWords = $derived.by(() => {
		for (const p of rowDb.database.properties) if (p.type === 'relation' && p.target !== undefined) void related.source(p.target)?.rows;
		const base = wordsOf(members, today, getLocale());
		return (faults: ReadonlyMap<string, MirrorFault>) => withRows(base, related, faults);
	});
	/** A formula naming `now` or `today` is worked out again as the clock moves (D-057). */
	const clockNeed = $derived(clockOf(formulasOf(rowDb.database)));
	const clock = new FormulaClock(() => clockNeed);
	/** The row and the database as its readers see them: each rollup and formula worked out, under its result's type. */
	const worked = $derived(
		work.work({
			id: rowDb.id,
			database: rowDb.database,
			rows: [held],
			source: (target) => related.source(target),
			row: (target, id) => related.row(target, id),
			words: worldWords,
			now: clockNeed === null ? undefined : clock.now
		})
	);
	const row = $derived(worked.rows[0] ?? held);
	/** The properties shown: on a template, neither the other side of a relation nor the *ID*. */
	const shownDatabase = $derived(
		template ? { ...worked.database, properties: worked.database.properties.filter((p) => p.mirror === undefined && p.type !== 'row_number') } : worked.database
	);
	const words = $derived(withFaults(worked.words, worked.columns, rowDb.database));

	const dbEdit = new DatabaseEdit(rowDb.live.doc);
	const deletions = new Deletions(rowDb.live.doc);
	/** The database's properties can be made and changed here: its document is here and takes edits, and it is not locked. */
	const shaping = $derived(
		!readonly && rowDb.live.ready && rowDb.live.look.locked !== true && rowDb.live.status.kind !== 'gone' && rowDb.live.status.kind !== 'refused'
	);

	// ---- Automations (D-069) ----

	/** The database's automations, read against its properties as its document holds them. */
	const automations = $derived(readAutomations(rowDb.live.doc, rowDb.database));
	const member = useMember();
	/** Who acts here and on which day: what *Whoever acted* and *Today* write. */
	function acted(): Acting {
		return { actor: member.member?.id ?? '', today: todayOf(new Date()) };
	}

	/** A value written into the row's document, one step of the page's undo, with what the automations write after it
	 * (none on a template); a refused or unchanged one makes none. The other side of a relation writes into the rows that
	 * hold it instead, nothing of this page: no step of its undo, a toast says what changed, with *Undo*. */
	function onset(field: Field, value: Value | null): boolean {
		if (field.type === 'relation' && field.mirror !== undefined) return readonly ? false : setMirror(field, value);
		const undo = live.undo;
		if (readonly || locked || undo === null) return false;
		const held = readRowValues(doc);
		const cell = { row: live.id, field, value };
		const step = template ? [cell] : withAutomations(automations, rowDb.database, [cell], (_row, prop) => held.get(prop), acted());
		const known = (target: string, id: string): ReturnType<typeof related.row> => related.row(target, id);
		let written = false;
		undo.structural(null, () => {
			// the member's own value first: refused, nothing of the step is written
			const [first, ...after] = step;
			written = writeRowValue(doc, first.field, first.value, LOCAL, known);
			if (!written) return;
			for (const one of after) writeRowValue(doc, one.field, one.value, LOCAL, known);
		});
		return written;
	}

	/** An upload into the row's files that landed: added to the value as the page holds it now, one step of its undo;
	 * dropped when the property is no row's files any more or nothing can be written (D-059). */
	function landFile(_row: string, prop: string, file: FileRef): Landed {
		const field = fieldOf(rowDb.database, prop);
		if (field?.type !== 'files') return 'gone';
		const next = withFiles(values.get(prop), [file]);
		if (next === 'full') return 'full';
		return next === null || onset(field, next) ? 'added' : 'gone';
	}
	setRowFiles({
		uploads: rowDb.files,
		takes: (_row, prop) => !readonly && !locked && fieldOf(rowDb.database, prop)?.type === 'files',
		add: (row, prop, files) => void rowDb.files.start(row, prop, files, landFile)
	});

	/** The row's other side `field` set to `value` in the rows that hold the relation; false when nothing can be written. */
	function setMirror(field: Field, value: Value | null): boolean {
		const set = writeMirror(related, live.id, field, value);
		if (set === null) return false;
		const target = field.target ?? '';
		for (const one of set.full) {
			const title = related.row(target, one.row)?.title ?? '';
			toast(m.db_mirror_full({ title: title === '' ? words.untitled : title }));
		}
		if (set.changes.length > 0) {
			const back = undoOnce(cellsRouter(null, related), set.changes);
			const name = field.name === '' ? m.db_type_relation() : field.name;
			toast(m.db_mirror_changed({ name, n: set.changes.length }), { action: { label: m.toast_undo(), run: () => void back() } });
		}
		return true;
	}

	// ---- Buttons (D-071) ----

	/** What the words of the database's buttons read. */
	const buttonWords = $derived<ButtonWords>({
		database: rowDb.database,
		id: rowDb.id,
		other: (target) => related.database(target),
		title: (target) => (target === null || target === rowDb.id ? m.db_btn_this_db() : (targets?.find((one) => one.id === target)?.title ?? words.untitled)),
		words
	});

	/** Another database as a press reads it: its properties once read, else where it stands. */
	function standing(target: string): Database | RelatedState {
		if (target === rowDb.id) return rowDb.database;
		const state = related.state(target);
		const read = related.database(target);
		return state === 'ready' && read !== undefined ? read : state === 'ready' ? 'reading' : state;
	}

	/** The presses of the row's buttons: the databases they need read for the press, the row as its document holds it. */
	const presses = new ButtonPresses({
		id: rowDb.id,
		button: (prop) => {
			const field = fieldOf(rowDb.database, prop);
			return field?.button === undefined ? undefined : { button: field.button, name: fieldName(field) };
		},
		off: () => (readonly ? m.db_btn_off_trash() : template ? m.db_btn_off_template() : locked || live.undo === null ? m.db_btn_off_locked() : undefined),
		need: (dbs) => {
			related.hold(dbs);
			return related.settled(dbs);
		},
		world: (pressed) => {
			if (pressed !== live.id) return undefined;
			const own = related.source(rowDb.id)?.rows;
			return {
				id: rowDb.id,
				database: rowDb.database,
				seen: worked.database,
				other: standing,
				row,
				// the row as its document holds it, in place of what its database's rows last answered
				rows: (target) => (target !== rowDb.id ? related.source(target)?.rows : own === undefined ? undefined : [...own.filter((one) => one.id !== live.id), row]),
				automations,
				acted: { ...acted(), now: nowOf(new Date()) },
				words
			};
		},
		fault: (fault) => faultWords(fault, undefined, buttonWords),
		write: writePress,
		store: (target) => related.store(target),
		open: (target, _db, asPage) => {
			// beside its database it opens where this row stands, else as its page
			if (!asPage && panelShown.row === live.id && panelShown.database !== null) void openInPanel(panelShown.database, target);
			else void goto(`/p/${encodeURIComponent(target)}`);
		}
	});

	/**
	 * Write a part of a press: the row's own cells, its title among them, into its document as one step of the page's
	 * undo with what the automations write after them; the other rows of its database (with their automations) and of
	 * others through their rows' stores, said with *Undo* as the other side of a relation is.
	 */
	function writePress(writes: readonly PressWrite[]): void {
		const undo = live.undo;
		if (undo === null) return;
		const store = related.store(rowDb.id);
		const heldNow = readRowValues(doc);
		const ownCells = writes.filter((w) => w.db === rowDb.id).map((w) => ({ row: w.row, field: w.field, value: w.value }));
		const cells = withAutomations(automations, rowDb.database, ownCells, (one, prop) => (one === live.id ? heldNow.get(prop) : store?.stored(one, prop)), acted());
		const mine = cells.filter((cell) => cell.row === live.id);
		const known = (target: string, id: string): ReturnType<typeof related.row> => related.row(target, id);
		if (mine.length > 0) {
			undo.structural(null, () => {
				for (const cell of mine) {
					if (cell.field.type !== 'title') writeRowValue(doc, cell.field, cell.value, LOCAL, known);
					else applyStringDiff(doc.getText('title'), cell.value !== null && 'text' in cell.value ? cell.value.text : '');
				}
			});
		}
		const byDb = new Map<string, CellSet[]>();
		for (const cell of cells) if (cell.row !== live.id) byDb.set(rowDb.id, [...(byDb.get(rowDb.id) ?? []), cell]);
		for (const w of writes) if (w.db !== rowDb.id) byDb.set(w.db, [...(byDb.get(w.db) ?? []), { row: w.row, field: w.field, value: w.value }]);
		const changes: CellChange[] = [];
		for (const [target, list] of byDb) changes.push(...(related.store(target)?.set(list, known) ?? []));
		if (changes.length === 0) return;
		const back = undoOnce(cellsRouter(null, related), changes);
		toast(m.db_btn_changed({ n: new Set(changes.map((one) => one.row)).size }), { action: { label: m.toast_undo(), run: () => void back() } });
	}

	setRowButtons({
		off: (one, prop) => presses.off(one, prop),
		press: (one, prop) => void presses.press(one, prop),
		hint: (prop) => buttonHint(fieldOf(rowDb.database, prop)?.button, buttonWords)
	});

	/** The databases a relation may name, from the tree. */
	// only where a relation can be made: a view in the trash asks nothing of the tree, whose answers tell the page it is back
	const treeQuery = createQuery(() => ({ ...api.pagesservice.tree.queryOptions(), enabled: !readonly }));
	const targets = $derived(treeQuery.data === undefined ? undefined : relatedTargets(treeQuery.data, rowDb.id, words.untitled));
	/** What a relation's picker and its making are given: the related rows, what this row keeps unseen as its document
	 * holds it, and the databases. */
	const relations = {
		...relationsOf(related, (_row, prop) => values.get(prop), () => targets),
		// the pages a button's step may open (D-071)
		pages: () => (treeQuery.data === undefined ? undefined : pageTargets(treeQuery.data)),
		// a row is never offered as its own parent, nor what stands under it (D-064), nor one that would close a loop of dependencies (D-065)
		rule: (field: Field, rows: readonly string[]) => pickRule(tree, parentField, field, rows) ?? depRule(links, blockedBy, field, rows)
	};

	/** The other sides among the properties: a change of one is written into the rows that hold the relation, and what
	 * of it is not stored there is said at its value, as a view's cell says it. */
	const mirrors = $derived(mirrorsOf(rowDb.database.properties));
	const faults = $derived.by(() => {
		const out = new Map<string, { fault: string | null }>();
		for (const [prop, one] of mirrorFaults(related, mirrors).get(live.id) ?? []) out.set(prop, { fault: mirrorFaultText(one, related, words.untitled) });
		return out;
	});

	/** Send the holders' cells behind an other side again. One kept for want of a session goes once the page's gate has
	 * seen the same member. */
	function retryMirror(prop: string): void {
		if (retryMirrors(related, mirrors, live.id, prop)) askAgain();
	}

	/** Sub-items (D-064): the row's parents and sub-items, from the database's rows joined for its relation to itself, so
	 * nothing is read twice; this row as its own document holds it. Not on a template, which stands in no tree. */
	const parentField = $derived(template ? undefined : parentProperty(rowDb.database, rowDb.id));
	const ownRows = $derived(parentField === undefined ? undefined : related.source(rowDb.id)?.rows);
	const treeRows = $derived.by(() => {
		if (ownRows === undefined) return undefined;
		const standing = ownRows.some((one) => one.id === live.id);
		return standing ? ownRows.map((one) => (one.id === live.id ? held : one)) : [...ownRows, held];
	});
	const tree = $derived(parentField === undefined || treeRows === undefined ? NO_TREE : treeOf(treeRows, parentField.id));
	const treeById = $derived(new Map((treeRows ?? []).map((one) => [one.id, one])));
	/** A sub-item made here, opened once the server holds it. */
	let opening = $state<string | null>(null);

	/** *+ Add sub-item*: a row last among this row's sub-items, naming it as its parent. */
	function addSub(): void {
		const store = related.store(rowDb.id);
		if (parentField === undefined || store === null || !store.loaded) return;
		const after = tree.children.get(live.id)?.at(-1) ?? live.id;
		const values = addedValues(automations, rowDb.database, new Map([[parentField.id, { rows: [live.id] }]]), acted());
		const made = store.create(after, [{ title: '', icon: null, values }])[0];
		if (made !== undefined) opening = made;
	}

	$effect(() => {
		const made = opening;
		if (made === null) return;
		// the rows change as the server answers the creation: `made` is asked again then
		const shows = ownRows?.some((one) => one.id === made) === true;
		const stored = shows && related.store(rowDb.id)?.made(made) === true;
		if (!stored) return;
		opening = null;
		// beside its database it opens where this row stands, else as its page; its title to type either way
		if (panelShown.row === live.id && panelShown.database !== null) void openInPanel(panelShown.database, made, { title: true });
		else void openWithTitleSelect(made);
	});

	/** Dependencies (D-065): what this row still waits for, from the database's rows joined for its relation to itself;
	 * this row as its own document holds it. Not on a template. A date changed here moves nothing that waits for it. */
	const blockedBy = $derived(template ? undefined : blockedByProperty(rowDb.database, rowDb.id));
	const depRows = $derived.by(() => {
		const rows = blockedBy === undefined ? undefined : related.source(rowDb.id)?.rows;
		if (rows === undefined) return undefined;
		const standing = rows.some((one) => one.id === live.id);
		return standing ? rows.map((one) => (one.id === live.id ? held : one)) : [...rows, held];
	});
	const links = $derived(blockedBy === undefined || depRows === undefined ? NO_GRAPH : depGraph(depRows, blockedBy.id));
	const blockers = $derived.by(() => {
		if (depRows === undefined) return [];
		return blockersOf(links, new Map(depRows.map((one) => [one.id, one])), doneField(rowDb.database), held);
	});

	/** The wait for the database's document came round. */
	let late = $state(false);
	$effect(() => {
		if (rowDb.live.ready) return;
		const timer = setTimeout(() => (late = true), WAIT_MS);
		return () => clearTimeout(timer);
	});
	const failed = $derived(rowDb.live.status.kind === 'gone' || rowDb.live.status.kind === 'refused');

	// ---- The layout of the rows' pages (D-070) ----

	const memberId = $derived(member.member?.id ?? '');
	/** The sections this member folded here; null: as this browser keeps them. */
	let foldedNow = $state.raw<ReadonlySet<string> | null>(null);
	const folded = $derived(foldedNow ?? foldedSections(memberId, rowDb.id));

	function fold(section: string): void {
		const next = new Set(folded);
		if (next.has(section)) next.delete(section);
		else next.add(section);
		foldedNow = next;
		keepFoldedSections(memberId, rowDb.id, next);
	}

	/** The properties at the side folded away by this member here; null: as this browser keeps it. */
	let sideNow = $state<boolean | null>(null);
	const sideShut = $derived(sideNow ?? sideFolded(memberId, rowDb.id));

	function foldSide(shut: boolean): void {
		sideNow = shut;
		keepSideFolded(memberId, rowDb.id, shut);
	}

	/** The dialog of the layout, with the database's undo its Ctrl+Z takes from; null while closed. */
	let layoutUndo = $state.raw<ReturnType<typeof databaseUndo> | null>(null);

	function openLayout(): void {
		layoutUndo?.destroy();
		layoutUndo = databaseUndo(rowDb.live.doc);
	}

	function closeLayout(): void {
		layoutUndo?.destroy();
		layoutUndo = null;
	}

	// the database locked or gone while the dialog stands: it closes
	$effect(() => {
		if (!shaping && layoutUndo !== null) closeLayout();
	});

	let list = $state<RowProperties | undefined>(undefined);

	/** What stands in an open editor of a value is written now. False: it is no value, and the editor stays open on it. */
	export function settle(): boolean {
		return list?.settle() !== false;
	}

	/** Whether an editor of a value is open: it may hold what was typed and not yet handed on. */
	export function editing(): boolean {
		return list?.isEditing() === true;
	}

	onDestroy(() => {
		stopValues();
		deletions.destroy();
		layoutUndo?.destroy();
		presses.destroy();
	});
</script>

{#if rowDb.live.ready}
	<RowProperties
		bind:this={list}
		database={shownDatabase}
		{row}
		{words}
		{members}
		edit={shaping ? dbEdit : null}
		readonly={readonly || locked}
		{onset}
		ondeleted={(name) => deletions.say(name)}
		{relations}
		{faults}
		onretry={retryMirror}
		ongiveup={(prop) => giveUpMirrors(related, mirrors, live.id, prop)}
		layout={rowDb.layout}
		{folded}
		onfold={fold}
		onlayout={shaping ? openLayout : undefined}
		side={rowDb.layout.side && !beside && !rightTaken}
		{sideShut}
		onside={foldSide}
	>
		{#snippet foot()}
			{#if parentField !== undefined && treeRows !== undefined}
				<RowSubItems
					row={live.id}
					{tree}
					rows={treeById}
					done={doneField(rowDb.database)}
					untitled={words.untitled}
					onadd={readonly || locked ? null : addSub}
				/>
			{/if}
		{/snippet}
	</RowProperties>
	{#if layoutUndo !== null && shaping}
		<RowLayoutDialog database={rowDb.database} layout={rowDb.layout} edit={dbEdit} undo={layoutUndo} ondeleted={(name) => deletions.say(name)} onclose={closeLayout} />
	{/if}
	{#if blockers.length > 0}
		<RowBlocked rows={blockers} untitled={words.untitled} />
	{/if}
{#if presses.question !== null}
	{#key presses.question}
		<ButtonAsk question={presses.question} />
	{/key}
{/if}
{:else if !readonly && failed}
	<p class="row-line" role="status" data-row-props-failed>{m.db_row_props_failed()}</p>
{:else if !readonly && late}
	<p class="row-line" role="status" data-row-props-reading>{m.db_row_props_reading()}</p>
{/if}

<style>
	/* A quiet line where the properties will stand, in the page's faint tone. */
	.row-line {
		margin: 4px 0 12px;
		color: var(--faint);
		font-size: 13.5px;
	}
</style>
