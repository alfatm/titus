/**
 * TeX drawn as MathML (server project, D-040): nothing before the load, the source in the annotation after it, a
 * formula that does not parse or reaches past its bounds answered as a reason and never thrown. Each test names in a
 * comment the mutation it catches.
 */
import { describe, expect, it } from 'vitest';

import { loadTex, MAX_SOURCE, texLoaded, texMarkup, whenTexLoaded } from './tex';

describe('texMarkup', () => {
	it('answers a reason before the load, and MathML carrying its source after it', async () => {
		// Mutation caught: the markup drawn by a library not yet there (a throw); the waiters not told; the annotation
		// left out (a copy into another app loses the TeX); inline and displayed drawn alike.
		expect(texLoaded()).toBe(false);
		expect('error' in texMarkup('x^2', false)).toBe(true);
		let told = 0;
		whenTexLoaded(() => told++);
		await loadTex();
		expect(told).toBe(1);
		const inline = texMarkup('x^2', false);
		expect('mathml' in inline && inline.mathml).toContain('<annotation encoding="application/x-tex">x^2</annotation>');
		const display = texMarkup('x^2', true);
		expect('mathml' in display && display.mathml).toContain('display="block"');
		expect('mathml' in inline && inline.mathml).not.toContain('display="block"');
	});

	it('a formula that does not parse comes back as its reason, and one past the bounds is refused', async () => {
		// Mutation caught: `throwOnError` off (a bad formula drawn as red markup instead of the source); a throw reaching
		// the caller; the length bound dropped; a self-calling macro let run (`maxExpand` unbounded hangs the page).
		await loadTex();
		expect('error' in texMarkup('\\frac{', false)).toBe(true);
		expect('error' in texMarkup('x'.repeat(MAX_SOURCE + 1), false)).toBe(true);
		expect('mathml' in texMarkup('x'.repeat(MAX_SOURCE), false)).toBe(true);
		expect('error' in texMarkup('\\def\\a{\\a}\\a', false)).toBe(true);
	});

	it("a peer's link, class or style draws nothing of the kind", async () => {
		// Mutation caught: `trust` on (a `javascript:` link or a page-wide class written into the equation).
		await loadTex();
		for (const tex of ['\\href{javascript:alert(1)}{x}', '\\class{evil}{x}', '\\style{position:fixed}{x}']) {
			const made = texMarkup(tex, false);
			const markup = 'mathml' in made ? made.mathml : '';
			expect(markup, tex).not.toMatch(/href=|class="evil"|position:\s*fixed/);
		}
	});

	it('the same source is drawn once', async () => {
		// Mutation caught: the cache keyed by something other than the source and the mode (each draw parsing again,
		// or an inline drawing served for a displayed one).
		await loadTex();
		expect(texMarkup('a+b', false)).toBe(texMarkup('a+b', false));
		expect(texMarkup('a+b', true)).not.toBe(texMarkup('a+b', false));
	});
});
