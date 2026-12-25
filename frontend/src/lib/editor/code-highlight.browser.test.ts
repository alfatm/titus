import { userEvent } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';

import '../../app.css';
import { codeCaretOffset, setCaret } from './caret';
import { setup } from './editor-test-utils';

function codePage() {
	let id = '';
	const ed = setup((model) => {
		[id] = model.insert({}, [{ type: 'code', text: 'const value = "hello";', lang: 'javascript', indent: 0 }]);
	});
	return { ed, id };
}

describe('live code highlighting', () => {
	it('shows tokens and recolours a typed character without moving the caret or storing spans', async () => {
		// Mutation caught: initial highlighting omitted, typed content not recoloured, caret moved, or spans stored.
		const { ed, id } = codePage();
		await tick();
		const txt = ed.txt(id);
		expect(txt.querySelector('.tk-keyword')?.textContent).toBe('const');
		const user = userEvent.setup();
		await user.click(txt);
		setCaret(txt, 16);
		await user.keyboard('X');
		expect(ed.model.block(id)?.text).toBe('const value = "hXello";');
		expect(txt.querySelector('.tk-string')?.textContent).toBe('"hXello"');
		expect(codeCaretOffset(txt)).toBe(17);
		expect(ed.model.block(id)?.text).not.toContain('<span');
	});

	it('Enter keeps the caret on the new line and Ctrl+Z restores text and colours', async () => {
		// Mutation caught: code insertion losing the newline caret, or undo restoring uncoloured DOM.
		const { ed, id } = codePage();
		await tick();
		const txt = ed.txt(id);
		const user = userEvent.setup();
		await user.click(txt);
		setCaret(txt, 5);
		await user.keyboard('{Enter}');
		expect(ed.model.block(id)?.text).toBe('const\n value = "hello";');
		expect(codeCaretOffset(txt)).toBe(6);
		expect(txt.querySelector('.tk-keyword')?.textContent).toBe('const');
		await user.keyboard('{Control>}z{/Control}');
		await vi.waitFor(() => expect(ed.model.block(id)?.text).toBe('const value = "hello";'));
		expect(txt.querySelector('.tk-keyword')?.textContent).toBe('const');
		expect(txt.querySelector('.tk-string')?.textContent).toBe('"hello"');
	});

	it('a paste the browser broke into div lines and breaks is stored as lines and redrawn as highlighted text', async () => {
		// Mutation caught: the redraw after a write skipped for code (the screen keeps the browser's divs, which the next
		// keystroke's read could count differently from what is stored), or a div line read as no line break.
		const { ed, id } = codePage();
		await tick();
		const txt = ed.txt(id);
		txt.focus();
		txt.innerHTML = 'const value = "hello";<div>let a<br></div><div>b</div>';
		txt.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
		await tick();
		expect(ed.model.block(id)?.text).toBe('const value = "hello";\nlet a\nb');
		expect(txt.querySelector('div, br')).toBeNull();
		expect(txt.textContent).toBe('const value = "hello";\nlet a\nb');
		expect([...txt.querySelectorAll('.tk-keyword')].map((el) => el.textContent)).toEqual(['const', 'let']);
	});

	it('removes spans when the language changes to plain text', async () => {
		// Mutation caught: language changes not resynchronising the displayed markup.
		const { ed, id } = codePage();
		await tick();
		const txt = ed.txt(id);
		expect(txt.querySelector('.tk-keyword')).not.toBeNull();
		ed.model.set(id, { lang: '' });
		await tick();
		expect(txt.querySelector('span')).toBeNull();
		expect(txt.textContent).toBe('const value = "hello";');
		expect(ed.model.block(id)?.text).not.toContain('<span');
	});
});
