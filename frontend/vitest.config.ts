// Vitest config over the app's Vite config: a `node` project, a jsdom `client` project for the tests that touch
// `document` and `localStorage`, and a `browser` project running real Chromium.
import { svelteTesting } from '@testing-library/svelte/vite';
import { playwright } from '@vitest/browser-playwright';
import type { Plugin } from 'vite';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';
import { compileI18n } from './scripts/compile-i18n.mjs';

const EXCLUDE = ['**/node_modules/**', '**/dist/**'];

// `*.svelte.test.ts` marks a test that needs a DOM; everything else runs under plain `node`. Tests of the node
// scripts themselves sit beside them in `scripts/`.
const CLIENT_TESTS = ['src/**/*.svelte.{test,spec}.ts'];
const NODE_TESTS = ['src/**/*.{test,spec}.ts', 'scripts/**/*.test.mjs'];
// The caret, block selection and `contenteditable` editing behave only in a real browser: jsdom never moves a
// caret on its own, never runs the browser's editing rules, and its selection is inert — so the editor tests
// that count plain-text offsets across remote edits run in Chromium instead.
const BROWSER_TESTS = ['src/**/*.browser.test.ts'];

/**
 * Keeps a styled component's compiled code out of `fsModuleCache`. Its `<style>` is a separate virtual module that
 * vite-plugin-svelte fills from the component's compile in the same process; a run that stopped after caching the
 * component but before reaching its style (a timed-out hook, a failing import, an interrupt) left every later run
 * serving the component from disk with nothing to fill the style from, and the raw `.svelte` file went to Tailwind
 * as CSS. Compiling these few each run costs little; their styles and everything else stay cached.
 */
function svelteStyleCacheGuard(): Plugin {
	return {
		name: 'titus:svelte-style-cache-guard',
		configureVitest({ defineCacheKeyGenerator }) {
			defineCacheKeyGenerator(({ id, sourceCode }) =>
				id.endsWith('.svelte') && /<style[\s>]/.test(sourceCode) ? false : undefined
			);
		}
	};
}

// `vite.config.ts` is a function of the command, so it is called with this run's environment before the merge.
// The paraglide output is compiled here rather than left to the merged plugin's hooks, which a Vitest run need not
// drive: every test that renders the shell imports `m` from it.
export default defineConfig(async (env) => {
	await compileI18n();
	return mergeConfig(
		await viteConfig(env),
		defineConfig({
			plugins: [svelteStyleCacheGuard()],
			test: {
				// Transforming modules is most of a small run; this keeps the transforms on disk across runs.
				fsModuleCache: true,
				projects: [
					{
						extends: true,
						test: {
							name: 'server',
							environment: 'node',
							include: NODE_TESTS,
							exclude: [...EXCLUDE, ...CLIENT_TESTS, ...BROWSER_TESTS]
						}
					},
					{
						extends: true,
						// Resolves Svelte's browser build (else `mount` gets the SSR build) and cleans the DOM between tests.
						plugins: [svelteTesting()],
						test: {
							name: 'client',
							environment: 'jsdom',
							include: CLIENT_TESTS,
							exclude: [...EXCLUDE, ...BROWSER_TESTS]
						}
					},
					{
						extends: true,
						// Real Chromium (the `playwright` dev dependency launches the Chromium build already in
						// `~/.cache/ms-playwright`; the config never downloads a browser). The editor's caret,
						// selection and `contenteditable` behaviour only exists here, as the comment on
						// `BROWSER_TESTS` says. No `svelteTesting()` here: these tests mount with plain Svelte,
						// nothing imports `@testing-library/*`.
						// Svelte answers the `browser` condition with the client build; without it the
						// browser project loads the server build and `mount` refuses to run.
						resolve: { conditions: ['browser'] },
						// Named, not left to Vite's scan: a run that meets a half-written file fails the scan and keeps a
						// partial cache, and the next clean run then finds the rest midway and reloads the page under its
						// tests. A package first used in a component joins this list.
						optimizeDeps: {
							include: [
								'@lucide/svelte',
								'@tanstack/svelte-query',
								'@ui-sdk/svelte/alert-dialog',
								'@ui-sdk/svelte/button',
								'@ui-sdk/svelte/dialog',
								'@ui-sdk/svelte/menu',
								'@ui-sdk/svelte/popover',
								'@ui-sdk/svelte/toast',
								'@ui-sdk/svelte/tooltip',
								'fractional-indexing',
								'mermaid',
								'temml',
								'yjs',
								'zod'
							]
						},
						test: {
							name: 'browser',
							include: BROWSER_TESTS,
							exclude: EXCLUDE,
							setupFiles: ['src/lib/test-support/browser-storage.ts'],
							browser: {
								enabled: true,
								headless: true,
								provider: playwright(),
								instances: [{ browser: 'chromium' }]
							}
						}
					}
				]
			}
		})
	);
});
