<!--
	The automations of a database (D-069, offidia's `openAutomations` and `openAutoEdit`): a list, each with its switch,
	its name, its sentence *When … then …* or why it does nothing, *Edit* and *Delete* (said with *Undo* by the owner),
	then *+ New automation*. An automation's editor: its name; when it acts, a row added or a property changed, to a value
	for a status, a select or a checkbox; and each property it sets, with what: a value chosen in the editor its cell has,
	*Empty*, *Today* for a date, *Whoever acted* for a person. Each change is one edit of the database's document, at once;
	the name when Enter is pressed or the focus leaves it. The owner shows it only where the database may be changed.
-->
<script lang="ts">
	import { ArrowLeft, Pencil, Plus, Trash2, X, Zap } from '@lucide/svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';
	import { tick, untrack } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { toast } from '#lib/ui/toast.svelte';
	import { settable, triggers, triggersTo } from '../automations';
	import type { Automation, SetTo } from '../automations';
	import type { DatabaseEdit } from '../edit';
	import { fieldMap, fieldOf } from '../types';
	import type { Database, Field, ReadWords } from '../types';
	import { faultWords, propName, sentence, setWords } from './automation-words';
	import type { CellAsk } from './cell-ask';
	import CellEditor from './CellEditor.svelte';
	import { fieldName } from './labels';

	let {
		database,
		automations,
		edit,
		words,
		members,
		anchor,
		onclose,
		ondeleted
	}: {
		/** The database's properties as stored. */
		database: Database;
		automations: readonly Automation[];
		edit: DatabaseEdit;
		words: ReadWords;
		members: readonly { id: string; name: string }[];
		anchor: HTMLElement;
		onclose: () => void;
		/** An automation was deleted, under this name: the owner offers its undo. */
		ondeleted?: (name: string) => void;
	} = $props();

	const uid = $props.id();

	/** The automation whose editor shows; null: the list. */
	let editing = $state<string | null>(null);
	const current = $derived(editing === null ? undefined : automations.find((a) => a.id === editing));
	// deleted meanwhile, by this member's undo or another member: back to the list
	$effect(() => {
		if (editing !== null && current === undefined) editing = null;
	});

	const fields = $derived(fieldMap(database));
	/** What may set an automation off: the title and the properties a member writes. */
	const whenFields = $derived([...fields.values()].filter(triggers));
	/** What an automation may set. */
	const setFields = $derived(database.properties.filter(settable));

	const nameOf = (a: Automation): string => (a.name.trim() === '' ? m.db_auto_untitled() : a.name);

	/** What a property starts being set to: offidia's `autoDefaultAction`, *Today* for a date, *Whoever acted* for a person. */
	function startSet(field: Field): SetTo {
		const first = field.options[0];
		if ((field.type === 'select' || field.type === 'status' || field.type === 'multi_select') && first !== undefined) return { value: { options: [first.id] } };
		if (field.type === 'checkbox') return { value: { check: true } };
		if (field.type === 'date') return { today: true };
		if (field.type === 'person') return { actor: true };
		return { clear: true };
	}

	function add(): void {
		const first = setFields[0];
		if (first === undefined) {
			toast(m.db_auto_none_settable());
			return;
		}
		const made = edit.addAutomation('', first.id, startSet(first));
		if (made !== null) void open(made);
	}

	async function open(id: string): Promise<void> {
		editing = id;
		pending = null;
		await tick();
		nameEl?.focus();
	}

	async function back(): Promise<void> {
		rename();
		const was = editing;
		editing = null;
		await tick();
		if (was !== null) document.getElementById(`${uid}-${was}`)?.focus();
	}

	function remove(a: Automation): void {
		const name = nameOf(a);
		if (edit.deleteAutomation(a.id)) ondeleted?.(name);
	}

	// ---- The name ----

	let nameEl = $state<HTMLInputElement | null | undefined>(undefined);
	let dirty = false;
	let seeded: HTMLInputElement | null = null;
	$effect(() => {
		const el = nameEl;
		if (el === undefined || el === null || el === seeded) return;
		seeded = el;
		el.value = untrack(() => current?.name ?? '');
	});

	function rename(): void {
		const a = current;
		if (a === undefined || nameEl === undefined || nameEl === null || !dirty) return;
		dirty = false;
		edit.renameAutomation(a.id, nameEl.value.trim());
	}

	function onNameKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			rename();
		}
	}

	// ---- When ----

	function setWhen(a: Automation, kind: string): void {
		if (kind === 'added') {
			edit.setTrigger(a.id, null);
			return;
		}
		const first = whenFields.find((f) => f.type !== 'title') ?? whenFields[0];
		if (first !== undefined) edit.setTrigger(a.id, { prop: first.id });
	}

	function setTo(a: Automation, field: Field, raw: string): void {
		if (a.on === null) return;
		if (raw === '') edit.setTrigger(a.id, { prop: a.on.prop });
		else edit.setTrigger(a.id, { prop: a.on.prop, to: field.type === 'checkbox' ? raw === '1' : raw });
	}

	const toValue = (to: string | boolean | undefined): string => (to === undefined ? '' : typeof to === 'boolean' ? (to ? '1' : '0') : to);

	// ---- What it sets ----

	/** How a set writes, as its select shows it. */
	type Mode = 'value' | 'clear' | 'today' | 'actor' | 'checked' | 'unchecked';

	function modesOf(field: Field): Mode[] {
		if (field.type === 'checkbox') return ['checked', 'unchecked'];
		if (field.type === 'date') return ['today', 'value', 'clear'];
		if (field.type === 'person') return ['actor', 'value', 'clear'];
		return ['value', 'clear'];
	}

	function modeLabel(field: Field, mode: Mode): string {
		switch (mode) {
			case 'checked':
				return m.db_auto_checked();
			case 'unchecked':
				return m.db_auto_unchecked();
			case 'today':
				return m.db_auto_set_today();
			case 'actor':
				return m.db_auto_set_actor();
			case 'clear':
				return m.db_auto_set_clear();
			default:
				return field.type === 'date' ? m.db_auto_set_day() : field.type === 'person' ? m.db_auto_set_member() : m.db_auto_set_value();
		}
	}

	/** A set's value still to be chosen in its editor: the property it is for. */
	let pending = $state<string | null>(null);

	function modeOf(field: Field, to: SetTo, prop: string): Mode {
		if (field.type === 'checkbox') return 'value' in to ? 'checked' : 'unchecked';
		if (pending === prop) return 'value';
		if ('today' in to) return 'today';
		if ('actor' in to) return 'actor';
		return 'clear' in to ? 'clear' : 'value';
	}

	function setMode(a: Automation, field: Field, mode: string, at: HTMLElement): void {
		if (mode === 'checked') edit.setAutomationSet(a.id, field.id, { value: { check: true } });
		else if (mode === 'unchecked' || mode === 'clear') edit.setAutomationSet(a.id, field.id, { clear: true });
		else if (mode === 'today') edit.setAutomationSet(a.id, field.id, { today: true });
		else if (mode === 'actor') edit.setAutomationSet(a.id, field.id, { actor: true });
		if (mode !== 'value') {
			pending = null;
			return;
		}
		pending = field.id;
		void tick().then(() => {
			const button = at.closest('[data-auto-set]')?.querySelector<HTMLElement>('[data-auto-value]');
			if (button !== null && button !== undefined) openValue(a, field, button);
		});
	}

	function retarget(a: Automation, from: string, prop: string): void {
		const field = fieldOf(database, prop);
		if (field === undefined) return;
		edit.retargetAutomationSet(a.id, from, prop, startSet(field));
	}

	function addSet(a: Automation): void {
		const used = new Set(a.sets.map((s) => s.prop));
		const next = setFields.find((f) => !used.has(f.id));
		if (next !== undefined) edit.setAutomationSet(a.id, next.id, startSet(next));
	}

	// ---- A value chosen in its cell's editor ----

	let valueAt = $state<{ auto: string; prop: string; anchor: HTMLElement; seq: number } | null>(null);
	let valueSeq = 0;

	function openValue(a: Automation, field: Field, at: HTMLElement): void {
		valueAt = { auto: a.id, prop: field.id, anchor: at, seq: ++valueSeq };
	}

	const valueAsk = $derived(valueAt === null ? null : askOf(valueAt.auto, valueAt.prop, valueAt.anchor));

	function askOf(auto: string, prop: string, at: HTMLElement): CellAsk | null {
		let field = fieldOf(database, prop);
		if (field === undefined) return null;
		return {
			get field() {
				field = fieldOf(database, prop) ?? field;
				return field as Field;
			},
			get value() {
				const to = automations.find((a) => a.id === auto)?.sets.find((s) => s.prop === prop)?.to;
				return to !== undefined && 'value' in to ? to.value : undefined;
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
			set: (value) => {
				edit.setAutomationSet(auto, prop, value === null ? { clear: true } : { value });
				if (pending === prop) pending = null;
			},
			close: () => {
				valueAt = null;
				void tick().then(() => at.focus());
			}
		};
	}

	/** What a set's value button says. */
	function valueText(field: Field, to: SetTo, prop: string): string {
		if (pending === prop || !('value' in to)) return m.db_auto_choose();
		return setWords(field, to, words);
	}
</script>

<Popover
	bind:open={() => true, () => {}}
	onOpenChange={(next) => {
		if (next) return;
		rename();
		onclose();
	}}
>
	<PopoverContent class="db-pop" {anchor} side="bottom" align="end" sideOffset={4} aria-label={m.db_auto_title()}>
		<div class="am" data-automations>
			{#if current === undefined}
				<div class="top"><Zap size={15} aria-hidden="true" /><span class="hd">{m.db_auto_title()}</span></div>
				{#if automations.length === 0}
					<p class="empty">{m.db_auto_empty()}</p>
				{:else}
					<ul class="list">
						{#each automations as a (a.id)}
							{@const name = nameOf(a)}
							<li class="item" class:off={a.off} data-automation={a.id}>
								<input type="checkbox" checked={!a.off} aria-label={m.db_auto_on({ name })} onchange={(event) => edit.setAutomationOff(a.id, !event.currentTarget.checked)} data-auto-switch />
								<button type="button" class="txt" id={`${uid}-${a.id}`} onclick={() => void open(a.id)}>
									<b>{name}</b>
									<small>{sentence(a, database, words)}</small>
									{#if a.fault !== null}<small class="fault" data-auto-fault>{faultWords(a.fault, database)}</small>{/if}
								</button>
								<button type="button" class="ib" title={m.db_auto_edit({ name })} aria-label={m.db_auto_edit({ name })} onclick={() => void open(a.id)}><Pencil size={14} aria-hidden="true" /></button>
								<button type="button" class="ib" title={m.db_auto_delete({ name })} aria-label={m.db_auto_delete({ name })} onclick={() => remove(a)} data-auto-delete><Trash2 size={14} aria-hidden="true" /></button>
							</li>
						{/each}
					</ul>
				{/if}
				<button type="button" class="add" onclick={add} data-auto-new><Plus size={14} aria-hidden="true" />{m.db_auto_new()}</button>
			{:else}
				{@const a = current}
				<div class="top">
					<button type="button" class="ib" title={m.db_auto_back()} aria-label={m.db_auto_back()} onclick={() => void back()} data-auto-back><ArrowLeft size={15} aria-hidden="true" /></button>
					<input
						bind:this={nameEl}
						class="name"
						type="text"
						spellcheck="false"
						maxlength="200"
						aria-label={m.db_auto_name()}
						placeholder={m.db_auto_untitled()}
						oninput={() => (dirty = true)}
						onkeydown={onNameKeydown}
						onblur={rename}
						data-auto-name
					/>
				</div>
				{#if a.fault !== null}
					<p class="fault" role="status">{faultWords(a.fault, database)}</p>
				{/if}
				<div class="sec">{m.db_auto_when()}</div>
				<label class="row">
					<span class="lb">{m.db_auto_when_label()}</span>
					<select class="sel" value={a.on === null ? 'added' : 'edited'} onchange={(event) => setWhen(a, event.currentTarget.value)} data-auto-when>
						<option value="added">{m.db_auto_when_added()}</option>
						<option value="edited">{m.db_auto_when_edited()}</option>
					</select>
				</label>
				{#if a.on !== null}
					{@const on = a.on}
					{@const field = fields.get(on.prop)}
					<label class="row">
						<span class="lb">{m.db_auto_prop()}</span>
						<select class="sel" value={on.prop} onchange={(event) => edit.setTrigger(a.id, { prop: event.currentTarget.value })} data-auto-when-prop>
							{#if !whenFields.some((f) => f.id === on.prop)}
								<option value={on.prop} disabled>{propName(database, on.prop)}</option>
							{/if}
							{#each whenFields as f (f.id)}
								<option value={f.id}>{fieldName(f)}</option>
							{/each}
						</select>
					</label>
					{#if field !== undefined && triggersTo(field)}
						<label class="row">
							<span class="lb">{m.db_auto_to()}</span>
							<select class="sel" value={toValue(on.to)} onchange={(event) => setTo(a, field, event.currentTarget.value)} data-auto-when-to>
								<option value="">{m.db_auto_any()}</option>
								{#if field.type === 'checkbox'}
									<option value="1">{m.db_auto_checked()}</option>
									<option value="0">{m.db_auto_unchecked()}</option>
								{:else}
									{#if typeof on.to === 'string' && !field.options.some((o) => o.id === on.to)}
										<option value={on.to} disabled>{m.db_auto_gone_option()}</option>
									{/if}
									{#each field.options as o (o.id)}
										<option value={o.id}>{o.name === '' ? m.db_auto_unnamed() : o.name}</option>
									{/each}
								{/if}
							</select>
						</label>
					{/if}
				{/if}
				<div class="sec" id={`${uid}-then`}>{m.db_auto_then()}</div>
				<ul class="sets" aria-labelledby={`${uid}-then`}>
					{#each a.sets as s (s.prop)}
						{@const field = fieldOf(database, s.prop)}
						<li class="set" data-auto-set={s.prop}>
							<select class="sel prop" value={s.prop} aria-label={m.db_auto_prop()} onchange={(event) => retarget(a, s.prop, event.currentTarget.value)} data-auto-set-prop>
								{#if !setFields.some((f) => f.id === s.prop)}
									<option value={s.prop} disabled>{propName(database, s.prop)}</option>
								{/if}
								{#each setFields as f (f.id)}
									<option value={f.id} disabled={f.id !== s.prop && a.sets.some((one) => one.prop === f.id)}>{fieldName(f)}</option>
								{/each}
							</select>
							{#if field !== undefined && settable(field)}
								{@const mode = modeOf(field, s.to, s.prop)}
								<select class="sel mode" value={mode} aria-label={m.db_auto_how({ name: fieldName(field) })} onchange={(event) => setMode(a, field, event.currentTarget.value, event.currentTarget)} data-auto-set-mode>
									{#each modesOf(field) as one (one)}
										<option value={one}>{modeLabel(field, one)}</option>
									{/each}
								</select>
								{#if mode === 'value' && field.type !== 'checkbox'}
									<button type="button" class="val" aria-label={m.db_auto_value({ name: fieldName(field) })} onclick={(event) => openValue(a, field, event.currentTarget)} data-auto-value>{valueText(field, s.to, s.prop)}</button>
								{/if}
							{/if}
							<button type="button" class="ib" title={m.db_auto_remove_set({ name: propName(database, s.prop) })} aria-label={m.db_auto_remove_set({ name: propName(database, s.prop) })} onclick={() => edit.setAutomationSet(a.id, s.prop, null)} data-auto-set-remove><X size={14} aria-hidden="true" /></button>
						</li>
					{/each}
				</ul>
				{#if setFields.some((f) => !a.sets.some((s) => s.prop === f.id))}
					<button type="button" class="add" onclick={() => addSet(a)} data-auto-add-set><Plus size={14} aria-hidden="true" />{m.db_auto_add_set()}</button>
				{/if}
			{/if}
		</div>
		{#if valueAt !== null && valueAsk !== null}
			{#key valueAt.seq}
				<CellEditor ask={valueAsk} anchor={valueAt.anchor} />
			{/key}
		{/if}
	</PopoverContent>
</Popover>

<style>
	/* offidia's automations (db-automations.css `.auto-pop`, `.auto-item`, `.auto-txt`, `.auto-act`). */
	.am {
		display: flex;
		flex-direction: column;
		width: min(360px, calc(100vw - 16px));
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
		padding: 2px 4px;
		color: var(--muted);
	}

	.hd {
		flex: 1;
		font-weight: 600;
		padding: 4px 0;
		color: var(--fg);
	}

	.empty {
		margin: 0;
		padding: 4px 6px 8px;
		color: var(--muted);
		font-size: 13px;
		line-height: 1.5;
	}

	.list,
	.sets {
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.item {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 4px 2px;
		border-radius: 5px;
	}

	.item:hover {
		background: var(--hover);
	}

	.txt {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		padding: 2px 4px;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--fg);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.txt b,
	.txt small {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.txt b {
		font-weight: 600;
	}

	.txt small {
		font-size: 12px;
		color: var(--muted);
	}

	.item.off .txt b,
	.item.off .txt small:not(.fault) {
		opacity: 0.55;
	}

	.fault {
		color: var(--danger, #d44c47);
		font-size: 12px;
	}

	p.fault {
		margin: 4px 6px 0;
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

	.ib:hover,
	.add:hover,
	.val:hover {
		background: var(--hover);
	}

	.add {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-top: 4px;
		padding: 6px;
		border: 0;
		border-radius: 5px;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 13.5px;
		cursor: pointer;
		text-align: left;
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

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 3px 6px;
	}

	.lb {
		flex: none;
		width: 96px;
		color: var(--muted);
		font-size: 13px;
	}

	.sel {
		flex: 1;
		min-width: 0;
		font: inherit;
		font-size: 13px;
		padding: 3px 4px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
	}

	.set {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 3px 6px;
	}

	.set .prop {
		flex: 1 1 40%;
	}

	.set .mode {
		flex: 1 1 30%;
	}

	.val {
		flex: 1 1 30%;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		padding: 3px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: none;
		color: var(--fg);
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}

	.ib:focus-visible,
	.add:focus-visible,
	.val:focus-visible,
	.txt:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
</style>
