// The localisation mechanism's own exit criterion — a message key present in one locale and missing in another must
// fail the build, not silently fall back to the base locale (which is what paraglide-js itself does by default; there
// is no compiler flag for this, so it is enforced here instead).
//
// Single source of truth, imported from three places so the three commands that touch the frontend all see the same
// rule:
//   - `vite.config.ts`'s `i18nKeyParityPlugin` (`vite dev` / `vite build`, and `vitest` — `vitest.config.ts` merges
//     `vite.config.ts`'s plugins).
//   - `vitest.config.ts`, which awaits the compile before any project starts; the parity plugin above rides along.
//   - `package.json`'s `check` script directly, since `svelte-check` never starts a Vite pipeline at all.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FRONTEND_ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');

/**
 * Throws with every offending locale named (and its missing keys listed) when the message files disagree on the key
 * set. Reads `locales` from `project.inlang/settings.json` rather than hardcoding the locale list a second time.
 *
 * `root` is the app's own frontend by default; `scripts/check-i18n-parity.test.mjs` points it at a fixture tree, so
 * the rule itself — not only this app's current files — is what the test proves.
 *
 * @param {string} [root] A directory holding `project.inlang/settings.json` and `messages/{locale}.json`.
 */
export function checkI18nMessageParity(root = FRONTEND_ROOT) {
	const settings = JSON.parse(readFileSync(path.join(root, 'project.inlang', 'settings.json'), 'utf8'));
	/** @type {string[]} */
	const locales = settings.locales;

	const keysByLocale = new Map(
		locales.map((locale) => {
			const file = path.join(root, 'messages', `${locale}.json`);
			const raw = JSON.parse(readFileSync(file, 'utf8'));
			const keys = Object.keys(raw).filter((key) => !key.startsWith('$'));
			return [locale, new Set(keys)];
		})
	);

	const allKeys = new Set();
	for (const keys of keysByLocale.values()) {
		for (const key of keys) allKeys.add(key);
	}

	const problems = [];
	for (const [locale, keys] of keysByLocale) {
		const missing = [...allKeys].filter((key) => !keys.has(key)).sort();
		if (missing.length > 0) {
			problems.push(`  - messages/${locale}.json is missing: ${missing.join(', ')}`);
		}
	}

	if (problems.length > 0) {
		throw new Error(
			[
				'i18n message key parity check failed.',
				'Every locale in project.inlang/settings.json must define exactly the same message keys as every other locale:',
				...problems
			].join('\n')
		);
	}
}

// `node scripts/check-i18n-parity.mjs` — the standalone CLI entry point used by `pnpm run check` (svelte-check never
// boots Vite, so it needs its own explicit gate).
if (import.meta.url === `file://${process.argv[1]}`) {
	try {
		checkI18nMessageParity();
		console.log('i18n message keys: every locale is in parity.');
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
}
