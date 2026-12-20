"""Project GSA's public primary export to a small directory for local lookup.

Reads a previously downloaded CSV. Emits only the agency directory and source
provenance to stdout. No URLs, tracking indicators or service inventories.
"""
import argparse
import csv
from datetime import date, datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys


def directory(path, downloaded):
    data = path.read_bytes()
    csv.field_size_limit(5_000_000)
    rows = {}
    dates = set()
    with path.open(encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source):
            name, agency = row["initial_domain"], row["agency"].strip()
            if not (re.fullmatch(r"[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.gov", name)
                    and row["initial_base_domain"] == name
                    and row["live"] == "true" and row["filter"] == "false"
                    and row["primary_scan_status"] == "completed" and agency):
                continue
            if not re.fullmatch(r"[a-zA-Z0-9 .,&'()/-]{2,125}", agency) or name in rows:
                raise ValueError("Review changed or ambiguous source labels before publishing")
            rows[name] = agency
            dates.add(datetime.fromisoformat(row["scan_date"].replace("Z", "+00:00")).astimezone(timezone.utc))
    if not rows or len(dates) != 1:
        raise ValueError("Expected one dated primary export")
    scanned = dates.pop()
    if scanned.date() > downloaded:
        raise ValueError("Invalid download date")
    agencies = sorted(set(rows.values()))
    return {
        "source": "https://digital.gov/guides/site-scanning/data",
        "file": "site-scanning-live-filtered-latest.csv",
        "sha256": hashlib.sha256(data).hexdigest(),
        "scanned": scanned.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "retrieved": downloaded.isoformat(),
        "agencies": agencies,
        "roots": {name: agencies.index(agency) for name, agency in sorted(rows.items())}
    }


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("csv", type=Path)
    cli.add_argument("--retrieved", required=True, type=date.fromisoformat)
    args = cli.parse_args()
    json.dump(directory(args.csv, args.retrieved), sys.stdout, indent=2)
    print()
