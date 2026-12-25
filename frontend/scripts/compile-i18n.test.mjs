// The language strategy is one constant: the runtime `compileI18n` writes for svelte-check and Vitest is built with
// it, and `vite.config.ts` hands the same constant to `paraglideVitePlugin` for `vite dev` and `vite build`, so a
// change to it cannot split what is tested from what ships.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { strategy } from '../src/lib/paraglide/runtime.js';
import { I18N_STRATEGY } from './compile-i18n.mjs';

describe('the language strategy', () => {
	it('is what the compiled runtime the tests read decides by', () => {
		// the mutation: `compileI18n` given a literal of its own, which drifts from the constant
		expect(strategy).toEqual(I18N_STRATEGY);
	});

	it('is the very constant `vite.config.ts` hands the Vite plugin, with no copy of its own', () => {
		// the mutation: the config's strategy written out again as a literal — a change to one alone would ship a
		// language order nothing tested
		const config = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
		expect(config).toContain("import { I18N_STRATEGY } from './scripts/compile-i18n.mjs';");
		expect(config.match(/strategy:[^,\n]*/g)).toEqual(['strategy: I18N_STRATEGY']);
	});
});
