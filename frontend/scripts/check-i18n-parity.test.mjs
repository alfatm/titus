// The parity rule itself, on a fixture tree: an app whose locales agree must pass and one whose Russian is short of
// a key must fail, naming it. `scripts/check-i18n-parity.mjs` is also what `vite build` and `pnpm run check` run
// against this app's own messages, which the last case here asserts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkI18nMessageParity } from './check-i18n-parity.mjs';

const made = [];

/** A frontend root holding `project.inlang/settings.json` and the given `messages/{locale}.json`. */
function fixture(messages) {
	const root = mkdtempSync(path.join(tmpdir(), 'titus-i18n-'));
	mkdirSync(path.join(root, 'project.inlang'), { recursive: true });
	mkdirSync(path.join(root, 'messages'), { recursive: true });
	writeFileSync(
		path.join(root, 'project.inlang', 'settings.json'),
		JSON.stringify({ baseLocale: 'en', locales: Object.keys(messages) })
	);
	for (const [locale, keys] of Object.entries(messages)) {
		writeFileSync(path.join(root, 'messages', `${locale}.json`), JSON.stringify(keys));
	}
	made.push(root);
	return root;
}

afterAll(() => {
	for (const root of made) rmSync(root, { recursive: true, force: true });
});

describe('checkI18nMessageParity', () => {
	it('fails when a key present in en is missing in ru', () => {
		const root = fixture({ en: { shell_hello: 'Hello', shell_bye: 'Bye' }, ru: { shell_hello: 'Привет' } });
		expect(() => checkI18nMessageParity(root)).toThrow(/messages\/ru\.json is missing: shell_bye/);
	});

	it('passes when every locale names the same keys', () => {
		const root = fixture({ en: { shell_hello: 'Hello', shell_bye: 'Bye' }, ru: { shell_hello: 'Привет', shell_bye: 'Пока' } });
		expect(() => checkI18nMessageParity(root)).not.toThrow();
	});

	it("passes on this app's own messages", () => {
		expect(() => checkI18nMessageParity()).not.toThrow();
	});
});
