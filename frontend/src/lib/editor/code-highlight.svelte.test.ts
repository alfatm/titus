import { describe, expect, it } from 'vitest';
import { highlightCode, highlightLang } from './code-highlight';

describe('code highlighting', () => {
	it('colours JavaScript tokens in rule order', () => {
		// Mutation caught: a keyword, string, number, comment or call classified as plain text.
		const html = highlightCode('const a = "hi"; call(42); // note', 'javascript');
		for (const token of ['keyword">const', 'string">"hi"', 'function">call', 'number">42', 'comment">// note']) {
			expect(html).toContain(`class="tk-${token}</span>`);
		}
	});

	it('resolves aliases and refuses unknown languages', () => {
		// Mutation caught: aliases ignored, unknown names treated as languages, or lookup case kept.
		expect(highlightLang(' TS ')).toBe('typescript');
		expect(highlightLang('py')).toBe('python');
		expect(highlightLang('not-a-language')).toBeUndefined();
		expect(highlightLang('')).toBeUndefined();
		expect(highlightCode('<a>&', 'not-a-language')).toBe('&lt;a&gt;&amp;');
		expect(highlightCode('<a>&', '')).toBe('&lt;a&gt;&amp;');
	});

	it('escapes token text and leaves a trailing break for the last empty line', () => {
		// Mutation caught: raw token markup emitted or the final break omitted.
		expect(highlightCode('"<a>&"\n', 'js')).toBe('<span class="tk-string">"&lt;a&gt;&amp;"</span>\n<br>');
		expect(highlightCode('<a>&\n', undefined)).toBe('&lt;a&gt;&amp;\n<br>');
	});

	it('uses CSS brace state to distinguish selectors from properties', () => {
		// Mutation caught: CSS depth ignored or a property treated as a selector.
		const html = highlightCode('body { color: red }', 'css');
		expect(html).toContain('<span class="tk-tag">body</span>');
		expect(html).toContain('<span class="tk-property">color</span>');
	});

	it('recognizes bash comments at a word boundary but not inside a word', () => {
		// Mutation caught: every hash starts a comment, or a line-start hash is not a comment.
		expect(highlightCode('foo#bar\n# comment', 'bash')).toBe('foo#bar\n<span class="tk-comment"># comment</span>');
	});

	it('does not tokenize text at the size limit', () => {
		// Mutation caught: the size cap omitted or changed from exclusive to inclusive.
		const text = 'const ' + 'x'.repeat(199994);
		expect(highlightCode(text, 'js')).toBe(text);
		expect(highlightCode(text.slice(0, -1), 'js')).toContain('<span class="tk-keyword">const</span>');
	});
});
