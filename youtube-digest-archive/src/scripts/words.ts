/**
 * The 단어장: everything translated from the popup, kept so it can be reviewed.
 *
 * Saved automatically — a lookup used to vanish with its popup, and a save
 * button is one more thing to remember mid-sentence. It lives in this
 * browser's localStorage only. It also answers a repeated lookup of the same
 * words in the same sentence without another AI request.
 */

export type Word = {
	/** What was selected. */
	text: string;
	/** The answer, as `[label] value` lines. */
	result: string;
	/** The sentence it was selected in. */
	sentence: string;
	/** Issue id it came from, e.g. 2026-12-23. */
	issue: string;
	/** Saved at, epoch ms. */
	at: number;
};

const KEY = 'yt-digest-words';
const MAX = 1000;
const CHANGED = 'words-changed';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Newest first. */
export function loadWords(): Word[] {
	try {
		const list = JSON.parse(localStorage.getItem(KEY) || '[]');
		return Array.isArray(list) ? list.filter((w) => w && w.text && w.result) : [];
	} catch {
		return [];
	}
}

function store(list: Word[]) {
	try {
		localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
	} catch {
		/* private window or full storage: the lookup still showed its answer */
	}
	window.dispatchEvent(new Event(CHANGED));
}

/** Looking the same words up again replaces the older entry. */
export function saveWord(word: Omit<Word, 'at'>) {
	store([{ ...word, at: Date.now() }, ...loadWords().filter((w) => !same(w.text, word.text))]);
}

export function removeWord(text: string) {
	store(loadWords().filter((w) => !same(w.text, text)));
}

export function savedAnswer(text: string, sentence: string): string | null {
	return loadWords().find((w) => same(w.text, text) && w.sentence === sentence)?.result ?? null;
}

export function onWordsChanged(run: () => void) {
	window.addEventListener(CHANGED, run);
	// Another tab changed it.
	window.addEventListener('storage', (e) => {
		if (e.key === KEY) run();
	});
}

/** The answer's `[label] value` lines as nodes. Never as HTML: it is a model's
 *  text about whatever was selected. */
export function answerNodes(result: string): HTMLElement[] {
	return result
		.split('\n')
		.filter((line) => line.trim())
		.map((line) => {
			const entry = document.createElement('div');
			entry.className = 'dict-entry';
			const match = line.match(/^\[(.+?)\]\s*(.+)/);
			if (match) {
				const label = document.createElement('span');
				label.className = 'dict-label';
				label.textContent = match[1];
				entry.append(label, ' ' + match[2]);
			} else {
				entry.textContent = line;
			}
			return entry;
		});
}
