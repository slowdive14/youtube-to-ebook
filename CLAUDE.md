# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

YouTube to Ebook transforms YouTube videos into magazine-style articles. It fetches videos from configured channels, extracts transcripts, generates bilingual articles (English + Korean) using Google Gemini AI, and delivers them via email with dynamic subject lines.

## Commands

```bash
# Install dependencies
pip install -r requirements.txt

# Run full pipeline (fetch videos, transcripts, generate articles, send email)
python main.py
# Or on Windows:
py main.py

# Process a specific video URL (bypasses channel list and history)
python main.py --url "https://www.youtube.com/watch?v=VIDEO_ID"

# Launch web dashboard (Streamlit)
python dashboard.py
# Or: streamlit run dashboard.py
```

## Architecture

The pipeline flows through four sequential stages:

```
get_videos.py --> get_transcripts.py --> write_articles.py --> send_email.py
     |                   |                      |                    |
     v                   v                      v                    v
YouTube API      API + Selenium Fallback     Gemini AI          Gmail SMTP
(channel videos)  (robust extraction)      (article gen)     (Dynamic Subject)
```

**main.py** orchestrates the entire pipeline and integrates with **video_tracker.py** to avoid reprocessing videos.

**dashboard.py** provides a Streamlit web UI for managing channels, customizing prompts, and generating newsletters manually.

### Key Data Flow

1. `channels.txt` - List of YouTube channel handles (one per line, e.g., `@hubermanlab`)
2. `processed_videos.json` - Tracks processed video IDs to prevent duplicates
3. [DISABLED] `newsletters/` - Local archiving is disabled to keep the system lightweight. All content is delivered directly to email.

## Environment Variables

Required in `.env` file (copy from `.env.example`):
- `YOUTUBE_API_KEY` - YouTube Data API v3 key
- `GEMINI_API_KEY` - Google Gemini API key
- `GMAIL_ADDRESS` - Gmail address for sending newsletters (optional)
- `GMAIL_APP_PASSWORD` - Gmail app password (optional)
- `ENABLE_FRAME_CAPTURE` - `true` to extract & embed video frames inline (default off)
- `FRAMES_PER_VIDEO` - frames to extract per video when capture is on (default 4)

## Important Implementation Details

### Shorts Detection
Videos are checked against `/shorts/` URL pattern via HEAD request, not duration. This is necessary because some Shorts exceed 60 seconds.

### Transcript Fetching (get_transcripts.py)
- **Hybrid Approach**: First attempts fast extraction via `youtube-transcript-api`.
- **Selenium Fallback**: If IP blocked (429 error), automatically launches headless Chrome via Selenium.
- **Robust Scrape**: Uses global `innerText` + regex timestamp matching to extract content even if DOM selectors change or are hidden in Shadow DOM.
- Forces `hl=en` in browser requests for consistent UI element identification.

### Article Generation (write_articles.py)
- Every Gemini call goes through `gemini_models.generate()` — see the model chain below.
- **The whole transcript goes in** (`MAX_TRANSCRIPT_WORDS` 40,000, ~4 h of speech): the free tier counts requests, not tokens. It used to be cut at 8,000 words, which left the later part of 28 of the first 61 podcast episodes out of their articles without a word about it.
- `max_output_tokens` is 16,000 (thinking counts against it).
- `write_articles_bilingual` retries the articles missing in either language once at the end; an episode with one language can't be switched on the site.
- 15-second delay between API calls with retry logic.

### Gemini Model Chain (gemini_models.py)
Free-tier quota is per model, so every call walks a chain: `gemini-3.8-flash` → `3.6-flash` → `3-flash-preview` → `3.5-flash-lite` → `3.1-flash-lite` → `2.5-flash-lite` (`GEMINI_MODELS` overrides). A model whose daily quota is spent, that isn't offered, or that times out (`GEMINI_TIMEOUT`, 300 s) is skipped for the rest of the run; overload hops to the next model at most twice, then the caller's backoff retries. Backfills and listening pass `first=` to start lower down and reach 3.8 Flash last.
- Flash is slow on a free key (an article: 152 s on 3.8 Flash vs 6.7 s on 3.5 Flash-Lite; a two-line answer has taken 217 s), but Lite writes much shorter articles (961 vs 1,550 words), so the batch pipeline starts at Flash.
- ⚠️ **`fast=True` (least thinking) is per model and learned.** Models disagree: 3.8 Flash refuses `thinking_level="minimal"`, 3.5 Flash-Lite refuses `thinking_budget=0` (with a bare "Request contains an invalid argument."), 2.5 Flash-Lite refuses any level. `FAST_SETTINGS` holds the measured table; a refused setting is retried with the next and remembered for the run. Sending "minimal" to every Gemini 3 model broke the pipeline from **2026-10-28 to 11-16**: every fast call (episode/section summaries, labelling, speaking prompt) failed with a 400 on the first model, and 20 issues shipped without summaries, clips or a speaking prompt. A 400 is otherwise fatal by design (the request is at fault), so a thinking refusal must never fall through to it.

### ⚠️ Gemini Free-Tier Budget: ~20 requests/day per model
Measured from a 429 on 2026-10-02: `GenerateRequestsPerDayPerProjectPerModel-FreeTier`, **quotaValue 20** for `gemini-2.5-flash`. A pipeline run costs 6 requests per video (article + episode summary + section summary, × EN/KO) plus 1 classification and 1-2 speaking-prompt calls. With one model that capped the day at 2 videos; with the chain (above) the day is **3** (`MAX_ARTICLES_PER_DAY`, ~20-21 requests, spilling into the second model). The site's `/api/speak-feedback` and `/api/define` (the 번역 popup) go through `src/lib/gemini.ts`, a chain of their own that starts at `gemini-3.5-flash-lite` because someone is waiting, so the learner's practice doesn't draw on the pipeline's Flash quotas. ⚠️ They use the `GEMINI_API_KEY` in **Vercel's** settings, not `.env`: both were down in December 2026 with `402 prepayment credits are depleted` while the daily run, on the local free key, was fine. `vercel logs <site>` shows the real error. To try the routes locally, start the `archive-ai` config in `.claude/launch.json` (it loads the root `.env`). Anything new must ride on an existing request (as section clips do) rather than add one.

### Daily Curation (select_videos.py) — Step 1c
The channel list yields 6-9 new videos a day, which is more reading than anyone finishes and ~6 free-tier API requests each. Step 1c labels the day's **titles** by subject and keeps `MAX_ARTICLES_PER_DAY` (default 3) via `select_daily_videos`: **2 psychology episodes + 1 other** (`PSYCH_ARTICLES_PER_DAY`, see Psychology Podcasts below), the "other" chosen by the subject spread below with health counted as covered.
- Selection is by **subject spread, not topic preference**: one video per area (technology / science / health / business / politics / culture / other), taken in channel-list order, so a day reads as tech + health + culture rather than three takes on the same news cycle. Only once every area present is represented does a second from the same one get in.
- ⚠️ An earlier version scored videos for *technology relevance* and applied a `MIN_TOPIC_SCORE` floor that dropped politics and economics outright. That was replaced on request — no topic is privileged now, and the floor is gone. Don't reintroduce a preference ranking; the buckets are coarse on purpose, because finer ones (AI vs software) would split near-identical videos into "different" domains and defeat the spread.
- Runs **before transcripts**, so a dropped video costs nothing beyond the one classification call — it saves a transcript fetch plus ~6 Gemini requests.
- Falls back to a keyword heuristic (`_heuristic_domain`) if the API call fails, so the digest never dies on a classification error.
- Unselected videos are **not** marked processed, so they stay eligible until their channel posts something newer and can appear on a slower day.

### Psychology Podcasts → 2 articles a day + 잔향 drafting material (psych_sources.py, janhyang_refs.py)
The learner also publishes 잔향, a Korean psychology newsletter (separate project: `G:\내 드라이브\DriveSyncFiles\Learning Journey\3. Projects\3.2. 뉴스레터\뉴스레터 자동화`, its own `claude.md`). It curates 13 English psychology podcasts; since 2026-11-19 two of each day's articles here come from the same shows and double as 잔향 drafting material.
- **List**: `psych_podcasts.txt` — copied from 잔향's `config.json` feeds (its order: Psychology shows first, then Growth). 잔향's "On Purpose" URL (`feeds.megaphone.fm/LI1683199352`) was really The Next Big Idea; both lists use the real feed (`/on-purpose`) since 2026-11-19. Keep the two lists in step by hand when 잔향's changes.
- **Why RSS, not YouTube**: most of these shows have no full episodes on YouTube (Hidden Brain posts 1-minute clips; APA and ABC have no podcast channel). Each feed is read with `feedparser` (fetched via `requests` for its timeout); one episode per show per run is offered — the newest that is ≥ `START_DATE` (2026-11-19: **no back catalogue**), ≤ 14 days old, ≤ `MAX_PSYCH_MINUTES` (180) and unprocessed.
- An episode becomes a get_videos-style dict with `audio_url`, `group: "psych"`, `source: "podcast"`, and `video_id = listening.podcast_entry_id` (`pod-<sha1(guid)>`), so `processed_videos.json` and the listening edition's Step 6 name it the same way.
- **Transcript**: Step 2 sees `audio_url` and transcribes the audio locally with the listening edition's faster-whisper (`listening.recognize` → `split_sentences`; ~80 s for 29 min). Only the picked episodes are transcribed.
- **Selection**: psych slots take `group == "psych"` episodes whose subject is health or science, in list order; one of these shows on another subject (Making Sense on an election) competes for the other slot like any channel. Fewer psych episodes → more of the rest.
- **On the site**: no YouTube video, so no clip rows; the attribution link reads "Listen to the original episode" / "원본 에피소드 듣기" (the `> Based on **"…"** from **…**` line itself is unchanged — the search index reads it).
- **Step 4c, 잔향 handoff** (`janhyang_refs.write_refs`, `JANHYANG_DIR`): for each psych article, `output/raw/<name>.md` gets the full transcript in 잔향's own raw format (`transcript_source: "whisper"`, `auto_captions: true`, `[mm:ss]` paragraphs) so its `draft_piece.py`/`verify_piece.py` take it as is — **never overwriting** a raw file 잔향 fetched itself (podscripts.co text is better) — and `output/blog_refs/<name>.md` gets this blog's KO/EN articles, episode summary and per-section summaries with audio times, as reference only. `<name>` is 잔향's `raw_path()` naming (date_podcast-slug(24)_title-slug(60)). Missing folder (Drive not mounted) → skipped.

### Article Categories (archive filter)
The archive's index has category chips (AI·기술 / 정치·국제 / 경제·비즈니스 / 문화·사회 / 심리·건강 / 과학 / 기타) that narrow the list — and the section-level search — to one subject's episodes. Categories are the **same seven subject areas Step 1c uses** (`select_videos.DOMAINS`); labels and chip order live in `src/config.ts` `CATEGORIES`.
- **Costs no new request type.** Step 1c already labels every video it looks at; the label is now kept as `video["domain"]` → `article["category"]` → frontmatter `articles[].category`. On days with nothing to drop (≤ `MAX_ARTICLES_PER_DAY` new videos) and `--url` runs, **Step 1d** (`label_videos`) labels them in one request — the same 1 classification already in the daily budget.
- Categories are per **episode**, not per issue: an issue mixes subjects on purpose (that's what Step 1c is for). The index renders every episode, hides those past the 4-line preview, and a chip shows all of a card's matching episodes. `search-index.json` items carry `a` (the episode's position in `articles`, found from the `> Based on **"…"**` / `기반 기사` attribution quotes) so section hits are filtered by category too.
- The chosen chip is kept in `?cat=` so a filtered list can be linked.
- Old issues: `py scripts/backfill_categories.py` (starts at `--model gemini-3.6-flash`, 80 articles per request — the whole archive of 434 was 6 requests on 2026-10-20). It only adds/replaces `category:` lines, skips articles that have one (`--force` to redo), and leaves an article unlabelled rather than writing a keyword guess (`classify_videos(..., fallback=False)`).
- `health` covers psychology and mental health (the prompt says so), which is most of what lands there — hence the label 심리·건강.

### Summary-First Reading (archive site)
An issue is 6 episodes × 2 languages, so the full text is far too long to scroll. Every section therefore shows **only a one-line summary**; clicking it opens the full text. Reading the summary lines top-to-bottom is meant to convey the whole issue — that's the contract the generation prompt is written against.
- **Generation**: `write_articles.generate_section_summaries(article_md, language)` — one Gemini call per article returning `{heading: summary}`. Stored on `article['section_summaries']`.
- **Markers**: `export_archive._render_article_body` calls `inject_section_summaries()` **last** (after frame embedding, so no frame anchor can match inside a summary line), writing `[[SUM]] …` under each heading. The canonical `article['article']` stays marker-free so email/audio never read markers — same rule as `[[FRAME:…]]`.
- **Rendering**: `src/plugins/rehype-collapsible-sections.mjs` (wired in `astro.config.mjs`) turns heading + `[[SUM]]` + body into `heading` + `<details class="sec">`. Headings stay **outside** the `<details>` — the TOC, scroll-spy IntersectionObserver, and English/한국어 wrapper all walk them and need them visible and direct children.
- **No marker?** Older issues fall back to promoting the section's first paragraph. Fill them in with `py scripts/backfill_section_summaries.py [--limit N]` (resumable, skips files that already have markers).
- Article titles (H1) and the language dividers are never collapsed; `extract_section_headings` drops them so no stray marker can render.
- The issue page has an `전체 펼치기/접기` toggle, and TOC/hash navigation auto-opens the target section.

### Issue Page: episodes, languages, markers
The markdown holds all English articles, then all Korean ones. Three rehype plugins shape it, **in this order** (`astro.config.mjs`): `rehype-collapsible-sections` (reads the raw markers) → `rehype-quotes` → `rehype-episodes`.
- **`rehype-episodes`** pairs each episode's two articles (by the title in the attribution quote) into `section.episode[data-lang]` with an `.ep-lang` column per language; CSS shows one. `src/scripts/issue.ts` switches it and lands at the same share of the way through, since the two articles' headings don't match one to one. A missing language just has no switch. Everything in that script works from the *visible* column — a heading of the hidden one must never count as where the reader is.
- **`rehype-quotes`** replaces Astro's smartypants (off): it turned quotes the wrong way in Korean (`’결정적 시기(…)‘를`). Only what precedes a quote decides which way it faces.
- **`[[LEAD]]`** (written by `_inject_summary_after_h1`) marks where the episode summary ends and the article's own opening begins; without it the opening was folded away as part of the summary.
- ⚠️ A marker line needs a **blank line after it**. Articles don't always leave one under a heading, and the marker then merged with the text below: 661 sections had their first paragraph inside the summary line and 145 showed a raw `[[AT:…]]` (fixed 2026-12-23 in `inject_section_summaries` and in the old issues).
- ⚠️ `[hidden] { display: none !important }` in `global.css` is load-bearing: any class that sets `display` beats the browser's own rule, which showed "읽음" on every issue and an empty streak badge.
- **Archive list**: all issues are in the page (search and filters cover them); `PAGE` (20) are shown and "더 보기" opens more. "안 읽은 호만" uses the same localStorage key the issue page writes.

### 번역 popup and 단어장
Selecting text on an issue page offers 번역 (`/api/define`; Korean text is answered in English). Every answer is saved to the 단어장 (`/words`, `src/scripts/words.ts`, localStorage only — per browser, CSV export), which also answers a repeated lookup of the same words in the same sentence without a request. Answers are built as text nodes: they are a model's output and must never be parsed as HTML.
- `src/lib/guard.ts` refuses AI-route calls that don't come from the site's own pages (Origin vs `x-forwarded-host`; `request.url` is localhost on Vercel) and caps a visitor at 20 a minute. It stops casual use, not a forged header.

### Section Clips ("원본 영상 MM:SS")
Each expanded section can show a `▶ 원본 영상 18:20` row that opens the original video right where that section's topic is discussed.
- **Zero extra requests.** `generate_section_guide()` sends the timed transcript (`compact_transcript()`: ~30s `[MM:SS]` blocks, 40 words each, ≤150 blocks) inside the section-summary request it was already making, and gets `start` back per section. The free tier is limited by requests/day, not tokens, so a separate timing call would have cost 6 requests a day for nothing. `generate_section_summaries()` remains as a summaries-only wrapper.
- **Marker**: `[[AT:<video id>:<seconds>]]` on its own line after `[[SUM]]`, written by `inject_section_summaries(..., times=, video_id=)` from `export_archive._render_article_body`. Same rule as the other markers: never in the canonical article text.
- **Rendering**: the rehype plugin pulls the marker out *before* summary extraction (so the no-`[[SUM]]` fallback can't promote it to the summary line) and puts the clip row at the top of `.sec-body`. The row is a plain YouTube `&t=` link; the issue page turns a click into a `youtube-nocookie` iframe. No iframe exists until clicked — dozens of embedded players would make the page crawl.
- ⚠️ The prompt asks for where the **main discussion** begins, not the first mention. "First mention" was tried and landed on cold-open previews: a section about a Senate bill pointed at 01:35 (the host's teaser) instead of 18:20 (where the bill is actually walked through).
- Times past the end of the video are dropped (`parse_section_times`), and `""` means "no counterpart in the video" — both just mean no clip.
- Old issues: transcripts aren't stored, so `py scripts/backfill_section_clips.py --issue <id>` (or `--limit N`) re-fetches them and regenerates that issue's summaries + times (1 request per article per language). It skips articles that already have clips, so partly-done issues can be completed without redoing hand corrections.
- ⚠️ **Backfill on a different model** (`--model`, the chain's starting point, default `gemini-3.6-flash`; `gemini-3.5-flash` itself was retired on 2026-10-08 and routes to 3.6). Quotas are per model, and every Pacific day (reset = 16:00 KST) contains exactly one morning pipeline run spending ~15 of `gemini-2.5-flash`'s 20 — so there is no window where a backfill on 2.5-flash can't starve the next run. Each other model has its own 20 (`gemini-3-flash-preview` was the fallback when 3.5-flash ran out). During the 2026-10-02 backfill, 3.5-flash hit its 20 after ~10 successes and a burst of 503 retries, so retries during an overload appear to count too.

### Read-Aloud Feed for Velora (`/api/reading`)
Velora (`C:\Users\user\Downloads\velora`, a separate repo) has a 낭독 screen whose material was manually pasted. This endpoint feeds it the newest issue automatically.
- Serves the newest issue's episodes as **per-episode summaries** (~130-180 words, 1-2 min each), not full articles — a 3,000-word article is a 25-minute read-aloud nobody sustains daily. Velora lists all ~6 and the learner picks one.
- **Runtime route** (`prerender = false`), not a prerendered `.json`: Velora is a different origin and needs `Access-Control-Allow-Origin`, which a static file can't carry — the Vercel adapter's Build Output config ignores `vercel.json` headers.
- Reads `articles[].summary` from frontmatter, so `summary` had to be added to the `content.config.ts` schema (Zod strips unknown keys — it was in the markdown but invisible to the site).

### Listening Edition for Velora (listening.py, `/api/listening`) — Step 3c
Velora's podcast player plays the day's episodes with a timed English transcript and Korean translation the learner reads along with.
- **Audio = the official podcast episode, never the YouTube video.** It has to keep playing on a locked phone, which YouTube doesn't allow (background play is Premium; its terms forbid separating audio from video). NPR, NYT and Every post their podcasts to YouTube, so Apple's directory (`entity=podcastEpisode`) finds the same episode by title. `pick_episode` requires title similarity ≥ 0.85 **and** a release date within 4 days of the video's `published` (added to `get_videos.py` for this); without a date, only the last 30 days count. YouTube-only channels (Vox, Johnny Harris…) simply get no listening entry.
- **Transcript comes from that audio, not YouTube captions.** The podcast file carries ads the video doesn't, so caption times drift by a minute+ after the first mid-roll.
- **Times come from local speech recognition, never from Gemini.** Gemini used to transcribe the audio and write the timestamps itself; on a 35-min Huberman episode its lines ran 3-4 min ahead of the audio from the 10-min mark and it silently dropped sentences. Now `faster-whisper` (`WHISPER_MODEL`, default `base.en`, CPU int8, VAD on; ~18× real time on this PC) gives every word its time → `split_sentences` → Gemini gets **text only** and returns segments `{speaker, en, ko, ad}` (fixing misheard names from the episode title, translating, flagging ads) → `align_segments` places each segment **by matching its text** to the recognized words (difflib on word tokens) and takes the start of the word it begins with. Don't ask Gemini for line numbers instead: tried, they drifted 1-3 sentences in 30 of 140 segments while its text stayed right. Speech Gemini leaves out (≥ `GAP_WORDS`) becomes an English-only segment at its real time. Checked by cutting clips at segment starts: every one matched.
- Needs `py -m pip install faster-whisper "av<17"` (in requirements.txt; faster-whisper 1.2.1 passes an option PyAV 19 rejects). Without it both listening steps print a hint and skip. `py listening.py --redo [id …]` re-transcribes saved episodes in place (same id/details) and publishes them.
- **Budget: 1 request (text only) per ≤40 min of audio** on `LISTENING_MODEL` (default `gemini-3-flash-preview`, then down the model chain (`LISTENING_TIMEOUT` 30 min)) — deliberately not `gemini-2.5-flash`, whose 20/day the morning run nearly spends. Sentences are sent in 40-min blocks (`sentence_blocks`); 40 min ≈ 25k output tokens (EN+KO), inside the 65k cap. A result with more than half the segments untranslated counts as a failure. `LISTENING_PER_DAY` (default 2) caps it; article videos go first, then other new podcast episodes from the channel list. `ENABLE_LISTENING=false` turns the step off.
- **Ads stitched in per request** (dynamic insertion) can make the file Velora streams differ from the one transcribed. Measured: Megaphone (Huberman, APA) and The Daily served identical bytes to every user agent from Korea; NPR varied by up to ~30 KB (~2 s). Velora compares the file's length with the transcript's `duration` and, when they differ by > 2 s, warns and lets the learner re-anchor lines by tapping the one starting now.
- **Storage**: one JSON per episode in `youtube-digest-archive/src/content/listening/<videoId>.json` (~50KB for 30 min), committed with the day's issue (`push_to_archive_repo(extra_dirs=…)`, `git add -A` so pruning deletions go too). Only the newest `KEEP_EPISODES` (60) are kept. An episode already on disk is never redone.
- **Serving**: `/api/listening` lists recent episodes without transcripts; `/api/listening?id=<videoId>` returns one with its segments. Runtime route for CORS, same as `/api/reading`. No page renders transcripts — they exist for Velora only.
- Failures are per-episode and non-fatal: a lookup miss, download error or quota error skips that episode; the digest is never affected.
- **Followed podcasts (Step 6, `run_podcast_listening` in main.py)**: the shows the learner follows in Velora never come through YouTube, so `podcasts.txt` lists their RSS feeds and **one new episode a day** (`PODCASTS_PER_DAY`) gets the same transcript. Shows take turns — the one transcribed longest ago (by `show`/`addedAt` in the existing JSON) goes first, ties in file order. Only episodes from the last 14 days and ≤ `MAX_PODCAST_MINUTES` (75 → at most 2 requests) qualify; a show with nothing eligible passes its turn. Feeds are read through **Velora's own `/api/podcast`** (`VELORA_API_BASE`) so the stored `audioUrl` is byte-for-byte what Velora plays — Velora attaches transcripts to a followed show's episodes by that URL. Ids are `pod-<sha1(guid)[:12]>`. It runs after `run()` (in a `finally`) because `run()` returns early on days with no new video; it skips if `main.lock` is held, and commits/pushes on its own via `export_archive.publish_listening`.
- **The show list comes from Velora** (`sync_podcast_list`). Velora's follows live in its Supabase `velora_progress` row (`data.podcasts`), readable only by that account under RLS, so the pipeline signs in with `VELORA_EMAIL`/`VELORA_PASSWORD` (password grant, Velora's public URL + anon key), reads the list, then logs **that session only** out (`/auth/v1/logout?scope=local` — the default `global` would sign the learner out on their phone too). `podcasts.txt` is rewritten to mirror it and committed with the day's listening push (or alone, without a deploy, if no episode was made). Unconfigured, wrong password or offline → `podcasts.txt` is used as is. An empty Velora list is honoured: nothing is transcribed.

### Podcast Audio (generate_podcast.py) — currently OFF
- ⚠️ Audio is **disabled**: `main.py` skips generation unless `ENABLE_PODCAST=true`, and `src/config.ts` `FEATURES.audio` hides the player + "Audio Available" badge. No code was removed — flip both to restore.
- `run_daily.bat` reads the same `ENABLE_PODCAST` from `.env` and skips its **NotebookLM auth pre-flight** when off. That pre-flight is the one that hangs a scheduled run forever: `nlm login` opens Chrome and blocks on a human. Gating `main.py` alone is not enough — the launcher runs before it. `FEATURES.readerMode` likewise hides the `/read` page's link (the page itself still builds).
- NotebookLM generates the newsletter audio. To avoid episodes blending together, articles are split into **per-episode groups** (`generate_podcasts_grouped`) — one podcast per group — instead of one bundled podcast.
- NotebookLM **free plan caps Audio Overviews at 3/day**, so the digest is split into at most `NOTEBOOKLM_DAILY_AUDIO_LIMIT` (default 3) groups; with more videos than the cap, the earliest groups bundle the extras. Each group's podcast becomes a separate "Part N" player on the archive site (the pipeline already supports a list of `audioUrls`).
- Per-group length defaults to `NOTEBOOKLM_GROUP_LENGTH=default` (~10 min); a few groups still add up to a substantial total.

### Daily Speaking Output ("오늘의 한 마디")
Replaces the unused, recitation-style Speaking Drill with a daily **production** task: the learner speaks ONE original sentence and gets AI coaching. The old Web Speech recognition was the blocker (weak on Korean-accented English, flaky on mobile, exact-match grading), so it's gone entirely.
- **Prompt**: `write_articles.generate_speaking_prompt(en_articles)` makes one production prompt per digest (Korean question + sentence frame + 2-3 reusable expressions from the article + a model answer) → frontmatter `speakingPrompt` (schema in `content.config.ts`).
- **Recognition**: the `/speak/<issue>` page records audio with **MediaRecorder** (no browser SpeechRecognition) and POSTs it to the **`/api/speak-feedback`** serverless route, which sends the audio to **Gemini** (`inlineData` + `responseMimeType: application/json`) and returns `{transcript, good, corrected, upgrade, model_answer}`. Gemini handles accents far better and there's **no pass/fail gate** — recognition errors become coaching, not failure.
- **One recording, not eight.** Stage 1 is **read-and-listen only** (`maxStep: 2` — example, then the same pattern with a blank + 정답 보기). It used to demand a recording at each of 2 patterns × 3 steps, and `다음 단계` only appeared *after* Gemini answered, so Stage 2 was gated behind 6 clips — on a page called "오늘의 한 마디". Speaking now happens once, where it's the point.
- **Typing is a first-class alternative**: `/api/speak-feedback` accepts `text` instead of `audioBase64` (`WRITTEN_PROMPT`, no `inlineData` part; everything downstream is shared). Most of the day you can't talk to your phone, and a task you can only do alone at home isn't a daily habit.
- **Habit loop**: issue page shows a prominent `🎤 오늘의 한 마디` CTA; the page tracks a streak (`🔥 N일`, local-calendar-day based) and a per-day sentence log in localStorage.
- ⚠️ **Never put an example frame in the prompt.** Listing one frame per grammatical category to encourage variety did the opposite — the model copied them, and `That's why I ___` shipped in 8 of 14 issues (also `I used to ___` ×4, `I ended up ___` ×3, all straight from the list). Name the *categories* only. Same failure mode as the original worked-example bug.
- **Anti-repetition**: `export_archive.recent_speaking_patterns()` reads the last 8 issues' frames and `main.py` passes them as `avoid=`. They go into the prompt as "already used" and `_has_banned_pattern(sp, avoid)` rejects a reuse (retry). Matching is by `pattern_stem()` — the frame's first two words — because the repetition happened at the family level (`I used to ___` vs `I used to ___ every day`), not the exact-string level.
- ⚠️ **Deploy**: site changes need `trigger_vercel_deploy()` (Vercel uses a Deploy Hook, not auto-deploy on push). `GEMINI_API_KEY` must be set in Vercel env (already used by `api/define.ts`).

### Archive Push Credentials (Windows)
`push_to_archive_repo` runs `git push` unattended, so the wrong GitHub account being picked is a silent daily failure: the push returns False, `trigger_vercel_deploy()` is skipped, and the issue sits committed locally while the site stays stale. That happened on 2026-09-13 — `Permission to slowdive14/youtube-to-ebook.git denied to slowdive15` — because Windows Credential Manager holds **two** GitHub accounts (`git:https://github.com` → slowdive14 and `git:https://slowdive15@github.com` → slowdive15), and Git Credential Manager can't show its account picker when no one is at the keyboard.
- Fixed two ways, both scoped to this repo: the remote URL names the account (`https://slowdive14@github.com/...`), and `credential.https://github.com.helper` is set **locally** to `gh auth git-credential` (blank entry first, to override the global `manager`). `gh` is logged in as slowdive14 with `repo` scope, so there is no account to disambiguate. The absolute path to `gh.exe` is used because Task Scheduler runs with a reduced PATH.
- Don't "fix" this by deleting the slowdive15 credential — it may belong to other repositories on this machine.
- A failed push is not lost work: the next successful run pushes the backlog too. Only that day's deploy is missed, so re-run `trigger_vercel_deploy()` manually after recovering one.

### Duplication & Concurrency (main.py, run_state.py)
- Uses `video_tracker.py` to skip already-processed video IDs.
- **Execution Lock**: `main.lock` names the process holding it; a lock whose process is gone (window closed, PC restarted) or older than 12 h is taken over. A bare file used to refuse every following day. ⚠️ Never check a pid with `os.kill(pid, 0)` on Windows — it ends the process.
- **Logs**: each run writes what it prints to `logs/<date>_<time>.log` (API keys masked, kept 60 days) and a start and an end line to `logs/history.txt`. A day with no line there never started.
- ⚠️ `run_daily.bat` must close by itself (`timeout`, not `pause`): the scheduled task is set to skip a start while the previous run is still open, so a window left waiting for a key cost the next day's issue (most likely 2026-12-07).

### EPUB Creation
Uses `ebooklib` to create properly formatted EPUB with table of contents and CSS styling.

### Video Frame Capture (capture_frames.py, opt-in) — currently OFF
⚠️ `ENABLE_FRAME_CAPTURE=false`. It was the pipeline's most expensive stage by far: frame-selection alone was **42% of all input tokens** (178K of 422K on the 2026-08-04 run, one video costing 89K because the whole timestamped transcript is sent), plus 7 requests per video (1 select + 6 vision picks, 4 images each). That's the difference between 13 and 6 requests per video on a free-tier key.

When `ENABLE_FRAME_CAPTURE=true`, the pipeline embeds representative screenshots inline in each article:
1. **Timestamps**: `get_transcripts.py` preserves `transcript_segments` ({start, text}) from the transcript API.
2. **Moment selection**: `write_articles.select_frame_moments()` asks Gemini for the N most visually valuable moments (avoiding talking-head shots), returning timestamp + caption + an article anchor phrase.
3. **Extraction**: `capture_frames.py` downloads the video once via **yt-dlp with `player_client=android`** (the default web client serves DASH/AV1 URLs that 403; android serves the progressive format 18) then `ffmpeg -ss` extracts a candidate window per moment.
4. **Vision pick**: Gemini Vision selects the clearest candidate frame (falls back to the exact-timestamp frame).
5. **Embed**: `export_archive.py` uploads frames to R2 (`images/YYYY/MM/DD/`) and swaps `[[FRAME:<seconds>]]` markers for `![caption](url)`. The canonical `article['article']` stays marker-free, so audio/email never read markers.
Fully isolated — any failure leaves the digest untouched. See `docs/plans/PLAN_video-frame-capture.md`.

### Windows Compatibility
All Python files wrap stdout/stderr with UTF-8 encoding to handle Unicode characters on Windows console.

## Development Lessons & Best Practices

### 1. Cross-Platform Environment Handling
- **Problem**: Hardcoded commands like `py` fail on Linux (Streamlit Cloud), and `python3` may fail on Windows.
- **Solution**: Always use `sys.executable` when launching subprocesses to ensure the exact same Python environment and dependencies are preserved across all platforms.

### 2. Concurrency & Duplicate Prevention
- **Problem**: UI-driven applications (Streamlit) can trigger the same backend process multiple times via rapid clicks or automatic reruns, causing duplicate actions (like sending 3 emails).
- **Solution**: Implement a sentinel lock file (e.g., `main.lock`) at the start of critical long-running processes. Always use a `try...finally` block to ensure the lock is released.

### 3. Selenium in Cloud Environments
- **Problem**: Selenium requires both Python libraries (`requirements.txt`) and system-level binaries (`packages.txt`). Standard `webdriver-manager` often fails in restricted Cloud shells.
- **Solution**: 
    - Include `chromium` and `chromium-driver` in `packages.txt`.
    - Configure Selenium with `--headless=new`, `--no-sandbox`, and `--disable-dev-shm-usage`.
    - Manually detect standard Linux paths (e.g., `/usr/bin/chromium`) if the automatic manager fails.

### 4. Robust Web Scraping (YouTube Case)
- **Problem**: Modern web apps use Shadow DOM and frequently change CSS classes, making specific selectors brittle.
- **Solution**: Use broader extraction methods such as global `document.body.innerText` combined with Regex pattern matching (e.g., searching for `\d+:\d+` timestamps) for higher reliability.

### 5. API Resilience
- **Problem**: LLM APIs (Gemini) frequently return transient errors like `503 Service Unavailable` or `429 Too Many Requests`.
- **Solution**: Implement **Exponential Backoff** (e.g., 5s, 10s, 20s...) rather than simple fixed-interval retries to respect server load and ensure task completion.

### 6. Windows Unicode Support
- **Problem**: Windows console often defaults to non-UTF8 encodings, causing crashes when printing Unicode characters (Korean, Emojis).
- **Solution**: Always wrap `sys.stdout` and `sys.stderr` with `io.TextIOWrapper` using `utf-8` encoding at the entry point of every script.

### 7. Lean Delivery & UI Simplification
- **Insight**: Local archiving (EPUB/HTML) and "Archive" UI tabs can add unnecessary complexity if the primary consumption is via email.
- **Action**: Removed local file generation and the corresponding Dashboard tab to focus on a "Lean" workflow where content is generated and delivered immediately without leaving artifacts on the server.

### 8. Dynamic Email Engagement
- **Improvement**: Static email subjects (e.g., "YouTube Digest - Date") are less engaging and hard to search.
- **Solution**: Constructed dynamic subjects using the title of the first video and a total count (e.g., "[Title] 외 2건 | YouTube 다이제스트").

## Documentation Requirements
... (remains same)
