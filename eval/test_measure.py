"""Tests with small fictional data. They need no network and no benchmark files."""
import contextlib
import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import measure


def question(number):
    return {"id": number, "question": "What colour is the kite?", "answer": "Green.", "file_path": ["notes/kite.md"],
            "rationale": "private"}


def tool(name, kind, **payload):
    return {"type": f"tool.{kind}", "payload": {"tool": name, "error": None, **payload}}


def model(**tokens):
    return {"type": "model.called", "payload": {"model": "m", "input_tokens": None, "output_tokens": None, **tokens}}


def record(status="answered"):
    export = {
        "run": {"status": status, "answer": "Green [aaa-1].", "citations": ["aaa-1"],
                "started_at": "2030-01-01T00:00:00.000Z", "finished_at": "2030-01-01T00:00:12.500Z"},
        "events": [tool("search", "called"), tool("search", "returned", unit_ids=["aaa-1", "bbb-1"]),
                   tool("read", "called"), tool("read", "returned", unit_ids=["aaa-1"]),
                   model(input_tokens=10, output_tokens=2), model()],
        "units": [{"id": "aaa-1", "source_id": "aaa", "asset_id": None, "locator": {"page": 1}},
                  {"id": "bbb-1", "source_id": "bbb", "asset_id": "pic", "locator": {}}],
        "sources": [{"id": "aaa", "path": "set/notes/kite.md"}, {"id": "bbb", "path": "set/other.png"}]}
    return {"kind": "dev", "item": "13", "repeat": 1, "run_id": "r", "export": export,
            "citations": measure.check_citations(export, lambda path: True),
            "library": ["set/notes/kite.md", "set/other.png", "set/unused.txt"]}


class Questions(unittest.TestCase):
    def test_held_out_ids_are_refused(self):
        for number in measure.HELD_OUT_IDS:
            with self.assertRaisesRegex(ValueError, "held out"):
                measure.select_questions([question(number)], (number,))

    def test_other_ids_are_refused(self):
        with self.assertRaisesRegex(ValueError, "not a development question"):
            measure.select_questions([question("8")], ("8",))

    def test_only_the_wanted_questions_come_out(self):
        rows = [question(number) for number in (*measure.DEV_IDS, *measure.HELD_OUT_IDS)]
        self.assertEqual(set(measure.select_questions(rows)), set(measure.DEV_IDS))
        self.assertFalse(set(measure.DEV_IDS) & measure.HELD_OUT_IDS)
        self.assertEqual(set(measure.select_questions([question(13)], ("13",))["13"]), {"question", "truth", "files"})

    def test_missing_question_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "not found"):
            measure.select_questions([question("13")], ("13", "30"))


class Scoring(unittest.TestCase):
    def test_correct_run(self):
        files = ["notes/kite.md", "other.png", "unused.txt", "no.md"]
        row = measure.score(record(), {"pred": "yes", "score": 4}, files)
        self.assertTrue(row["correct"])
        self.assertEqual((row["seconds"], row["input_tokens"], row["output_tokens"], row["model_calls"]),
                         (12.5, 10, 2, 2))
        self.assertEqual(list(row["file_trace"].values()), ["cited", "found", "imported", "missing"])
        self.assertEqual((row["citations_good"], row["expected_cited"]), (1, 1))

    def test_the_label_decides_not_the_score(self):
        self.assertFalse(measure.score(record(), {"pred": "no", "score": 3}, [])["correct"])

    def test_no_answer_is_wrong_even_if_the_judge_accepts_it(self):
        for status in ("insufficient", "failed"):
            self.assertFalse(measure.score(record(status), {"pred": "yes", "score": 5}, [])["correct"])
        self.assertFalse(measure.score(record(), None, [])["correct"])

    def test_a_lost_run_is_listed_as_wrong(self):
        row = measure.score({"kind": "dev", "item": "13", "repeat": 1, "run_id": "r", "error": "TimeoutError"}, None, [])
        self.assertFalse(row["correct"])
        self.assertEqual(measure.table_line(row).count("|"), measure.TABLE_HEAD.count("|"))
        self.assertEqual(measure.table_line(measure.score(record(), None, [])).count("|"),
                         measure.TABLE_HEAD.count("|"))

    def test_bad_citations(self):
        export = record()["export"]
        export["run"]["citations"] = ["bbb-1", "zzz-9"]
        only_a_search_hit, unknown = measure.check_citations(export, lambda path: "assets" not in path)
        for citation in (only_a_search_hit, unknown):
            self.assertEqual((citation["delivered"], citation["traceable"]), (False, False))

    def test_similar_file_names_are_not_mixed_up(self):
        self.assertFalse(measure.is_file("set/my-kite.md", "kite.md"))
        self.assertFalse(measure.is_file("uploads/my-kite.md", "notes/kite.md"))
        self.assertFalse(measure.is_file("other/kite.md", "notes/kite.md"))

    def test_uploaded_files_are_recognised_by_name(self):
        self.assertTrue(measure.is_file("uploads/kite.md", "notes/kite.md"))

    def test_judge_check(self):
        known = {("dev", name): {"question": "q", "truth": truth}
                 for name, truth in (("a", "one"), ("b", "one"), ("c", "two"))}
        items = measure.check_items(known)
        self.assertEqual(len(items), 9)
        self.assertTrue(all(i["answer"] != i["truth"] for i in items if "|no|" in i["key"]))
        results = [{"key": "a|yes|reference", "pred": "no"}, {"key": "a|no|other", "pred": "no"},
                   {"key": "b|no|other", "error": "timeout"}]
        self.assertEqual(measure.check_failures(results), ["a|yes|reference", "b|no|other"])


class Blind(unittest.TestCase):
    """The whole flow with fictional questions, a fake platform and a fake judge."""
    IDS = ("90001", "90002")
    SECRETS = (*IDS, "SECRETQUESTION", "SECRETTRUTH", "SECRETANSWER", "SECRETERROR", "secretfile", "aaa-1")

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.shown = io.StringIO()
        self.asked = []
        questions = self.root / "questions.json"
        questions.write_text(json.dumps([
            {"id": n, "question": f"SECRETQUESTION {n}", "answer": f"SECRETTRUTH {n}", "file_path": [f"secretfile{n}"]}
            for n in (*self.IDS, *measure.DEV_IDS)]))
        client = self.root / "judge_client.py"
        client.write_text("# the judge\n")
        library = self.root / "library"
        (library / "assets").mkdir(parents=True)
        (library / "assets/picture.png").write_bytes(b"x")
        with contextlib.closing(sqlite3.connect(library / "infoweaver.db")) as db:
            db.executescript("CREATE TABLE sources (id); CREATE TABLE units (id); INSERT INTO sources VALUES (1);")

        @contextlib.contextmanager
        def service(port, data, state):
            self.assertEqual(port, 8186)
            self.assertTrue((state / "infoweaver.db").exists() and (state / "assets/picture.png").exists())
            yield "http://fake"

        for name, value in {"ROOT": self.root, "QUESTIONS": questions, "JUDGE_CLIENT": client, "service": service,
                            "LIBRARY_STATE": library, "HELD_OUT_IDS": frozenset(self.IDS), "request": self.platform,
                            "reachable": lambda api, path: True, "git": lambda *args: "", "PARALLEL": 1}.items():
            self.enterContext(mock.patch.object(measure, name, value))

    def platform(self, api, path, body=None, timeout=60):
        if body:
            self.asked.append(body["question"])
            return {"id": f"run{len(self.asked)}"}
        if path == "/api/sources":
            return [{"path": "secretfile90001"}]
        if path == "/api/runs/run2":
            raise OSError("SECRETERROR")
        export = record("insufficient" if path.startswith("/api/runs/run3") else "answered")["export"]
        export["run"]["answer"] = "SECRETANSWER"
        return export | {"assets": []} if path.endswith("/export") else {"status": export["run"]["status"]}

    def main(self, *args, stdin=""):
        """Runs one step and keeps what a person would see. Returns its standard output."""
        out = io.StringIO()
        with (mock.patch.object(sys, "argv", ["measure.py", *args]), mock.patch.object(sys, "stdin", io.StringIO(stdin)),
              contextlib.redirect_stdout(out), contextlib.redirect_stderr(self.shown)):
            try:
                measure.main()
            except SystemExit as exc:
                self.shown.write(str(exc))
        if "judge-input" not in args:  # That one is piped into the judge.
            self.shown.write(out.getvalue())
        return out.getvalue()

    def judge(self, what, pred):
        program = self.main("--blind", "held-out", "judge-input", what)
        line = next(line for line in program.splitlines() if line.startswith("_ITEMS = "))
        items = json.loads(json.loads(line.removeprefix("_ITEMS = ")))
        results = [{"key": item["key"], "pred": pred(item), "score": 5, "raw": "SECRETANSWER"} for item in items]
        self.main("--blind", "held-out", "judge-save", what, stdin="RESULT:" + json.dumps(
            {"model": "j", "temperature": 0, "max_tokens": 1, "requests": len(items), "results": results}) + "\n")
        return items

    def assert_nothing_secret(self):
        for secret in self.SECRETS:
            self.assertNotIn(secret, self.shown.getvalue())

    def test_only_totals_are_shown(self):
        self.judge("check", lambda item: item["key"].split("|")[1])
        self.main("--blind", "held-out", "run")
        self.assertEqual(sorted(self.asked), sorted(f"SECRETQUESTION {n}" for n in self.IDS * 3))
        self.assertEqual(len(self.judge("answers", lambda item: "yes")), 5)
        totals = json.loads(self.main("--blind", "held-out", "summary"))
        self.assertEqual((totals["questions"], totals["questions_correct"]), (2, 2))
        self.assertEqual((totals["runs_ended"], totals["runs_not_started"], totals["runs_correct"]), (6, 0, 4))
        self.assertEqual(totals["status"], {"answered": 4, "insufficient": 1, "failed": 1})
        self.assertEqual((totals["citations"], totals["citations_good"]), (5, 5))
        self.assertFalse(totals["passed"])
        self.assertIn("runs ended: 6", self.shown.getvalue())
        self.assertIn("6 of 6 as expected", self.shown.getvalue())
        self.assert_nothing_secret()

    def test_a_second_run_asks_nothing(self):
        self.main("--blind", "held-out", "run")
        self.main("--blind", "held-out", "run")
        self.assertEqual(len(self.asked), 6)

    def test_an_unusable_judge_is_not_explained(self):
        self.judge("check", lambda item: "no")
        self.assertIn("The judge is not usable.", self.shown.getvalue())
        self.assert_nothing_secret()

    def test_exceptions_show_only_their_type(self):
        with mock.patch.object(measure, "copy_library", side_effect=KeyError("SECRETQUESTION 90001")):
            self.main("--blind", "held-out", "run")
        self.assertIn("run stopped: KeyError", self.shown.getvalue())
        self.assert_nothing_secret()

    def test_held_out_questions_must_be_asked_for(self):
        self.main("run")
        self.main("--blind", "rehearsal", "run")
        self.main("dev")
        self.assertTrue(self.asked)
        self.assertFalse(any(n in question for question in self.asked for n in self.IDS))
        for step in ("dev", "control", "prepare"):
            self.main("--blind", "held-out", step)
        self.assertFalse(any(n in question for question in self.asked for n in self.IDS))
        with self.assertRaises(ValueError):
            measure.select_questions(json.loads(measure.QUESTIONS.read_text()), ("13",), held_out=True)


class Showcase(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.m = measure.Measurement(Path(folder.name))
        measure.write_json(self.m.folder / "settings.json", {"started_at": measure.now()})
        measure.write_json(self.m.folder / "showcase.json", {
            "item": "s", "question": "q", "truth": "t", "files": ["notes/kite.md"], "existing": ["old"]})
        self.asked = []

    def platform(self, api, path, body=None, timeout=60):
        if body:
            self.asked.append(body["question"])
            return {"id": f"new{len(self.asked)}"}
        if path == "/api/sources":
            return []
        export = record()["export"] | {"assets": []}
        return export if path.endswith("/export") else {"status": "answered", "question": "q"}

    def test_existing_runs_count_and_are_not_asked_again(self):
        with (mock.patch.object(measure, "request", self.platform), mock.patch.object(measure, "PARALLEL", 1),
              mock.patch.object(measure, "reachable", lambda api, path: True),
              contextlib.redirect_stdout(io.StringIO())):
            measure.showcase(self.m)
            measure.showcase(self.m)
        self.assertEqual(self.asked, ["q", "q"])
        self.assertEqual([r["run_id"] for r in self.m.records("showcase")], ["old", "new1", "new2"])

    def test_a_run_of_another_question_is_refused(self):
        with (mock.patch.object(measure, "request", return_value={"status": "answered", "question": "other"}),
              self.assertRaises(SystemExit)):
            measure.showcase(self.m)
        self.assertEqual(self.m.records("*"), [])


class QuestionSet(unittest.TestCase):
    SET = [{"item": "a", "question": "q", "truth": "t", "expected": "answered", "files": ["notes/kite.md"]},
           {"item": "b", "question": "other", "truth": "u", "expected": "answered", "files": []},
           {"item": "c", "question": "unknown", "truth": "v", "expected": "insufficient", "files": []}]

    def setUp(self):
        self.m = measure.Measurement(Path(self.enterContext(tempfile.TemporaryDirectory())))
        measure.write_json(self.m.folder / "settings.json", {"started_at": measure.now()})
        source = self.m.folder / "questions.json"
        measure.write_json(source, self.SET)
        self.enterContext(mock.patch.object(measure, "SET", str(source)))
        self.asked = []

    def platform(self, api, path, body=None, timeout=60):
        if body:
            self.asked.append(body["question"])
            return {"id": f"new{len(self.asked)}"}
        if path == "/api/runs":
            return [{"id": "late", "question": "q", "started_at": "2030-01-02"},
                    {"id": "early", "question": "q", "started_at": "2030-01-01"}]
        if path == "/api/sources":
            return []
        export = record()["export"] | {"assets": []}
        return export if path.endswith("/export") else {"status": "answered"}

    def ask(self):
        with (mock.patch.object(measure, "request", self.platform), mock.patch.object(measure, "PARALLEL", 1),
              mock.patch.object(measure, "reachable", lambda api, path: True),
              contextlib.redirect_stdout(io.StringIO())):
            measure.question_set(self.m)

    def test_runs_on_the_service_count_first_and_nothing_is_asked_twice(self):
        self.ask()
        self.ask()
        self.assertEqual(sorted(self.asked), ["other"] * 3 + ["q"] + ["unknown"] * 3)
        self.assertEqual([r["run_id"] for r in self.m.records("set_a")][:2], ["early", "late"])

    def test_changed_questions_are_refused(self):
        self.ask()
        measure.write_json(Path(measure.SET), self.SET[:1])
        with self.assertRaises(SystemExit):
            self.ask()

    def test_only_questions_with_an_answer_are_judged(self):
        self.ask()
        known = measure.references(self.m)
        self.assertEqual([item for _, item in known], ["a", "b", "c"])
        for items in (measure.check_items(known), measure.answer_items(self.m, known)):
            self.assertEqual({i["key"].split(":")[1].split("|")[0] for i in items}, {"a", "b"})

    def test_insufficient_is_correct_only_where_it_is_expected(self):
        yes = {"pred": "yes", "score": 5}
        self.assertTrue(measure.score(record("insufficient"), None, [], "insufficient")["correct"])
        self.assertFalse(measure.score(record("answered"), yes, [], "insufficient")["correct"])
        self.assertFalse(measure.score(record("insufficient"), yes, [], "answered")["correct"])


class Export(unittest.TestCase):
    def test_an_export_must_be_exactly_its_commit(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        for folder in (root / "repo", root / "export"):
            (folder / "infoweaver").mkdir(parents=True)
            for name in ("Makefile", "infoweaver/a.py", "infoweaver/b.py"):
                (folder / name).write_text(name)
        self.enterContext(mock.patch.object(measure, "ROOT", root / "repo"))
        measure.git("init", "-q")
        measure.git("add", ".")
        measure.git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "x")
        self.assertEqual(measure.export_differences(root / "export", "HEAD"), [])
        self.enterContext(mock.patch.multiple(measure, PLATFORM_DIR=str(root / "export"), PLATFORM_COMMIT="HEAD"))
        self.assertEqual(measure.platform_version(),
                         {"platform_commit": measure.git("rev-parse", "HEAD"), "platform_modified": False})
        (root / "export/infoweaver/a.py").write_text("changed")
        (root / "export/infoweaver/b.py").unlink()
        (root / "export/infoweaver/c.py").write_text("new")
        self.assertEqual(measure.export_differences(root / "export", "HEAD"),
                         ["infoweaver/a.py", "infoweaver/b.py", "infoweaver/c.py"])
        with self.assertRaises(SystemExit):
            measure.platform_version()


class Limits(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.m = measure.Measurement(Path(folder.name))
        measure.write_json(self.m.folder / "settings.json", {"started_at": measure.now()})

    def test_a_started_run_is_not_started_again(self):
        measure.write_json(self.m.folder / "runs/dev_13_1.json", record())
        measure.write_json(self.m.folder / "runs/dev_13_2.json", {"run_id": "r", "error": "lost"})
        with mock.patch.object(measure, "request", side_effect=AssertionError("asked again")):
            self.m.ask("http://x", "dev", "13", 1, "q")
            self.m.ask("http://x", "dev", "13", 2, "q")

    def test_calls_are_counted_and_limited(self):
        measure.write_json(self.m.folder / "runs/dev_13_1.json", record())
        measure.write_json(self.m.folder / "judge-check.json", {"requests": 3})
        measure.write_json(self.m.folder / "ingest/a.json", {"model_calls": 4})
        self.assertEqual(self.m.calls_used(), 9)
        self.assertIsNone(self.m.allow_run())
        with mock.patch.object(measure, "MAX_CALLS", 100):
            self.assertIn("call limit", self.m.allow_run())

    def test_a_question_that_did_not_reach_the_service_can_be_asked_later(self):
        down = measure.urllib.error.URLError(ConnectionRefusedError())
        with mock.patch.object(measure, "request", side_effect=down), self.assertRaises(OSError):
            self.m.ask("http://x", "dev", "13", 1, "q")
        self.assertEqual(self.m.records("*"), [])

    def test_time_limit(self):
        measure.write_json(self.m.folder / "settings.json", {"started_at": "2001-01-01T00:00:00.000Z"})
        self.assertIn("time limit", self.m.allow_run())


class JudgeDriver(unittest.TestCase):
    """The driver, run with stand-ins for the judge client and the platform."""

    def model(self, **environment):
        settings = SimpleNamespace(base_url="http://model.test/v1/", api_key="")
        config = SimpleNamespace(Settings=SimpleNamespace(from_env=lambda: settings))
        names = {"json": json, "_ITEMS": "[]", "urllib": SimpleNamespace(request=SimpleNamespace(urlopen=None)),
                 "JudgeConfig": lambda **values: SimpleNamespace(temperature=0, max_tokens=1, **values)}
        out = io.StringIO()
        with (mock.patch.dict(sys.modules, {"infoweaver": config, "infoweaver.core": config,
                                            "infoweaver.core.config": config}),
              mock.patch.dict(os.environ, environment), contextlib.redirect_stdout(out)):
            if not environment:
                os.environ.pop("JUDGE_MODEL", None)
            exec((measure.HERE / "judge_driver.py").read_text(encoding="utf-8"), names)
        return json.loads(out.getvalue().removeprefix("RESULT:"))["model"]

    def test_the_model_can_be_chosen(self):
        self.assertEqual(self.model(JUDGE_MODEL="another"), "another")

    def test_the_default_model_has_not_changed(self):
        self.assertEqual(self.model(), "gpt-oss-120b")
        self.assertEqual(self.model(JUDGE_MODEL=""), "gpt-oss-120b")


if __name__ == "__main__":
    unittest.main()
