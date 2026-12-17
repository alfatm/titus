// Vitest config over the app's Vite config: a `node` project and a jsdom `client` project for the tests that touch
// `document` and `localStorage`.
import { svelteTesting } from '@testing-library/svelte/vite';
import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.ts';
import { compileI18n } from './scripts/compile-i18n.mjs';

const EXCLUDE = ['**/node_modules/**', '**/dist/**'];

// `*.svelte.test.ts` marks a test that needs a DOM; everything else runs under plain `node`. Tests of the node
// scripts themselves sit beside them in `scripts/`.
const CLIENT_TESTS = ['src/**/*.svelte.{test,spec}.ts'];
const NODE_TESTS = ['src/**/*.{test,spec}.ts', 'scripts/**/*.test.mjs'];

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
							exclude: [...EXCLUDE, ...CLIENT_TESTS]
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
							exclude: EXCLUDE
						}
					}
				]
			}
		})
	);
});
