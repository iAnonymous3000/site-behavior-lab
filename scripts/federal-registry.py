"""Rebuild the federal registrant index. Supply the pinned CSV on stdin."""
import csv
import hashlib
import io
import json
from pathlib import Path
import re
import sys


REVISION = "c1b2b5b523dca70e7eaee09b1d89a76bb024803a"
DATE = "2026-12-25"
EXPECTED = "e6e4961fa1b8cf290e5362f99bfdb73132a4d3849e548465b671de8c380fe25c"


def project(raw, directory):
    # Never copy locations or contacts. This CSV is a dated public registry,
    # not the list of agency websites seen by GSA's site scanning service.
    if hashlib.sha256(raw).hexdigest() != EXPECTED:
        raise ValueError("Review the exact CISA snapshot before updating")
    rows = {}
    for row in csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline="")):
        domain, org = row["Domain name"], row["Organization name"].strip()
        if (domain in rows or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.gov", domain)
                or not re.fullmatch(r"[a-zA-Z0-9 .,&'()/-]{2,125}", org)
                or not row["Domain type"].startswith("Federal")):
            raise ValueError("Review federal registration labels")
        rows[domain] = org
    # Share strings with the existing directory only after checking every
    # overlapping row. A future mismatch needs review before publication.
    common = {name: directory["agencies"][i] for name, i in directory["roots"].items()}
    if not common or not common.items() <= rows.items():
        raise ValueError("The directory and registry no longer agree on every shared entry")
    additional = {}
    for domain, org in sorted(rows.items()):
        if domain not in common:
            additional.setdefault(org, []).append(domain)
    return {
        "source": "https://github.com/cisagov/dotgov-data/blob/" + REVISION + "/current-federal.csv",
        "asOf": DATE, "sha256": EXPECTED, "directorySha256": directory["sha256"],
        "domains": len(rows), "organizations": len(set(rows.values())),
        "additional": dict(sorted(additional.items()))
    }


if __name__ == "__main__":
    base = Path(__file__).resolve().parents[1] / "lib/v3/cases/federal.json"
    out = project(sys.stdin.buffer.read(512 * 1024), json.loads(base.read_bytes()))
    json.dump(out, sys.stdout, indent=2)
    print()
