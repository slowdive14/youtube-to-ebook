/**
 * Curly quotes, em dashes and ellipses, in place of Astro's smartypants.
 *
 * Smartypants decides which way a quote faces from the character classes on
 * both sides of it, and Korean breaks that: a particle follows a closing quote
 * with no space ('결정적 시기(Critical Period)'를) and a heading may open with a
 * digit ("100년 후"), so closing quotes came out as opening ones and the other
 * way round. Here only what comes BEFORE a quote counts: nothing, a space or an
 * opening mark means it opens, anything else means it closes. That holds in
 * both languages, and across <strong>/<em> boundaries inside a block.
 */

const BLOCK = new Set([
	'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'td', 'th',
	'div', 'section', 'details', 'summary',
]);
const VERBATIM = new Set(['code', 'pre']);
const OPENS_AFTER = /[\s([{<«“‘—–/|-]/;

function educate(text, state) {
	const source = text.replace(/\.\.\./g, '…').replace(/(^|[^-])--(?=[^-]|$)/g, '$1—');
	let out = '';
	for (let i = 0; i < source.length; i++) {
		let ch = source[i];
		if (ch === '"' || ch === "'") {
			// '90s is an apostrophe, not an opening quote.
			const decade = ch === "'" && /^\d0s/.test(source.slice(i + 1));
			const opens = !decade && (state.prev === '' || OPENS_AFTER.test(state.prev));
			ch = ch === '"' ? (opens ? '“' : '”') : opens ? '‘' : '’';
		}
		out += ch;
		state.prev = ch;
	}
	return out;
}

function walk(node, state) {
	if (node.type === 'text') {
		node.value = educate(node.value, state);
		return;
	}
	if (VERBATIM.has(node.tagName)) {
		state.prev = 'x';
		return;
	}
	if (node.tagName === 'br') state.prev = ' ';
	const inner = node.type === 'root' || BLOCK.has(node.tagName) ? { prev: '' } : state;
	for (const child of node.children ?? []) walk(child, inner);
}

export default function rehypeQuotes() {
	return (tree) => walk(tree, { prev: '' });
}
