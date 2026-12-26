<!--
	A row's properties on its own page, under its title (offidia's `renderRowProps`, first wave): a line a property in the
	database's own order, the title left out, read to a screen reader as a list of names and values. A value is edited by
	`CellEditor` over it: a press, Enter, F2 or typing begins it, a checkbox ticks by a press, Enter or Space; Enter and
	Escape bring the focus back to the value, Tab and Shift+Tab to the next or the last one. Delete clears, ↑ and ↓ go
	between values, Ctrl+C copies a value's text, Ctrl+V pastes as the table pastes into one cell (`paste.ts`; a table
	pasted gives its first cell); files pasted or dropped on a value of a row's files are uploaded into it (`rowFiles`).
	Names and values are Tab stops in reading order, as a form's fields.

	It shows what it is given and calls back: the owner reads the row's values from its document and writes what `onset`
	hands into it. A value refused (`onset` answers false) is said; what was typed stands in its field again, to be changed
	or written again by Enter or Tab, and given up by Escape. With `edit` the names open the property's menu and *Add a
	property* stands at the foot; without it (a locked database) no property or option is made or changed. `readonly` (the
	row locked, in the trash, a version) writes nothing, and the links in values still open. A change the owner sent
	elsewhere and was refused there (the other side of a relation, written into the rows that hold it) is said at its
	value from `faults`, with *Try again* and *Give up* handed back.

	The database's layout of its rows' pages (D-070) arranges them: the pinned in a line at the top, their names above
	their values unless the layout hides them; then the first group and each section, folded by a press on its name as
	the owner keeps it (`folded`, `onfold`); what hides, under *N more properties* at the foot, opened for as long as this
	list stands. Keys, presses, copies and pastes are the same in every group, ↑ and ↓ going through them in the order
	drawn; what the owner hands as `foot` (the sub-items) stands last. *Layout* beside *Add a property* asks the owner for
	the dialog, and a property's menu offers *Hide on rows' pages*. With `side`, on a page 1000 px wide or more, the
	groups stand at the page's right in a box of their own, folded away by its button, which then comes back under the
	title (`sideShut`, `onside`); narrower, and in print, they stand under the title.
-->
<script lang="ts">
	import { ChevronDown, ChevronRight, LayoutTemplate, PanelRight, Plus } from '@lucide/svelte';
	import { flushSync, tick } from 'svelte';
	import type { Snippet } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/ui/toast.svelte';
	import type { DatabaseEdit } from '../edit';
	import { VALUES_MAX, fieldOf, isComputed } from '../types';
	import type { Database, Field, ReadWords, Row, Value } from '../types';
	import { rowValue, shown } from '../values';
	import type { CellAsk, CloseTo, Relations } from './cell-ask';
	import CellEditor from './CellEditor.svelte';
	import { fieldName } from './labels';
	import NewProperty from './NewProperty.svelte';
	import PropertyMenu from './PropertyMenu.svelte';
	import { clipGrid, readPaste, refusedOne, writePaste } from './paste';
	import { filesIn } from '../files';
	import { fileDrops, rowFiles } from './files-context';
	import PropLine from './row-props/PropLine.svelte';
	import { NO_LAYOUT, planRow } from '../row-layout';
	import type { RowLayout } from '../row-layout';
	import type { ValueChange } from '#lib/history/row-compare';

	interface Props {
		/** Read from the database's document by the owner. */
		database: Database;
		/** Its values from the row's document, its title and facts from the owner. */
		row: Row;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		/** Null: the database is locked, or its document is not writable: no property or option made or changed. */
		edit: DatabaseEdit | null;
		/** The row locked, in the trash, or a version: nothing written, links still open. */
		readonly?: boolean;
		/** One change, null clears; never for no change. False: refused, nothing written. */
		onset(field: Field, value: Value | null): boolean;
		/** A property or an option was deleted, under this name: the owner may offer its undo. */
		ondeleted?(name: string): void;
		/** The related databases, read by the owner: a relation's rows to pick from, and its making; absent: none. */
		relations?: Relations | null;
		/** The changes of this row not stored, by property: the fault in words, null while on its way. */
		faults?: ReadonlyMap<string, { fault: string | null }>;
		onretry?(prop: string): void;
		ongiveup?(prop: string): void;
		/** The database's layout of its rows' pages (D-070). */
		layout?: RowLayout;
		/** The sections folded, by id. */
		folded?: ReadonlySet<string>;
		/** A press on section `id`'s name: the owner folds it or opens it. */
		onfold?(id: string): void;
		/** *Layout*: the owner opens the dialog; absent, no *Layout*. */
		onlayout?(): void;
		/** What stands last, under the groups (the sub-items). */
		foot?: Snippet;
		/** The groups stand at the side of a page wide enough. */
		side?: boolean;
		/** The groups at the side are folded away. */
		sideShut?: boolean;
		/** The button at the side or the one under the title: fold away (true) or show. */
		onside?(shut: boolean): void;
		/** What a version of the row changed, by property (D-073); absent: the values alone. */
		marks?: ReadonlyMap<string, ValueChange>;
	}

	let {
		database,
		row,
		words,
		members,
		edit,
		readonly = false,
		onset,
		ondeleted,
		relations = null,
		faults,
		onretry,
		ongiveup,
		layout = NO_LAYOUT,
		folded = new Set(),
		onfold,
		onlayout,
		foot,
		side = false,
		sideShut = false,
		onside,
		marks
	}: Props = $props();

	const uid = $props.id();

	let root = $state<HTMLElement | undefined>(undefined);

	/** What the page shows, group by group (D-070). */
	const plan = $derived(planRow(layout, database.properties as readonly Field[], row));
	/** *N more properties* opened. */
	let more = $state(false);

	/** The width a page must stand in for the groups at its side. */
	const SIDE_MIN = 1000;
	/** The page's column is wide enough for the groups at its side. */
	let roomy = $state(false);
	$effect(() => {
		if (!side) return;
		const host = root?.closest('.page')?.parentElement;
		if (host === null || host === undefined) return;
		const measure = (): void => {
			roomy = host.clientWidth >= SIDE_MIN;
		};
		measure();
		const watch = new ResizeObserver(measure);
		watch.observe(host);
		return () => watch.disconnect();
	});
	const atSide = $derived(side && roomy);
	/** The groups at the side folded away: not drawn but in print. */
	const away = $derived(atSide && sideShut);
	/** The properties drawn, in the order drawn: what ↑, ↓, Tab and Shift+Tab go through. */
	const fields = $derived<readonly Field[]>([
		...plan.pins,
		...(away ? [] : plan.first),
		...(away ? [] : plan.sections.flatMap((s) => (folded.has(s.section.id) ? [] : s.fields))),
		...(more && !away ? plan.hidden : [])
	]);
	/** The names open the property's menu, and properties may be added. */
	const shaping = $derived(edit !== null && !readonly);

	function computed(field: Field): boolean {
		return isComputed(field);
	}

	/** The types whose editor is a field over the value: a refusal puts what was typed back into it. */
	function typedIn(field: Field): boolean {
		return field.type === 'text' || field.type === 'url' || field.type === 'email' || field.type === 'phone' || field.type === 'number';
	}

	function valueEl(prop: string): HTMLElement | null {
		return root?.querySelector<HTMLElement>(`[data-value="${CSS.escape(prop)}"]`) ?? null;
	}

	function focusValue(prop: string): boolean {
		const el = valueEl(prop);
		el?.focus();
		return el !== null;
	}

	// ---- The editor ------------------------------------------------------------------------------------------------

	let editSeq = 0;
	let editing = $state<{ prop: string; seq: number } | null>(null);
	let ask = $state.raw<CellAsk | null>(null);
	let editAnchor = $state<HTMLElement | null>(null);
	let cellEditor = $state<CellEditor | undefined>(undefined);
	/** What was typed and refused, standing in the field again until written, changed or given up. */
	let draft: { prop: string; value: Value | null } | null = null;
	/** The editor whose last `set` was refused: its close opens it again on what was typed. */
	let refused: { seq: number; value: Value | null } | null = null;

	const editField = $derived(editing === null ? undefined : fieldOf(database, editing.prop));

	/** Hand `value` to the owner; a refusal is said. */
	function store(field: Field, value: Value | null): boolean {
		const ok = onset(field, value);
		if (!ok) toast(m.db_row_value_refused({ name: fieldName(field), max: VALUES_MAX.toLocaleString(words.locale) }));
		return ok;
	}

	function askFor(e: { prop: string; seq: number }, first: Field): CellAsk {
		let field = first;
		const current = (): Field => {
			field = fieldOf(database, e.prop) ?? field;
			return field;
		};
		return {
			get field() {
				return current();
			},
			get value() {
				if (draft !== null && draft.prop === e.prop) return draft.value ?? undefined;
				return rowValue(current(), row);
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
				return relations?.unseen(current(), [row.id]) ?? 0;
			},
			get rule() {
				return relations?.rule?.(current(), [row.id]);
			},
			set: (value: Value | null) => {
				const f = current();
				const ok = store(f, value);
				if (ok && draft?.prop === e.prop) draft = null;
				if (!ok && typedIn(f)) refused = { seq: e.seq, value };
			},
			close: (to: CloseTo) => closeEditor(e.seq, to),
			row: row.id
		};
	}

	/** Open the editor of `field`, or tick a checkbox. False when nothing is edited there. */
	function startEdit(field: Field): boolean {
		if (readonly || computed(field)) return false;
		if (field.type === 'checkbox') {
			toggle(field);
			return true;
		}
		open(field);
		return true;
	}

	function open(field: Field): void {
		editSeq++;
		editing = { prop: field.id, seq: editSeq };
		ask = askFor(editing, field);
		editAnchor = valueEl(field.id);
		flushSync();
	}

	/** The editor `seq` closed towards `to`: back to its value, or to the next or the last one. A refused value opens the
	 * editor again on what was typed; one standing again and left unchanged is written once more, or given up by
	 * Escape. */
	function closeEditor(seq: number, to: CloseTo): void {
		const e = editing;
		if (e === null || e.seq !== seq) return;
		const field = fieldOf(database, e.prop);
		const again = refused !== null && refused.seq === seq ? refused : null;
		refused = null;
		if (again !== null && field !== undefined) {
			draft = { prop: e.prop, value: again.value };
			open(field);
			return;
		}
		const left = draft !== null && draft.prop === e.prop ? draft : null;
		draft = null;
		if (left !== null && to !== 'stay' && field !== undefined) {
			const ok = store(field, left.value);
			if (!ok) {
				draft = left;
				open(field);
				return;
			}
		}
		editing = null;
		const at = fields.findIndex((f) => f.id === e.prop);
		let next = e.prop;
		if (to === 'next' && at + 1 < fields.length) next = fields[at + 1].id;
		else if (to === 'back' && at > 0) next = fields[at - 1].id;
		void tick().then(() => {
			// A press elsewhere took the focus as the editor closed: it stays there.
			const now = document.activeElement;
			if (to === 'stay' && now !== null && now !== document.body) return;
			focusValue(next);
		});
	}

	/** What stands in an open editor is written now, through `onset`, and the editor closes. False: it is no value (a
	 * number that is none, a text past its limit) or the owner refuses it, and the editor stays open on it, saying why,
	 * the focus in it. */
	export function settle(): boolean {
		// a property's menu holding a formula that cannot be stored keeps it, as an editor holding no value does
		if (propMenu !== null && menuEl?.settle() === false) return false;
		const e = editing;
		if (e === null) return true;
		const free = cellEditor?.settle() !== false;
		if (!free) return false;
		const field = fieldOf(database, e.prop);
		editing = null;
		flushSync(); // the editor writes what was typed as it goes
		const now = refused !== null && refused.seq === e.seq ? { prop: e.prop, value: refused.value } : null;
		refused = null;
		// one refused before and standing unchanged is written once more
		const before = draft !== null && draft.prop === e.prop ? draft : null;
		draft = null;
		const left = now ?? before;
		if (left === null || field === undefined) return true;
		const ok = now === null && store(field, left.value);
		if (ok) return true;
		draft = left;
		open(field);
		return false;
	}

	/** Whether an editor of a value is open: it may hold what was typed and not yet handed on. */
	export function isEditing(): boolean {
		return editing !== null || menuEl?.holding() === true;
	}

	/** Focus the first property's value; false when there is none. */
	export function focusFirst(): boolean {
		const first = fields[0];
		return first !== undefined && focusValue(first.id);
	}

	// The edited property gone: the editor has closed (what was typed was handed on as it went).
	$effect(() => {
		if (editing !== null && editField === undefined) editing = null;
	});

	// The editor stands at its value, wherever the value is drawn now.
	$effect(() => {
		const e = editing;
		void fields;
		if (e === null) return;
		const el = valueEl(e.prop);
		if (el !== null && el !== editAnchor) editAnchor = el;
	});

	function toggle(field: Field): void {
		store(field, rowValue(field, row) === undefined ? { check: true } : null);
	}

	function clear(field: Field): void {
		if (readonly || computed(field) || rowValue(field, row) === undefined) return;
		store(field, null);
	}

	// ---- Presses and keys ------------------------------------------------------------------------------------------

	/** The field of value element `target`, when it is one of this list's. */
	function valueOf(target: EventTarget | null): Field | undefined {
		if (!(target instanceof HTMLElement) || !target.hasAttribute('data-value')) return undefined;
		if (root?.contains(target) !== true) return undefined;
		return fieldOf(database, target.dataset.value ?? '');
	}

	function onKeydown(event: KeyboardEvent): void {
		const field = valueOf(event.target);
		if (field === undefined) return;
		// A key of an input method's composition begins an edit, and the composition goes on in the editor.
		if (event.isComposing || event.keyCode === 229) {
			if (field.type !== 'checkbox') startEdit(field);
			return;
		}
		// AltGr types characters and reads as Ctrl+Alt on Windows: it is neither here.
		const altGraph = event.getModifierState('AltGraph');
		const ctrl = !altGraph && (event.ctrlKey || event.metaKey);
		if (event.altKey && !altGraph) return;
		// A copy or a paste goes to the focused value: the selection is brought into it, so the event is fired there.
		if (ctrl && (event.key === 'c' || event.key === 'v')) {
			const selection = document.getSelection();
			const el = event.target as HTMLElement;
			if (selection !== null && !el.contains(selection.anchorNode)) selection.collapse(el, 0);
			return;
		}
		if (ctrl) return;
		if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			const at = fields.findIndex((f) => f.id === field.id);
			const to = fields[event.key === 'ArrowUp' ? at - 1 : at + 1];
			if (to === undefined) return;
			event.preventDefault();
			focusValue(to.id);
			return;
		}
		if (event.key === 'Enter' || event.key === 'F2') {
			event.preventDefault();
			startEdit(field);
			return;
		}
		if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			clear(field);
			return;
		}
		if (event.key === ' ' && field.type === 'checkbox') {
			event.preventDefault();
			if (!readonly) toggle(field);
			return;
		}
		// A character typed begins an edit with it: the editor takes the focus before the character lands.
		if (event.key.length !== 1) return;
		const began = field.type !== 'checkbox' && startEdit(field);
		if (!began && event.key === ' ') event.preventDefault();
	}

	function onClick(event: MouseEvent): void {
		const target = event.target as Element;
		if (target.closest('a, button') !== null) return;
		const field = valueOf(target.closest('[data-value]'));
		if (field === undefined || editing !== null) return;
		startEdit(field);
	}

	function onCopy(event: ClipboardEvent): void {
		const field = valueOf(document.activeElement);
		const selection = document.getSelection();
		if (field === undefined || editing !== null || event.clipboardData === null) return;
		if (selection !== null && !selection.isCollapsed && root?.contains(selection.anchorNode) === true) return;
		event.preventDefault();
		event.clipboardData.setData('text/plain', shown(field, row, words));
	}

	const files = rowFiles();
	/** Files dropped on a value of a row's files are uploaded into it; anywhere else over the list they do nothing. */
	const drops = files === undefined ? undefined : fileDrops(files, (target) => {
		const prop = target instanceof Element ? target.closest<HTMLElement>('[data-prop]')?.dataset.prop : undefined;
		return prop === undefined ? undefined : { row: row.id, prop };
	});

	/** A paste into the focused value: read as its type reads it, the options it names made first; what cannot be read
	 * is said and nothing is written. */
	function onPaste(event: ClipboardEvent): void {
		const field = valueOf(document.activeElement);
		if (field === undefined || editing !== null || event.clipboardData === null) return;
		event.preventDefault();
		if (readonly) return;
		// Files pasted into a row's files are uploaded into it; text goes as text.
		const pasted = filesIn(event.clipboardData);
		if (pasted.length > 0 && files?.takes(row.id, field.id) === true) {
			files.add(row.id, field.id, pasted);
			return;
		}
		const text = clipGrid(event.clipboardData.getData('text/html'), event.clipboardData.getData('text/plain'))[0]?.[0] ?? '';
		const out = writePaste(readPaste([{ row: row.id, field, text, now: rowValue(field, row) }], words, edit === null), edit);
		const refusal = out.refused[0];
		if (refusal !== undefined) toast(refusedOne(refusal));
		const set = out.sets[0];
		if (set !== undefined) store(set.field, set.value);
	}

	// A value is no field: the browser offers a copy and a paste on it only when the page says it takes them.
	$effect(() => {
		const el = root;
		if (el === undefined) return;
		const takes = (event: Event): void => {
			if (valueOf(document.activeElement) !== undefined) event.preventDefault();
		};
		el.addEventListener('beforecopy', takes);
		el.addEventListener('beforepaste', takes);
		return () => {
			el.removeEventListener('beforecopy', takes);
			el.removeEventListener('beforepaste', takes);
		};
	});

	// Links in values are not Tab stops: the value is one.
	$effect(() => {
		void fields;
		void row;
		for (const a of root?.querySelectorAll<HTMLElement>('a[href]:not([tabindex])') ?? []) a.tabIndex = -1;
	});

	// ---- Menus -----------------------------------------------------------------------------------------------------

	let propMenu = $state<{ field: Field; anchor: HTMLElement } | null>(null);
	let menuEl = $state<PropertyMenu | undefined>(undefined);
	let newProp = $state<HTMLElement | null>(null);

	/** Property `id`'s menu at its name, once both are drawn. */
	function openPropMenu(id: string): void {
		propMenu = null;
		void tick().then(() => {
			const field = fieldOf(database, id);
			const anchor = nameEl(id);
			if (field !== undefined && anchor !== null) propMenu = { field, anchor };
		});
	}
	/** A property just made here: its value takes the focus once it is drawn. */
	let made = $state<string | null>(null);

	$effect(() => {
		const id = made;
		if (id === null || !fields.some((f) => f.id === id)) return;
		made = null;
		void tick().then(() => focusValue(id));
	});

	function nameEl(prop: string): HTMLElement | null {
		return root?.querySelector<HTMLElement>(`[data-name="${CSS.escape(prop)}"]`) ?? null;
	}
</script>

{#snippet line(field: Field)}
	<PropLine
		{field}
		{row}
		{words}
		menu={shaping}
		edited={!readonly && !computed(field)}
		editing={editing?.prop === field.id}
		idBase={uid}
		fault={faults?.get(field.id)?.fault ?? null}
		onname={(f, anchor) => (propMenu = { field: f, anchor })}
		{onretry}
		{ongiveup}
		mark={marks?.get(field.id)}
	/>
{/snippet}

<!-- the values' own keys and presses, handed up to the lists: each value is a Tab stop with a role of its own -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class="rp"
	class:no-icons={!layout.icons}
	class:at-side={atSide}
	bind:this={root}
	data-row-props
	onkeydown={onKeydown}
	onclick={onClick}
	oncopy={onCopy}
	onpaste={onPaste}
	ondragover={drops?.over}
	ondrop={drops?.drop}
>
	{#if plan.pins.length > 0}
		<dl class="pins" class:no-names={!layout.pinNames} aria-label={m.db_rl_pins_label()} data-row-pins>
			{#each plan.pins as field (field.id)}{@render line(field)}{/each}
		</dl>
	{/if}
	{#if away}
		<button type="button" class="side-show" onclick={() => onside?.(false)} data-row-side-show>
			<PanelRight size={15} aria-hidden="true" /><span>{m.db_rl_side_show()}</span>
		</button>
	{/if}
	<div class="groups" class:side={atSide} class:away data-row-groups data-row-side={atSide ? '' : undefined}>
		{#if atSide}
			<div class="side-hd">
				<span>{m.db_rl_details()}</span>
				<button type="button" class="side-x" title={m.db_rl_side_fold()} aria-label={m.db_rl_side_fold()} onclick={() => onside?.(true)} data-row-side-fold>
					<PanelRight size={15} aria-hidden="true" />
				</button>
			</div>
		{/if}
		<dl class="list" aria-label={m.db_row_props()}>
			{#each plan.first as field (field.id)}{@render line(field)}{/each}
		</dl>
		{#each plan.sections as { section, fields: inSection } (section.id)}
			{#if inSection.length > 0}
				{@const shut = folded.has(section.id)}
				{@const name = section.name.trim() === '' ? m.db_rl_section_new() : section.name}
				<div class="sec" data-row-section={section.id}>
					<button type="button" class="sec-hd" aria-expanded={!shut} onclick={() => onfold?.(section.id)}>
						{#if shut}<ChevronRight size={14} aria-hidden="true" />{:else}<ChevronDown size={14} aria-hidden="true" />{/if}
						<span class="sec-name">{name}</span>
						{#if shut}<span class="faint">{inSection.length}</span>{/if}
					</button>
					{#if !shut}
						<dl class="list" aria-label={name}>
							{#each inSection as field (field.id)}{@render line(field)}{/each}
						</dl>
					{/if}
				</div>
			{/if}
		{/each}
		{#if plan.hidden.length > 0}
			<button type="button" class="more" aria-expanded={more} onclick={() => (more = !more)} data-row-more>
				{#if more}<ChevronDown size={14} aria-hidden="true" />{:else}<ChevronRight size={14} aria-hidden="true" />{/if}
				<span>{more ? m.db_rl_fewer({ count: plan.hidden.length, n: plan.hidden.length }) : m.db_rl_more({ count: plan.hidden.length, n: plan.hidden.length })}</span>
			</button>
			{#if more}
				<dl class="list" aria-label={m.db_row_props()} data-row-hidden>
					{#each plan.hidden as field (field.id)}{@render line(field)}{/each}
				</dl>
			{/if}
		{/if}
		{#if shaping}
			<div class="acts">
				<button type="button" class="add" onclick={(event) => (newProp = event.currentTarget)}>
					<Plus size={15} aria-hidden="true" /><span>{m.db_prop_add()}</span>
				</button>
				{#if onlayout !== undefined}
					<button type="button" class="add layout" title={m.db_rl_open_label()} onclick={() => onlayout?.()} data-row-layout-open>
						<LayoutTemplate size={15} aria-hidden="true" /><span>{m.db_rl_open()}</span>
					</button>
				{/if}
			</div>
		{/if}
		{@render foot?.()}
	</div>
	{#if editing !== null && ask !== null && editAnchor !== null && editField !== undefined}
		{#key editing.seq}
			<CellEditor bind:this={cellEditor} {ask} anchor={editAnchor} {ondeleted} />
		{/key}
	{/if}
</div>

{#if propMenu !== null && shaping}
	<PropertyMenu
		bind:this={menuEl}
		{relations}
		{database}
		view={null}
		{words}
		{members}
		sample={row}
		field={propMenu.field}
		{edit}
		anchor={propMenu.anchor}
		{ondeleted}
		onclose={() => (propMenu = null)}
		onopen={openPropMenu}
		onhide={() => edit?.setRowHide(propMenu?.field.id ?? '', 'always')}
	/>
{/if}
{#if newProp !== null && edit !== null && shaping}
	<NewProperty
		{edit}
		{relations}
		anchor={newProp}
		onmade={(id, type) => {
			if (type === 'formula' || type === 'rollup' || type === 'button') openPropMenu(id);
			else made = id;
		}}
		onclose={() => (newProp = null)}
	/>
{/if}

<style>
	/* offidia's `.db-props` (db-row-props.css). */
	.rp {
		container: row-props / inline-size;
		margin: 0 0 14px;
		padding-bottom: 10px;
		border-bottom: 1px solid var(--line);
		font-size: 14px;
		color: var(--fg);
	}

	.list {
		display: flex;
		flex-direction: column;
		margin: 0;
	}

	.acts {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	/* offidia's `.db-layout-btn`: at the right, seen as the list is hovered or the button focused. */
	.add.layout {
		margin-left: auto;
		opacity: 0;
		transition: opacity 0.15s;
	}

	.rp:hover .add.layout,
	.add.layout:focus-visible {
		opacity: 1;
	}

	/* offidia's `.db-props.no-icons`. */
	.rp.no-icons :global(.kb svg) {
		display: none;
	}

	/* offidia's `.db-pins`: a line under the title, each name small above its value. */
	.pins {
		display: flex;
		flex-wrap: wrap;
		gap: 2px 14px;
		margin: 0 0 8px;
	}

	.pins :global(.line) {
		flex-direction: column;
		gap: 0;
		min-height: 0;
		min-width: 0;
		max-width: 100%;
	}

	.pins :global(.k) {
		width: auto;
		max-width: 220px;
	}

	.pins :global(.kb) {
		min-height: 0;
		padding: 2px 6px;
		font-size: 12px;
		gap: 5px;
	}

	.pins :global(.vd) {
		flex: none;
		max-width: 360px;
	}

	.pins :global(.v) {
		min-height: 28px;
		padding: 3px 6px;
	}

	/* the names hidden stay for a screen reader: the values are labelled by them */
	.pins.no-names :global(.k) {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	/* offidia's `.row-panel`: the groups at the page's right, the page's column making room for them. */
	.rp.at-side {
		border-bottom: 0;
		padding-bottom: 0;
	}

	/* twice the class: over the page's own rules, whichever stands first */
	:global(.page.page:has([data-row-side])) {
		position: relative;
		max-width: 1140px;
		padding-right: 392px;
	}

	:global(.page.page[data-wide]:has([data-row-side])) {
		max-width: none;
		padding-right: 420px;
	}

	.groups.side {
		position: absolute;
		top: 64px;
		right: 72px;
		width: 296px;
		padding: 10px 8px;
		border: 1px solid var(--line);
		border-radius: 10px;
		background: var(--bg);
	}

	:global(.page[data-wide]) .groups.side {
		right: 96px;
	}

	.groups.away {
		display: none;
	}

	.groups.side :global(.k) {
		width: 112px;
	}

	.side-hd {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 2px 6px 6px;
		font-size: 13px;
		font-weight: 600;
		color: var(--muted);
	}

	.side-hd span {
		flex: 1;
	}

	.side-x,
	.side-show {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 4px 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.side-show {
		margin: 0 0 8px -6px;
	}

	.side-x:hover,
	.side-show:hover {
		background: var(--hover);
		color: var(--fg);
	}

	.side-x:focus-visible,
	.side-show:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	@media print {
		:global(.page.page:has([data-row-side])) {
			max-width: none !important;
			padding-right: 0 !important;
		}

		.groups.side {
			position: static;
			width: auto;
			padding: 0;
			border: 0;
		}

		.groups.away {
			display: block;
		}

		.side-x,
		.side-show,
		.add.layout {
			display: none;
		}
	}

	/* offidia's `.db-sec` and `.db-more-props`. */
	.sec {
		margin-top: 6px;
	}

	.sec-hd,
	.more {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		font: inherit;
		cursor: pointer;
		text-align: left;
	}

	.sec-hd {
		width: 100%;
		font-size: 13px;
		font-weight: 600;
		color: var(--muted);
	}

	.sec-hd .faint {
		font-weight: 400;
		color: var(--faint);
	}

	.more {
		color: var(--faint);
	}

	.sec-hd:hover,
	.more:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.sec-hd:focus-visible,
	.more:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.add {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 6px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--faint);
		font: inherit;
		cursor: pointer;
		user-select: none;
	}

	.add:hover {
		background: var(--hover);
		color: var(--muted);
	}

	.add:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
</style>
