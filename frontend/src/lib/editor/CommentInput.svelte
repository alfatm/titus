<!--
	@component
	The field a comment is written in (D-035): one line that grows with what is typed up to 180 px, then scrolls.
	Enter sends, Shift+Enter breaks the line, and an IME's Enter is the IME's. Its own undo is the browser's: the
	page's undo keys leave a textarea alone. While a send is under way it is read-only, so a second Enter sends
	nothing.

	Given `people`, an `@` where a name can start lists the members it finds under the field, in its box: the arrows
	move through them, Enter, Tab or a press takes one, and its label stands in the text in place of what was typed.
	Escape is the host's: it closes the list first (`closeMentionList`). The list closes as the field loses the focus.
-->
<script lang="ts">
	import { onDestroy, tick } from 'svelte';

	import * as m from '#lib/paraglide/messages.js';
	import { holdMentionList, labelFor, mentionQuery, peopleFor } from './comment-mentions';
	import type { MentionPerson } from './page-ops';

	let {
		value,
		placeholder,
		label,
		readonly = false,
		people,
		oninput,
		onsubmit
	}: {
		value: string;
		placeholder: string;
		label: string;
		/** True while a send is under way. */
		readonly?: boolean;
		/** The members an `@` may name; without it, an `@` is text. */
		people?: () => Promise<readonly MentionPerson[]>;
		oninput: (value: string) => void;
		onsubmit: () => void;
	} = $props();

	let field = $state<HTMLTextAreaElement | null>(null);

	/** The tallest the field grows before it scrolls. */
	const MAX_HEIGHT = 180;
	/** The most rows the list shows. */
	const MAX_ROWS = 8;

	const uid = $props.id();
	const listId = `${uid}-people`;

	/** The id of the list's row `at`. */
	function rowId(at: number): string {
		return `${uid}-person-${at}`;
	}

	/** The list under the field: the `@` it answers, what follows it, its rows and the active one; null: none stands. */
	let list = $state<{ start: number; query: string; rows: MentionPerson[]; active: number } | null>(null);
	/** The members asked at this opening, a refusal read as null; null: not asked yet. */
	let asked: Promise<readonly MentionPerson[] | null> | null = null;
	/** Counts what moved the field on: an answer to an earlier look shows nothing. */
	let looks = 0;
	/** The `@` whose list Escape closed: it lists nothing again until the caret leaves it. */
	let dismissed: number | null = null;

	// The height follows the text, the value set from outside (a draft, a cleared field) included.
	$effect(() => {
		void value;
		const el = field;
		if (el === null) return;
		el.style.height = 'auto';
		el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
	});

	onDestroy(() => reset());

	/** The caret into the field at the end of its text. */
	export function focus(): void {
		const el = field;
		if (el === null) return;
		el.focus();
		const end = el.value.length;
		el.setSelectionRange(end, end);
	}

	/** The list taken down; the opening goes on. */
	function hide(): void {
		if (list === null) return;
		list = null;
		holdMentionList(null);
	}

	/** The opening over: the list down, the members to be asked again at the next. */
	function reset(): void {
		looks += 1;
		asked = null;
		hide();
	}

	/** Escape, through the host (`closeMentionList`, which has let the list go already). */
	function dismiss(): void {
		looks += 1;
		dismissed = list?.start ?? null;
		list = null;
	}

	/** The `@` under the caret looked up: a hit lists the members it finds, asked once per opening; none closes. */
	async function look(): Promise<void> {
		looks += 1;
		const mine = looks;
		const ask = people;
		const el = field;
		if (ask === undefined || el === null) return;
		const caret = el.selectionStart;
		const hit = caret === el.selectionEnd ? mentionQuery(el.value, caret) : null;
		if (hit === null) {
			dismissed = null;
			reset();
			return;
		}
		if (hit.start === dismissed) return;
		if (list !== null && list.start === hit.start && list.query === hit.query) return;
		if (asked === null) {
			asked = ask().then(
				(all) => all,
				(error: unknown) => {
					console.warn('could not list the members', error);
					return null;
				}
			);
		}
		const all = await asked;
		if (mine !== looks || field !== el) return;
		const rows = all === null ? [] : peopleFor(hit.query, all, MAX_ROWS);
		if (rows.length === 0) {
			hide();
			return;
		}
		list = { start: hit.start, query: hit.query, rows, active: 0 };
		holdMentionList(dismiss);
	}

	/** The active row moved by `by`, round the ends, and scrolled into view. */
	function move(by: number): void {
		const open = list;
		if (open === null) return;
		const count = open.rows.length;
		const active = (open.active + by + count) % count;
		list = { ...open, active };
		void tick().then(() => document.getElementById(rowId(active))?.scrollIntoView({ block: 'nearest' }));
	}

	/** `person` taken: `@query` becomes their label and one space, the caret after it, told as typing is. */
	function pick(person: MentionPerson): void {
		const open = list;
		const el = field;
		if (open === null || el === null) return;
		const named = labelFor(person);
		const end = open.start + 1 + open.query.length;
		const next = `${el.value.slice(0, open.start)}${named} ${el.value.slice(end)}`;
		const caret = open.start + named.length + 1;
		reset();
		el.value = next;
		el.setSelectionRange(caret, caret);
		oninput(next);
		void tick().then(() => {
			if (field === el && el.value === next && el.selectionStart !== caret) el.setSelectionRange(caret, caret);
		});
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		const open = list;
		if (open !== null && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
			event.preventDefault();
			move(event.key === 'ArrowDown' ? 1 : -1);
			return;
		}
		if (open !== null && (event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
			event.preventDefault();
			const person = open.rows[open.active];
			if (person !== undefined) pick(person);
			return;
		}
		if (event.key !== 'Enter' || event.shiftKey) return;
		event.preventDefault();
		if (readonly) return;
		onsubmit();
	}

	/** The keys that move the caret without typing. */
	const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

	function onKeyup(event: KeyboardEvent): void {
		if (CARET_KEYS.has(event.key)) void look();
	}
</script>

<textarea
	bind:this={field}
	class="cm-input"
	rows="1"
	spellcheck="false"
	{placeholder}
	aria-label={label}
	role={people === undefined ? undefined : 'combobox'}
	aria-expanded={people === undefined ? undefined : list !== null}
	aria-controls={list === null ? undefined : listId}
	aria-activedescendant={list === null ? undefined : rowId(list.active)}
	{readonly}
	{value}
	oninput={(event) => {
		oninput(event.currentTarget.value);
		void look();
	}}
	onclick={() => void look()}
	onkeydown={onKeydown}
	onkeyup={onKeyup}
	onblur={reset}
></textarea>
{#if list !== null}
	{@const active = list.active}
	<div id={listId} class="cm-people" role="listbox" aria-label={m.comments_people()}>
		{#each list.rows as person, i (person.id)}
			<!-- The field drives the keys, so a row carries no handler of its own beyond the pointer; a press keeps the
			     focus in the field. -->
			<!-- svelte-ignore a11y_click_events_have_key_events -->
			<div
				id={rowId(i)}
				class="cm-person-row"
				class:active={i === active}
				role="option"
				tabindex="-1"
				aria-selected={i === active}
				onmousedown={(event) => event.preventDefault()}
				onmousemove={() => {
					if (list !== null && list.active !== i) list = { ...list, active: i };
				}}
				onclick={() => pick(person)}
			>
				<span class="cm-person-name">{person.name}</span>
				{#if person.email !== null}<span class="cm-person-email">{person.email}</span>{/if}
			</div>
		{/each}
	</div>
{/if}

<style>
	/* offidia's comments.css: the field in the page's side tone, the accent's border while it is written in. */
	.cm-input {
		display: block;
		box-sizing: border-box;
		width: 100%;
		max-height: 180px;
		margin: 0;
		resize: none;
		overflow-y: auto;
		font: inherit;
		font-size: 14px;
		line-height: 1.5;
		color: var(--fg);
		background: var(--side);
		border: 1px solid var(--line);
		border-radius: 6px;
		padding: 5px 8px;
		outline: none;
	}

	.cm-input:focus {
		border-color: var(--accent);
	}

	/* The members under the field, in the flow of its box: the menu's rows (popups.css `.menu .item`), shorter. */
	.cm-people {
		max-height: 200px;
		overflow-y: auto;
		margin-top: 4px;
		padding: 4px 0;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: var(--bg);
		font-size: 14px;
		user-select: none;
	}

	.cm-person-row {
		display: flex;
		align-items: baseline;
		gap: 8px;
		padding: 5px 10px;
		margin: 0 4px;
		border-radius: 5px;
		cursor: pointer;
		outline: none;
	}

	.cm-person-row.active {
		background: var(--hover);
	}

	.cm-person-name {
		flex: none;
		max-width: 60%;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.cm-person-email {
		min-width: 0;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 12px;
		color: var(--faint);
	}
</style>
