"""
Tests that an article reaches the reader whole: all of the episode goes in, both
languages come out, and the markers the site reads stay clear of the text.
"""

from types import SimpleNamespace
from unittest.mock import patch

import write_articles as wa
from export_archive import _inject_summary_after_h1
from psych_sources import episode_page


class TestWholeTranscript:
    def test_a_three_hour_episode_is_not_cut(self):
        words = " ".join(f"w{i}" for i in range(30000))
        with patch("write_articles.generate", return_value=SimpleNamespace(text="# A", usage_metadata=None, candidates=[])) as call:
            wa.write_article({"title": "t", "channel": "c", "url": "u", "transcript": words}, language="en")
        assert "w29999" in call.call_args.args[1]


class TestWriteMissing:
    videos = [{"title": t, "url": f"https://{t}"} for t in ("a", "b", "c")]

    def test_retries_only_the_missing_one_and_keeps_the_order(self):
        have = [dict(self.videos[0]), dict(self.videos[2])]
        with patch("write_articles.write_articles_for_videos", return_value=[dict(self.videos[1])]) as call:
            out = wa._write_missing(self.videos, have, "ko", True)
        assert [v["title"] for v in call.call_args.args[0]] == ["b"]
        assert [a["title"] for a in out] == ["a", "b", "c"]

    def test_nothing_missing_asks_nothing(self):
        with patch("write_articles.write_articles_for_videos") as call:
            wa._write_missing(self.videos, [dict(v) for v in self.videos], "en", True)
        call.assert_not_called()

    def test_still_missing_is_left_out(self):
        with patch("write_articles.write_articles_for_videos", return_value=[]):
            assert wa._write_missing(self.videos, [dict(self.videos[0])], "ko", True) == [self.videos[0]]


class TestMarkersStayClearOfTheText:
    def test_text_right_under_a_heading_is_not_glued_to_the_marker(self):
        # 661 sections had their first paragraph inside the summary line, and
        # 145 showed a raw [[AT:...]].
        md = "## One\nBody one.\n\n## Two\n\nBody two."
        out = wa.inject_section_summaries(md, {"One": "S1", "Two": "S2"}, times={"One": 5}, video_id="abcdefghijk")
        assert "[[SUM]] S1\n\n[[AT:abcdefghijk:5]]\n\nBody one." in out
        assert "[[SUM]] S2\n\nBody two." in out

    def test_the_opening_is_marked_off_from_the_summary(self):
        out = _inject_summary_after_h1("# T\n\nThe opening.\n\n## One\n\nx", "P1\n\nP2")
        assert out.startswith("# T\n\n### Episode summary\n\nP1\n\nP2\n\n[[LEAD]]\n")
        assert out.index("[[LEAD]]") < out.index("The opening.") < out.index("## One")

    def test_no_opening_no_mark(self):
        for rest in ("## One\n\nx", "---\n\n## One\n\nx", ""):
            assert "[[LEAD]]" not in _inject_summary_after_h1(f"# T\n\n{rest}", "P1")


class TestEpisodePage:
    video = {"channel": "Hidden Brain", "title": "You 2.0: What’s Your Story?", "url": "https://hiddenbrain.org/", "audio_url": "https://cdn/x.mp3"}

    def test_a_front_page_link_becomes_the_episodes_own(self):
        get = lambda url, **kw: SimpleNamespace(status_code=200, text="ok")  # noqa: E731
        assert episode_page(self.video, get=get) == "https://hiddenbrain.org/podcast/you-2-0-whats-your-story/"

    def test_an_address_that_does_not_open_falls_back_to_the_audio(self):
        get = lambda url, **kw: SimpleNamespace(status_code=404, text="")  # noqa: E731
        assert episode_page(self.video, get=get) == "https://cdn/x.mp3"

    def test_a_real_link_is_kept_without_asking(self):
        v = {**self.video, "url": "https://www.hubermanlab.com/episode/x"}
        assert episode_page(v, get=None) == v["url"]
