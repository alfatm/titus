/**
 * `drawDiagram` over the real Mermaid library (D-048): what it draws, what a peer's hostile code cannot make it do, the
 * settings a diagram's own text may not change, the order of the draws and the answers kept. Each test names the
 * mutation it catches.
 */
import { describe, expect, it } from 'vitest';
import { createMermaid } from 'mermaid';

import * as m from '#lib/paraglide/messages.js';
import { DIAGRAM_MAX, SITE_CONFIG, diagramOnly, diagramTitle, drawDiagram, shownView, svgDataUrl } from './mermaid';
import type { Drawn } from './mermaid';

/** The drawing of `code`, failing the test when it does not draw. */
async function drawn(code: string, dark = false): Promise<Drawn> {
	const out = await drawDiagram(code, dark);
	if ('error' in out) throw new Error(`no drawing: ${out.error}`);
	return out;
}

/** What in an SVG could run, load or link anything: a script, a frame, foreign markup, a style sheet, a picture, a
 * link or an address that is not a reference inside the drawing itself. */
function active(svg: string): string[] {
	const tags = [...svg.matchAll(/<(script|foreignObject|iframe|style|image|img|a|use)\b/gi)].map((one) => one[0]);
	const hrefs = [...svg.matchAll(/\bhref\s*=\s*"([^"]*)"/gi)].map((one) => one[1]).filter((href) => !href.startsWith('#'));
	const urls = [...svg.matchAll(/url\(\s*['"]?([^)'"]*)/gi)].map((one) => one[1]).filter((url) => !url.startsWith('#'));
	const handlers = [...svg.matchAll(/\son[a-z]+\s*=/gi)].map((one) => one[0]);
	return [...tags, ...hrefs, ...urls, ...handlers];
}

describe('a diagram drawn', () => {
	it('draws a flowchart as an SVG with its natural size, light and dark apart, and keeps the answer', async () => {
		// Mutation caught: no drawing, or no size (the image would have none); the theme ignored (the dark page would show
		// the light drawing); the cache keyed without the theme, or dropped (each keystroke drawing again).
		const code = 'flowchart LR\n  A[Start] --> B{Check}';
		const light = await drawn(code);
		expect(light.svg.startsWith('<svg')).toBe(true);
		expect(light.width).toBeGreaterThan(0);
		expect(light.height).toBeGreaterThan(0);
		const dark = await drawn(code, true);
		expect(dark.svg).not.toBe(light.svg);
		expect(await drawDiagram(code, false)).toBe(light);
	});

	it('answers a code that does not parse, or names no kind, with the reason as text', async () => {
		// Mutation caught: a parse error thrown out of the draw (the view would show nothing); the library's own words for
		// an unknown kind (how to register a plugin) shown to the member.
		const bad = await drawDiagram('flowchart LR\n  A -->', false);
		expect('error' in bad && bad.error).toMatch(/line 2/i);
		expect(await drawDiagram('hello world', false)).toEqual({ error: m.mermaid_unknown() });
	});

	it('draws nothing past 20 000 characters, and says so', async () => {
		// Mutation caught: the limit dropped (a peer's huge code hangs every tab) or off by one.
		const head = 'flowchart LR\n  A --> B\n%% ';
		const at = head + 'x'.repeat(DIAGRAM_MAX - head.length);
		expect('svg' in (await drawDiagram(at, false))).toBe(true);
		const over = await drawDiagram(at + 'x', false);
		expect(over).toEqual({ error: m.mermaid_too_long({ max: '20,000' }) });
	});
});

describe("a peer's hostile code", () => {
	it('draws markup in a label as its text, and no element of it', async () => {
		// Mutation caught: HTML labels on (the label's `<img onerror>` would be an element of the drawing).
		const out = await drawn('flowchart LR\n  A["<b>x</b><img src=x onerror=alert(1)>"] --> B');
		expect(active(out.svg)).toEqual([]);
		expect(out.svg).toContain('&lt;img');
	});

	it('links nowhere: a `javascript:` link and a web link are refused', async () => {
		// Mutation caught: the security level loosened (`strict` keeps the web link, `loose` the script).
		const out = await drawn('flowchart LR\n  A --> B\n  click A href "javascript:alert(1)"\n  click B href "https://evil.example/x"');
		expect(active(out.svg)).toEqual([]);
		expect(out.svg).not.toContain('javascript');
		expect(out.svg).not.toContain('evil.example');
	});

	it('an `%%{init}%%` that asks for loose security and a callback changes nothing', async () => {
		// Mutation caught: `securityLevel` taken from the diagram's own text (a click callback bound, a link kept).
		const out = await drawn(
			'%%{init: {"securityLevel": "loose", "secure": []}}%%\nflowchart LR\n  A --> B\n  click A call alert(1)\n  click B href "https://evil.example"'
		);
		expect(active(out.svg)).toEqual([]);
		expect(out.svg).not.toContain('alert');
		expect(out.svg).not.toContain('evil.example');
	});

	it('an outside font or picture named by the diagram is never addressed', async () => {
		// Mutation caught: picture labels on, or a font's address written into the drawing (the image would ask another
		// site for it in an export read elsewhere).
		const out = await drawn(
			'%%{init: {"fontFamily": "Evil, url(https://evil.example/f.woff)", "themeVariables": {"fontFamily": "url(https://evil.example/g)"}, "imageLabels": true}}%%\n' +
				'flowchart LR\n  A["<img src=\'https://evil.example/p.png\'>"] --> B'
		);
		expect(active(out.svg)).toEqual([]);
		expect(out.svg).not.toMatch(/url\([^)]*evil/);
	});

	it("the keys a diagram's text cannot set are the library's list and ours, and its text changes none of them", async () => {
		// Mutation caught: our keys left out of `secure`; the library's list shrinking in an upgrade unnoticed; the
		// security level or the length limit taken from the diagram.
		const api = createMermaid();
		api.initialize({ ...SITE_CONFIG, secure: [...SITE_CONFIG.secure] });
		const prepared = await api.prepare(
			'%%{init: {"securityLevel": "loose", "maxTextSize": 999999, "logLevel": 0, "deterministicIds": true, "secure": []}}%%\nflowchart LR\n  A --> B'
		);
		expect(prepared.config.securityLevel).toBe('stricter');
		expect(prepared.config.maxTextSize).toBe(DIAGRAM_MAX);
		expect(prepared.config.logLevel).toBe(5);
		expect(prepared.config.deterministicIds).not.toBe(true);
		expect([...(prepared.config.secure ?? [])]).toEqual([
			'secure',
			'securityLevel',
			'startOnLoad',
			'maxTextSize',
			'suppressErrorRendering',
			'maxEdges',
			'logLevel',
			'deterministicIds',
			'deterministicIDSeed'
		]);
		expect(prepared.warnings.filter((w) => w.code === 'CONFIG_SECURE_KEY').map((w) => w.path)).toEqual([
			'securityLevel',
			'maxTextSize',
			'logLevel',
			'deterministicIds',
			'secure'
		]);
	});
});

describe('the draws', () => {
	it('run one at a time in the order asked, and one no longer wanted before its turn is skipped', async () => {
		// Mutation caught: draws run at once (answers out of order, a slow old code over a new one); an aborted draw still
		// drawn (each keystroke a draw the view throws away).
		const order: string[] = [];
		const first = drawDiagram('flowchart LR\n  O1 --> O2', false).then(() => order.push('first'));
		const stop = new AbortController();
		const skipped = drawDiagram('flowchart LR\n  S1 --> S2', false, stop.signal);
		stop.abort();
		const third = drawDiagram('flowchart LR\n  T1 --> T2', false).then(() => order.push('third'));
		await expect(skipped).rejects.toThrow();
		await Promise.all([first, third]);
		expect(order).toEqual(['first', 'third']);
	});

	it('keep a few dozen answers: the oldest goes past them', async () => {
		// Mutation caught: the cache unbounded (every code typed kept for the tab's life) or not kept at all.
		const code = (n: number): string => `flowchart LR\n  K${n} --> L${n}`;
		const kept = await drawDiagram(code(0), false);
		expect(await drawDiagram(code(0), false)).toBe(kept);
		for (let n = 1; n <= 48; n++) await drawDiagram(code(n), false);
		expect(await drawDiagram(code(0), false)).not.toBe(kept);
	});
});

describe('the helpers', () => {
	it("a diagram's title is its accTitle, else its front matter's title, else none", () => {
		// Mutation caught: the alt left empty for a titled diagram, or the front matter's quotes kept.
		expect(diagramTitle('flowchart LR\n  accTitle: Sign-in flow\n  A --> B')).toBe('Sign-in flow');
		expect(diagramTitle('---\ntitle: "Release steps"\n---\nflowchart LR\n  A --> B')).toBe('Release steps');
		expect(diagramTitle('flowchart LR\n  A --> B')).toBe('');
	});

	it('shows both until chosen where the page can change, the diagram alone where it cannot, and the choice either way', () => {
		// Mutation caught: the defaults swapped; a chosen view ignored on a read-only page; a diagram alone told apart by
		// its language case.
		expect(shownView({}, false)).toBe('split');
		expect(shownView({}, true)).toBe('preview');
		expect(shownView({ mview: 'code' }, true)).toBe('code');
		expect(diagramOnly({ type: 'code', lang: 'Mermaid', mview: 'preview' })).toBe(true);
		expect(diagramOnly({ type: 'code', lang: 'rust', mview: 'preview' })).toBe(false);
		expect(diagramOnly({ type: 'code', lang: 'mermaid', mview: 'split' })).toBe(false);
	});

	it('an SVG goes into a `data:` address whole', () => {
		// Mutation caught: the SVG not escaped (a `#` or `%` in it cutting the address short).
		const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>50% #1</text></svg>';
		const url = svgDataUrl(svg);
		expect(url.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
		expect(decodeURIComponent(url.slice(url.indexOf(',') + 1))).toBe(svg);
	});
});
