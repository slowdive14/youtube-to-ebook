/**
 * Pair each episode's English and Korean articles so the reader can switch.
 *
 * The markdown holds every English article first, then every Korean one, which
 * put an episode's Korean text ten screens below its English. This regroups the
 * page by episode:
 *
 *   <section class="episode" data-lang="en">
 *     <div class="ep-bar">1 / 3 · channel      [English | 한국어]</div>
 *     <div class="ep-lang" data-lang="en" lang="en"> … </div>
 *     <div class="ep-lang" data-lang="ko" lang="ko"> … </div>
 *   </section>
 *
 * CSS shows the one that matches the section's data-lang; the issue page's
 * script changes it. An article starts at its attribution quote ("Based on
 * "<title>" from …" / ""<title>" — … 기반 기사", written by export_archive.py)
 * and the two languages are matched by the title in it, because a language can
 * be missing: some issues have an article whose translation failed.
 *
 * Runs after the collapsible-sections plugin. A page without the language
 * dividers is left as it is.
 */

const el = (tagName, properties, children) => ({ type: 'element', tagName, properties, children });
const text = (value) => ({ type: 'text', value });

function textOf(node) {
	if (node.type === 'text') return node.value;
	return (node.children ?? []).map(textOf).join('');
}

function find(node, tagName, found = []) {
	if (node.tagName === tagName) found.push(node);
	for (const child of node.children ?? []) find(child, tagName, found);
	return found;
}

const key = (title) => title.replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();

/** {title, channel} when `node` is an article's attribution quote. */
function attribution(node) {
	if (node.tagName !== 'blockquote') return null;
	const said = textOf(node).trim();
	if (!/^Based on /.test(said) && !/기반 기사/.test(said)) return null;
	const strong = find(node, 'strong');
	if (strong.length < 2 || !find(node, 'a').length) return null;
	return { title: key(textOf(strong[0])), channel: textOf(strong[1]).trim() };
}

/** Split one language's nodes into articles; what precedes the first is `rest`. */
function articles(nodes) {
	const rest = [];
	const out = [];
	for (const node of nodes) {
		const from = attribution(node);
		if (from) out.push({ ...from, nodes: [node] });
		else (out.length ? out[out.length - 1].nodes : rest).push(node);
	}
	for (const a of out) {
		// The rule that separated it from the next article has no job here.
		while (a.nodes.length && a.nodes[a.nodes.length - 1].tagName === 'hr') a.nodes.pop();
	}
	return { rest: rest.filter((n) => n.tagName !== 'hr'), out };
}

const langButton = (lang, label, active) =>
	el('button', { type: 'button', dataSetLang: lang, ariaPressed: String(active) }, [text(label)]);

function episode(en, ko, index, total) {
	const first = en ? 'en' : 'ko';
	const side = en && ko
		? el('div', { className: ['lang-switch'], role: 'group', ariaLabel: '읽을 언어' }, [
				langButton('en', 'English', true),
				langButton('ko', '한국어', false),
			])
		: el('span', { className: ['ep-bar-only'] }, [text(en ? '영어판만 있음' : '한국어판만 있음')]);
	const column = (lang, article) =>
		article && el('div', { className: ['ep-lang'], dataLang: lang, lang }, article.nodes);

	return el('section', { className: ['episode'], id: `ep-${index + 1}`, dataLang: first }, [
		el('div', { className: ['ep-bar'] }, [
			el('span', { className: ['ep-bar-info'] }, [
				el('b', {}, [text(`${index + 1} / ${total}`)]),
				text(` ${(en ?? ko).channel}`),
			]),
			side,
		]),
		...[column('en', en), column('ko', ko)].filter(Boolean),
	]);
}

export default function rehypeEpisodes() {
	return (tree) => {
		const nodes = tree.children;
		const divider = (name) =>
			nodes.findIndex((n) => n.tagName === 'h2' && textOf(n).trim().toLowerCase() === name);
		const enAt = divider('english');
		const koAt = divider('한국어');
		if (enAt === -1 && koAt === -1) return;

		const slice = (at, end) => (at === -1 ? [] : nodes.slice(at + 1, end === -1 ? undefined : end));
		const en = articles(slice(enAt, koAt));
		const ko = articles(slice(koAt, -1));
		if (!en.out.length && !ko.out.length) return;

		const unpaired = [...ko.out];
		const pairs = en.out.map((article) => {
			const i = unpaired.findIndex((k) => k.title === article.title);
			return [article, i === -1 ? null : unpaired.splice(i, 1)[0]];
		});
		for (const article of unpaired) pairs.push([null, article]);

		const before = nodes.slice(0, enAt === -1 ? koAt : enAt);
		tree.children = [
			...before,
			...en.rest,
			...ko.rest,
			...pairs.map(([e, k], i) => episode(e, k, i, pairs.length)),
		];
	};
}
