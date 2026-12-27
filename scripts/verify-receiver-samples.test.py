"""Counterexamples for the public offline reader. No network or writes."""
import gzip
from hashlib import sha256
import json
import runpy
import unittest
from pathlib import Path

here = Path(__file__).resolve().parent
reader = runpy.run_path(str(here / "verify-receiver-samples.py"))
key = "2026-12-26-v9"
archive = (here.parent / "public/verification" / ("receiver-" + key + ".json.gz")).read_bytes()


class Counterexamples(unittest.TestCase):
    def setUp(self):
        self.case = json.loads(gzip.decompress(archive))

    def rejects(self, reason):
        # Exercise internal checks independently of the archive digest.
        with self.assertRaisesRegex(SystemExit, reason):
            reader["recount"](key, 9, self.case)

    def test_changed_byte(self):
        with self.assertRaisesRegex(SystemExit, "archive digest"):
            reader["verify"](key, archive[:-1] + bytes([archive[-1] ^ 1]))

    def test_swapped_receiver(self):
        first, second = self.case["scenarios"][:2]
        first["receiver"], second["receiver"] = second["receiver"], first["receiver"]
        self.rejects("study binding")

    def test_wrong_version(self):
        self.case["totals"]["protocol"] = "sbl-online/8"
        self.rejects("protocol")

    def test_missing_scenario_with_adjusted_total(self):
        self.case["scenarios"].pop()
        self.case["totals"]["scenarios"] -= 1
        self.rejects("scenario roster")

    def test_missing_visit(self):
        self.case["scenarios"][0]["receiver"]["rows"].pop()
        self.rejects("visit count")

    def test_changed_request(self):
        self.case["scenarios"][0]["receiver"]["rows"][0]["tag"] += 1
        self.rejects("locations of missing events")


class PolicyCounterexamples(unittest.TestCase):
    def setUp(self):
        directory = here.parent / "public/verification"
        example_file = directory / "policy-examples-v10.json"
        self.examples = json.loads(example_file.read_bytes())["examples"]
        self.original = (directory / "policy-direct-v10.json").read_bytes()

    def test_both_examples(self):
        directory = here.parent / "public/verification"
        for example in self.examples:
            raw = (directory / example["file"]).read_bytes()
            titles = 11 if example["id"] == "direct" else 9
            self.assertEqual(reader["recount_notice"](example, raw)["titles"], titles)

    def test_qualified_study_loses_footer_reference(self):
        example = self.examples[1]
        source = json.loads((here.parent / "public/verification" / example["file"]).read_bytes())
        source["evidence"]["discovery"][1]["visit"]["notice"]["withheld"][0]["context"]["block"] = 1
        changed = json.dumps(source).encode()
        example["sha256"] = sha256(changed).hexdigest()
        with self.assertRaisesRegex(SystemExit, "policy scope"):
            reader["recount_notice"](example, changed)

    def test_direct_study_loses_diagnostic_pair(self):
        source = json.loads(self.original)
        source["evidence"]["profiles"][-1]["round"] = 2
        changed = json.dumps(source).encode()
        self.examples[0]["sha256"] = sha256(changed).hexdigest()
        with self.assertRaisesRegex(SystemExit, "policy follow-up"):
            reader["recount_notice"](self.examples[0], changed)

    def test_mismatched_text(self):
        self.examples[0]["notice"] = self.examples[1]["notice"]
        with self.assertRaisesRegex(SystemExit, "notice digest"):
            reader["recount_notice"](self.examples[0], self.original)

    def test_changed_response_count(self):
        self.examples[0]["receiver"][0]["titles"] = 0
        with self.assertRaisesRegex(SystemExit, "policy receiver"):
            reader["recount_notice"](self.examples[0], self.original)

    def test_wrong_file(self):
        with self.assertRaisesRegex(SystemExit, "policy study bytes"):
            reader["recount_notice"](self.examples[1], self.original)


class ReviewControls(unittest.TestCase):
    def setUp(self):
        self.directory = here.parent / "public/verification"
        self.index = (self.directory / "review-controls-v11.json").read_bytes()
        self.manifest = json.loads(self.index)
        self.item = self.manifest["parameters"]
        self.original = (self.directory / self.item["file"]).read_bytes()
        self.study = json.loads(self.original)
        self.table = self.study["evidence"]["discovery"][0]["visit"]["detail"]["review"]["parameters"]

    def rejects(self, reason):
        # Repin the changed file to exercise semantics independently of its digest.
        raw = json.dumps(self.study).encode()
        self.item["sha256"] = sha256(raw).hexdigest()
        with self.assertRaisesRegex(SystemExit, reason):
            reader["recount_parameters"](self.item, raw)

    def test_latest_protocol(self):
        reader["verify_notices"](self.directory, sha256(self.index).hexdigest(), 11)
        with self.assertRaisesRegex(SystemExit, "index digest"):
            reader["verify_notices"](self.directory, sha256(self.index).hexdigest(), 10)

    def test_unsuccessful_response_counted(self):
        next(r for r in self.table["rows"] if r["status"] is None)["status"] = 204
        self.rejects("parameter controls")

    def test_opaque_body_declared_complete(self):
        next(r for r in self.table["rows"] if r["partial"])["partial"] = False
        self.rejects("parameter controls")

    def test_value_instead_of_hint(self):
        self.table["rows"][0]["value"] = "fixture-secret"
        self.rejects("raw value")

    def test_unsupported_page_match(self):
        self.table["rows"][0]["hints"] = ["page-match", "web-address"]
        self.rejects("parameter controls")

    def test_missing_identifier(self):
        self.item["receiver"][0]["inputs"]["identifier"] = 0
        self.rejects("parameter controls")

    def test_missing_response(self):
        self.item["receiver"][0]["inputs"]["sent503"] = 0
        self.rejects("parameter controls")

    def test_response_joined_twice(self):
        self.table["rows"][1]["position"] = self.table["rows"][0]["position"]
        self.rejects("parameter identity")


if __name__ == "__main__":
    unittest.main()
