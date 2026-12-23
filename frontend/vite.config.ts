// The app's Vite config: the i18n key parity gate, paraglide's output shape, tailwind, the static adapter with the
// SPA fallback the Rust server answers, and the dev proxy to it.
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig, type Plugin } from 'vite';
import { checkI18nMessageParity } from './scripts/check-i18n-parity.mjs';

/**
 * Fails the build when a message key is present in one locale and missing in another: paraglide-js has no such flag
 * and silently falls back to the base locale. `enforce: 'pre'` and the `config` hook run it before anything else.
 * Vitest runs it too (`vitest.config.ts` merges these plugins); `pnpm run check` calls it itself, as svelte-check
 * never boots Vite.
 */
function i18nKeyParityPlugin(): Plugin {
	return {
		name: 'titus:i18n-key-parity',
		enforce: 'pre',
		config() {
			checkI18nMessageParity();
		}
	};
}

/**
 * paraglide's default output is one module per message, which made unbundled `vite dev` fetch a module per message on
 * a full load. Outside `vite build` it is one module per locale (as `scripts/compile-i18n.mjs` makes for svelte-check
 * and Vitest); the build keeps one per message, which tree-shakes.
 */
export default defineConfig(({ command }) => ({
	plugins: [
		i18nKeyParityPlugin(),
		paraglideVitePlugin({
			project: './project.inlang',
			outdir: './src/lib/paraglide',
			// A choice made in the workspace menu stands above the browser's list, kept in this browser's
			// `localStorage`; without one, the browser's language decides as before. `baseLocale` catches every
			// language that is not Russian.
			strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
			outputStructure: command === 'build' ? 'message-modules' : 'locale-modules'
		}),
		tailwindcss(),
		sveltekit({
			preprocess: vitePreprocess(),
			// Static: the Rust binary serves this bundle and answers any unmatched path with the fallback, since every
			// route reads its content from the API at runtime.
			adapter: adapter({
				fallback: 'index.html'
			})
		})
	],
	server: {
		// Dev only: in production one binary serves this bundle and the API on one origin; under `vite dev` the `/v1`
		// paths would hit SvelteKit's SPA fallback instead of the server. The WebSocket upgrade (`ws`) is the live
		// co-editing socket a later lane opens on the same prefix.
		proxy: {
			'^/v1': {
				target: 'http://127.0.0.1:5300',
				changeOrigin: true,
				ws: true
			}
		}
	}
}));
