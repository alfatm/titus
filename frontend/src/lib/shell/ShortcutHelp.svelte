<script lang="ts">
	import { Dialog, DialogBackdrop, DialogContent } from '@ui-sdk/svelte/dialog';
	import * as m from '#lib/paraglide/messages.js';
	import { closeShortcutHelp, shortcutHelp } from './shortcut-help.svelte';
	import { shortcutLabel, shortcutSections } from './shortcuts';
</script>

<Dialog bind:open={shortcutHelp.open} modal>
	<DialogBackdrop class="shortcuts-back" />
	<DialogContent class="shortcuts-dialog" aria-label={m.shortcuts_title()}>
		<h2>{m.shortcuts_title()}</h2>
		{#each shortcutSections() as section (section.title)}
			<section>
				<h3>{section.title}</h3>
				<table>
					<tbody>
						{#each section.rows as row (row.label)}
							<tr>
								<td>{row.label}</td>
								<td>
									{#each row.keys as key (key)}
										<kbd>{shortcutLabel(key)}</kbd>
									{/each}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</section>
		{/each}
		<button type="button" onclick={closeShortcutHelp}>{m.shortcuts_close()}</button>
	</DialogContent>
</Dialog>

<style>
	:global(.shortcuts-back[data-slot='dialog-backdrop']) {
		position: fixed; inset: 0; z-index: 80; background: rgba(15, 15, 15, 0.45);
	}
	:global(.shortcuts-dialog[data-slot='dialog-content']) {
		position: fixed; top: 8vh; left: 50%; transform: translateX(-50%); z-index: 81;
		width: min(680px, calc(100% - 48px)); max-height: 84vh; overflow: auto;
		background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow);
		padding: 18px 24px; font-size: 14px;
	}
	:global(.shortcuts-dialog h2) { font-size: 18px; font-weight: 600; }
	:global(.shortcuts-dialog h3) { margin: 16px 0 6px; color: var(--muted); font-weight: 600; }
	:global(.shortcuts-dialog table) { width: 100%; border-collapse: collapse; }
	:global(.shortcuts-dialog td) { padding: 4px 0; vertical-align: top; }
	:global(.shortcuts-dialog td:last-child) { text-align: right; white-space: nowrap; }
	:global(.shortcuts-dialog kbd) {
		display: inline-block; padding: 2px 5px; margin-left: 4px; border: 1px solid var(--line);
		border-radius: 4px; font: inherit; font-size: 12px; background: var(--hover);
	}
	:global(.shortcuts-dialog button) {
		margin-top: 16px; padding: 5px 12px; border: 0; border-radius: 5px;
		background: var(--hover); color: var(--fg); cursor: pointer;
	}
</style>
