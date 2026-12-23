// offidia's small sticky-regex tokenizer (code-highlight.js). Its spans are display-only.
type State = { d: number };
type Token = string | null | { html: string };
type Classifier = (match: string, text: string, end: number, state: State) => Token;
type Rule = [RegExp, string | null | Classifier, boolean?];

const HL_ALIAS: Record<string, string> = {
	js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
	ts: 'typescript', tsx: 'typescript', py: 'python', python3: 'python', sh: 'bash', shell: 'bash',
	zsh: 'bash', console: 'bash', shellscript: 'bash', ps: 'powershell', ps1: 'powershell', pwsh: 'powershell',
	'c#': 'csharp', cs: 'csharp', 'c++': 'cpp', cc: 'cpp', hpp: 'cpp', h: 'c', kt: 'kotlin', kts: 'kotlin',
	rs: 'rust', golang: 'go', yml: 'yaml', md: 'markdown', xml: 'html', svg: 'html', vue: 'html',
	htm: 'html', xhtml: 'html', scss: 'css', less: 'css', sass: 'css', jsonc: 'json', json5: 'json',
	postgres: 'sql', postgresql: 'sql', mysql: 'sql', sqlite: 'sql', plsql: 'sql', tsql: 'sql'
};
const words = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean));
const IDENT = /[A-Za-z_$\u00C0-\uFFFF][\w$\u00C0-\uFFFF]*/y;
const CALL_AFTER = /\s*\(/y;
const C_COMMENT: Rule[] = [[/\/\/.*/y, 'comment'], [/\/\*[\s\S]*?(?:\*\/|$)/y, 'comment']];
const DQ: Rule = [/"(?:\\.|[^"\\\n])*"?/y, 'string'];
const SQ: Rule = [/'(?:\\.|[^'\\\n])*'?/y, 'string'];
const BT: Rule = [/`(?:\\[\s\S]|[^`\\])*`?/y, 'string'];
const NUM: Rule = [/(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*(?:\.[\d_]+)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)[a-zA-Z]*/y, 'number'];

function identRule({ kw, lit = '', bi = '', types = false, ci = false }: {
	kw: string; lit?: string; bi?: string; types?: boolean; ci?: boolean;
}): Rule {
	const K = words(ci ? kw.toLowerCase() : kw);
	const L = words(ci ? lit.toLowerCase() : lit);
	const B = words(ci ? bi.toLowerCase() : bi);
	return [IDENT, (w, text, end) => {
		const k = ci ? w.toLowerCase() : w;
		if (K.has(k)) return 'keyword';
		if (L.has(k)) return 'literal';
		if (B.has(k)) return 'builtin';
		CALL_AFTER.lastIndex = end;
		if (CALL_AFTER.test(text)) return 'function';
		if (types && /^[A-Z][a-z0-9]/.test(w)) return 'type';
		return null;
	}];
}
const JS_KW = 'break case catch class const continue debugger default delete do else export extends finally for from function if import in instanceof let new of return static super switch this throw try typeof var void while with yield async await get set';
const JS_BI = 'console window document Math JSON Object Array String Number Boolean Promise Map Set WeakMap Date Error RegExp Symbol BigInt globalThis require module exports process Reflect Proxy Intl fetch setTimeout setInterval clearTimeout';
const C_KW = 'auto break case char const continue default do double else enum extern float for goto if inline int long register restrict return short signed sizeof static struct switch typedef union unsigned void volatile while bool _Bool';
const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const span = (c: string, s: string): string => `<span class="tk-${c}">${escapeHtml(s)}</span>`;

function htmlTagHtml(m: string): { html: string } {
	const head = m.match(/^<\/?[A-Za-z][\w:.-]*/)?.[0] ?? '';
	let out = span('tag', head);
	const re = /(\s+)([^\s=>/]+)(?:(\s*=\s*)("[^"]*"?|'[^']*'?|[^\s>]+))?|(\s*\/?>)|([\s\S])/g;
	const rest = m.slice(head.length);
	let x: RegExpExecArray | null;
	while ((x = re.exec(rest))) {
		if (x[2] !== undefined) out += escapeHtml(x[1]) + span('attr', x[2]) + (x[3] !== undefined ? escapeHtml(x[3]) + span('string', x[4]) : '');
		else if (x[5] !== undefined) out += span('tag', x[5]);
		else out += escapeHtml(x[6]);
	}
	return { html: out };
}

const JAVASCRIPT: Rule[] = [...C_COMMENT, BT, DQ, SQ, NUM, identRule({ kw: JS_KW, lit: 'true false null undefined NaN Infinity', bi: JS_BI })];
const TYPESCRIPT: Rule[] = [...C_COMMENT, BT, DQ, SQ, [/@[\w.]+/y, 'meta'], NUM, identRule({ kw: JS_KW + ' type interface enum implements declare namespace abstract private protected public readonly keyof infer is as satisfies module override', lit: 'true false null undefined NaN Infinity', bi: JS_BI + ' string number boolean any unknown never void object bigint symbol Record Partial Readonly Pick Omit', types: true })];
const PYTHON: Rule[] = [[/[rRbBuUfF]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/y, 'string'], [/[rRbBuUfF]{1,2}(?=["'])/y, 'string'], [/#.*/y, 'comment'], DQ, SQ, [/@[\w.]+/y, 'meta'], NUM,
	identRule({ kw: 'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case', lit: 'True False None', bi: 'print len range str int float list dict set tuple open type isinstance super self cls enumerate zip map filter sorted sum min max abs any all input object Exception bool bytes', types: true })];
const JAVA: Rule[] = [...C_COMMENT, [/"""[\s\S]*?(?:"""|$)/y, 'string'], DQ, SQ, [/@\w+/y, 'meta'], NUM, identRule({ kw: 'abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try volatile while var record yield sealed permits boolean byte char double float int long short void', lit: 'true false null', types: true })];
const KOTLIN: Rule[] = [...C_COMMENT, [/"""[\s\S]*?(?:"""|$)/y, 'string'], DQ, SQ, [/@\w+/y, 'meta'], NUM, identRule({ kw: 'as break class continue do else for fun if in interface is object package return super this throw try typealias typeof val var when while by catch constructor init companion data sealed override open private public protected internal lateinit suspend import enum annotation inline reified out vararg', lit: 'true false null', bi: 'println print listOf mutableListOf mapOf setOf arrayOf require check', types: true })];
const C: Rule[] = [...C_COMMENT, [/#\s*\w+/y, 'meta', true], DQ, SQ, NUM, identRule({ kw: C_KW, lit: 'true false NULL', bi: 'printf scanf malloc free memcpy memset strlen strcpy size_t' })];
const CPP: Rule[] = [...C_COMMENT, [/#\s*\w+/y, 'meta', true], [/R"\(([\s\S]*?)\)"/y, 'string'], DQ, SQ, NUM, identRule({ kw: C_KW + ' class namespace template typename public private protected virtual override final new delete this using try catch throw noexcept constexpr consteval static_cast dynamic_cast reinterpret_cast const_cast friend operator explicit decltype mutable co_await co_return', lit: 'true false nullptr NULL', bi: 'std cout cin endl string vector map set unique_ptr shared_ptr make_unique make_shared size_t', types: true })];
const CSHARP: Rule[] = [...C_COMMENT, [/\$?@"(?:""|[^"])*"?/y, 'string'], [/\$"(?:\\.|[^"\\\n])*"?/y, 'string'], DQ, SQ, NUM, identRule({ kw: 'abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new object operator out override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw try typeof uint ulong unchecked unsafe ushort using virtual void volatile while var async await get set record init when where yield', lit: 'true false null', types: true })];
const GO: Rule[] = [...C_COMMENT, BT, DQ, SQ, NUM, identRule({ kw: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var', lit: 'true false nil iota', bi: 'append cap close copy delete len make new panic print println recover string int int8 int16 int32 int64 uint uint8 uint32 uint64 float32 float64 bool byte rune error any', types: true })];
const RUST: Rule[] = [...C_COMMENT, [/r#*"[\s\S]*?"#*/y, 'string'], [/b?"(?:\\.|[^"\\])*"?/y, 'string'], [/b?'(?:\\.|[^'\\\n])'/y, 'string'], [/'[A-Za-z_]\w*/y, 'meta'], [/#!?\[[^\]\n]*\]?/y, 'meta'], NUM,
	[/[A-Za-z_]\w*!/y, 'function'], identRule({ kw: 'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while', lit: 'true false None Some Ok Err', bi: 'i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 bool char str String Vec Option Result Box', types: true })];
const SWIFT: Rule[] = [...C_COMMENT, [/"""[\s\S]*?(?:"""|$)/y, 'string'], DQ, [/@\w+/y, 'meta'], [/#\w+/y, 'meta'], NUM, identRule({ kw: 'associatedtype class deinit enum extension fileprivate func import init inout internal let open operator private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for guard if in repeat return switch where while as catch is super self Self throw throws try async await some any mutating override final lazy weak', lit: 'true false nil', bi: 'print String Int Double Float Bool Array Dictionary Set Optional', types: true })];
const SQL: Rule[] = [[/--.*/y, 'comment'], [/\/\*[\s\S]*?(?:\*\/|$)/y, 'comment'], [/'(?:''|[^'])*'?/y, 'string'], [/"(?:""|[^"])*"?/y, 'property'], [/`[^`]*`?/y, 'property'], NUM,
	identRule({ ci: true, kw: 'select from where insert into values update set delete create table alter drop index view join left right inner outer full cross on as and or not is in between like ilike order by group having limit offset distinct union all case when then else end primary key foreign references default exists with returning asc desc if replace trigger function procedure begin commit rollback transaction grant revoke database schema column add constraint unique check cascade over partition window', lit: 'null true false', bi: 'count sum avg min max coalesce nullif now cast concat lower upper substring substr length round date datetime int integer varchar text char boolean bigint decimal numeric serial timestamp' })];
const BASH: Rule[] = [[/(?<=^|[\s;|&(])#.*/my, 'comment'], [/\$\{[^}\n]*\}?|\$\(|\$[A-Za-z_]\w*|\$[\d@#?*!$-]/y, 'variable'], DQ, SQ, [/(?<=\s)--?[A-Za-z][\w-]*/y, 'attr'], NUM,
	identRule({ kw: 'if then else elif fi for while until do done case esac in function return local export readonly declare unset shift break continue exit select time', lit: 'true false', bi: 'echo cd ls cat grep sed awk find mkdir rm cp mv chmod chown sudo source curl wget git npm npx node python python3 pip docker kubectl tar ssh printf read test set alias which touch head tail sort uniq xargs make' })];
const POWERSHELL: Rule[] = [[/<#[\s\S]*?(?:#>|$)/y, 'comment'], [/#.*/y, 'comment'], [/\$\{[^}\n]*\}?|\$[\w:?]+/y, 'variable'], [/@"[\s\S]*?(?:"@|$)/y, 'string'], [/@'[\s\S]*?(?:'@|$)/y, 'string'], DQ, [/'(?:''|[^'])*'?/y, 'string'],
	[/[A-Za-z]+-[A-Za-z]+\w*/y, 'function'], [/(?<=\s)-[A-Za-z]\w*/y, 'attr'], NUM,
	identRule({ ci: true, kw: 'begin break catch class continue data define do dynamicparam else elseif end exit filter finally for foreach from function if in param process return switch throw trap try until using var while' })];
const JSON_RULES: Rule[] = [[/"(?:\\.|[^"\\\n])*"(?=\s*:)/y, 'property'], DQ, [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y, 'number'], [/\/\/.*/y, 'comment'], identRule({ kw: '', lit: 'true false null' })];
const YAML: Rule[] = [[/(?<=^|\s)#.*/my, 'comment'], [/---|\.\.\./y, 'meta', true], [/[ \t]*(?:-[ \t]+)?[^\s:#'"\-][^:#\n]*?(?=[ \t]*:(?:[ \t]|$))/my, 'property', true], DQ, SQ, [/[&*][\w-]+/y, 'variable'], NUM, identRule({ kw: '', lit: 'true false null yes no on off True False Null' })];
const MARKDOWN: Rule[] = [[/#{1,6}[ \t].*/y, 'keyword', true], [/```.*/y, 'meta', true], [/[ \t]*>.*/y, 'comment', true], [/[ \t]*(?:[-*+]|\d+[.)])(?=[ \t])/y, 'keyword', true], [/`[^`\n]+`/y, 'string'], [/\*\*[^*\n]+\*\*|__[^_\n]+__/y, 'type'], [/!?\[[^\]\n]*\]\([^)\n]*\)/y, 'function']];
const HTML: Rule[] = [[/<!--[\s\S]*?(?:-->|$)/y, 'comment'], [/<!DOCTYPE[^>]*>?/yi, 'meta'], [/<\/?[A-Za-z][\w:.-]*(?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"?|'[^']*'?|[^\s>]+))?)*\s*\/?>?/y, htmlTagHtml], [/&[#\w]+;/y, 'literal']];
const CSS_PROP = /\s*:(?!:)/y;
const CSS: Rule[] = [[/\/\*[\s\S]*?(?:\*\/|$)/y, 'comment'], DQ, SQ, [/@[\w-]+/y, 'keyword'],
	[/[{}]/y, (m, _t, _e, st) => { st.d = Math.max(0, st.d + (m === '{' ? 1 : -1)); return null; }],
	[/!important\b/y, 'keyword'], [/#[\w-]+/y, (_m, _t, _e, st) => st.d ? 'number' : 'tag'], [/\.[A-Za-z_-][\w-]*/y, (_m, _t, _e, st) => st.d ? null : 'type'],
	[/-?(?:\d+\.?\d*|\.\d+)(?:%|[a-zA-Z]+)?/y, 'number'], [/[\w-]+(?=\()/y, 'function'],
	[/-*[A-Za-z_][\w-]*/y, (_m, t, e, st) => { if (!st.d) return 'tag'; CSS_PROP.lastIndex = e; return CSS_PROP.test(t) ? 'property' : null; }]];
const HL: Record<string, Rule[]> = { javascript: JAVASCRIPT, typescript: TYPESCRIPT, python: PYTHON, java: JAVA, kotlin: KOTLIN, c: C, cpp: CPP, csharp: CSHARP, go: GO, rust: RUST, swift: SWIFT, sql: SQL, bash: BASH, powershell: POWERSHELL, json: JSON_RULES, yaml: YAML, markdown: MARKDOWN, html: HTML, css: CSS };

/** The known language whose rules colour `lang`, or undefined for plain text. */
export function highlightLang(lang: string | undefined): string | undefined {
	const name = (lang ?? '').toLowerCase().trim();
	const resolved = Object.hasOwn(HL_ALIAS, name) ? HL_ALIAS[name] : name;
	return Object.hasOwn(HL, resolved) ? resolved : undefined;
}

function atLineStart(text: string, i: number): boolean {
	for (let k = i - 1; k >= 0; k--) {
		if (text[k] === '\n') return true;
		if (text[k] !== ' ' && text[k] !== '\t') return false;
	}
	return true;
}

function tokenize(text: string, rules: Rule[]): string {
	const state: State = { d: 0 };
	let out = '', plain = '', i = 0;
	outer: while (i < text.length) {
		for (const [re, cls, bol] of rules) {
			if (bol && !atLineStart(text, i)) continue;
			re.lastIndex = i;
			const m = re.exec(text);
			if (!m || !m[0].length) continue;
			if (plain) { out += escapeHtml(plain); plain = ''; }
			const c = typeof cls === 'function' ? cls(m[0], text, i + m[0].length, state) : cls;
			out += !c ? escapeHtml(m[0]) : typeof c === 'object' ? c.html : span(c, m[0]);
			i += m[0].length;
			continue outer;
		}
		plain += text[i++];
	}
	return out + escapeHtml(plain);
}

/** Highlight text as escaped HTML, keeping a final empty line visible. */
export function highlightCode(text: string, lang: string | undefined): string {
	const name = highlightLang(lang);
	const out = name !== undefined && text.length < 200000 ? tokenize(text, HL[name]) : escapeHtml(text);
	return text.endsWith('\n') ? out + '<br>' : out;
}
