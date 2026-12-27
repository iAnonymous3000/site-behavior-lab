"""Counterexamples for the public offline reader. No network or writes."""
import gzip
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


if __name__ == "__main__":
    unittest.main()
