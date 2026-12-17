// Vitest config over the app's Vite config: a `node` project, a jsdom `client` project for the tests that touch
// `document` and `localStorage`, and a `browser` project running real Chromium.
import { svelteTesting } from '@testing-library/svelte/vite';
import { playwright } from '@vitest/browser-playwright';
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

// `vite.config.ts` is a function of the command, so it is called with this run's environment before the merge.
// The paraglide output is compiled here rather than left to the merged plugin's hooks, which a Vitest run need not
// drive: every test that renders the shell imports `m` from it.
export default defineConfig(async (env) => {
	await compileI18n();
	return mergeConfig(
		await viteConfig(env),
		defineConfig({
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
						test: {
							name: 'browser',
							include: BROWSER_TESTS,
							exclude: EXCLUDE,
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
