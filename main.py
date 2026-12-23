"""
YouTube Newsletter Generator - Main Script
Ties together all the pieces: fetch videos -> get transcripts -> write articles -> send email
Tracks processed videos to avoid sending duplicates.
Generates both English and Korean versions.
"""

import sys
import io
import argparse
import os
from datetime import datetime
from pathlib import Path

# Fix Windows console encoding for Unicode characters and force flush
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace', line_buffering=True)
sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace', line_buffering=True)

PROJECT_DIR = Path(__file__).parent
from get_videos import main as fetch_videos, get_video_info_by_id, YOUTUBE_API_KEY
from googleapiclient.discovery import build
from get_transcripts import get_transcripts_for_videos
from select_videos import select_daily_videos, label_videos
from write_articles import write_articles_bilingual, generate_speaking_prompt
# from send_email import send_newsletter_bilingual  # Email disabled
from video_tracker import filter_new_videos, mark_videos_processed, get_processed_count
from run_state import take_lock, lock_holder, release_lock, start_log, note

LOCK_FILE = PROJECT_DIR / "main.lock"


def _video_id_from_url(url):
    if "v=" in url:
        return url.split("v=")[1].split("&")[0]
    if "youtu.be/" in url:
        return url.split("youtu.be/")[1].split("?")[0]
    return url


def _capture_article_frames(english_articles, korean_articles, videos_with_transcripts):
    """Select moments, extract frames, and attach them to the articles.

    For each English article: pick visually valuable moments from the matching
    video's timestamped transcript, extract+vision-pick frames, and stash
    ``frame_moments`` (for anchor placement) and ``frame_data``
    ({seconds: (local_path, caption)}) on both the EN and KO article dicts.
    The export step uploads the frames and embeds them inline.
    """
    from write_articles import select_frame_moments, client as gemini_client
    from capture_frames import capture_frames_for_moments

    frames_per_video = int(os.getenv("FRAMES_PER_VIDEO", "5"))
    frames_dir = PROJECT_DIR / "frames"

    vid_by_id = {_video_id_from_url(v["url"]): v for v in videos_with_transcripts}

    for en in english_articles:
        vid = _video_id_from_url(en["url"])
        video = vid_by_id.get(vid)
        if not video or not video.get("transcript_segments"):
            continue

        moments = select_frame_moments(video, en["article"], n=frames_per_video)
        if not moments:
            print(f"  [.] No frame moments for {en['title'][:40]}")
            continue

        captured = capture_frames_for_moments(
            {"url": en["url"], "duration": video.get("duration")},
            moments, str(frames_dir), client=gemini_client,
        )
        if not captured:
            print(f"  [!] No frames captured for {en['title'][:40]}")
            continue

        cap_by_sec = {m["seconds"]: m["caption"] for m in moments}
        frame_data = {s: (path, cap_by_sec.get(s, "")) for s, path in captured.items()}
        # keep only moments that actually yielded a frame
        kept_moments = [m for m in moments if m["seconds"] in captured]

        # Frames go into the English article only — the Korean section is kept
        # image-free by design (English anchors don't match Korean text and the
        # user prefers no images there).
        en["frame_moments"] = kept_moments
        en["frame_data"] = frame_data

        print(f"  [OK] {len(captured)} frame(s) for {en['title'][:40]}")


def run(video_url=None):
    """
    Run the full newsletter pipeline with bilingual support.
    """
    # Prevent concurrent runs which cause duplicate emails
    if not take_lock(LOCK_FILE):
        print(f"\n[!] ALERT: Another run is in progress ({lock_holder(LOCK_FILE)})")
        return

    english_articles, korean_articles = [], []
    listening_pool = []
    listening_entries = []

    try:
        print("\n[DEBUG] Starting run() function...", flush=True)
        if video_url:
            print(f"  Target Video: {video_url}")
        
        print("=" * 60, flush=True)
        print("  YOUTUBE NEWSLETTER GENERATOR (EN + KO)")
        print("=" * 60)
        
        if video_url:
            # Process single video
            print("\n[STEP 1] Fetching single video info...\n")
            video_id = None
            if "v=" in video_url:
                video_id = video_url.split("v=")[1].split("&")[0]
            elif "youtu.be/" in video_url:
                video_id = video_url.split("youtu.be/")[1].split("?")[0]
            
            if not video_id:
                print(f"Invalid video URL: {video_url}")
                return
                
            youtube = build("youtube", "v3", developerKey=YOUTUBE_API_KEY)
            video = get_video_info_by_id(youtube, video_id)
            
            if not video:
                print(f"Could not find video info for ID: {video_id}")
                return
                
            new_videos = [video]
        else:
            # Standard channel-based flow
            print(f"  Previously processed: {get_processed_count()} videos")

            # Step 1: Fetch latest videos from your channels, plus the newest
            # episode of each psychology podcast 잔향 monitors (their feeds:
            # most of those shows have no full episodes on YouTube).
            print("\n[STEP 1] Fetching latest videos...\n")
            videos = fetch_videos()
            try:
                from psych_sources import fetch_psych_episodes
                videos += fetch_psych_episodes()
            except Exception as e:
                print(f"  [!] Psychology podcasts unavailable (non-fatal): {e}")

            if not videos:
                print("No videos found. Check your channel list.")
                return

            # Step 1b: Filter out already-processed videos
            print("\n[STEP 1b] Checking for new videos...\n")
            new_videos = filter_new_videos(videos)
            # The listening edition may also use podcast episodes that weren't
            # picked for an article (Step 3c).
            listening_pool = list(new_videos)

            # Step 1c: Curate down to the day's articles: two psychology
            # episodes (also 잔향 drafting material) and the rest spread across
            # subjects. Runs on titles, before transcripts — a video dropped
            # here costs nothing further (~6 API requests and a transcript or
            # an audio transcription saved).
            max_articles = int(os.getenv("MAX_ARTICLES_PER_DAY", "3"))
            if len(new_videos) > max_articles:
                print(f"\n[STEP 1c] Picking {max_articles} videos (psychology first, then across subjects)...")
                new_videos = select_daily_videos(new_videos, limit=max_articles)

        if not new_videos:
            print("No new videos to process.")
            print("=" * 60)
            return

        # Step 1d: Each article's subject area is its category on the archive
        # site. Step 1c already labelled what it picked from; label the rest
        # (days with nothing to drop, --url runs) in one request.
        unlabeled = [v for v in new_videos if not v.get("domain")]
        if unlabeled:
            print(f"\n[STEP 1d] Labelling {len(unlabeled)} video(s) by subject...")
            label_videos(unlabeled)

        print(f"\n  -> {len(new_videos)} new video(s) to process\n")

        # Step 2: Get transcripts for those videos
        print("\n[STEP 2] Extracting transcripts...\n")
        videos_with_transcripts = get_transcripts_for_videos(new_videos)

        if not videos_with_transcripts:
            print("No transcripts available for any videos.")
            return

        # Step 3: Generate articles in both English and Korean
        print("\n[STEP 3] Writing articles (English + Korean)...\n")
        # All runs now use detailed "Deep Analysis" mode
        english_articles, korean_articles = write_articles_bilingual(videos_with_transcripts, detailed=True)

        if not english_articles and not korean_articles:
            print("No articles generated.")
            return

        # Step 3a1: Generate the daily speaking-output prompt ("오늘의 한 마디")
        print("\n[STEP 3a1] Generating daily speaking prompt...")
        speaking_prompt = None
        if english_articles:
            # Feed recent frames back in so the generator stops converging on
            # the same handful of patterns day after day.
            from export_archive import recent_speaking_patterns
            avoid = recent_speaking_patterns()
            if avoid:
                print(f"  [.] Avoiding {len(avoid)} recently used frame(s)")
            speaking_prompt = generate_speaking_prompt(english_articles, avoid=avoid)
            if speaking_prompt:
                print(f"  [OK] Speaking prompt: {speaking_prompt['question_ko'][:50]}...")
            else:
                print("  [!] No speaking prompt generated (non-fatal)")

        # Step 3a2: Capture representative video frames (optional, flag-gated)
        # Selects 3-4 visually valuable moments per video, extracts frames via
        # yt-dlp+ffmpeg, vision-picks the best, and attaches them to the
        # articles so export embeds them inline. Fully isolated: any failure
        # leaves the digest untouched.
        if os.getenv("ENABLE_FRAME_CAPTURE", "false").lower() == "true" and english_articles:
            print("\n[STEP 3a2] Capturing video frames...")
            try:
                _capture_article_frames(english_articles, korean_articles, videos_with_transcripts)
            except Exception as e:
                print(f"  [!] Frame capture failed (non-fatal): {e}")
        else:
            print("\n[STEP 3a2] Frame capture disabled (set ENABLE_FRAME_CAPTURE=true to enable)")

        # Step 3c: Listening edition for Velora — the day's podcast episodes as
        # official audio plus a timed English transcript and Korean
        # translation. Runs on its own model's quota (see listening.py), and
        # any failure leaves the digest untouched.
        if os.getenv("ENABLE_LISTENING", "true").lower() == "true" and os.getenv("ARCHIVE_REPO_PATH"):
            print("\n[STEP 3c] Listening edition (podcast audio + EN/KO transcript)...")
            try:
                from listening import make_listening_entries
                # Article videos first, then any other new podcast episode.
                picked = {v.get("url") for v in new_videos}
                ordered = list(new_videos) + [v for v in listening_pool if v.get("url") not in picked]
                listening_entries = make_listening_entries(
                    ordered, repo_path=os.getenv("ARCHIVE_REPO_PATH")
                )
            except Exception as e:
                print(f"  [!] Listening edition failed (non-fatal): {e}")

        # Step 3b: Generate Audio for Newsletter
        # Off by default — the digest is read, not listened to. The whole
        # NotebookLM/Azure path below is preserved; set ENABLE_PODCAST=true
        # in .env to bring it back.
        audio_enabled = os.getenv("ENABLE_PODCAST", "false").lower() == "true"
        if audio_enabled:
            print("\n[STEP 3b] Generating Audio...")
        else:
            print("\n[STEP 3b] Audio disabled (set ENABLE_PODCAST=true to enable)")

        import shutil
        audio_paths_en = []
        audio_paths_ko = []
        audio_dir = PROJECT_DIR / "audio"
        if audio_enabled:
            audio_dir.mkdir(exist_ok=True)

        # Method 1: NotebookLM Podcast (preferred — conversational style)
        nlm_path = shutil.which("nlm") or str(Path(sys.executable).parent / "Scripts" / "nlm.exe")
        if audio_enabled and os.path.exists(nlm_path) and english_articles:
            # Re-authenticate NotebookLM before audio generation
            # (tokens may have expired during the long article-generation phase)
            print("  [Auth] Refreshing NotebookLM credentials...")
            try:
                import subprocess as _sp
                _sp.run(
                    [nlm_path, "login"],
                    timeout=60, capture_output=True,
                )
                print("  [Auth] Credentials refreshed.")
            except Exception as _auth_err:
                print(f"  [Auth] Refresh warning (will try anyway): {_auth_err}")

            print("  [Podcast] Trying NotebookLM podcast generation...")
            try:
                # One podcast per episode (grouped to respect the free-plan
                # 3/day cap) so episodes don't get mixed into one blended audio.
                from generate_podcast import generate_podcasts_grouped
                podcast_paths = generate_podcasts_grouped(
                    english_articles, language='en', output_dir=str(audio_dir)
                )
                if podcast_paths:
                    audio_paths_en = podcast_paths
                    print(f"  [Podcast] Success! {len(podcast_paths)} episode podcast(s)")
            except Exception as e:
                print(f"  [Podcast] Failed: {e}")

        # Method 2: Azure TTS fallback (plain narration style)
        CHAR_LIMIT = 5000   # ~7min at 0.8x speed, safely under Azure TTS 10-min (600s) timeout

        if audio_enabled and not audio_paths_en and os.getenv("AZURE_SPEECH_KEY") and os.getenv("AZURE_SPEECH_REGION"):
            print("  [TTS] Falling back to Azure TTS...")
            from generate_audio import generate_audio

            # Check ffmpeg availability for audio merging
            has_ffmpeg = shutil.which("ffmpeg") is not None
            if not has_ffmpeg:
                print("  [!] WARNING: ffmpeg not found. Multi-chunk audio merge will be unavailable.")
                print("      Install ffmpeg: https://ffmpeg.org/download.html")

            # --- Helper for chunking & merging ---
            def generate_audio_chunks(articles, language, prefix):
                """Generate TTS audio for articles, merging all chunks into a single MP3."""
                if not articles:
                    return []

                # Intro text
                if language == 'ko':
                    current_text = f"유튜브 다이제스트 {datetime.now().strftime('%Y년 %m월 %d일')}.\n\n"
                else:
                    current_text = f"YouTube Digest for {datetime.now().strftime('%B %d, %Y')}.\n\n"

                part_num = 1
                safe_date = datetime.now().strftime('%Y%m%d')
                tmp_paths = []  # Temporary chunk files

                def flush_chunk(text, num):
                    """Generate a single TTS chunk and append to tmp_paths."""
                    tmp_fpath = audio_dir / f"_tmp_{prefix}_part{num}.mp3"
                    print(f"  Generating chunk {num} ({len(text)} chars)...")
                    if generate_audio(text, str(tmp_fpath), language=language):
                        tmp_paths.append(str(tmp_fpath))
                    else:
                        print(f"  [!] WARNING: Failed to generate chunk {num}. Audio may be incomplete.")

                for i, article in enumerate(articles):
                    # Clean text
                    clean_body = article['article'].replace("#", "").replace("*", "").replace("`", "")
                    if language == 'ko':
                        article_text = f"다음 기사: {article['title']}, 채널: {article['channel']}.\n\n{clean_body}\n\n"
                    else:
                        article_text = f"Next Article: {article['title']} from {article['channel']}.\n\n{clean_body}\n\n"

                    # Check limit
                    if len(current_text) + len(article_text) > CHAR_LIMIT:
                        # Flush current text as temporary chunk
                        if current_text.strip():
                            flush_chunk(current_text, part_num)
                            part_num += 1

                        # Start new chunk
                        current_text = article_text
                    else:
                        current_text += article_text

                # Flush remaining
                if current_text.strip():
                    flush_chunk(current_text, part_num)

                if not tmp_paths:
                    return []

                # Final output path (always single file)
                final_path = str(audio_dir / f"Newsletter_{safe_date}_{prefix}.mp3")

                # Remove existing file if re-running on same day
                if os.path.exists(final_path):
                    os.remove(final_path)

                if len(tmp_paths) == 1:
                    # Single chunk — just move, no merge needed
                    shutil.move(tmp_paths[0], final_path)
                    print(f"  Audio saved: {final_path}")
                elif not has_ffmpeg:
                    # ffmpeg unavailable — return separate chunks as fallback
                    print(f"  [!] Skipping merge (ffmpeg not found). Returning {len(tmp_paths)} separate files.")
                    return tmp_paths
                else:
                    # Merge all chunks into single MP3 via ffmpeg concat demuxer
                    import subprocess
                    print(f"  Merging {len(tmp_paths)} chunks into single file...")
                    filelist_path = str(audio_dir / f"_tmp_{prefix}_filelist.txt")
                    try:
                        with open(filelist_path, 'w', encoding='utf-8') as f:
                            for p in tmp_paths:
                                # ffmpeg concat requires forward slashes or escaped backslashes
                                f.write(f"file '{p.replace(os.sep, '/')}'\n")
                        result = subprocess.run(
                            ["ffmpeg", "-y", "-f", "concat", "-safe", "0",
                             "-i", filelist_path, "-c", "copy", final_path],
                            capture_output=True, text=True
                        )
                        if result.returncode == 0:
                            print(f"  Merged audio saved: {final_path}")
                        else:
                            print(f"  [!] ERROR merging audio: {result.stderr[:200]}")
                            print(f"  Returning {len(tmp_paths)} separate files as fallback.")
                            return tmp_paths
                    except Exception as e:
                        print(f"  [!] ERROR merging audio: {e}. Returning separate files.")
                        return tmp_paths
                    finally:
                        # Always clean up temporary files
                        for p in [filelist_path] + tmp_paths:
                            try:
                                os.remove(p)
                            except OSError:
                                pass

                return [final_path]

            # Generate chunks
            if english_articles:
                print(f"  Processing English Audio ({len(english_articles)} articles)...")
                audio_paths_en = generate_audio_chunks(english_articles, 'en', 'EN')
                
            # Korean audio generation disabled (uncomment to re-enable)
            # if korean_articles:
            #     print(f"  Processing Korean Audio ({len(korean_articles)} articles)...")
            #     audio_paths_ko = generate_audio_chunks(korean_articles, 'ko', 'KO')

        elif audio_enabled:
            print("  Skipping Audio: AZURE_SPEECH_KEY or AZURE_SPEECH_REGION not found.")

        # Step 4: Send both newsletters via email (DISABLED)
        # print("\n[STEP 4] Sending newsletters (2 emails)...")
        # success = send_newsletter_bilingual(
        #     english_articles,
        #     korean_articles,
        #     audio_paths_en=audio_paths_en,
        #     audio_paths_ko=audio_paths_ko
        # )
        success = True  # Email disabled — skip to archive export

        # Step 5: Mark videos as processed (only those with successfully generated articles)
        if success:
            # Extract video IDs from successfully generated articles
            successfully_processed = []
            for article in english_articles:  # Use english_articles as the source of truth
                # Podcast episodes have no YouTube URL to cut the id from.
                v_id = article.get('video_id') or article['url'].split('v=')[-1]
                successfully_processed.append({
                    'video_id': v_id,
                    'title': article['title'],
                    'channel': article['channel']
                })
            mark_videos_processed(successfully_processed)
            print(f"\n  [OK] Marked {len(successfully_processed)} video(s) as processed")

        # Step 4b: Export to archive (if configured)
        if os.getenv("ARCHIVE_REPO_PATH") and success:
            try:
                from export_archive import export_newsletter_issue
                export_newsletter_issue(
                    english_articles, korean_articles,
                    audio_paths_en, audio_paths_ko,
                    speaking_prompt=speaking_prompt,
                    listening_entries=listening_entries,
                )
            except Exception as e:
                print(f"  [!] Archive export failed (non-fatal): {e}")

        # Step 4c: The psychology articles also go to the 잔향 newsletter's
        # folder as drafting material (with the full transcript).
        try:
            from janhyang_refs import write_refs
            write_refs(english_articles, korean_articles, videos_with_transcripts)
        except Exception as e:
            print(f"  [!] 잔향 drafting material failed (non-fatal): {e}")

        print("\n" + "=" * 60)
        print("  DONE! (English + Korean newsletters sent)")
        print("=" * 60)

    except Exception as e:
        print(f"\n[X] Error during run: {e}")
        raise e
    finally:
        # Always remove the lock file when finished
        release_lock(LOCK_FILE)
        print("\n  [OK] Process lock released")

    return english_articles, korean_articles


def run_podcast_listening():
    """
    Step 6: one new episode a day from the followed podcasts (podcasts.txt)
    gets a read-along transcript for Velora. Separate from run(): it has to
    happen on days with no new YouTube video too, when run() returns early.
    """
    if os.getenv("ENABLE_LISTENING", "true").lower() != "true" or not os.getenv("ARCHIVE_REPO_PATH"):
        return
    if lock_holder(LOCK_FILE):
        # Another run holds the lock: leave the archive repo alone.
        print("\n[STEP 6] Skipped: another run is in progress")
        return
    print("\n[STEP 6] Listening: a new episode from the followed podcasts...")
    try:
        from listening import make_podcast_entries, sync_podcast_list, PODCASTS_FILE
        from export_archive import publish_listening
        # The shows followed in Velora decide; podcasts.txt is re-mirrored.
        feeds, list_changed = sync_podcast_list()
        entries = make_podcast_entries(repo_path=os.getenv("ARCHIVE_REPO_PATH"), feeds=feeds)
        if not entries:
            print("  [.] Nothing new within the length limit today")
        if entries or list_changed:
            publish_listening(entries, extra_files=[PODCASTS_FILE] if list_changed else None)
    except Exception as e:
        print(f"  [!] Podcast listening failed (non-fatal): {e}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="YouTube Newsletter Generator")
    parser.add_argument("--url", help="Process a specific YouTube video URL")
    args = parser.parse_args()

    start_log()
    outcome = "stopped before it finished"
    try:
        result = run(video_url=args.url)
        outcome = f"done: {len(result[0])} English, {len(result[1])} Korean" if result else "nothing to publish"
    except Exception as e:
        outcome = f"failed: {str(e)[:200]}"
        raise
    finally:
        note(outcome)
        if not args.url:
            run_podcast_listening()
