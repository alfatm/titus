<!--
	A view's settings (offidia's `openViewSettings`): its name, its kind, the property it groups by (for a table, a list,
	a gallery and a board a second within it, D-072) and whether empty
	groups hide (for a calendar, the date property it lays its days by instead; the grouping stored stays stored; for a
	gallery, beside them, what its cards preview and their size; for a timeline, its date, its end, its scale and its table at the
	left, each property there or not beside it; for a feed, whether its cards show their pages' text; a form, which draws no rows,
	neither groups nor shows properties), every property shown or hidden in it and their order (dragged by the grip or moved by ↑/↓ on it),
	duplicate, delete (not the last view), and the CSV export and import when the owner offers them. Its *Sub-items*
	(D-064) turn them on with a new pair or over a relation standing, say the pair, choose how this view shows them,
	open or fold all of them in a view that nests, add *Progress*, and turn them off keeping or deleting the pair. Its
	*Dependencies* (D-065) are turned on and off the same way, and hold the plan's settings (how what waits moves, weekends,
	the date it moves) and, on a timeline, whether its arrows show. A chart shows its own settings in place of the
	grouping and the properties, which it has no use for (D-066). Everything here is shared at once
	(D-054): each change is one edit of the database (`DatabaseEdit`), the name when Enter is pressed or the focus leaves
	it. On a locked database (`edit: null`) only what writes nothing is shown. The view follows the database: once it is
	gone the menu closes. *Layout of rows' pages* asks the owner for its dialog (D-070), where the database may be changed.
-->
<script lang="ts">
	import { ChevronsDownUp, ChevronsUpDown, Copy, Download, GripVertical, LayoutTemplate, Percent, Trash2, Upload } from '@lucide/svelte';
	import { tick, untrack } from 'svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';

	import * as m from '#lib/paraglide/messages.js';
	import type { DatabaseEdit } from '../edit';
	import { GROUPED_TYPES, TWO_LEVELS } from '../group';
	import type { Group } from '../group';
	import { CARD_SIZES, NO_COVER, TIMELINE_SCALES, TITLE, VIEW_KINDS, fieldMap } from '../types';
	import type { CardSize, Database, TimelineScale, View } from '../types';
	import { childrenProperty, doneField, parentCandidates, parentProperty, progressOf } from '../sub-items';
	import { DEP_SHIFTS, blockedByCandidates, blockedByProperty, blockingProperty, depDates, depSettings } from '../dependencies';
	import type { DepShift } from '../dependencies';
	import ChartSettings from './chart/ChartSettings.svelte';
	import GroupSettings from './GroupSettings.svelte';
	import { dragRow } from './drag-order';
	import { fieldName, kindIcon, kindLabel, madeAs, typeIcon } from './labels';

	let {
		database,
		view: given,
		edit,
		anchor,
		onclose,
		ondeleted,
		oncsv,
		oncsvin,
		onopen,
		self,
		onopenall,
		ownViews,
		onlayout,
		groups = [],
		subgroups = []
	}: {
		database: Database;
		view: View;
		/** Null: a locked database. */
		edit: DatabaseEdit | null;
		anchor: HTMLElement;
		onclose: () => void;
		/** The view was deleted, under this name: the owner may offer its undo. */
		ondeleted?: (name: string) => void;
		/** *Export as CSV*, when the owner offers it. */
		oncsv?: () => void;
		/** *Import CSV…*, when the owner offers it. */
		oncsvin?: () => void;
		/** A view was made here (a copy): the owner may show it. */
		onopen?: (viewId: string) => void;
		/** The database's page id: what its sub-items' relation points at (D-064); absent, they are not offered. */
		self?: string;
		/** *Expand all* (true) and *Collapse all*, where the view nests. */
		onopenall?: (open: boolean) => void;
		/** The database's own views, whatever place this one is of: the date dependencies move when none is chosen is
		 * read from them (D-065); absent, from `database`'s. */
		ownViews?: readonly View[];
		/** *Layout of rows' pages* (D-070): the owner opens its dialog; absent, not offered. */
		onlayout?: () => void;
		/** Every group of the rows the member sees, hidden and empty ones too, with their counts (D-072). */
		groups?: readonly Group[];
		/** The same of the groups within groups. */
		subgroups?: readonly Group[];
	} = $props();

	const id = $props.id();
	const view = $derived(database.views.find((v) => v.id === given.id));
	const fields = $derived(fieldMap(database));
	const grouped = $derived(database.properties.filter((p) => GROUPED_TYPES.has(p.type)));
	const dates = $derived(database.properties.filter((p) => p.type === 'date'));
	const files = $derived(database.properties.filter((p) => p.type === 'files'));
	/** A card size picked: one of `CARD_SIZES`, null for medium. */
	const sizeOf = (value: string): CardSize | null => CARD_SIZES.find((size) => size === value) ?? null;
	/** A timeline's scales as its settings offer them, month stored as none (D-063). */
	const SCALE_CHOICES: ReadonlyArray<{ value: string; label: () => string }> = [
		{ value: 'day', label: m.db_tl_scale_day },
		{ value: 'week', label: m.db_tl_scale_week },
		{ value: '', label: m.db_tl_scale_month },
		{ value: 'quarter', label: m.db_tl_scale_quarter },
		{ value: 'year', label: m.db_tl_scale_year }
	];
	/** A scale picked: one of `TIMELINE_SCALES`, null for month. */
	const scaleOf = (value: string): TimelineScale | null => TIMELINE_SCALES.find((one) => one === value) ?? null;
	let nameEl = $state<HTMLInputElement | null | undefined>(undefined);
	let list = $state<HTMLDivElement | undefined>(undefined);
	let closed = false;
	let dirty = false;

	function shut(): void {
		if (closed) return;
		closed = true;
		onclose();
	}

	$effect(() => {
		if (view === undefined) shut();
	});

	let seeded: HTMLInputElement | null = null;
	$effect(() => {
		const el = nameEl;
		if (el === undefined || el === null || el === seeded) return;
		seeded = el;
		el.value = untrack(() => view?.name ?? '');
		el.focus();
		el.select();
	});

	const nameOf = (v: View): string => (v.name.trim() === '' ? kindLabel(v.kind) : v.name);

	// ---- Sub-items (D-064) ----

	const parent = $derived(self === undefined ? undefined : parentProperty(database, self));
	const children = $derived(parent === undefined ? undefined : childrenProperty(database, parent));
	const candidates = $derived(self === undefined ? [] : parentCandidates(database, self));
	const progress = $derived(children === undefined ? undefined : progressOf(database, children.id));
	/** The relation sub-items are turned on over: '' a new pair. */
	let subFrom = $state('');

	function turnOn(): void {
		if (edit === null || self === undefined) return;
		const standing = candidates.find((p) => p.id === subFrom);
		if (standing !== undefined) edit.useAsParent(self, standing.id);
		else edit.turnOnSubItems(self, { parent: m.db_sub_parent_name(), children: m.db_sub_children_name() });
	}

	function turnOff(drop: boolean): void {
		if (edit === null || self === undefined) return;
		const names = edit.turnOffSubItems(self, drop);
		if (names !== null && names.length > 0) ondeleted?.(names.join(', '));
	}

	function addProgress(): void {
		if (edit === null || self === undefined) return;
		edit.addProgress(self, { progress: m.db_sub_progress_name(), done: m.db_sub_done_name() });
	}

	// ---- Dependencies (D-065) ----

	const blockedBy = $derived(self === undefined ? undefined : blockedByProperty(database, self));
	const blocking = $derived(blockedBy === undefined ? undefined : blockingProperty(database, blockedBy));
	const depCandidates = $derived(self === undefined ? [] : blockedByCandidates(database, self));
	const plan = $derived(blockedBy === undefined ? undefined : depSettings(blockedBy));
	/** The date the plan moves while none is chosen: read from the database's own views. */
	const autoDate = $derived(depDates(database, { shift: 'overlap', weekends: false }, ownViews ?? database.views)?.field);
	const saysDone = $derived(doneField(database) !== undefined);
	/** The relation dependencies are turned on over: '' a new pair. */
	let depFrom = $state('');

	function depsOn(): void {
		if (edit === null || self === undefined) return;
		const standing = depCandidates.find((p) => p.id === depFrom);
		if (standing !== undefined) edit.useAsBlockedBy(self, standing.id);
		else edit.turnOnDependencies(self, { blockedBy: m.db_dep_blocked_name(), blocking: m.db_dep_blocking_name() });
	}

	function depsOff(drop: boolean): void {
		if (edit === null || self === undefined) return;
		const names = edit.turnOffDependencies(self, drop);
		if (names !== null && names.length > 0) ondeleted?.(names.join(', '));
	}

	const shiftLabel = (shift: DepShift): string => (shift === 'gap' ? m.db_dep_shift_gap() : shift === 'none' ? m.db_dep_shift_none() : m.db_dep_shift_overlap());
	const shiftOf = (value: string): DepShift => DEP_SHIFTS.find((one) => one === value) ?? 'overlap';
	const autoLabel = $derived(autoDate === undefined ? m.db_dep_dates_auto_none() : m.db_dep_dates_auto({ name: fieldName(autoDate) }));
	const datesLabel = $derived.by(() => {
		const named = plan?.dates === undefined ? undefined : dates.find((p) => p.id === plan?.dates);
		return named === undefined ? autoLabel : fieldName(named);
	});

	const modeLabel = (mode: View['sub']): string => (mode === 'parents' ? m.db_sub_parents() : mode === 'flat' ? m.db_sub_flat() : m.db_sub_nested());

	function rename(): void {
		if (view === undefined || edit === null || !nameEl || !dirty) return;
		dirty = false;
		const name = nameEl.value.trim();
		if (name !== view.name) edit.renameView(view.id, name);
	}

	function onNameKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			rename();
		}
	}

	const rows = (): HTMLElement[] => [...(list?.querySelectorAll<HTMLElement>('[data-column-row]') ?? [])];

	/** Column `from` placed at index `to` among the others. */
	function place(from: number, to: number): void {
		if (view === undefined || edit === null) return;
		const order = view.columns.map((c) => c.prop);
		const prop = order[from];
		if (prop === undefined) return;
		const others = order.filter((_, i) => i !== from);
		edit.moveColumn(view.id, prop, to <= 0 ? null : (others[to - 1] ?? null));
	}

	async function onGripKeydown(event: KeyboardEvent, i: number): Promise<void> {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		const to = i + (event.key === 'ArrowUp' ? -1 : 1);
		if (view === undefined || to < 0 || to >= view.columns.length) return;
		place(i, to);
		await tick();
		rows()[to]?.querySelector<HTMLElement>('.grip')?.focus();
	}

	function duplicate(): void {
		if (view === undefined || edit === null) return;
		const made = edit.duplicateView(view.id, m.db_copy_of({ name: nameOf(view) }));
		shut();
		if (made !== null) onopen?.(made);
	}

	function remove(): void {
		if (view === undefined || edit === null || database.views.length <= 1) return;
		const name = nameOf(view);
		if (edit.deleteView(view.id)) ondeleted?.(name);
		shut();
	}
</script>

<Popover
	bind:open={() => true, () => {}}
	onOpenChange={(next) => {
		if (next) return;
		rename();
		shut();
	}}
>
	<PopoverContent class="db-pop" {anchor} side="bottom" align="start" sideOffset={4} aria-label={m.db_view_settings()}>
		{#if view !== undefined}
			{@const Kind = kindIcon(view.kind)}
			<div class="vm" data-view-menu>
				<div class="top">
					<span class="ti"><Kind size={15} aria-hidden="true" /></span>
					{#if edit !== null}
						<input
							bind:this={nameEl}
							class="name"
							type="text"
							spellcheck="false"
							maxlength="200"
							aria-label={m.db_view_name()}
							placeholder={kindLabel(view.kind)}
							oninput={() => (dirty = true)}
							onkeydown={onNameKeydown}
							onblur={rename}
						/>
					{:else}
						<span class="hd">{nameOf(view)}</span>
					{/if}
				</div>
				{#if edit !== null}
					<div class="sec" id={`${id}-kind`}>{m.db_view_kind()}</div>
					<div class="kinds" role="radiogroup" aria-labelledby={`${id}-kind`}>
						{#each VIEW_KINDS as kind (kind)}
							{@const Icon = kindIcon(kind)}
							<button type="button" class="kind" role="radio" aria-checked={view.kind === kind} onclick={() => edit?.setKind(given.id, kind)}>
								<Icon size={16} aria-hidden="true" /><span>{kindLabel(kind)}</span>
							</button>
						{/each}
					</div>
					{#if view.kind === 'gallery'}
						<label class="row">
							<span class="lb">{m.db_view_card_preview()}</span>
							<select class="sel" value={view.cover ?? ''} onchange={(event) => edit?.setCover(given.id, event.currentTarget.value === '' ? null : event.currentTarget.value)} data-card-preview>
								<option value="">{m.db_view_cover_page()}</option>
								{#each files as p (p.id)}
									<option value={p.id}>{fieldName(p)}</option>
								{/each}
								<option value={NO_COVER}>{m.db_view_cover_none()}</option>
							</select>
						</label>
						<label class="row">
							<span class="lb">{m.db_view_card_size()}</span>
							<select class="sel" value={view.card ?? ''} onchange={(event) => edit?.setCard(given.id, sizeOf(event.currentTarget.value))} data-card-size>
								<option value="small">{m.db_view_card_small()}</option>
								<option value="">{m.db_view_card_medium()}</option>
								<option value="large">{m.db_view_card_large()}</option>
							</select>
						</label>
					{/if}
					{#if view.kind === 'feed'}
						<label class="row">
							<input type="checkbox" checked={view.noBody !== true} onchange={(event) => edit?.setNoBody(given.id, !event.currentTarget.checked)} data-feed-body />
							<span class="lb">{m.db_view_feed_body()}</span>
						</label>
					{/if}
					{#if view.kind === 'timeline'}
						<label class="row">
							<span class="lb">{m.db_view_timeline_by()}</span>
							<select class="sel" value={view.date ?? ''} disabled={dates.length === 0} onchange={(event) => edit?.setDate(given.id, event.currentTarget.value)} data-timeline-by>
								{#if dates.length === 0}
									<option value="">{m.db_view_calendar_none()}</option>
								{/if}
								{#each dates as p (p.id)}
									<option value={p.id}>{fieldName(p)}</option>
								{/each}
							</select>
						</label>
						<label class="row">
							<span class="lb">{m.db_view_timeline_end()}</span>
							<select class="sel" value={view.dateEnd ?? ''} onchange={(event) => edit?.setDateEnd(given.id, event.currentTarget.value === '' ? null : event.currentTarget.value)} data-timeline-end>
								<option value="">{m.db_view_timeline_end_none()}</option>
								{#each dates.filter((p) => p.id !== view.date) as p (p.id)}
									<option value={p.id}>{fieldName(p)}</option>
								{/each}
							</select>
						</label>
						<label class="row">
							<span class="lb">{m.db_tl_scale()}</span>
							<select class="sel" value={view.scale ?? ''} onchange={(event) => edit?.setScale(given.id, scaleOf(event.currentTarget.value))} data-timeline-scale>
								{#each SCALE_CHOICES as one (one.value)}
									<option value={one.value}>{one.label()}</option>
								{/each}
							</select>
						</label>
						<label class="row">
							<input type="checkbox" checked={view.noSide !== true} onchange={(event) => edit?.setSideShown(given.id, event.currentTarget.checked)} data-timeline-side />
							<span class="lb">{m.db_view_timeline_side()}</span>
						</label>
					{/if}
					{#if view.kind === 'chart'}
						<ChartSettings {database} {view} {edit} />
					{:else if view.kind === 'calendar'}
						<label class="row">
							<span class="lb">{m.db_view_calendar_by()}</span>
							<select class="sel" value={view.date ?? ''} disabled={dates.length === 0} onchange={(event) => edit?.setDate(given.id, event.currentTarget.value)} data-calendar-by>
								{#if dates.length === 0}
									<option value="">{m.db_view_calendar_none()}</option>
								{/if}
								{#each dates as p (p.id)}
									<option value={p.id}>{fieldName(p)}</option>
								{/each}
							</select>
						</label>
					{:else if view.kind !== 'form'}
						<!-- a form draws no rows: no grouping and no columns (D-067) -->
						<label class="row">
							<span class="lb">{m.db_view_group()}</span>
							<select class="sel" value={view.group ?? ''} onchange={(event) => edit?.setGroup(given.id, event.currentTarget.value === '' ? null : event.currentTarget.value)}>
								<option value="">{m.db_view_group_none()}</option>
								{#each grouped as p (p.id)}
									<option value={p.id}>{fieldName(p)}</option>
								{/each}
							</select>
						</label>
						{#if view.group !== undefined}
							{@const groupField = fields.get(view.group)}
							{#if groupField !== undefined && edit !== null}
								<!-- how the groups are made (D-072) -->
								<GroupSettings viewId={given.id} field={groupField} settings={view.grouping} {edit} {groups} />
							{/if}
							{#if TWO_LEVELS.has(view.kind)}
								<!-- groups within groups (D-072): any property grouped by but the first's -->
								<label class="row">
									<span class="lb">{m.db_view_subgroup()}</span>
									<select
										class="sel"
										value={view.subgroup ?? ''}
										onchange={(event) => edit?.setSubgroup(given.id, event.currentTarget.value === '' ? null : event.currentTarget.value)}
										data-subgroup
									>
										<option value="">{m.db_view_group_none()}</option>
										{#each grouped.filter((p) => p.id !== view.group) as p (p.id)}
											<option value={p.id}>{fieldName(p)}</option>
										{/each}
									</select>
								</label>
								{@const subField = view.subgroup === undefined ? undefined : fields.get(view.subgroup)}
								{#if subField !== undefined && edit !== null}
									<GroupSettings viewId={given.id} field={subField} settings={view.subgrouping} {edit} groups={subgroups} level="subgroup" />
								{/if}
							{/if}
							<label class="row">
								<input type="checkbox" checked={view.hideEmpty} onchange={(event) => edit?.setHideEmpty(given.id, event.currentTarget.checked)} data-hide-empty />
								<span class="lb">{m.db_view_hide_empty()}</span>
							</label>
						{/if}
					{/if}
					{#if view.kind !== 'chart' && view.kind !== 'form'}
					<div class="sec" id={`${id}-props`}>{m.db_view_properties()}</div>
					<div class="cols" role="group" aria-labelledby={`${id}-props`} bind:this={list}>
						{#each view.columns as column, i (column.prop)}
							{@const field = fields.get(column.prop)}
							{#if field !== undefined}
								{@const Icon = typeIcon(madeAs(field))}
								<div class="col" data-column-row>
									<button
										type="button"
										class="ib grip"
										title={m.db_order_drag()}
										aria-label={m.db_view_move({ name: fieldName(field) })}
										aria-keyshortcuts="ArrowUp ArrowDown"
										onpointerdown={(event) => dragRow(event, i, rows, place)}
										onkeydown={(event) => void onGripKeydown(event, i)}><GripVertical size={14} aria-hidden="true" /></button
									>
									<label class="ptog">
										<input
											type="checkbox"
											checked={!column.hidden}
											disabled={column.prop === TITLE}
											onchange={(event) => edit?.setHidden(given.id, column.prop, !event.currentTarget.checked)}
										/>
										<Icon size={14} aria-hidden="true" />
										<span class="lb">{fieldName(field)}</span>
									</label>
									{#if view.kind === 'timeline' && view.noSide !== true}
										<input
											type="checkbox"
											class="side-col"
											checked={column.prop === TITLE || column.side === true}
											disabled={column.prop === TITLE}
											aria-label={m.db_view_timeline_side_col({ name: fieldName(field) })}
											title={m.db_view_timeline_side_col({ name: fieldName(field) })}
											onchange={(event) => edit?.setSideColumn(given.id, column.prop, event.currentTarget.checked)}
											data-side-col={column.prop}
										/>
									{/if}
								</div>
							{/if}
						{/each}
					</div>
					{/if}
				{/if}
				{#if self !== undefined && (edit !== null || parent !== undefined)}
					<div class="sec" id={`${id}-sub`}>{m.db_sub_title()}</div>
					<div class="subs" role="group" aria-labelledby={`${id}-sub`} data-sub-settings>
						{#if parent === undefined}
							<p class="note">{m.db_sub_about()}</p>
							{#if candidates.length > 0}
								<label class="row">
									<span class="lb">{m.db_sub_parent_prop()}</span>
									<select class="sel" bind:value={subFrom} data-sub-from>
										<option value="">{m.db_sub_new_pair()}</option>
										{#each candidates as p (p.id)}
											<option value={p.id}>{fieldName(p)}</option>
										{/each}
									</select>
								</label>
							{/if}
							<button type="button" class="pb" onclick={turnOn} data-sub-on><span class="lb">{m.db_sub_turn_on()}</span></button>
						{:else}
							<p class="note" data-sub-pair>
								{children === undefined
									? m.db_sub_props_one({ parent: fieldName(parent) })
									: m.db_sub_props({ parent: fieldName(parent), children: fieldName(children) })}
							</p>
							{#if edit !== null}
								<label class="row">
									<span class="lb">{m.db_sub_mode()}</span>
									<select
										class="sel"
										value={view.sub ?? ''}
										onchange={(event) => {
											const v = event.currentTarget.value;
											edit?.setSub(given.id, v === 'parents' || v === 'flat' ? v : null);
										}}
										data-sub-mode
									>
										<option value="">{m.db_sub_nested()}</option>
										<option value="parents">{m.db_sub_parents()}</option>
										<option value="flat">{m.db_sub_flat()}</option>
									</select>
								</label>
							{:else}
								<p class="note">{m.db_sub_mode()}: {modeLabel(view.sub)}</p>
							{/if}
							{#if view.sub === undefined && view.kind !== 'table' && view.kind !== 'list' && view.kind !== 'timeline'}
								<p class="note">{m.db_sub_layout()}</p>
							{/if}
							{#if onopenall !== undefined}
								<div class="pair">
									<button type="button" class="pb" onclick={() => onopenall?.(true)} data-sub-expand>
										<ChevronsUpDown size={14} aria-hidden="true" /><span class="lb">{m.db_sub_expand_all()}</span>
									</button>
									<button type="button" class="pb" onclick={() => onopenall?.(false)} data-sub-collapse>
										<ChevronsDownUp size={14} aria-hidden="true" /><span class="lb">{m.db_sub_collapse_all()}</span>
									</button>
								</div>
							{/if}
							{#if edit !== null && children !== undefined && progress === undefined}
								<button type="button" class="pb" onclick={addProgress} data-sub-progress>
									<Percent size={14} aria-hidden="true" /><span class="lb">{m.db_sub_progress_add()}</span>
								</button>
							{/if}
							{#if edit !== null}
								<button type="button" class="pb" onclick={() => turnOff(false)} data-sub-off><span class="lb">{m.db_sub_off_keep()}</span></button>
								<button type="button" class="pb danger" onclick={() => turnOff(true)} data-sub-drop>
									<Trash2 size={14} aria-hidden="true" /><span class="lb">{m.db_sub_off_drop()}</span>
								</button>
							{/if}
						{/if}
					</div>
				{/if}
				{#if self !== undefined && (edit !== null || blockedBy !== undefined)}
					<div class="sec" id={`${id}-dep`}>{m.db_dep_title()}</div>
					<div class="subs" role="group" aria-labelledby={`${id}-dep`} data-dep-settings>
						{#if blockedBy === undefined}
							<p class="note">{m.db_dep_about()}</p>
							{#if depCandidates.length > 0}
								<label class="row">
									<span class="lb">{m.db_dep_prop()}</span>
									<select class="sel" bind:value={depFrom} data-dep-from>
										<option value="">{m.db_dep_new_pair()}</option>
										{#each depCandidates as p (p.id)}
											<option value={p.id}>{fieldName(p)}</option>
										{/each}
									</select>
								</label>
							{/if}
							<button type="button" class="pb" onclick={depsOn} data-dep-on><span class="lb">{m.db_dep_turn_on()}</span></button>
						{:else if plan !== undefined}
							<p class="note" data-dep-pair>
								{blocking === undefined
									? m.db_dep_props_one({ blockedBy: fieldName(blockedBy) })
									: m.db_dep_props({ blockedBy: fieldName(blockedBy), blocking: fieldName(blocking) })}
							</p>
							{#if edit !== null}
								<label class="row">
									<span class="lb">{m.db_dep_shift()}</span>
									<select class="sel" value={plan.shift} onchange={(event) => self !== undefined && edit?.setDependencies(self, { shift: shiftOf(event.currentTarget.value) })} data-dep-shift>
										{#each DEP_SHIFTS as one (one)}
											<option value={one}>{shiftLabel(one)}</option>
										{/each}
									</select>
								</label>
								<label class="row">
									<input type="checkbox" checked={plan.weekends} onchange={(event) => self !== undefined && edit?.setDependencies(self, { weekends: event.currentTarget.checked })} data-dep-weekends />
									<span class="lb">{m.db_dep_weekends()}</span>
								</label>
								<label class="row">
									<span class="lb">{m.db_dep_dates()}</span>
									<select
										class="sel"
										value={dates.some((p) => p.id === plan?.dates) ? plan.dates : ''}
										onchange={(event) => self !== undefined && edit?.setDependencies(self, { dates: event.currentTarget.value === '' ? null : event.currentTarget.value })}
										data-dep-dates
									>
										<option value="">{autoLabel}</option>
										{#each dates as p (p.id)}
											<option value={p.id}>{fieldName(p)}</option>
										{/each}
									</select>
								</label>
							{:else}
								<p class="note">{m.db_dep_shift()}: {shiftLabel(plan.shift)}</p>
								{#if plan.weekends}<p class="note">{m.db_dep_weekends()}</p>{/if}
								<p class="note">{m.db_dep_dates()}: {datesLabel}</p>
							{/if}
							{#if view.kind === 'timeline'}
								<label class="row">
									<input
										type="checkbox"
										checked={view.noDeps !== true}
										disabled={edit === null}
										onchange={(event) => edit?.setArrows(given.id, event.currentTarget.checked)}
										data-dep-arrows
									/>
									<span class="lb">{m.db_dep_arrows()}</span>
								</label>
							{/if}
							<p class="note">{m.db_dep_hint()}{saysDone ? '' : ` ${m.db_dep_no_done()}`}</p>
							{#if edit !== null}
								<button type="button" class="pb" onclick={() => depsOff(false)} data-dep-off><span class="lb">{m.db_dep_off_keep()}</span></button>
								<button type="button" class="pb danger" onclick={() => depsOff(true)} data-dep-drop>
									<Trash2 size={14} aria-hidden="true" /><span class="lb">{m.db_dep_off_drop()}</span>
								</button>
							{/if}
						{/if}
					</div>
				{/if}
				<div class="acts">
					{#if edit !== null}
						<button type="button" class="pb" onclick={duplicate}>
							<Copy size={14} aria-hidden="true" /><span class="lb">{m.db_view_duplicate()}</span>
						</button>
						<button
							type="button"
							class="pb danger"
							disabled={database.views.length <= 1}
							title={database.views.length <= 1 ? m.db_view_last() : undefined}
							onclick={remove}
						>
							<Trash2 size={14} aria-hidden="true" /><span class="lb">{m.db_view_delete()}</span>
						</button>
					{/if}
					{#if edit !== null && onlayout !== undefined}
						<button
							type="button"
							class="pb"
							onclick={() => {
								shut();
								onlayout?.();
							}}
							data-view-row-layout
						>
							<LayoutTemplate size={14} aria-hidden="true" /><span class="lb">{m.db_rl_title()}</span>
						</button>
					{/if}
					{#if oncsv !== undefined}
						<button
							type="button"
							class="pb"
							onclick={() => {
								shut();
								oncsv?.();
							}}
						>
							<Download size={14} aria-hidden="true" /><span class="lb">{m.db_view_csv()}</span>
						</button>
					{/if}
					{#if oncsvin !== undefined}
						<button
							type="button"
							class="pb"
							onclick={() => {
								shut();
								oncsvin?.();
							}}
						>
							<Upload size={14} aria-hidden="true" /><span class="lb">{m.db_view_csv_import()}</span>
						</button>
					{/if}
				</div>
			</div>
		{/if}
	</PopoverContent>
</Popover>

<style>
	/* offidia's view settings (db-popovers.css `.view-settings`, `.vpop`). */
	.vm {
		display: flex;
		flex-direction: column;
		width: min(300px, calc(100vw - 16px));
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

	.top {
		display: flex;
		align-items: center;
		gap: 6px;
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
		padding: 10px 6px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.kinds {
		display: grid;
		/* nine kinds, three across: four leave no room for the longest names of a language */
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 4px;
	}

	.kind {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 2px;
		padding: 6px 4px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: none;
		color: var(--fg);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.kind[aria-checked='true'] {
		border-color: var(--accent);
		color: var(--accent);
	}

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 2px 6px;
	}

	.sel {
		font: inherit;
		font-size: 13px;
		min-height: 26px;
		max-width: 160px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
	}

	.cols,
	.acts {
		display: flex;
		flex-direction: column;
		gap: 1px;
	}

	.col {
		display: flex;
		align-items: center;
		gap: 2px;
		border-radius: 5px;
	}

	.col:global(.dragging) {
		opacity: 0.5;
	}

	.col:global(.drop-before) {
		box-shadow: 0 -2px 0 var(--accent);
	}

	.col:global(.drop-after) {
		box-shadow: 0 2px 0 var(--accent);
	}

	.ptog {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 28px;
		padding: 2px 4px;
		cursor: pointer;
		color: var(--fg);
	}

	.acts {
		border-top: 1px solid var(--line);
		margin-top: 6px;
		padding-top: 4px;
	}

	.subs {
		display: flex;
		flex-direction: column;
	}

	.note {
		margin: 2px 8px 6px;
		color: var(--muted);
		font-size: 13px;
		line-height: 1.4;
	}

	.pair {
		display: flex;
	}

	.pair .pb {
		flex: 1;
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

	.pb:hover:not(:disabled) {
		background: var(--hover);
	}

	.pb:disabled {
		color: var(--faint);
		cursor: default;
	}

	.pb.danger:not(:disabled) {
		color: var(--danger);
	}

	.lb {
		flex: 1;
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
		cursor: grab;
		touch-action: none;
	}

	.ib:hover {
		background: var(--hover);
	}

	.pb:focus-visible,
	.ib:focus-visible,
	.kind:focus-visible,
	.sel:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
</style>
