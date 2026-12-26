<!--
	The filter of a view as a member edits it (offidia's `openFilterPop` over `filterListEl`): conditions, each a property,
	an operator and a value by the operator's family (an option's pill, a member, a status's group, a number, a day typed
	in words, picked in the calendar or named relative to today, a text), joined by `and` or `or` once a group holds two;
	*Add filter*, *Add filter group* (three deep, the top counted), duplicate and delete on each, *Delete all filters*. A
	property chosen anew keeps the operator and the value where they still fit (`retarget`). Every change calls `onchange`
	with the whole filter, null once nothing is left: the owner keeps it as the member's own (D-054). A text is handed on
	as it is typed; a number or a day once it reads as one, the field saying what is wrong otherwise. A relation's row is
	picked from the related rows as its picker lists them: found by title, the first 100 with how many more (`related`,
	read by the owner). The body alone: the owner places it in its popover.
-->
<script lang="ts">
	import { CalendarDays, Copy, Plus, Trash2, X } from '@lucide/svelte';

	import { localDay } from '#lib/editor/date-words';
	import * as m from '#lib/paraglide/messages.js';
	import Calendar from '#lib/ui/Calendar.svelte';
	import { DATE_RELATIVE, NO_VALUE, OPERATORS, conditionDay, opKind } from '../filter';
	import { parseValue, typedNumber, typedRowNumber } from '../values';
	import { FILTER_CONDITIONS_MAX, STATUS_GROUPS, fieldMap, isFilter } from '../types';
	import type { Condition, Database, Field, Filter, ReadWords } from '../types';
	import {
		addCondition,
		addGroup,
		canNest,
		countConditions,
		duplicateNode,
		removeNode,
		retarget,
		setCondition,
		setJoin,
		valueText
	} from './filter-edit';
	import type { Path } from './filter-edit';
	import { relatedFound } from './cell-ask';
	import type { RelatedPick } from './cell-ask';
	import { fieldName, operatorLabel, relativeLabel, statusGroupLabel } from './labels';
	import OptionPill from './OptionPill.svelte';

	let {
		filter,
		database,
		words,
		members,
		related = null,
		onchange
	}: {
		filter: Filter | null;
		database: Database;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		/** A relation's rows to pick from, read by the owner; absent: none. */
		related?: RelatedPick | null;
		onchange: (filter: Filter | null) => void;
	} = $props();

	const id = $props.id();
	const fields = $derived(fieldMap(database));
	// a button holds nothing to compare (D-071)
	const fieldList = $derived([...fields.values()].filter((f) => f.type !== 'button'));
	const full = $derived(countConditions(filter) >= FILTER_CONDITIONS_MAX);
	/** The condition whose list of values, or calendar, stands open: its path joined. */
	let listOpen = $state<string | null>(null);
	let calendarOpen = $state<string | null>(null);
	/** What finds a related row in the list open. */
	let relQuery = $state('');
	/** The conditions whose typed number or day reads as none. */
	let wrong = $state<ReadonlySet<string>>(new Set());

	const keyOf = (path: Path): string => path.join('.');
	const PEOPLE = new Set(['person', 'created_by', 'edited_by']);

	function markWrong(path: Path, is: boolean): void {
		const next = new Set(wrong);
		if (is) next.add(keyOf(path));
		else next.delete(keyOf(path));
		wrong = next;
	}

	function put(next: Filter | null): void {
		onchange(next);
	}

	/** A change of which nodes stand: what is remembered by path names other nodes after it. */
	function reshape(next: Filter | null): void {
		wrong = new Set();
		listOpen = null;
		calendarOpen = null;
		onchange(next);
	}

	function update(path: Path, c: Condition): void {
		if (filter !== null) put(setCondition(filter, path, c));
	}

	function withValue(c: Condition, value: string | number | undefined): Condition {
		return value === undefined || value === '' ? { prop: c.prop, is: c.is } : { prop: c.prop, is: c.is, value };
	}

	function pickField(path: Path, c: Condition, propId: string): void {
		const to = fields.get(propId);
		if (to === undefined) return;
		markWrong(path, false);
		update(path, retarget(c, fields.get(c.prop), to));
	}

	function pickOperator(path: Path, c: Condition, is: string): void {
		update(path, NO_VALUE.has(is) ? { prop: c.prop, is } : { ...c, is });
	}

	function typedNumberValue(path: Path, c: Condition, text: string): void {
		const t = text.trim();
		if (t === '') {
			markWrong(path, false);
			update(path, withValue(c, undefined));
			return;
		}
		const n = fields.get(c.prop)?.type === 'row_number' ? typedRowNumber(t) : typedNumber(t);
		markWrong(path, n === undefined);
		if (n !== undefined && n !== c.value) update(path, withValue(c, n));
	}

	function typedDayValue(path: Path, c: Condition, text: string): void {
		const t = text.trim();
		if (t === '') {
			markWrong(path, false);
			update(path, withValue(c, undefined));
			return;
		}
		const parsed = parseValue({ id: c.prop, name: '', type: 'date', options: [] }, t, words);
		const day = parsed === 'unreadable' || parsed.value === null || !('date' in parsed.value) ? undefined : parsed.value.date.slice(0, 10);
		markWrong(path, day === undefined);
		if (day !== undefined && day !== c.value) update(path, withValue(c, day));
	}

	function onFieldKeydown(event: KeyboardEvent, apply: (text: string) => void): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			apply((event.currentTarget as HTMLInputElement).value);
		}
	}

	/** The values a condition on `field` may pick from: a status's groups first, then its options or the members. */
	function choices(field: Field): Array<{ value: string; label: string; color?: string; group?: 'todo' | 'doing' | 'done'; pill: boolean }> {
		if (PEOPLE.has(field.type)) return members.map((one) => ({ value: one.id, label: words.member(one.id), pill: false }));
		const groups =
			field.type === 'status' ? STATUS_GROUPS.map((g) => ({ value: `g:${g}`, label: m.db_filter_group_of({ name: statusGroupLabel(g) }), pill: false })) : [];
		return [
			...groups,
			...field.options.map((o) => ({ value: o.id, label: o.name, color: o.color, group: field.type === 'status' ? (o.group ?? 'todo') : undefined, pill: true }))
		];
	}

	const isRelative = (value: unknown): boolean => typeof value === 'string' && Object.hasOwn(DATE_RELATIVE, value);
</script>

<div class="fpop" data-filter-popover role="group" aria-label={m.db_filter_label()}>
	{#if filter === null}
		<div class="pad faint">{m.db_filter_none()}</div>
	{/if}
	{@render group(filter ?? { op: 'and', items: [] }, [])}
	{#if filter !== null}
		<div class="acts">
			<button type="button" class="pb danger" onclick={() => reshape(null)}>
				<Trash2 size={14} aria-hidden="true" /><span>{m.db_filter_delete_all()}</span>
			</button>
		</div>
	{/if}
</div>

{#snippet group(g: Filter, path: Path)}
	<div class="flist" role={path.length === 0 ? undefined : 'group'} aria-label={path.length === 0 ? undefined : m.db_filter_group_label()}>
		{#each g.items as node, i}
			{@const at = [...path, i]}
			<div class="fnode" data-filter-node={keyOf(at)}>
				<span class="fj">
					{#if i === 0}
						{m.db_filter_where()}
					{:else if i === 1 && filter !== null}
						<select
							class="sel"
							aria-label={m.db_filter_join()}
							value={g.op}
							onchange={(event) => put(setJoin(filter as Filter, path, event.currentTarget.value === 'or' ? 'or' : 'and'))}
						>
							<option value="and">{m.db_filter_and()}</option>
							<option value="or">{m.db_filter_or()}</option>
						</select>
					{:else}
						{g.op === 'or' ? m.db_filter_or() : m.db_filter_and()}
					{/if}
				</span>
				{#if isFilter(node)}
					<div class="fgrp">{@render group(node, at)}</div>
				{:else}
					{@render condition(node, at)}
				{/if}
				<span class="tools">
					<button
						type="button"
						class="ib"
						disabled={full}
						title={m.db_filter_duplicate()}
						aria-label={m.db_filter_duplicate()}
						onclick={() => filter !== null && reshape(duplicateNode(filter, at))}><Copy size={14} aria-hidden="true" /></button
					>
					<button
						type="button"
						class="ib"
						title={m.db_filter_delete()}
						aria-label={m.db_filter_delete()}
						onclick={() => filter !== null && reshape(removeNode(filter, at))}><X size={14} aria-hidden="true" /></button
					>
				</span>
			</div>
		{/each}
		<div class="fadd">
			<button type="button" class="pb" disabled={full} title={full ? m.db_filter_full({ max: FILTER_CONDITIONS_MAX }) : undefined} onclick={() => put(addCondition(filter, path, database))}>
				<Plus size={14} aria-hidden="true" /><span>{m.db_filter_add()}</span>
			</button>
			{#if canNest(path)}
				<button type="button" class="pb" disabled={full} onclick={() => put(addGroup(filter, path, database))}>
					<Plus size={14} aria-hidden="true" /><span>{m.db_filter_add_group()}</span>
				</button>
			{/if}
		</div>
	</div>
{/snippet}

{#snippet condition(c: Condition, path: Path)}
	{@const field = fields.get(c.prop)}
	{@const key = keyOf(path)}
	{#if field === undefined}
		<div class="fcond faint">{m.db_filter_gone()}</div>
	{:else}
		{@const kind = opKind(field.type)}
		<div class="fcond">
			<select class="sel" aria-label={m.db_filter_property()} value={c.prop} onchange={(event) => pickField(path, c, event.currentTarget.value)}>
				{#each fieldList as f (f.id)}
					<option value={f.id}>{fieldName(f)}</option>
				{/each}
			</select>
			<select class="sel" aria-label={m.db_filter_operator()} value={c.is} onchange={(event) => pickOperator(path, c, event.currentTarget.value)}>
				{#each OPERATORS[kind] as is (is)}
					<option value={is}>{operatorLabel(field, is)}</option>
				{/each}
			</select>
			{#if !NO_VALUE.has(c.is)}
				{#if kind === 'option' || kind === 'multi'}
					{@const said = valueText(c, field, words)}
					{@const option = field.options.find((o) => o.id === c.value)}
					<button
						type="button"
						class="val"
						aria-expanded={listOpen === key}
						aria-controls={`${id}-v-${key}`}
						aria-label={`${m.db_filter_value()}: ${said === '' ? m.db_filter_choose() : said}`}
						onclick={() => (listOpen = listOpen === key ? null : key)}
					>
						{#if option !== undefined}
							<OptionPill name={option.name} color={option.color} group={field.type === 'status' ? (option.group ?? 'todo') : undefined} />
						{:else if said !== ''}
							<span>{said}</span>
						{:else}
							<span class="faint">{PEOPLE.has(field.type) ? m.db_filter_choose_person() : field.type === 'relation' ? m.db_filter_choose_row() : m.db_filter_choose_option()}</span>
						{/if}
					</button>
					{#if listOpen === key && field.type === 'relation'}
						{@const rows = related?.rows(field.target ?? '')}
						{@const found = rows === undefined ? null : relatedFound(rows, relQuery, words)}
						<div class="choices" id={`${id}-v-${key}`} role="radiogroup" aria-label={fieldName(field)} data-filter-related>
							<input class="fv" type="text" spellcheck="false" aria-label={m.db_relation_find()} placeholder={m.db_relation_find()} bind:value={relQuery} />
							{#if found === null}
								<div class="pad faint">{m.db_relation_reading()}</div>
							{:else}
								{#each found.rows as one (one.id)}
									<button
										type="button"
										class="pb"
										role="radio"
										aria-checked={c.value === one.id}
										onclick={() => {
											listOpen = null;
											relQuery = '';
											update(path, withValue(c, one.id));
										}}
									>
										<span class:faint={one.title === ''}>{one.title === '' ? words.untitled : one.title}</span>
									</button>
								{/each}
								{#if found.rows.length === 0}<div class="pad faint">{m.db_relation_none()}</div>{/if}
								{#if found.more > 0}<div class="pad faint">{m.db_relation_more({ n: found.more })}</div>{/if}
							{/if}
						</div>
					{:else if listOpen === key}
						<div class="choices" id={`${id}-v-${key}`} role="radiogroup" aria-label={fieldName(field)}>
							{#each choices(field) as one (one.value)}
								<button
									type="button"
									class="pb"
									role="radio"
									aria-checked={c.value === one.value}
									onclick={() => {
										listOpen = null;
										update(path, withValue(c, one.value));
									}}
								>
									{#if one.pill}<OptionPill name={one.label} color={one.color} group={one.group} />{:else}<span>{one.label}</span>{/if}
								</button>
							{/each}
						</div>
					{/if}
				{:else if kind === 'date'}
					{@const relative = isRelative(c.value)}
					<select
						class="sel"
						aria-label={m.db_filter_relative()}
						value={relative ? String(c.value) : ''}
						onchange={(event) => {
							const word = event.currentTarget.value;
							markWrong(path, false);
							update(path, withValue(c, word === '' ? (conditionDay(c.value, words.now) ?? localDay(words.now)) : word));
						}}
					>
						<option value="">{m.db_filter_exact()}</option>
						{#each Object.keys(DATE_RELATIVE) as word (word)}
							<option value={word}>{relativeLabel(word)}</option>
						{/each}
					</select>
					{#if !relative}
						<input
							class="fv"
							type="text"
							spellcheck="false"
							aria-label={m.db_date_field()}
							aria-invalid={wrong.has(key)}
							aria-describedby={wrong.has(key) ? `${id}-w-${key}` : undefined}
							placeholder={m.db_filter_value()}
							value={valueText(c, field, words)}
							onchange={(event) => typedDayValue(path, c, event.currentTarget.value)}
							onkeydown={(event) => onFieldKeydown(event, (text) => typedDayValue(path, c, text))}
						/>
						<button
							type="button"
							class="ib"
							aria-expanded={calendarOpen === key}
							title={m.db_filter_calendar()}
							aria-label={m.db_filter_calendar()}
							onclick={() => (calendarOpen = calendarOpen === key ? null : key)}><CalendarDays size={14} aria-hidden="true" /></button
						>
					{/if}
				{:else}
					<input
						class="fv"
						type="text"
						spellcheck="false"
						inputmode={kind === 'number' ? 'decimal' : undefined}
						aria-label={m.db_filter_value()}
						aria-invalid={wrong.has(key)}
						aria-describedby={wrong.has(key) ? `${id}-w-${key}` : undefined}
						placeholder={m.db_filter_value()}
						value={c.value === undefined ? '' : String(c.value)}
						oninput={kind === 'number' ? undefined : (event) => update(path, withValue(c, event.currentTarget.value))}
						onchange={kind === 'number' ? (event) => typedNumberValue(path, c, event.currentTarget.value) : undefined}
						onkeydown={kind === 'number' ? (event) => onFieldKeydown(event, (text) => typedNumberValue(path, c, text)) : undefined}
					/>
				{/if}
				{#if wrong.has(key)}
					<div class="wrong" id={`${id}-w-${key}`}>{kind === 'number' ? m.db_cell_number_bad() : m.db_date_bad()}</div>
				{/if}
				{#if kind === 'date' && calendarOpen === key && !isRelative(c.value)}
					<div class="cal">
						<Calendar
							day={conditionDay(c.value, words.now) ?? localDay(words.now)}
							locale={words.locale}
							onpick={(day) => {
								calendarOpen = null;
								markWrong(path, false);
								update(path, withValue(c, day));
							}}
						/>
					</div>
				{/if}
			{/if}
		</div>
	{/if}
{/snippet}

<style>
	/* offidia's filter popover (db-popovers.css `.fpop`, `.flist`, `.fnode`). */
	.fpop {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: min(520px, calc(100vw - 16px));
		max-width: calc(100vw - 16px);
		font-size: 14px;
		color: var(--fg);
	}

	.flist {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}

	.fnode {
		display: flex;
		align-items: flex-start;
		gap: 6px;
	}

	.fj {
		flex: none;
		width: 72px;
		padding-top: 5px;
		color: var(--muted);
		font-size: 13px;
	}

	.fj .sel {
		width: 100%;
	}

	.fgrp {
		flex: 1;
		min-width: 0;
		padding: 6px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: color-mix(in srgb, var(--fg) 3%, transparent);
	}

	.fcond {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
	}

	.sel,
	.fv,
	.val {
		font: inherit;
		font-size: 13px;
		min-height: 28px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
		max-width: 100%;
	}

	.fv {
		flex: 1;
		min-width: 90px;
	}

	.fv[aria-invalid='true'] {
		border-color: var(--danger);
	}

	.val {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		cursor: pointer;
		text-align: left;
	}

	.choices {
		flex-basis: 100%;
		display: flex;
		flex-direction: column;
		max-height: 200px;
		overflow: auto;
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 2px;
	}

	.choices .pb[aria-checked='true'] {
		background: var(--hover);
	}

	.cal {
		flex-basis: 100%;
	}

	.wrong {
		flex-basis: 100%;
		font-size: 12px;
		color: var(--danger);
	}

	.tools {
		display: inline-flex;
		flex: none;
		gap: 2px;
	}

	.ib {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		cursor: pointer;
	}

	.ib:hover:not(:disabled) {
		background: var(--hover);
		color: var(--fg);
	}

	.ib:disabled {
		color: var(--faint);
		cursor: default;
	}

	.fadd,
	.acts {
		display: flex;
		flex-wrap: wrap;
		gap: 2px;
	}

	.acts {
		border-top: 1px solid var(--line);
		margin-top: 4px;
		padding-top: 4px;
	}

	.pb {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 28px;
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

	.pb.danger {
		color: var(--danger);
	}

	.pb:focus-visible,
	.ib:focus-visible,
	.sel:focus-visible,
	.fv:focus-visible,
	.val:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.pad {
		padding: 4px 6px;
	}

	.faint {
		color: var(--faint);
	}
</style>
