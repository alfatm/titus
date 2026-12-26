<!--
	A button's editor (D-071, offidia's button settings), in its property menu's place: its label, its colour, then its
	steps in order, each with its settings and, when it would do nothing, why in words. A step moves by dragging its grip,
	by ↑/↓ on the grip, by its arrows or Alt+↑/↓, is added last from the kinds, and deleted with *Undo* (said by the
	owner). The rows of a database a step names pass a filter edited by the view's own filter editor, over that database's
	properties, with how many pass now; a page to open is chosen by the app's page picker. An edit or an added row sets
	properties, each with how: emptied, *Today*, *Now*, whoever pressed, a value chosen in its cell's editor or typed
	(`{{Name}}` in a text replaced by the pressed row's), a number added, a checkbox flipped, the pressed row or a made one
	in a relation, a list added to or taken from, a copy of another property, a formula's result. Each change is one edit
	of the database's document, at once; a text when Enter is pressed or the focus leaves it.
-->
<script lang="ts">
	import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2, X } from '@lucide/svelte';
	import { Popover, PopoverContent } from '@ui-sdk/svelte/popover';
	import { tick } from 'svelte';

	import { pageLinkEntries } from '#lib/editor/page-block';
	import IconMark from '#lib/ui/IconMark.svelte';
	import { openFilterMenu } from '#lib/ui/menu-filter';

	import { COLOR_NAMES } from '#lib/editor/model/schema';
	import * as m from '#lib/paraglide/messages.js';
	import { ICON_MAX, MODES, STEP_KINDS, STEPS_MAX, STEP_SETS_MAX, buttonSettable, stepFault, templateToStored, templateToTyped } from '../buttons';
	import type { ButtonSet, Mode, OpenTarget, Step, StepKind, StepSet, Target } from '../buttons';
	import type { DatabaseEdit } from '../edit';
	import { applyFilter, cleanFilter } from '../filter';
	import { fieldsOf } from '../formula/columns';
	import { toStored, toTyped } from '../formula/names';
	import { TITLE, fieldMap, fieldOf, isRelation } from '../types';
	import type { Database, Field, Filter, ReadWords } from '../types';
	import { kindOf } from '../values';
	import { buttonSetWords, faultWords, kindWords, setsDatabase } from './button-words';
	import type { ButtonWords } from './button-words';
	import type { CellAsk, Relations } from './cell-ask';
	import CellEditor from './CellEditor.svelte';
	import { dragRow } from './drag-order';
	import { countConditions } from './filter-edit';
	import FilterPopover from './FilterPopover.svelte';
	import { fieldName } from './labels';

	let {
		database,
		field: given,
		edit,
		words,
		members = [],
		relations = null,
		ondeleted
	}: {
		/** The database's properties as stored. */
		database: Database;
		field: Field;
		edit: DatabaseEdit;
		words: ReadWords;
		members?: readonly { id: string; name: string }[];
		/** The related databases: those a step may add rows to or change. */
		relations?: Relations | null;
		/** A step was deleted, under this name: the owner offers its undo. */
		ondeleted?: (name: string) => void;
	} = $props();

	const uid = $props.id();
	const buttons = $derived(edit.buttons());
	const prop = $derived(given.id);
	const button = $derived(fieldOf(database, given.id)?.button);
	const steps = $derived(button?.steps ?? []);
	const selfId = $derived(relations?.self ?? '');
	const bw = $derived<ButtonWords>({
		database,
		id: selfId,
		other: (db) => relations?.database(db),
		title: (db) => (db === null || db === selfId ? m.db_btn_this_db() : (relations?.databases()?.find((one) => one.id === db)?.title ?? words.untitled)),
		words
	});
	const world = $derived({ id: selfId, database, other: (db: string) => relations?.database(db) ?? relations?.state(db) ?? 'reading' });
	/** The other databases a step may name. */
	const others = $derived((relations?.databases() ?? []).filter((one) => one.id !== selfId));
	const relationsHere = $derived(database.properties.filter((p) => isRelation(p) && p.target !== undefined));
	const COLOR_WORDS: Readonly<Record<string, () => string>> = {
		gray: m.db_color_gray,
		brown: m.db_color_brown,
		orange: m.db_color_orange,
		yellow: m.db_color_yellow,
		green: m.db_color_green,
		blue: m.db_color_blue,
		purple: m.db_color_purple,
		pink: m.db_color_pink,
		red: m.db_color_red
	};

	// ---- Label and colour ----

	function relabel(input: HTMLInputElement): void {
		if (input.value.trim() !== (button?.label ?? '')) buttons.setLabel(prop, input.value.trim());
	}

	function onEnter(event: KeyboardEvent, then: () => void): void {
		if (event.isComposing || event.keyCode === 229 || event.key !== 'Enter') return;
		event.preventDefault();
		then();
	}

	// ---- Steps ----

	/** What a new step of `kind` starts as. */
	function startOf(kind: StepKind): Parameters<typeof buttons.addStep>[1] {
		if (kind === 'edit') return { kind, target: { of: 'this' } };
		if (kind === 'add') return { kind, db: null };
		if (kind === 'open') return { kind, target: { of: 'this' }, page: false };
		if (kind === 'ask') return { kind };
		return { kind, target: { of: 'this' }, icon: '' };
	}

	async function addStep(kind: string): Promise<void> {
		const found = STEP_KINDS.find((k) => k === kind);
		if (found === undefined) return;
		const made = buttons.addStep(prop, startOf(found));
		if (made === null) return;
		await tick();
		document.getElementById(`${uid}-${made}`)?.focus();
	}

	/** Move step `i` by `by` places, the focus kept on it. */
	async function moveStep(i: number, by: -1 | 1): Promise<void> {
		const step = steps[i];
		const to = i + by;
		if (step === undefined || to < 0 || to >= steps.length) return;
		const after = by < 0 ? (steps[to - 1]?.id ?? null) : (steps[to]?.id ?? null);
		buttons.moveStep(prop, step.id, after);
		await tick();
		document.getElementById(`${uid}-${step.id}`)?.focus();
	}

	function onStepKey(event: KeyboardEvent, i: number): void {
		if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
		if (event.target !== event.currentTarget) return;
		event.preventDefault();
		void moveStep(i, event.key === 'ArrowUp' ? -1 : 1);
	}

	/** The steps' elements, in order: what a drag of a grip measures. */
	let list = $state<HTMLOListElement | undefined>(undefined);
	const stepRows = (): HTMLElement[] => [...(list?.querySelectorAll<HTMLElement>(':scope > [data-btn-step]') ?? [])];

	/** A step dragged from place `from` dropped at `to` among the others, the focus on its grip. */
	async function dropStep(from: number, to: number): Promise<void> {
		const step = steps[from];
		if (step === undefined) return;
		const others = steps.filter((one) => one.id !== step.id);
		buttons.moveStep(prop, step.id, to === 0 ? null : (others[to - 1]?.id ?? null));
		await tick();
		document.getElementById(`${uid}-${step.id}`)?.querySelector<HTMLElement>('.grip')?.focus();
	}

	function onGripKey(event: KeyboardEvent, i: number): void {
		if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
		event.preventDefault();
		event.stopPropagation();
		const to = i + (event.key === 'ArrowUp' ? -1 : 1);
		if (to >= 0 && to < steps.length) void dropStep(i, to);
	}

	function deleteStep(i: number): void {
		const step = steps[i];
		if (step !== undefined && buttons.deleteStep(prop, step.id)) ondeleted?.(m.db_btn_step_n({ n: i + 1, kind: kindWords(step.kind) }));
	}

	// ---- Whose rows ----

	/** The steps before `i` that add a row. */
	const madeBefore = (i: number): Step[] => steps.slice(0, i).filter((s) => s.kind === 'add');
	const stepNumber = (id: string): number => steps.findIndex((s) => s.id === id) + 1;

	function targetKey(target: Target): string {
		if (target.of === 'made') return `made:${target.step}`;
		if (target.of === 'rel') return `rel:${target.prop}`;
		if (target.of === 'db') return `db:${target.db ?? ''}`;
		return 'this';
	}

	function targetOf(key: string, was: Target): Target {
		if (key.startsWith('made:')) return { of: 'made', step: key.slice(5) };
		if (key.startsWith('rel:')) return { of: 'rel', prop: key.slice(4) };
		if (key.startsWith('db:')) {
			const db = key.slice(3) === '' ? null : key.slice(3);
			// the filter stays while the database does
			return { of: 'db', db, filter: was.of === 'db' && was.db === db ? was.filter : null };
		}
		return { of: 'this' };
	}

	/** Point an edit or an icon at other rows; an edit whose properties are another database's forgets its sets. */
	function retarget(step: Step, key: string): void {
		if (step.kind !== 'edit' && step.kind !== 'icon') return;
		const target = targetOf(key, step.target);
		const before = step.kind === 'edit' ? setsDatabase(step, steps, bw) : undefined;
		buttons.setStep(prop, step.id, { kind: step.kind, target });
		if (step.kind !== 'edit') return;
		const after = setsDatabase({ ...step, target }, steps, bw);
		if (before !== after) buttons.clearStepSets(prop, step.id);
	}

	function setAddDb(step: Step, db: string): void {
		if (step.kind !== 'add') return;
		const next = db === '' ? null : db;
		if (next === step.db) return;
		buttons.setStep(prop, step.id, { kind: 'add', db: next });
		buttons.clearStepSets(prop, step.id);
	}

	function openKey(target: OpenTarget): string {
		if (target.of === 'made') return `made:${target.step}`;
		return target.of;
	}

	function reopen(step: Step, key: string, at: HTMLSelectElement): void {
		if (step.kind !== 'open') return;
		// a page is stored only once picked: the picker closed with none leaves the step as it was
		if (key === 'page') {
			if (step.target.of !== 'page') pickPage(step, at, () => (at.value = openKey(step.target)));
			return;
		}
		const target: OpenTarget = key.startsWith('made:') ? { of: 'made', step: key.slice(5) } : key === 'url' ? { of: 'url', url: step.target.of === 'url' ? step.target.url : '' } : { of: 'this' };
		buttons.setStep(prop, step.id, { kind: 'open', target });
	}

	// ---- The filter of a database's rows ----

	/** The database whose rows target `target` names, as read; undefined while it cannot be read. */
	function filteredDatabase(target: Target): { id: string; database: Database } | undefined {
		if (target.of !== 'db') return undefined;
		const id = target.db ?? selfId;
		const read = target.db === null || target.db === selfId ? database : relations?.database(target.db);
		return read === undefined ? undefined : { id, database: read };
	}

	// the rows of each database a step filters are read, so how many pass is said
	$effect(() => {
		const dbs = steps.flatMap((step) => ((step.kind === 'edit' || step.kind === 'icon') && step.target.of === 'db' ? [step.target.db ?? selfId] : []));
		if (dbs.length > 0 && selfId !== '') relations?.hold?.(dbs);
	});

	/** How many rows of `db` pass `filter` now; undefined while its rows are not read. */
	function passing(db: { id: string; database: Database }, filter: Filter | null): number | undefined {
		const rows = relations?.rows(db.id);
		if (rows === undefined) return undefined;
		return applyFilter(rows, cleanFilter(filter, fieldMap(db.database)), db.database, words).length;
	}

	/** The step whose filter stands open, and what it opened from. */
	let filterAt = $state<{ step: string; anchor: HTMLElement } | null>(null);
	const filterStep = $derived(filterAt === null ? undefined : steps.find((one) => one.id === filterAt?.step));
	const filterTarget = $derived(filterStep !== undefined && (filterStep.kind === 'edit' || filterStep.kind === 'icon') ? filterStep.target : undefined);
	const filterDb = $derived(filterTarget === undefined ? undefined : filteredDatabase(filterTarget));

	function setFilter(filter: Filter | null): void {
		const step = filterStep;
		if (step === undefined || (step.kind !== 'edit' && step.kind !== 'icon') || step.target.of !== 'db') return;
		buttons.setStep(prop, step.id, { kind: step.kind, target: { of: 'db', db: step.target.db, filter } });
	}

	// ---- A page to open ----

	/** Whether the page picker stands open: the menu holding this editor stays while it does. */
	let pickingPage = false;
	export function picking(): boolean {
		return pickingPage;
	}

	/** Open the app's page picker under `at`; the page picked is what step `step` opens. `unpicked`: run when it closes
	 * with none picked. */
	function pickPage(step: Step, at: HTMLElement, unpicked?: () => void): void {
		pickingPage = true;
		let picked = false;
		openFilterMenu({
			under: at.getBoundingClientRect(),
			placeholder: m.page_link_placeholder(),
			label: m.db_btn_pick_page(),
			onClose: () => {
				pickingPage = false;
				if (!picked) unpicked?.();
			},
			entries: (query) =>
				pageLinkEntries(relations?.pages?.() ?? [], query, (page) => {
					picked = true;
					buttons.setStep(prop, step.id, { kind: 'open', target: { of: 'page', page: page.id } });
				})
		});
	}

	/** The page a step opens as the tree names it; undefined when the tree does not hold it. */
	function pageNamed(page: string): { title: string; icon: string | null } | undefined {
		return relations?.pages?.()?.find((one) => one.id === page);
	}

	/** A typed text with `{{Name}}`s, stored with ids; a name no property has is said and nothing is stored. */
	let templateFault = $state<{ at: string; name: string } | null>(null);

	function storeTemplate(at: string, typed: string, write: (stored: string) => void): void {
		const stored = templateToStored(typed, fieldsOf(database));
		if ('fault' in stored) {
			templateFault = { at, name: stored.fault };
			return;
		}
		if (templateFault?.at === at) templateFault = null;
		write(stored.text);
	}

	// ---- What a step sets ----

	/** How a set writes, as its select shows it: `made:<step>` the row a step made. */
	type How = 'clear' | 'today' | 'now' | 'actor' | 'value' | 'plus' | 'flip' | 'checked' | 'self' | 'copy' | 'formula' | `made:${string}`;

	const LISTS: ReadonlySet<string> = new Set(['multi_select', 'person', 'relation']);
	const TEXTS: ReadonlySet<string> = new Set(['title', 'text', 'url', 'email', 'phone']);

	function howsOf(field: Field, i: number): How[] {
		const out: How[] = [];
		if (field.type === 'checkbox') out.push('checked', 'flip', 'clear');
		else out.push('value', 'clear');
		if (field.type === 'date') out.unshift('today', 'now');
		if (field.type === 'person') out.unshift('actor');
		if (field.type === 'number') out.push('plus');
		if (field.type === 'relation') {
			out.push('self');
			for (const made of madeBefore(i)) if (made.kind === 'add' && (made.db ?? selfId) === field.target) out.push(`made:${made.id}`);
		}
		if (copies(field).length > 0) out.push('copy');
		if (field.type !== 'relation' && field.type !== 'person') out.push('formula');
		return out;
	}

	function howLabel(how: How): string {
		if (how.startsWith('made:')) return m.db_btn_t_made({ n: String(stepNumber(how.slice(5))) });
		switch (how) {
			case 'clear':
				return m.db_auto_set_clear();
			case 'today':
				return m.db_btn_h_today();
			case 'now':
				return m.db_btn_v_now();
			case 'actor':
				return m.db_btn_h_actor();
			case 'plus':
				return m.db_btn_h_plus();
			case 'flip':
				return m.db_btn_v_flip();
			case 'checked':
				return m.db_auto_checked();
			case 'self':
				return m.db_btn_t_this();
			case 'copy':
				return m.db_btn_h_copy();
			case 'formula':
				return m.db_btn_h_formula();
			default:
				return m.db_auto_set_value();
		}
	}

	function howOf(to: ButtonSet | undefined): How {
		if (to === undefined || 'clear' in to) return 'clear';
		if ('today' in to) return 'today';
		if ('now' in to) return 'now';
		if ('actor' in to) return 'actor';
		if ('plus' in to) return 'plus';
		if ('flip' in to) return 'flip';
		if ('self' in to) return 'self';
		if ('made' in to) return `made:${to.made}`;
		if ('copy' in to) return 'copy';
		if ('formula' in to) return 'formula';
		return 'value' in to && 'check' in to.value ? 'checked' : 'value';
	}

	/** This database's properties whose value `field` takes as it stands: the same kind of value. */
	function copies(field: Field): Field[] {
		const kind = kindOf(field.type);
		const own: Field = { id: TITLE, name: database.titleName, type: 'title', options: [] };
		return [own, ...database.properties].filter((f) => f.id !== field.id && f.computed !== true && f.type !== 'button' && kindOf(f.type) === kind && kind !== undefined && (kind !== 'options' || f.type === field.type));
	}

	function modeOf(to: ButtonSet | undefined): Mode | '' {
		return to !== undefined && 'mode' in to && to.mode !== undefined ? to.mode : '';
	}

	function withMode(to: ButtonSet, mode: string): ButtonSet {
		const found = MODES.find((one) => one === mode);
		if ('value' in to) return found === undefined ? { value: to.value } : { value: to.value, mode: found };
		if ('self' in to) return found === undefined ? { self: true } : { self: true, mode: found };
		if ('made' in to) return found === undefined ? { made: to.made } : { made: to.made, mode: found };
		return to;
	}

	/** What a set starts being when its how is picked; undefined: a value still to be chosen. */
	function startSet(field: Field, how: How, was: ButtonSet | undefined): ButtonSet | undefined {
		const mode = modeOf(was);
		if (how.startsWith('made:')) return withMode({ made: how.slice(5) }, mode);
		switch (how) {
			case 'clear':
				return { clear: true };
			case 'today':
				return { today: true };
			case 'now':
				return { now: true };
			case 'actor':
				return { actor: true };
			case 'plus':
				return { plus: 1 };
			case 'flip':
				return { flip: true };
			case 'checked':
				return { value: { check: true } };
			case 'self':
				return withMode({ self: true }, mode);
			case 'copy': {
				const first = copies(field)[0];
				return first === undefined ? undefined : { copy: first.id };
			}
			case 'formula':
				return undefined;
			default: {
				if (TEXTS.has(field.type)) return undefined;
				const first = field.options[0];
				if ((field.type === 'select' || field.type === 'status' || field.type === 'multi_select') && first !== undefined) return { value: { options: [first.id] } };
				return undefined;
			}
		}
	}

	/** A set whose how was picked but whose value is still to be chosen: `step prop`. */
	let pending = $state<{ key: string; how: How } | null>(null);

	function setHow(step: Step, field: Field, to: ButtonSet | undefined, how: string, at: HTMLElement): void {
		const picked = how as How;
		const start = startSet(field, picked, to);
		const key = `${step.id} ${field.id}`;
		if (start !== undefined) {
			pending = null;
			buttons.setStepSet(prop, step.id, field.id, start);
			return;
		}
		pending = { key, how: picked };
		if (picked !== 'value' || TEXTS.has(field.type)) return;
		void tick().then(() => {
			const button = at.closest('[data-btn-set]')?.querySelector<HTMLElement>('[data-btn-value]');
			if (button !== null && button !== undefined) openValue(step, field, button);
		});
	}

	function shownHow(step: Step, s: StepSet): How {
		return pending?.key === `${step.id} ${s.prop}` ? pending.how : howOf(s.to);
	}

	/** Fields a step may set, the title first. */
	function settableOf(into: Database | undefined): Field[] {
		if (into === undefined) return [];
		const title: Field = { id: TITLE, name: into.titleName, type: 'title', options: [] };
		return [title, ...into.properties].filter(buttonSettable);
	}

	function addSet(step: Step, into: Database | undefined, sets: readonly StepSet[]): void {
		const used = new Set(sets.map((s) => s.prop));
		const next = settableOf(into).find((f) => !used.has(f.id));
		if (next === undefined) return;
		const start = startSet(next, howsOf(next, steps.indexOf(step))[0], undefined) ?? { clear: true };
		buttons.setStepSet(prop, step.id, next.id, start);
	}

	function retargetSet(step: Step, into: Database | undefined, from: string, to: string): void {
		const field = into === undefined ? undefined : settableOf(into).find((f) => f.id === to);
		if (field === undefined) return;
		const start = startSet(field, howsOf(field, steps.indexOf(step))[0], undefined) ?? { clear: true };
		buttons.retargetStepSet(prop, step.id, from, to, start);
	}

	// ---- A value chosen in its cell's editor ----

	let valueAt = $state<{ step: string; prop: string; into: Database; anchor: HTMLElement; seq: number } | null>(null);
	let valueSeq = 0;

	function openValue(step: Step, field: Field, at: HTMLElement): void {
		const into = setsDatabase(step, steps, bw);
		if (into !== undefined) valueAt = { step: step.id, prop: field.id, into, anchor: at, seq: ++valueSeq };
	}

	const valueAsk = $derived(valueAt === null ? null : askOf(valueAt.step, valueAt.prop, valueAt.into, valueAt.anchor));

	function askOf(stepId: string, into: string, db: Database, at: HTMLElement): CellAsk | null {
		const field = into === TITLE ? ({ id: TITLE, name: db.titleName, type: 'title', options: [] } satisfies Field) : fieldOf(db, into);
		if (field === undefined) return null;
		const current = (): ButtonSet | undefined => {
			const step = steps.find((s) => s.id === stepId);
			return step !== undefined && (step.kind === 'edit' || step.kind === 'add') ? step.sets.find((s) => s.prop === into)?.to : undefined;
		};
		return {
			field,
			get value() {
				const to = current();
				return to !== undefined && 'value' in to ? to.value : undefined;
			},
			words,
			members,
			edit: db === database ? edit : null,
			related: relations,
			set: (value) => {
				const was = current();
				buttons.setStepSet(prop, stepId, into, value === null ? { clear: true } : withMode({ value }, modeOf(was)));
				if (pending?.key === `${stepId} ${into}`) pending = null;
			},
			close: () => {
				valueAt = null;
				void tick().then(() => at.focus());
			}
		};
	}

	/** What a set's value button says. */
	function valueText(field: Field, step: Step, s: StepSet): string {
		if (pending?.key === `${step.id} ${s.prop}` || s.to === undefined || !('value' in s.to)) return m.db_auto_choose();
		return buttonSetWords(field, s.to, steps, bw);
	}

	function typedValue(s: StepSet): string {
		return s.to !== undefined && 'value' in s.to && 'text' in s.to.value ? templateToTyped(s.to.value.text, fieldsOf(database)) : '';
	}

	function typedFormula(s: StepSet): string {
		return s.to !== undefined && 'formula' in s.to ? toTyped(s.to.formula, fieldsOf(database)) : '';
	}

	let formulaFault = $state<string | null>(null);

	function storeFormula(step: Step, field: Field, typed: string): void {
		const key = `${step.id} ${field.id}`;
		if (typed.trim() === '') return;
		const stored = toStored(typed, fieldsOf(database));
		if ('fault' in stored) {
			formulaFault = key;
			return;
		}
		if (formulaFault === key) formulaFault = null;
		if (pending?.key === key) pending = null;
		buttons.setStepSet(prop, step.id, field.id, { formula: stored.text });
	}
</script>

<div class="be" data-button-editor>
	<label class="row">
		<span class="lb">{m.db_btn_label()}</span>
		<input
			class="txt"
			type="text"
			spellcheck="false"
			maxlength="200"
			value={button?.label ?? ''}
			placeholder={fieldName(given)}
			onkeydown={(event) => onEnter(event, () => relabel(event.currentTarget))}
			onblur={(event) => relabel(event.currentTarget)}
			data-btn-label
		/>
	</label>
	<label class="row">
		<span class="lb">{m.db_btn_color()}</span>
		<select class="sel" value={button?.color ?? ''} onchange={(event) => buttons.setColor(prop, event.currentTarget.value === '' ? null : event.currentTarget.value)} data-btn-color>
			<option value="">{m.db_color_default()}</option>
			{#each COLOR_NAMES as color (color)}
				<option value={color}>{COLOR_WORDS[color]?.() ?? color}</option>
			{/each}
		</select>
	</label>

	<div class="sec" id={`${uid}-steps`}>{m.db_btn_steps()}</div>
	{#if steps.length === 0}
		<p class="hint">{m.db_btn_empty()}</p>
	{/if}
	<ol class="steps" aria-labelledby={`${uid}-steps`} bind:this={list}>
		{#each steps as step, i (step.id)}
			{@const fault = stepFault(steps, i, world, words)}
			{@const into = setsDatabase(step, steps, bw)}
			<li class="step" data-btn-step={step.id}>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions: the step is focused to be moved by Alt+arrows -->
				<div class="sh" id={`${uid}-${step.id}`} tabindex="0" role="group" aria-label={m.db_btn_step_n({ n: i + 1, kind: kindWords(step.kind) })} onkeydown={(event) => onStepKey(event, i)}>
					<button
						type="button"
						class="ib grip"
						title={m.db_order_drag()}
						aria-label={m.db_btn_move_step({ n: i + 1 })}
						aria-keyshortcuts="ArrowUp ArrowDown"
						onpointerdown={(event) => dragRow(event, i, stepRows, (from, to) => void dropStep(from, to))}
						onkeydown={(event) => onGripKey(event, i)}
						data-btn-grip><GripVertical size={14} aria-hidden="true" /></button
					>
					<span class="no">{i + 1}.</span>
					<span class="lb">{kindWords(step.kind)}</span>
					<button type="button" class="ib" disabled={i === 0} title={m.db_btn_move_up()} aria-label={m.db_btn_move_up()} onclick={() => void moveStep(i, -1)} data-btn-up><ArrowUp size={14} aria-hidden="true" /></button>
					<button type="button" class="ib" disabled={i === steps.length - 1} title={m.db_btn_move_down()} aria-label={m.db_btn_move_down()} onclick={() => void moveStep(i, 1)} data-btn-down><ArrowDown size={14} aria-hidden="true" /></button>
					<button type="button" class="ib" title={m.db_btn_delete_step({ n: i + 1 })} aria-label={m.db_btn_delete_step({ n: i + 1 })} onclick={() => deleteStep(i)} data-btn-delete><Trash2 size={14} aria-hidden="true" /></button>
				</div>
				{#if fault !== null}
					<p class="fault" role="status" data-btn-fault>{faultWords(fault, into, bw)}</p>
				{/if}

				{#if step.kind === 'edit' || step.kind === 'icon'}
					<label class="row">
						<span class="lb">{m.db_btn_rows()}</span>
						<select class="sel" value={targetKey(step.target)} onchange={(event) => retarget(step, event.currentTarget.value)} data-btn-target>
							<option value="this">{m.db_btn_t_this()}</option>
							{#each madeBefore(i) as made (made.id)}
								<option value={`made:${made.id}`}>{m.db_btn_t_made({ n: String(stepNumber(made.id)) })}</option>
							{/each}
							{#each relationsHere as rel (rel.id)}
								<option value={`rel:${rel.id}`}>{m.db_btn_t_rel({ prop: fieldName(rel) })}</option>
							{/each}
							<option value="db:">{m.db_btn_t_db({ db: m.db_btn_this_db() })}</option>
							{#each others as db (db.id)}
								<option value={`db:${db.id}`}>{m.db_btn_t_db({ db: db.title })}</option>
							{/each}
						</select>
					</label>
					{@const filtered = filteredDatabase(step.target)}
					{#if step.target.of === 'db' && filtered !== undefined}
						{@const filter = step.target.filter}
						{@const n = passing(filtered, filter)}
						<div class="row">
							<span class="lb">{m.db_btn_filter()}</span>
							<button
								type="button"
								class="val narrow"
								aria-haspopup="dialog"
								aria-expanded={filterAt?.step === step.id}
								onclick={(event) => (filterAt = { step: step.id, anchor: event.currentTarget })}
								data-btn-filter>{filter === null || countConditions(filter) === 0 ? m.db_btn_filter_none() : m.db_btn_filter_some({ n: countConditions(filter) })}</button
							>
							{#if n !== undefined}<span class="count" data-btn-filter-count>{m.db_btn_rows_now({ n })}</span>{/if}
						</div>
					{/if}
				{/if}
				{#if step.kind === 'icon'}
					<label class="row">
						<span class="lb">{m.db_btn_icon()}</span>
						<input
							class="txt short"
							type="text"
							maxlength={ICON_MAX}
							value={step.icon}
							onkeydown={(event) => onEnter(event, () => buttons.setStep(prop, step.id, { kind: 'icon', icon: event.currentTarget.value.trim() }))}
							onblur={(event) => buttons.setStep(prop, step.id, { kind: 'icon', icon: event.currentTarget.value.trim() })}
							data-btn-icon
						/>
					</label>
				{/if}
				{#if step.kind === 'add'}
					<label class="row">
						<span class="lb">{m.db_btn_into()}</span>
						<select class="sel" value={step.db ?? ''} onchange={(event) => setAddDb(step, event.currentTarget.value)} data-btn-db>
							<option value="">{m.db_btn_this_db()}</option>
							{#if step.db !== null && !others.some((db) => db.id === step.db)}
								<option value={step.db}>{bw.title(step.db)}</option>
							{/if}
							{#each others as db (db.id)}
								<option value={db.id}>{db.title}</option>
							{/each}
						</select>
					</label>
				{/if}
				{#if step.kind === 'open'}
					{@const target = step.target}
					<label class="row">
						<span class="lb">{m.db_btn_step_open()}</span>
						<select class="sel" value={openKey(target)} onchange={(event) => reopen(step, event.currentTarget.value, event.currentTarget)} data-btn-open>
							<option value="this">{m.db_btn_t_this()}</option>
							{#each madeBefore(i) as made (made.id)}
								<option value={`made:${made.id}`}>{m.db_btn_t_made({ n: String(stepNumber(made.id)) })}</option>
							{/each}
							{#if relations?.pages !== undefined || target.of === 'page'}
								<option value="page">{m.db_btn_t_page()}</option>
							{/if}
							<option value="url">{m.db_btn_url()}</option>
						</select>
					</label>
					{#if target.of === 'page'}
						{@const named = pageNamed(target.page)}
						<div class="row">
							<button type="button" class="val page" aria-label={m.db_btn_pick_page()} onclick={(event) => pickPage(step, event.currentTarget)} data-btn-page
								>{#if named === undefined}{m.db_btn_t_page()}{:else}<IconMark value={named.icon} size={14} /><span
										>{named.title === '' ? words.untitled : named.title}</span
									>{/if}</button
							>
						</div>
					{/if}
					{#if target.of === 'url'}
						{@const at = `${step.id} url`}
						<input
							class="txt wide"
							type="text"
							spellcheck="false"
							placeholder="https://"
							aria-label={m.db_btn_url()}
							value={templateToTyped(target.url, fieldsOf(database))}
							onkeydown={(event) => onEnter(event, () => storeTemplate(at, event.currentTarget.value.trim(), (url) => buttons.setStep(prop, step.id, { kind: 'open', target: { of: 'url', url } })))}
							onblur={(event) => storeTemplate(at, event.currentTarget.value.trim(), (url) => buttons.setStep(prop, step.id, { kind: 'open', target: { of: 'url', url } }))}
							data-btn-url
						/>
						{#if templateFault?.at === at}<p class="fault" role="status">{m.db_btn_template_unknown({ name: templateFault.name })}</p>{/if}
					{:else}
						<label class="row">
							<input type="checkbox" checked={step.page} onchange={(event) => buttons.setStep(prop, step.id, { kind: 'open', page: event.currentTarget.checked })} data-btn-as-page />
							<span class="lb">{m.db_btn_as_page()}</span>
						</label>
					{/if}
				{/if}
				{#if step.kind === 'ask'}
					<textarea
						class="txt wide"
						rows="2"
						aria-label={m.db_btn_ask_text()}
						placeholder={m.db_btn_ask_default()}
						value={step.text}
						onblur={(event) => buttons.setStep(prop, step.id, { kind: 'ask', text: event.currentTarget.value.trim() })}
						data-btn-ask-text
					></textarea>
					<div class="row">
						<input
							class="txt"
							type="text"
							aria-label={m.db_btn_ask_ok()}
							placeholder={m.db_btn_ok()}
							value={step.ok}
							onblur={(event) => buttons.setStep(prop, step.id, { kind: 'ask', ok: event.currentTarget.value })}
							data-btn-ask-ok
						/>
						<input
							class="txt"
							type="text"
							aria-label={m.db_btn_ask_cancel()}
							placeholder={m.db_btn_cancel()}
							value={step.cancel}
							onblur={(event) => buttons.setStep(prop, step.id, { kind: 'ask', cancel: event.currentTarget.value })}
							data-btn-ask-cancel
						/>
					</div>
				{/if}

				{#if step.kind === 'edit' || step.kind === 'add'}
					{@const sets = step.sets}
					{@const fields = settableOf(into)}
					<ul class="sets">
						{#each sets as s (s.prop)}
							{@const field = into === undefined ? undefined : (fields.find((f) => f.id === s.prop) ?? fieldOf(into, s.prop))}
							<li class="set" data-btn-set={s.prop}>
								<select class="sel prop" value={s.prop} aria-label={m.db_auto_prop()} onchange={(event) => retargetSet(step, into, s.prop, event.currentTarget.value)} data-btn-set-prop>
									{#if !fields.some((f) => f.id === s.prop)}
										<option value={s.prop} disabled>{field === undefined ? m.db_auto_gone_prop() : fieldName(field)}</option>
									{/if}
									{#each fields as f (f.id)}
										<option value={f.id} disabled={f.id !== s.prop && sets.some((one) => one.prop === f.id)}>{fieldName(f)}</option>
									{/each}
								</select>
								<button
									type="button"
									class="ib"
									title={m.db_auto_remove_set({ name: field === undefined ? m.db_auto_gone_prop() : fieldName(field) })}
									aria-label={m.db_auto_remove_set({ name: field === undefined ? m.db_auto_gone_prop() : fieldName(field) })}
									onclick={() => buttons.setStepSet(prop, step.id, s.prop, null)}
									data-btn-set-remove><X size={14} aria-hidden="true" /></button
								>
								{#if field !== undefined && buttonSettable(field)}
									{@const how = shownHow(step, s)}
									<div class="how">
										<select class="sel" value={how} aria-label={m.db_btn_how({ name: fieldName(field) })} onchange={(event) => setHow(step, field, s.to, event.currentTarget.value, event.currentTarget)} data-btn-set-how>
											{#each howsOf(field, i) as one (one)}
												<option value={one}>{howLabel(one)}</option>
											{/each}
										</select>
										{#if LISTS.has(field.type) && (how === 'value' || how === 'self' || how.startsWith('made:'))}
											<select
												class="sel"
												value={modeOf(s.to)}
												aria-label={m.db_btn_mode()}
												onchange={(event) => s.to !== undefined && buttons.setStepSet(prop, step.id, s.prop, withMode(s.to, event.currentTarget.value))}
												data-btn-set-mode
											>
												<option value="">{m.db_btn_mode_set()}</option>
												<option value="add">{m.db_btn_mode_add()}</option>
												<option value="remove">{m.db_btn_mode_remove()}</option>
												<option value="toggle">{m.db_btn_mode_toggle()}</option>
											</select>
										{/if}
									</div>
									{#if how === 'value' && TEXTS.has(field.type)}
										{@const at = `${step.id} ${s.prop}`}
										<input
											class="txt wide"
											type="text"
											aria-label={m.db_auto_value({ name: fieldName(field) })}
											value={typedValue(s)}
											onkeydown={(event) => onEnter(event, () => storeTemplate(at, event.currentTarget.value, (text) => buttons.setStepSet(prop, step.id, s.prop, text === '' ? { clear: true } : { value: { text } })))}
											onblur={(event) => storeTemplate(at, event.currentTarget.value, (text) => buttons.setStepSet(prop, step.id, s.prop, text === '' ? { clear: true } : { value: { text } }))}
											data-btn-text
										/>
										{#if templateFault?.at === at}<p class="fault" role="status">{m.db_btn_template_unknown({ name: templateFault.name })}</p>{/if}
									{:else if how === 'value' && field.type !== 'checkbox'}
										<button type="button" class="val" aria-label={m.db_auto_value({ name: fieldName(field) })} onclick={(event) => openValue(step, field, event.currentTarget)} data-btn-value>{valueText(field, step, s)}</button>
									{:else if how === 'plus'}
										<input
											class="txt short"
											type="number"
											step="any"
											aria-label={m.db_btn_h_plus()}
											value={s.to !== undefined && 'plus' in s.to ? s.to.plus : 1}
											onchange={(event) => {
												const n = Number(event.currentTarget.value);
												if (Number.isFinite(n) && event.currentTarget.value !== '') buttons.setStepSet(prop, step.id, s.prop, { plus: n });
											}}
											data-btn-plus
										/>
									{:else if how === 'copy'}
										<select
											class="sel"
											value={s.to !== undefined && 'copy' in s.to ? s.to.copy : ''}
											aria-label={m.db_btn_h_copy()}
											onchange={(event) => buttons.setStepSet(prop, step.id, s.prop, { copy: event.currentTarget.value })}
											data-btn-copy
										>
											{#each copies(field) as f (f.id)}
												<option value={f.id}>{fieldName(f)}</option>
											{/each}
										</select>
									{:else if how === 'formula'}
										<input
											class="txt wide code"
											type="text"
											spellcheck="false"
											aria-label={m.db_btn_h_formula()}
											value={typedFormula(s)}
											onkeydown={(event) => onEnter(event, () => storeFormula(step, field, event.currentTarget.value))}
											onblur={(event) => storeFormula(step, field, event.currentTarget.value)}
											data-btn-formula
										/>
										{#if formulaFault === `${step.id} ${s.prop}`}<p class="fault" role="status">{m.db_btn_f_formula()}</p>{/if}
									{/if}
								{/if}
							</li>
						{/each}
					</ul>
					{#if sets.length < STEP_SETS_MAX && fields.some((f) => !sets.some((s) => s.prop === f.id))}
						<button type="button" class="add" onclick={() => addSet(step, into, sets)} data-btn-add-set><Plus size={14} aria-hidden="true" />{m.db_btn_add_set()}</button>
					{/if}
				{/if}
			</li>
		{/each}
	</ol>
	{#if steps.length < STEPS_MAX}
		<label class="row">
			<Plus size={14} aria-hidden="true" />
			<select
				class="sel"
				value=""
				aria-label={m.db_btn_add_step()}
				onchange={(event) => {
					const kind = event.currentTarget.value;
					event.currentTarget.value = '';
					void addStep(kind);
				}}
				data-btn-add-step
			>
				<option value="" disabled>{m.db_btn_add_step()}</option>
				{#each STEP_KINDS as kind (kind)}
					<option value={kind}>{kindWords(kind)}</option>
				{/each}
			</select>
		</label>
	{/if}
</div>
<Popover
	bind:open={() => filterAt !== null, () => {}}
	onOpenChange={(next) => {
		if (!next) filterAt = null;
	}}
>
	{#if filterAt !== null && filterTarget?.of === 'db' && filterDb !== undefined}
		<PopoverContent class="db-pop" anchor={filterAt.anchor} side="bottom" align="start" sideOffset={4} aria-label={m.db_filter_label()}>
			<div class="fbox" data-btn-filter-popover>
				<FilterPopover filter={filterTarget.filter} database={filterDb.database} {words} {members} related={relations} onchange={setFilter} />
			</div>
		</PopoverContent>
	{/if}
</Popover>
{#if valueAt !== null && valueAsk !== null}
	{#key valueAt.seq}
		<CellEditor ask={valueAsk} anchor={valueAt.anchor} />
	{/key}
{/if}

<style>
	.be {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		min-height: 30px;
		padding: 2px 6px;
	}

	.lb {
		flex: 1;
		min-width: 0;
	}

	.sec {
		padding: 8px 6px 4px;
		font-size: 12px;
		color: var(--faint);
		font-weight: 600;
	}

	.hint {
		margin: 2px 6px 4px;
		font-size: 13px;
		color: var(--muted);
	}

	.steps,
	.sets {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.step {
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 2px 0 6px;
	}

	.sh {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 2px 4px 2px 8px;
		border-radius: 5px;
		font-weight: 600;
		outline: none;
	}

	.sh:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.no {
		color: var(--muted);
	}

	.set {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		margin: 0 6px;
		padding: 4px 0;
		border-top: 1px solid var(--line);
	}

	.set .prop {
		flex: 1;
		min-width: 0;
	}

	.how {
		display: flex;
		gap: 4px;
		width: 100%;
	}

	.how .sel {
		flex: 1;
		min-width: 0;
	}

	.fault {
		margin: 2px 8px;
		font-size: 13px;
		color: var(--danger);
	}

	.sel,
	.txt {
		font: inherit;
		font-size: 13px;
		min-height: 26px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
		min-width: 0;
	}

	.txt {
		flex: 1;
	}

	.txt.short {
		flex: none;
		width: 90px;
	}

	.txt.wide {
		display: block;
		width: calc(100% - 12px);
		margin: 2px 6px;
		box-sizing: border-box;
		resize: vertical;
	}

	.set .txt.wide {
		width: 100%;
		margin: 0;
	}

	.code {
		font-family: var(--mono, monospace);
	}

	.val {
		width: 100%;
		min-height: 26px;
		padding: 2px 6px;
		border: 1px solid var(--line);
		border-radius: 5px;
		background: var(--bg);
		color: var(--fg);
		font: inherit;
		font-size: 13px;
		text-align: left;
		cursor: pointer;
	}

	.val.narrow {
		width: auto;
		flex: 1;
	}

	.val.page {
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.count {
		font-size: 12px;
		color: var(--muted);
		white-space: nowrap;
	}

	.fbox {
		max-height: min(70vh, 520px);
		overflow: auto;
		background: var(--bg);
		border: 1px solid var(--line);
		border-radius: 8px;
		box-shadow: var(--shadow);
		padding: 8px;
	}

	.step:global(.dragging) {
		opacity: 0.5;
	}

	.step:global(.drop-before) {
		box-shadow: 0 -2px 0 var(--accent);
	}

	.step:global(.drop-after) {
		box-shadow: 0 2px 0 var(--accent);
	}

	.grip {
		cursor: grab;
		touch-action: none;
	}

	.add {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 2px 6px 0;
		padding: 4px 2px;
		border: 0;
		background: none;
		color: var(--muted);
		font: inherit;
		font-size: 13px;
		cursor: pointer;
	}

	.add:hover {
		color: var(--fg);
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

	.ib:hover:not(:disabled) {
		background: var(--hover);
	}

	.ib:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.ib:focus-visible,
	.sel:focus-visible,
	.txt:focus-visible,
	.val:focus-visible,
	.add:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}
</style>
