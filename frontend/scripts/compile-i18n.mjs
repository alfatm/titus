// Runs the paraglide-js compiler outside of Vite, for commands that never boot a Vite pipeline (`svelte-check`, via
// `pnpm run check`) but still need `src/lib/paraglide/{messages,runtime}.js` on disk to type-check `m.*` imports.
// `vite dev`/`vite build` get the equivalent through `paraglideVitePlugin` in `vite.config.ts` instead — this is not a
// second mechanism, just the one compiler (`compile()` from `@inlang/paraglide-js`) invoked from a second place. Its
// output is one module per locale, as `vite dev` writes it: one per message is for `vite build` only.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@inlang/paraglide-js';

const FRONTEND_ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

export async function compileI18n() {
	await compile({
		project: path.join(FRONTEND_ROOT, 'project.inlang'),
		outdir: path.join(FRONTEND_ROOT, 'src/lib', 'paraglide'),
		// The same strategy as `paraglideVitePlugin` in `vite.config.ts`, so what is type-checked and tested is what
		// ships: the stored choice, then the browser's list, then the base locale.
		strategy: ['localStorage', 'preferredLanguage', 'baseLocale'],
		outputStructure: 'locale-modules'
	});
}

// `node scripts/compile-i18n.mjs`
if (import.meta.url === `file://${process.argv[1]}`) {
	await compileI18n();
}
