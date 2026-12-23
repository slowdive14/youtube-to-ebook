/**
 * The issue page: language switch, table of contents, collapsible sections,
 * in-place clips and the translation popup.
 *
 * The page arrives already grouped by episode (plugins/rehype-episodes.mjs):
 * `section.episode[data-lang]` holds an `.ep-lang` column per language and CSS
 * shows the one matching data-lang. Everything here works from the visible
 * column, so headings of the hidden one never appear in the contents or count
 * as "where the reader is".
 */
import { answerNodes, removeWord, savedAnswer, saveWord } from './words';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const content = document.querySelector<HTMLElement>('.markdown-content');
const issueId = location.pathname.replace(/^\/issues\//, '').replace(/\/$/, '');

// --- Read marker ------------------------------------------------------------

function markRead() {
	const KEY = 'yt-digest-read-issues';
	try {
		const read = new Set(JSON.parse(localStorage.getItem(KEY) || '[]'));
		read.add(issueId);
		localStorage.setItem(KEY, JSON.stringify([...read]));
	} catch {
		/* no storage: the archive just won't mark it */
	}
}

// --- Collapsible sections and clips -----------------------------------------

/** Returns a function that opens the section under a heading. */
function setUpSections(root: HTMLElement) {
	const sections = Array.from(root.querySelectorAll<HTMLDetailsElement>('details.sec'));

	// Mirror `open` onto a class. Toggling the attribute alone doesn't
	// reliably restyle the <summary> itself.
	const setOpen = (s: HTMLDetailsElement, open: boolean) => {
		s.open = open;
		s.classList.toggle('is-open', open);
	};
	for (const s of sections) s.addEventListener('toggle', () => s.classList.toggle('is-open', s.open));

	const btn = $('expand-all');
	if (!sections.length) {
		document.querySelector<HTMLElement>('.expand-all-bar')!.hidden = true;
	}
	btn?.addEventListener('click', () => {
		const expand = btn.getAttribute('aria-pressed') !== 'true';
		for (const s of sections) setOpen(s, expand);
		btn.setAttribute('aria-pressed', String(expand));
		btn.textContent = expand ? '전체 접기' : '전체 펼치기';
	});

	// "원본 영상 18:20": the link opens YouTube at that second on its own; with
	// JS a click drops a player in place. The iframe exists only once asked
	// for — dozens of players up front would make the page crawl.
	root.addEventListener('click', (e) => {
		const link = (e.target as Element).closest<HTMLElement>('.clip-link');
		const clip = link?.closest<HTMLElement>('.sec-clip');
		if (!link || !clip) return;
		e.preventDefault();

		const playing = clip.querySelector('.clip-player');
		if (playing) {
			playing.remove();
			clip.classList.remove('is-playing');
			return;
		}
		const vid = link.dataset.vid || '';
		if (!/^[\w-]{11}$/.test(vid)) return;
		const frame = document.createElement('div');
		frame.className = 'clip-player';
		const iframe = document.createElement('iframe');
		iframe.src = `https://www.youtube-nocookie.com/embed/${vid}?start=${parseInt(link.dataset.t || '0', 10)}&autoplay=1&rel=0`;
		iframe.title = '원본 영상';
		iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
		iframe.allowFullscreen = true;
		frame.append(iframe);
		clip.append(frame);
		clip.classList.add('is-playing');
	});

	return (heading: Element | null) => {
		const next = heading?.nextElementSibling;
		if (next instanceof HTMLDetailsElement && next.matches('.sec')) setOpen(next, true);
	};
}

// --- Table of contents ------------------------------------------------------

type Entry = { el: HTMLElement; level: number; text: string; column: HTMLElement | null };

const episodeOf = (el: Element) => el.closest<HTMLElement>('.episode');
/** Is this column the one its episode is showing? */
const isShown = (column: HTMLElement | null) =>
	!column || episodeOf(column)?.dataset.lang === column.dataset.lang;

function setUpContents(root: HTMLElement, openUnder: (h: Element | null) => void) {
	const entries: Entry[] = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3')).map((el, i) => {
		if (!el.id) el.id = 'heading-' + i;
		return {
			el,
			level: Number(el.tagName[1]),
			text: el.textContent!.trim(),
			column: el.closest<HTMLElement>('.ep-lang'),
		};
	});

	const link = (entry: Entry, className: string) => {
		const a = document.createElement('a');
		a.href = '#' + entry.el.id;
		a.textContent = entry.text;
		a.className = className;
		return a;
	};

	// Items to hide when their language isn't showing: [item, its column].
	const items: [HTMLElement, HTMLElement | null][] = [];
	const desktop = new Map<Element, HTMLAnchorElement>();
	const mobile = new Map<Element, HTMLAnchorElement>();

	const tocList = $('toc-list');
	for (const entry of entries) {
		const li = document.createElement('li');
		li.className = 'toc-item toc-level-' + entry.level;
		const a = link(entry, '');
		li.append(a);
		tocList.append(li);
		desktop.set(entry.el, a);
		items.push([li, entry.column]);
	}

	// Mobile: one collapsible group per article.
	const mobileList = $('mobile-toc-list');
	let children: HTMLElement | null = null;
	for (const entry of entries) {
		const li = document.createElement('li');
		if (entry.level === 1 || !children) {
			li.className = 'mtoc-group';
			const row = document.createElement('div');
			row.className = 'mtoc-group-toggle';
			const toggle = document.createElement('button');
			toggle.type = 'button';
			toggle.className = 'mtoc-chevron';
			toggle.setAttribute('aria-expanded', 'false');
			toggle.setAttribute('aria-label', `${entry.text} 소제목 보기`);
			toggle.innerHTML =
				'<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 4 10 8 6 12"></polyline></svg>';
			const list = document.createElement('ul');
			list.className = 'mtoc-children';
			list.hidden = true;
			toggle.addEventListener('click', () => {
				list.hidden = !list.hidden;
				toggle.setAttribute('aria-expanded', String(!list.hidden));
			});
			const a = link(entry, 'mtoc-link mtoc-link-h1');
			row.append(toggle, a);
			li.append(row, list);
			mobileList.append(li);
			children = list;
			mobile.set(entry.el, a);
			items.push([li, entry.column]);
		} else {
			li.className = `mtoc-child mtoc-child-h${entry.level}`;
			const a = link(entry, 'mtoc-link');
			li.append(a);
			children.append(li);
			mobile.set(entry.el, a);
		}
	}

	const sync = () => {
		for (const [item, column] of items) item.hidden = !isShown(column);
	};
	sync();

	// Scroll-spy. Headings of the hidden language have no box, so they never
	// intersect.
	const current = $('mobile-toc-current');
	const spy = new IntersectionObserver(
		(seen) => {
			const el = seen.find((s) => s.isIntersecting)?.target;
			if (!el) return;
			document.querySelectorAll('.toc-active, .mtoc-active').forEach((a) =>
				a.classList.remove('toc-active', 'mtoc-active')
			);
			desktop.get(el)?.classList.add('toc-active');
			desktop.get(el)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			mobile.get(el)?.classList.add('mtoc-active');
			const title = el.closest('.ep-lang')?.querySelector('h1');
			current.textContent = title?.textContent?.trim() || '목차';
		},
		{ rootMargin: '-80px 0px -70% 0px' }
	);
	for (const entry of entries) spy.observe(entry.el);

	// Mobile dropdown
	const bar = $('mobile-toc-bar');
	const dropdown = $('mobile-toc-dropdown');
	const backdrop = $('mobile-toc-backdrop');
	const setDropdown = (open: boolean) => {
		dropdown.hidden = !open;
		backdrop.hidden = !open;
		bar.setAttribute('aria-expanded', String(open));
		document.body.style.overflow = open ? 'hidden' : '';
		if (!open) return;
		const active = mobileList.querySelector<HTMLElement>('.mtoc-active');
		const list = active?.closest<HTMLElement>('.mtoc-children');
		if (list) {
			list.hidden = false;
			list.parentElement!.querySelector('.mtoc-chevron')?.setAttribute('aria-expanded', 'true');
		}
		active?.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
	};
	bar.addEventListener('click', () => setDropdown(dropdown.hidden));
	backdrop.addEventListener('click', () => setDropdown(false));
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !dropdown.hidden) setDropdown(false);
	});

	// A contents link lands on a heading whose text is still folded: open it.
	for (const list of [tocList, mobileList]) {
		list.addEventListener('click', (e) => {
			const a = (e.target as Element).closest<HTMLAnchorElement>('a');
			if (!a) return;
			if (list === mobileList) setDropdown(false);
			openUnder(document.getElementById(decodeURIComponent(a.hash.slice(1))));
		});
	}

	// Reading progress
	const progress = $('mobile-toc-progress');
	window.addEventListener(
		'scroll',
		() => {
			const room = document.documentElement.scrollHeight - innerHeight;
			progress.style.width = (room > 0 ? Math.min(scrollY / room, 1) * 100 : 0) + '%';
		},
		{ passive: true }
	);

	return { sync };
}

// --- English / 한국어 ---------------------------------------------------------

const OTHER: Record<string, string> = { en: 'ko', ko: 'en' };
const NAME: Record<string, string> = { en: 'English', ko: '한국어' };
/** Headings above this line have been reached. Below both sticky bars. */
const READ_LINE = 170;

function setUpLanguages(root: HTMLElement, syncContents: () => void, openUnder: (h: Element | null) => void) {
	const episodes = Array.from(root.querySelectorAll<HTMLElement>('.episode'));
	const column = (ep: HTMLElement, lang: string) =>
		ep.querySelector<HTMLElement>(`.ep-lang[data-lang="${lang}"]`);
	const headings = (ep: HTMLElement) =>
		Array.from(column(ep, ep.dataset.lang!)!.querySelectorAll<HTMLElement>('h1, h2, h3'));

	function show(ep: HTMLElement, lang: string) {
		ep.dataset.lang = lang;
		ep.querySelectorAll<HTMLElement>('[data-set-lang]').forEach((b) =>
			b.setAttribute('aria-pressed', String(b.dataset.setLang === lang))
		);
		syncContents();
		updateMobileButton();
	}

	/** Switch, staying about where the reader was. The two articles are written
	 *  separately, so their headings don't match one to one; the same share of
	 *  the way through is the closest landing place. */
	function switchTo(ep: HTMLElement, lang: string) {
		if (ep.dataset.lang === lang || !column(ep, lang)) return;
		const from = headings(ep);
		const at = from.filter((h) => h.getBoundingClientRect().top <= READ_LINE).length - 1;
		const wasOpen = at > 0 && !!from[at].nextElementSibling?.matches('details.sec[open]');
		const startsAbove = ep.getBoundingClientRect().top < 0;
		show(ep, lang);

		if (at > 0) {
			const to = headings(ep);
			const target = to[Math.round((at * (to.length - 1)) / (from.length - 1))];
			if (wasOpen) openUnder(target);
			target.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
		} else if (startsAbove) {
			ep.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
		}
	}

	root.addEventListener('click', (e) => {
		const btn = (e.target as Element).closest<HTMLElement>('[data-set-lang]');
		if (btn) switchTo(episodeOf(btn)!, btn.dataset.setLang!);
	});

	// On a phone the episode's own switch scrolls away, so the fixed bar
	// carries one for whichever episode is being read.
	const mobileButton = $('mobile-lang');
	const reading = () =>
		episodes.filter((ep) => ep.getBoundingClientRect().top <= READ_LINE).pop() ?? episodes[0];
	function updateMobileButton() {
		const ep = reading();
		const other = ep && OTHER[ep.dataset.lang!];
		mobileButton.hidden = !ep || !column(ep, other);
		if (!mobileButton.hidden) mobileButton.textContent = NAME[other];
	}
	mobileButton.addEventListener('click', () => {
		const ep = reading();
		if (ep) switchTo(ep, OTHER[ep.dataset.lang!]);
	});
	window.addEventListener('scroll', updateMobileButton, { passive: true });
	updateMobileButton();

	// Arriving at a heading by link — typically a hit from the archive search.
	// It may be in the language that isn't showing, and its section is folded;
	// both change the layout, so scroll again afterwards. Instant: a deep link
	// can be 20,000px down.
	const reveal = () => {
		const target = document.getElementById(decodeURIComponent(location.hash.slice(1)));
		if (!target || !root.contains(target)) return;
		const col = target.closest<HTMLElement>('.ep-lang');
		if (col && !isShown(col)) show(episodeOf(col)!, col.dataset.lang!);
		openUnder(target);
		target.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
	};
	if (location.hash) reveal();
	window.addEventListener('hashchange', reveal);
}

// --- Translation popup ------------------------------------------------------

/** The sentence around the selection. What precedes it in its paragraph is
 *  measured from the selection itself, so a word that occurs twice is found
 *  where it was selected. */
function sentenceAround(range: Range): string {
	const start = range.startContainer;
	const block = (start instanceof Element ? start : start.parentElement)?.closest('p, li, h1, h2, h3, h4, .sec-sum-text');
	if (!block) return '';
	const before = document.createRange();
	before.selectNodeContents(block);
	before.setEnd(range.startContainer, range.startOffset);
	const all = block.textContent || '';
	const from = before.toString().length;
	const to = Math.min(all.length, from + range.toString().length);
	const head = all.slice(0, from).search(/[^.!?。]*$/);
	const tail = all.slice(to).search(/[.!?。](?=\s|["”’)]|$)/);
	return all
		.slice(Math.max(head, from - 300), tail === -1 ? to + 300 : Math.min(to + tail + 1, to + 300))
		.replace(/\s+/g, ' ')
		.trim();
}

function setUpTranslation(root: HTMLElement) {
	const trigger = $('dict-trigger');
	const popup = $('dict-popup');
	const word = $('dict-popup-word');
	const body = $('dict-popup-body');
	const foot = $('dict-popup-foot');

	let picked = { text: '', sentence: '' };
	let hideTimer = 0;
	let touchingTrigger = false;

	const hideTrigger = () => {
		trigger.hidden = true;
		clearTimeout(hideTimer);
	};

	function offer() {
		const sel = window.getSelection();
		const text = sel?.toString().trim() ?? '';
		if (!sel || !text || text.length > 500 || !popup.hidden || !root.contains(sel.anchorNode)) return;
		const range = sel.getRangeAt(0);
		picked = { text, sentence: sentenceAround(range) };
		const rect = range.getBoundingClientRect();
		trigger.hidden = false;
		trigger.style.top = rect.bottom + scrollY + 8 + 'px';
		trigger.style.left = Math.max(8, Math.min(rect.left + rect.width / 2 - 30, innerWidth - 84)) + 'px';
		clearTimeout(hideTimer);
		hideTimer = window.setTimeout(hideTrigger, 8000);
	}

	root.addEventListener('mouseup', () => setTimeout(offer, 50));
	root.addEventListener('touchend', () => setTimeout(offer, 50));
	// The most reliable signal on phones: long-press selection, moved handles.
	let settle = 0;
	document.addEventListener('selectionchange', () => {
		clearTimeout(settle);
		settle = window.setTimeout(offer, 300);
	});
	document.addEventListener('scroll', () => !touchingTrigger && hideTrigger(), { passive: true });
	document.addEventListener(
		'touchstart',
		(e) => {
			touchingTrigger = trigger.contains(e.target as Node);
			if (!touchingTrigger) hideTrigger();
		},
		{ passive: true }
	);
	for (const type of ['touchend', 'touchcancel']) {
		document.addEventListener(type, () => (touchingTrigger = false), { passive: true });
	}

	const showAnswer = (text: string, result: string) => {
		body.replaceChildren(...answerNodes(result));
		const drop = document.createElement('button');
		drop.type = 'button';
		drop.textContent = '빼기';
		drop.addEventListener('click', () => {
			removeWord(text);
			foot.replaceChildren('단어장에서 뺐어요');
		});
		const open = document.createElement('a');
		open.href = '/words';
		open.textContent = '단어장에 저장됨';
		foot.replaceChildren(open, drop);
		foot.hidden = false;
	};

	trigger.addEventListener('click', async (e) => {
		e.preventDefault();
		e.stopPropagation();
		const { text, sentence } = picked;
		if (!text) return;

		const at = trigger.getBoundingClientRect();
		popup.hidden = false;
		popup.style.top = at.bottom + scrollY + 8 + 'px';
		popup.style.left = Math.max(8, Math.min(at.left + at.width / 2 - 160, innerWidth - 328)) + 'px';
		word.textContent = text.length > 40 ? text.slice(0, 40) + '…' : text;
		foot.hidden = true;
		hideTrigger();

		const known = savedAnswer(text, sentence);
		if (known) {
			showAnswer(text, known);
			return;
		}

		body.innerHTML = '<div class="dict-loading"><span class="dict-spinner"></span> 번역 중…</div>';
		try {
			const res = await fetch('/api/define', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ text, context: sentence }),
			});
			const data = await res.json().catch(() => ({}));
			// The reader may have moved on to another word meanwhile.
			if (picked.text !== text || popup.hidden) return;
			if (!res.ok || !data.result) {
				body.textContent = data.error || '번역을 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.';
				return;
			}
			saveWord({ text, result: data.result, sentence, issue: issueId });
			showAnswer(text, data.result);
		} catch {
			body.textContent = '인터넷 연결을 확인하고 다시 시도해 주세요.';
		}
	});

	const close = () => {
		popup.hidden = true;
		hideTrigger();
		picked = { text: '', sentence: '' };
		window.getSelection()?.removeAllRanges();
	};
	$('dict-popup-close').addEventListener('click', close);
	document.addEventListener('click', (e) => {
		const t = e.target as Node;
		if (!popup.hidden && t.isConnected && !popup.contains(t) && !trigger.contains(t)) close();
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !popup.hidden) close();
	});
}

// Last, once every constant above exists.
markRead();
if (content) {
	const openUnder = setUpSections(content);
	const contents = setUpContents(content, openUnder);
	setUpLanguages(content, contents.sync, openUnder);
	setUpTranslation(content);
}
