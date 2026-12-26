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
-->
<script lang="ts">
	import { Plus } from '@lucide/svelte';
	import { flushSync, tick } from 'svelte';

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
	}

	let { database, row, words, members, edit, readonly = false, onset, ondeleted, relations = null, faults, onretry, ongiveup }: Props = $props();

	const uid = $props.id();

	let root = $state<HTMLElement | undefined>(undefined);

	const fields = $derived(database.properties as readonly Field[]);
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

<div class="rp" bind:this={root} data-row-props>
	<!-- the values' own keys and presses, handed up to the list: each value is a Tab stop with a role of its own -->
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<dl class="list" aria-label={m.db_row_props()} onkeydown={onKeydown} onclick={onClick} oncopy={onCopy} onpaste={onPaste} ondragover={drops?.over} ondrop={drops?.drop}>
		{#each fields as field (field.id)}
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
			/>
		{/each}
	</dl>
	{#if shaping}
		<button type="button" class="add" onclick={(event) => (newProp = event.currentTarget)}>
			<Plus size={15} aria-hidden="true" /><span>{m.db_prop_add()}</span>
		</button>
	{/if}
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
