<!--
	@component
	The field a comment is written in (D-035): one line that grows with what is typed up to 180 px, then scrolls.
	Enter sends, Shift+Enter breaks the line, and an IME's Enter is the IME's. Its own undo is the browser's: the
	page's undo keys leave a textarea alone. While a send is under way it is read-only, so a second Enter sends
	nothing.
-->
<script lang="ts">
	let {
		value,
		placeholder,
		label,
		readonly = false,
		oninput,
		onsubmit
	}: {
		value: string;
		placeholder: string;
		label: string;
		/** True while a send is under way. */
		readonly?: boolean;
		oninput: (value: string) => void;
		onsubmit: () => void;
	} = $props();

	let field = $state<HTMLTextAreaElement | null>(null);

	/** The tallest the field grows before it scrolls. */
	const MAX_HEIGHT = 180;

	// The height follows the text, the value set from outside (a draft, a cleared field) included.
	$effect(() => {
		void value;
		const el = field;
		if (el === null) return;
		el.style.height = 'auto';
		el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
	});

	/** The caret into the field at the end of its text. */
	export function focus(): void {
		const el = field;
		if (el === null) return;
		el.focus();
		const end = el.value.length;
		el.setSelectionRange(end, end);
	}

	function onKeydown(event: KeyboardEvent): void {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key !== 'Enter' || event.shiftKey) return;
		event.preventDefault();
		if (readonly) return;
		onsubmit();
	}
</script>

<textarea
	bind:this={field}
	class="cm-input"
	rows="1"
	spellcheck="false"
	{placeholder}
	aria-label={label}
	{readonly}
	{value}
	oninput={(event) => oninput(event.currentTarget.value)}
	onkeydown={onKeydown}
></textarea>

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
</style>
