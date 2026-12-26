<!--
	A property's menu, at its column's head (offidia's `openPropMenu`, first wave): its name, its type (the list with their
	marks, in the menu's place), a number's format, its options (a status's under their groups, each opening `OptionEdit`
	in the menu's place, *Add option*), sort ascending or descending, filter by it, hide it in this view, wrap its content,
	its width in this view, insert a property left or right, duplicate, delete. A computed type keeps no options; the title
	has its name, sort, filter and wrap only. Each change is one edit of the database (`DatabaseEdit`), the name when Enter
	is pressed or the focus leaves it; sorting and filtering are the member's own, handed to the owner (`onsort`,
	`onfilter`). Without a view (on a row's page) what is a view's is absent: sort, filter, wrap and width, and *Hide*
	hides it on every row's page (D-070), handed to the owner (`onhide`). On a
	locked database (`edit: null`) nothing that writes is shown. Escape closes the menu, or goes back from a panel. The
	property follows the database: once it is gone the menu closes.

	A relation (D-055) names the database it points at, as a link, and keeps its type; with `relations` it offers *Show on
	the other database*, on or off: off deletes the other side there, with *Undo*. An other side says whose it is.

	A formula (D-057) shows as a formula whatever its result's type, and *Formula* opens its editor in the menu's place;
	a formula with no text yet opens there at once. A draft that cannot be stored keeps the menu open (`settle`).

	A rollup (D-061) shows as a rollup whatever its result's type, with offidia's three choices: *Relation* among this
	database's relations, *Property* of the related database (its title, any property but a relation, a rollup or a
	formula reading relations), *Calculate* what its type means something for; with no relation in the database a
	sentence says to make one first. Changing the relation keeps the property when it stands there, else the title; a
	property whose type the calculation does not fit takes *Show original*. On a locked database they are read only.
-->
<script lang="ts">
	import {
		ArrowDown,
		ArrowLeft,
		ArrowLeftToLine,
		ArrowRightToLine,
		ArrowUp,
		Check,
		ChevronRight,
		Copy,
		EyeOff,
		ListFilter,
		Plus,
		Repeat,
		Trash2,
		WrapText
	} from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import type { DatabaseEdit } from '../edit';
	import { fieldsOf } from '../formula/columns';
	import { toTyped } from '../formula/names';
	import { MENU_TYPES, NUMBER_FORMATS, OPTION_TYPES, STATUS_GROUPS, TITLE, WIDTH_MAX, WIDTH_MIN, fieldOf, holdsNothing } from '../types';
	import type { Database, Field, NumberFormat, Option, PropertyType, ReadWords, RollupCalc, Row, Sort, StatusGroup, View } from '../types';
	import { nextOptionColor } from './cell-ask';
	import type { Relations } from './cell-ask';
	import { toast } from '#lib/ui/toast.svelte';
	import FormulaEditor from './FormulaEditor.svelte';
	import ButtonEditor from './ButtonEditor.svelte';
	import { relatedFields, rollupCalcs } from '../rollup';
	import { rollupCalcLabel } from './rollup-words';
	import { fieldName, madeAs, statusGroupLabel, typeIcon, typeLabel } from './labels';
	import { statusNames } from './status-names';
	import OptionEdit from './OptionEdit.svelte';
	import PrefixField from './PrefixField.svelte';
	import OptionPill from './OptionPill.svelte';

	let {
		database,
		view,
		field: given,
		edit,
		anchor,
		onsort,
		onfilter,
		onclose,
		ondeleted,
		onopen,
		relations = null,
		words,
		sample,
		onhide,
		members = []
	}: {
		database: Database;
		/** Null: no view (a row's page): sorting, filtering, hiding, wrapping and the width are absent. */
		view: View | null;
		field: Field;
		/** Null: a locked database. */
		edit: DatabaseEdit | null;
		anchor: HTMLElement;
		/** Sort the view by this property alone, as the member's own. */
		onsort?: (sort: Sort) => void;
		/** Filter the view by this property, as the member's own. */
		onfilter?: (propId: string) => void;
		onclose: () => void;
		/** A property or an option was deleted, under this name: the owner may offer its undo. */
		ondeleted?: (name: string) => void;
		/** A property was made here (inserted left or right): the owner may open its menu. */
		onopen?: (propId: string) => void;
		/** The related databases, read by the owner: a relation's other side is shown or hidden through them. */
		relations?: Relations | null;
		/** The words a formula's result is said in, and a button's values. */
		words: ReadWords;
		/** The first row shown, whose result a formula's editor says. */
		sample?: Row;
		/** Without a view: *Hide on rows' pages*, the owner hiding it there always; absent, not offered. */
		onhide?: () => void;
		/** The members a button's step may set as a person. */
		members?: readonly { id: string; name: string }[];
	} = $props();

	const FORMAT_WORDS: Readonly<Record<NumberFormat | 'plain', () => string>> = {
		plain: m.db_format_plain,
		comma: m.db_format_comma,
		percent: m.db_format_percent
	};

	const id = $props.id();
	const field = $derived(fieldOf(database, given.id));
	const isTitle = $derived(given.id === TITLE);
	const column = $derived(view?.columns.find((c) => c.prop === given.id));
	/** The type the property was made as: a formula's own, whatever its result. */
	const type = $derived(field === undefined ? undefined : madeAs(field));
	/** What stands in the menu's place: the list of types, a formula's editor, a button's (D-071), or an option's editor.
	 * A formula with no text yet opens on its editor, a button with no step on its. */
	// svelte-ignore state_referenced_locally
	let panel = $state<'type' | 'formula' | 'button' | { option: string } | null>(
		madeAs(given) === 'formula' && (given.expr ?? '') === '' ? 'formula' : given.type === 'button' && edit !== null && (given.button?.steps.length ?? 0) === 0 ? 'button' : null
	);
	let formula = $state<FormulaEditor | undefined>(undefined);
	let button = $state<ButtonEditor | undefined>(undefined);
	let nameEl = $state<HTMLInputElement | null | undefined>(undefined);
	let typeButton = $state<HTMLButtonElement | null | undefined>(undefined);
	let closed = false;
	/** Whether the name was typed in since it was last written: a name a peer changed meanwhile is not written back. */
	let dirty = false;

	function shut(): void {
		if (closed) return;
		closed = true;
		onclose();
	}

	// Gone (deleted here or by a peer): the menu goes.
	$effect(() => {
		if (field === undefined) shut();
	});

	/** The name field last given the name: a field drawn anew (back from a panel) gets it again, the first one the focus
	 * with its text selected. */
	let seeded: HTMLInputElement | null = null;
	$effect(() => {
		const el = nameEl;
		if (el === undefined || el === null || el === seeded) return;
		const first = seeded === null;
		seeded = el;
		el.value = untrack(() => field?.name ?? '');
		if (!first) return;
		el.focus();
		el.select();
	});

	/** The name as it stands, when changed; a property's blank name is its type's, the title's its own word. */
	function rename(): void {
		// first of all: the field's blur as the menu closes comes here too, when nothing derived may be read any more
		if (!dirty) return;
		const f = field;
		if (f === undefined || edit === null || !nameEl) return;
		dirty = false;
		const typed = nameEl.value.trim();
		const name = typed === '' && f.type !== 'title' ? typeLabel(madeAs(f)) : typed;
		if (name !== f.name) edit.renameProperty(f.id, name);
	}

	function onNameKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			rename();
		}
	}

	function pickType(next: PropertyType): void {
		const f = field;
		if (f !== undefined && edit !== null && madeAs(f) !== next) edit.setType(f.id, next, statusNames());
		// a property made a formula goes on to its editor
		panel = next === 'formula' && f !== undefined && madeAs(f) !== next ? 'formula' : null;
		if (panel === null) void tick().then(() => typeButton?.focus());
	}

	/** Whether the menu may close with nothing typed lost: a formula's right draft is stored now, one that is not keeps
	 * the menu open on it. */
	export function settle(): boolean {
		return formula?.settle() !== false;
	}

	/** *Back* from a formula's editor, which keeps a draft that cannot be stored, as closing the menu does. */
	function leaveFormula(): void {
		if (settle()) panel = null;
	}

	/** Whether a formula's draft stands that is not stored. */
	export function holding(): boolean {
		return formula?.holding() === true;
	}

	function addOption(group?: StatusGroup): void {
		const f = field;
		if (f === undefined || edit === null) return;
		const made = edit.addOption(f.id, m.db_option_new({ n: f.options.length + 1 }), nextOptionColor(f), group);
		if (made !== null) panel = { option: made };
	}

	function act(fn: () => void): void {
		fn();
		shut();
	}

	/** A text property inserted beside this one, in the database's order and in this view's. */
	function insert(right: boolean): void {
		const f = field;
		if (f === undefined || edit === null || isTitle) return;
		const props = database.properties;
		const at = props.findIndex((p) => p.id === f.id);
		const afterProp = right ? f.id : at > 0 ? props[at - 1].id : null;
		const made = edit.addProperty({ type: 'text', name: typeLabel('text'), after: afterProp });
		if (made === null) return;
		if (view !== null) {
			const cols = view.columns.map((c) => c.prop);
			const ci = cols.indexOf(f.id);
			edit.moveColumn(view.id, made, right ? f.id : ci > 0 ? cols[ci - 1] : null);
		}
		shut();
		onopen?.(made);
	}

	function remove(): void {
		const f = field;
		if (f === undefined || edit === null) return;
		const name = fieldName(f);
		if (edit.deleteProperty(f.id)) ondeleted?.(name);
		shut();
	}

	function setWidth(text: string): void {
		const n = Number(text);
		if (edit !== null && view !== null && text.trim() !== '' && Number.isFinite(n)) edit.setWidth(view.id, given.id, n);
	}

	// ---- A relation -------------------------------------------------------------------------------------------------

	/** The title of the database `target`, as the tree has it. */
	function dbTitle(target: string): string {
		if (target === relations?.self) return m.db_relation_this();
		return relations?.databases()?.find((one) => one.id === target)?.title ?? '…';
	}

	/** The other side of this relation on its database: null none, undefined not read yet. */
	const other = $derived(field?.type === 'relation' && field.mirror === undefined && field.target !== undefined ? relations?.otherSide(field.target, field.id) : undefined);
	/** The relation this other side reads. */
	const sideOf = $derived(field?.type === 'relation' && field.mirror !== undefined ? relations?.sideOf(field) : undefined);
	let showing = $state(false);

	/** *Show on the other database* turned on: its other side made there, named after this database; or off: deleted there,
	 * with *Undo*. */
	function toggleOther(): void {
		const f = field;
		const rel = relations;
		if (f === undefined || rel === null || f.target === undefined || other === undefined || showing) return;
		const target = f.target;
		const db = dbTitle(target);
		if (other === null) {
			showing = true;
			const self = rel.databases()?.find((one) => one.id === rel.self)?.title ?? typeLabel('relation');
			void rel.showOther(target, f.id, self).then((done) => {
				showing = false;
				if (done === 'made') return;
				toast(done === 'locked' ? m.db_relation_other_locked({ db }) : m.db_relation_other_refused({ db }));
			});
			return;
		}
		const back = rel.hideOther(target, other.id);
		if (back === null) {
			toast(m.db_relation_other_unwritable({ db }));
			return;
		}
		toast(m.db_deleted({ name: fieldName(other) }), { action: { label: m.toast_undo(), run: back } });
	}

	// ---- A rollup ---------------------------------------------------------------------------------------------------

	/** This database's relations, which a rollup may read. */
	const relationsHere = $derived(database.properties.filter((p) => p.type === 'relation'));
	/** The relation the rollup reads, while it stands. */
	const rollupRelation = $derived(relationsHere.find((p) => p.id === field?.relation));
	/** What the rollup may read of the related database; undefined while it is not here. */
	const rollupRead = $derived.by(() => {
		const target = rollupRelation?.target;
		const held = target === undefined ? undefined : relations?.database(target);
		return held === undefined ? undefined : relatedFields(held, words);
	});
	/** The related fields offered: the title and every property a rollup can read there. */
	const rollupOffered = $derived(rollupRead === undefined ? [] : [...rollupRead.fields.values()].filter((f) => !rollupRead.relational.has(f.id)));
	/** The related property the rollup reads, while it stands. */
	const rollupOf = $derived(field?.of === undefined ? undefined : rollupRead?.fields.get(field.of));
	const rollupCalc = $derived<RollupCalc>(field?.rollup ?? 'show');
	/** What it may work out over that property; what it holds kept among them though it no longer fits. */
	const rollupCalcsShown = $derived.by(() => {
		const offered = rollupOf === undefined ? [] : rollupCalcs(rollupOf);
		return offered.includes(rollupCalc) ? offered : [rollupCalc, ...offered];
	});

	/** Read relation `relation`: the property kept when it stands in the related database, else its title;
	 * a calculation that does not fit it gives way to *Show original*. */
	function setRollupRelation(relation: string): void {
		const f = field;
		const target = relationsHere.find((p) => p.id === relation)?.target;
		if (f === undefined || edit === null || target === undefined) return;
		const held = relations?.database(target);
		const read = held === undefined ? undefined : relatedFields(held, words);
		const keep = f.of !== undefined && read !== undefined && read.fields.has(f.of) && !read.relational.has(f.of);
		const of = keep && f.of !== undefined ? f.of : TITLE;
		const next = read?.fields.get(of);
		const fits = next !== undefined && rollupCalcs(next).includes(rollupCalc);
		edit.setRollup(f.id, fits ? { relation, of } : { relation, of, rollup: 'show' });
	}

	/** Read the related property `of`; a calculation that does not fit its type gives way to *Show original*. */
	function setRollupOf(of: string): void {
		const f = field;
		const next = rollupRead?.fields.get(of);
		if (f === undefined || edit === null || next === undefined) return;
		edit.setRollup(f.id, rollupCalcs(next).includes(rollupCalc) ? { of } : { of, rollup: 'show' });
	}

	const statusSorted = (options: readonly Option[], group: StatusGroup): Option[] => options.filter((o) => (o.group ?? 'todo') === group);
</script>

<Popover
	bind:open={() => true, () => {}}
	onOpenChange={(next, details) => {
		if (next) return;
		// the page picker a button's step opened stands outside the menu: the menu stays while it is up
		if (button?.picking() === true) {
			details.cancel();
			return;
		}
		if (panel !== null && details.reason === 'escape-key') {
			details.cancel();
			panel = null;
			return;
		}
		if (!settle()) {
			details.cancel();
			return;
		}
		rename();
		shut();
	}}
>
	<PopoverContent class="db-pop" {anchor} side="bottom" align="start" sideOffset={4} aria-label={m.db_prop_menu({ name: field === undefined ? '' : fieldName(field) })}>
		{#if field !== undefined && type !== undefined}
			<div class="pm" class:wide={panel === 'formula' || panel === 'button'} data-property-menu>
				{#if panel === 'type'}
					<div class="top">
						<button type="button" class="ib" aria-label={m.db_back()} title={m.db_back()} onclick={() => (panel = null)}>
							<ArrowLeft size={15} aria-hidden="true" />
						</button>
						<span class="hd">{m.db_prop_type()}</span>
					</div>
					<div class="list" role="radiogroup" aria-label={m.db_prop_type()}>
						{#each MENU_TYPES.filter((one) => one !== 'button') as type (type)}
							{@const Icon = typeIcon(type)}
							<button type="button" class="pb" role="radio" aria-checked={madeAs(field) === type} onclick={() => pickType(type)}>
								<Icon size={15} aria-hidden="true" /><span class="lb">{typeLabel(type)}</span>
								{#if madeAs(field) === type}<Check size={14} aria-hidden="true" />{/if}
							</button>
						{/each}
					</div>
				{:else if panel === 'formula'}
					<div class="top">
						<button type="button" class="ib" aria-label={m.db_back()} title={m.db_back()} onclick={leaveFormula}>
							<ArrowLeft size={15} aria-hidden="true" />
						</button>
						<span class="hd">{fieldName(field)}</span>
					</div>
					<FormulaEditor bind:this={formula} {field} fields={fieldsOf(database)} {edit} {sample} {words} autofocus />
				{:else if panel === 'button' && edit !== null}
					<div class="top">
						<button type="button" class="ib" aria-label={m.db_back()} title={m.db_back()} onclick={() => (panel = null)}>
							<ArrowLeft size={15} aria-hidden="true" />
						</button>
						<span class="hd">{fieldName(field)}</span>
					</div>
					<ButtonEditor bind:this={button} {database} {field} {edit} {words} {members} {relations} {ondeleted} />
				{:else if panel !== null && panel !== 'button' && edit !== null}
					<OptionEdit {field} optionId={panel.option} {edit} ondone={() => (panel = null)} {ondeleted} />
				{:else}
					{@const Icon = typeIcon(type)}
					<div class="top">
						<span class="ti"><Icon size={15} aria-hidden="true" /></span>
						{#if edit !== null}
							<input
								bind:this={nameEl}
								class="name"
								type="text"
								spellcheck="false"
								maxlength="200"
								aria-label={m.db_prop_name()}
								placeholder={fieldName(field)}
								oninput={() => (dirty = true)}
								onkeydown={onNameKeydown}
								onblur={rename}
							/>
						{:else}
							<span class="hd">{fieldName(field)}</span>
						{/if}
					</div>
					{#if field.type === 'relation'}
						<div class="row" data-relation-of>
							<span class="lb">{field.mirror === undefined ? m.db_relation_names() : m.db_relation_side_of({ name: sideOf === undefined ? '…' : fieldName(sideOf) })}</span>
							{#if field.target !== undefined}
								<a class="val link" href={`/p/${encodeURIComponent(field.target)}`} data-relation-db={field.target}>{dbTitle(field.target)}</a>
							{/if}
						</div>
						{#if field.mirror === undefined && relations !== null && edit !== null}
							<button
								type="button"
								class="pb"
								aria-pressed={other !== null && other !== undefined}
								disabled={other === undefined || showing}
								onclick={toggleOther}
								data-relation-show-other
							>
								<Repeat size={14} aria-hidden="true" /><span class="lb">{m.db_relation_show_other()}</span>
								{#if other !== null && other !== undefined}<Check size={14} aria-hidden="true" />{/if}
							</button>
						{/if}
					{/if}
					{#if type === 'rollup'}
						{@render rollupSettings(field)}
					{/if}
					{#if type === 'formula'}
						<button type="button" class="pb" aria-expanded="false" onclick={() => (panel = 'formula')} data-formula-open>
							<span class="lb">{edit === null ? m.db_fx_title() : m.db_fx_edit()}</span>
							<code class="val expr">{toTyped(field.expr ?? '', fieldsOf(database))}</code><ChevronRight size={14} aria-hidden="true" />
						</button>
					{/if}
					{#if type === 'button' && edit !== null}
						<button type="button" class="pb" aria-expanded="false" onclick={() => (panel = 'button')} data-button-open>
							<span class="lb">{m.db_btn_edit()}</span><span class="val">{field.button?.steps.length ?? 0}</span><ChevronRight size={14} aria-hidden="true" />
						</button>
					{/if}
					{#if edit !== null && !isTitle && type !== 'relation' && type !== 'button'}
						<button type="button" class="pb" bind:this={typeButton} aria-expanded="false" onclick={() => (panel = 'type')}>
							<span class="lb">{m.db_prop_type()}</span><span class="val">{typeLabel(type)}</span><ChevronRight size={14} aria-hidden="true" />
						</button>
						{#if type === 'number'}
							<label class="row">
								<span class="lb">{m.db_prop_format()}</span>
								<select
									class="sel"
									value={field.format ?? 'plain'}
									onchange={(event) => {
										const v = event.currentTarget.value;
										edit?.setFormat(given.id, NUMBER_FORMATS.includes(v as NumberFormat) ? (v as NumberFormat) : null);
									}}
								>
									{#each ['plain', ...NUMBER_FORMATS] as const as f (f)}
										<option value={f}>{FORMAT_WORDS[f]()}</option>
									{/each}
								</select>
							</label>
						{/if}
						{#if field.type === 'row_number'}<PrefixField prefix={field.prefix} onset={(prefix) => edit?.setPrefix(given.id, prefix)} />{/if}
						{#if OPTION_TYPES.has(type as PropertyType)}
							<div class="sec" id={`${id}-options`}>{m.db_prop_options()}</div>
							<div class="opts" role="group" aria-labelledby={`${id}-options`}>
								{#if field.type === 'status'}
									{#each STATUS_GROUPS as group (group)}
										<div class="gh">
											<span>{statusGroupLabel(group)}</span>
											<button
												type="button"
												class="ib"
												title={m.db_option_add_to({ group: statusGroupLabel(group) })}
												aria-label={m.db_option_add_to({ group: statusGroupLabel(group) })}
												onclick={() => addOption(group)}><Plus size={14} aria-hidden="true" /></button
											>
										</div>
										{#each statusSorted(field.options, group) as o (o.id)}
											{@render optionRow(o, group)}
										{/each}
									{/each}
								{:else}
									{#each field.options as o (o.id)}
										{@render optionRow(o, undefined)}
									{/each}
									<button type="button" class="pb" onclick={() => addOption()}>
										<Plus size={14} aria-hidden="true" /><span class="lb">{m.db_option_add()}</span>
									</button>
								{/if}
							</div>
						{/if}
					{/if}
					{#if view !== null || (edit !== null && !isTitle)}
						<div class="acts">
							{#if view !== null}
								<!-- a button holds nothing to sort or filter by (D-071) -->
								{#if !holdsNothing(given)}
									<button type="button" class="pb" onclick={() => act(() => onsort?.({ prop: given.id }))}>
										<ArrowUp size={14} aria-hidden="true" /><span class="lb">{m.db_prop_sort_asc()}</span>
									</button>
									<button type="button" class="pb" onclick={() => act(() => onsort?.({ prop: given.id, desc: true }))}>
										<ArrowDown size={14} aria-hidden="true" /><span class="lb">{m.db_prop_sort_desc()}</span>
									</button>
									<button type="button" class="pb" onclick={() => act(() => onfilter?.(given.id))}>
										<ListFilter size={14} aria-hidden="true" /><span class="lb">{m.db_prop_filter()}</span>
									</button>
								{/if}
								{#if edit !== null}
									{#if !isTitle}
										<button type="button" class="pb" onclick={() => act(() => edit?.setHidden(view.id, given.id, true))}>
											<EyeOff size={14} aria-hidden="true" /><span class="lb">{m.db_prop_hide()}</span>
										</button>
									{/if}
									<button
										type="button"
										class="pb"
										aria-pressed={column?.wrap === true}
										onclick={() => edit?.setWrap(view.id, given.id, column?.wrap !== true)}
									>
										<WrapText size={14} aria-hidden="true" /><span class="lb">{m.db_prop_wrap()}</span>
										{#if column?.wrap === true}<Check size={14} aria-hidden="true" />{/if}
									</button>
									{#if view.kind === 'table'}
										<label class="row">
											<span class="lb">{m.db_prop_width()}</span>
											<input
												class="num"
												type="number"
												min={WIDTH_MIN}
												max={WIDTH_MAX}
												step="10"
												placeholder="—"
												value={column?.width ?? ''}
												onchange={(event) => setWidth(event.currentTarget.value)}
											/>
										</label>
									{/if}
								{/if}
							{/if}
							{#if edit !== null && !isTitle && view === null && onhide !== undefined}
								<button type="button" class="pb" onclick={() => act(() => onhide?.())} data-prop-hide-row>
									<EyeOff size={14} aria-hidden="true" /><span class="lb">{m.db_rl_hide()}</span>
								</button>
							{/if}
							{#if edit !== null && !isTitle}
								<button type="button" class="pb" onclick={() => insert(false)}>
									<ArrowLeftToLine size={14} aria-hidden="true" /><span class="lb">{m.db_prop_insert_left()}</span>
								</button>
								<button type="button" class="pb" onclick={() => insert(true)}>
									<ArrowRightToLine size={14} aria-hidden="true" /><span class="lb">{m.db_prop_insert_right()}</span>
								</button>
								<button type="button" class="pb" onclick={() => act(() => edit?.duplicateProperty(given.id, m.db_copy_of({ name: fieldName(field) })))}>
									<Copy size={14} aria-hidden="true" /><span class="lb">{m.db_prop_duplicate()}</span>
								</button>
								<button type="button" class="pb danger" onclick={remove}>
									<Trash2 size={14} aria-hidden="true" /><span class="lb">{m.db_prop_delete()}</span>
								</button>
							{/if}
						</div>
					{/if}
				{/if}
			</div>
		{/if}
	</PopoverContent>
</Popover>

{#snippet rollupSettings(f: Field)}
	{#if relationsHere.length === 0}
		<p class="hint" data-rollup-hint>{m.db_rollup_no_relation()}</p>
	{:else}
		<label class="row">
			<span class="lb">{m.db_rollup_relation()}</span>
			<select
				class="sel"
				disabled={edit === null}
				value={rollupRelation?.id ?? ''}
				onchange={(event) => setRollupRelation(event.currentTarget.value)}
				data-rollup-relation
			>
				{#if rollupRelation === undefined}<option value="">{m.db_rollup_pick()}</option>{/if}
				{#each relationsHere as p (p.id)}
					<option value={p.id}>{fieldName(p)}</option>
				{/each}
			</select>
		</label>
		{#if rollupRelation !== undefined}
			<label class="row">
				<span class="lb">{m.db_rollup_of()}</span>
				<select
					class="sel"
					disabled={edit === null || rollupRead === undefined}
					value={rollupOf?.id ?? ''}
					onchange={(event) => setRollupOf(event.currentTarget.value)}
					data-rollup-of
				>
					{#if rollupOf === undefined}<option value="">{rollupRead === undefined ? '…' : m.db_rollup_pick()}</option>{/if}
					{#if rollupOf !== undefined && rollupRead?.relational.has(rollupOf.id) === true}
						<option value={rollupOf.id}>{fieldName(rollupOf)}</option>
					{/if}
					{#each rollupOffered as p (p.id)}
						<option value={p.id}>{fieldName(p)}</option>
					{/each}
				</select>
			</label>
		{/if}
		<label class="row">
			<span class="lb">{m.db_rollup_calc()}</span>
			<select
				class="sel"
				disabled={edit === null || rollupOf === undefined}
				value={rollupCalc}
				onchange={(event) => edit?.setRollup(f.id, { rollup: event.currentTarget.value as RollupCalc })}
				data-rollup-calc
			>
				{#each rollupCalcsShown as c (c)}
					<option value={c}>{rollupCalcLabel(c)}</option>
				{/each}
			</select>
		</label>
		{#if edit !== null && f.type === 'number' && !rollupCalc.startsWith('percent')}
			<label class="row">
				<span class="lb">{m.db_prop_format()}</span>
				<select
					class="sel"
					value={f.format ?? 'plain'}
					onchange={(event) => {
						const v = event.currentTarget.value;
						edit?.setFormat(f.id, NUMBER_FORMATS.includes(v as NumberFormat) ? (v as NumberFormat) : null);
					}}
				>
					{#each ['plain', ...NUMBER_FORMATS] as const as one (one)}
						<option value={one}>{FORMAT_WORDS[one]()}</option>
					{/each}
				</select>
			</label>
		{/if}
	{/if}
{/snippet}

{#snippet optionRow(o: Option, group: StatusGroup | undefined)}
	<button type="button" class="pb" aria-label={m.db_option_edit_named({ name: o.name })} onclick={() => (panel = { option: o.id })}>
		<OptionPill name={o.name} color={o.color} {group} /><span class="lb"></span><ChevronRight size={14} aria-hidden="true" />
	</button>
{/snippet}

<style>
	/* offidia's property menu (db-popovers.css `.property-pop`, `.ppop`). */
	.pm {
		display: flex;
		flex-direction: column;
		width: min(280px, calc(100vw - 16px));
		max-height: min(75vh, 560px);
		overflow: auto;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 6px;
		font-size: 14px;
		color: var(--fg);
	}

	.pm.wide {
		width: min(360px, calc(100vw - 16px));
	}

	.expr {
		min-width: 0;
		max-width: 50%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
	}

	.top {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-bottom: 4px;
	}

	.ti {
		display: grid;
		place-items: center;
		flex: none;
		width: 28px;
		height: 28px;
		color: var(--muted);
	}

	.hd {
		flex: 1;
		font-weight: 600;
		padding: 4px 0;
	}

	.name {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 14px;
		padding: 5px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		color: var(--fg);
		outline: none;
	}

	.name:focus-visible {
		border-color: var(--accent);
	}

	.sec {
		padding: 8px 6px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.gh {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 4px 0 2px 6px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.list,
	.opts,
	.acts {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.acts {
		border-top: 1px solid var(--line);
		margin-top: 6px;
		padding-top: 4px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 2px 6px;
	}

	.hint {
		margin: 2px 6px 4px;
		font-size: 13px;
		color: var(--muted);
	}

	.sel,
	.num {
		font: inherit;
		font-size: 13px;
		min-height: 26px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
	}

	.num {
		width: 80px;
	}

	.pb {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		border: 0;
		background: none;
		text-align: left;
		padding: 4px 6px;
		border-radius: 5px;
		cursor: pointer;
		font: inherit;
		font-size: 14px;
		color: var(--fg);
	}

	.pb:hover {
		background: var(--hover);
	}

	.pb.danger {
		color: var(--danger);
	}

	.lb {
		flex: 1;
	}

	.val {
		color: var(--muted);
	}

	a.link {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: var(--fg);
		text-decoration: underline;
		text-decoration-color: var(--line);
		text-underline-offset: 2px;
	}

	.ib {
		display: grid;
		place-items: center;
		flex: none;
		width: 26px;
		height: 26px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.ib:hover {
		background: var(--hover);
	}

	.pb:focus-visible,
	.ib:focus-visible,
	.sel:focus-visible,
	.num:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
</style>
