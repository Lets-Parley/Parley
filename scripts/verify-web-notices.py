#!/usr/bin/env python3
"""Check packaged web notices and optionally compare an archive or HTTP responses."""
import argparse
import csv
from io import StringIO
from pathlib import Path, PurePosixPath
import re
import tarfile
from urllib.parse import quote
from urllib.request import urlopen

MAX_FILE_BYTES = 1024 * 1024
MAX_FILES = 64
ROOT = "third-party-notices"


def load_bundle(path):
    files = {}

    def add(name, size, read_bytes):
        if name in files or not 0 < size <= MAX_FILE_BYTES or len(files) >= MAX_FILES:
            raise ValueError(f"invalid notice entry {name}")
        data = read_bytes()
        data.decode("utf-8")
        if not data.strip():
            raise ValueError(f"blank notice entry {name}")
        files[name] = data

    if path.is_dir():
        for entry in path.iterdir():
            if entry.is_symlink() or not entry.is_file():
                raise ValueError(f"expected regular notice file: {entry}")
            add(entry.name, entry.stat().st_size, entry.read_bytes)
    else:
        with tarfile.open(path, "r|gz") as archive:
            for member in archive:
                parts = PurePosixPath(member.name).parts
                if parts == (ROOT,) and member.isdir():
                    continue
                if len(parts) != 2 or parts[0] != ROOT or not member.isfile():
                    raise ValueError(f"unexpected notice archive entry {member.name}")
                add(parts[1], member.size, lambda: archive.extractfile(member).read())

    required = {"NOTICE.txt", "fonts.tsv", "javascript-licenses.md"}
    if missing := required - files.keys():
        raise ValueError(f"missing notices: {', '.join(sorted(missing))}")
    rows = csv.DictReader(StringIO(files["fonts.tsv"].decode()), delimiter="\t")
    if rows.fieldnames != ["Distributed file", "Family", "Source file", "SHA-256", "License file"]:
        raise ValueError("invalid font inventory header")
    fonts = set()
    for row in rows:
        font = row["Distributed file"]
        license_name = row["License file"]
        if not font or font in fonts or not row["Family"] or not row["Source file"]:
            raise ValueError(f"invalid font inventory entry {font!r}")
        if not re.fullmatch("[a-f0-9]{64}", row["SHA-256"] or ""):
            raise ValueError(f"invalid font digest for {font}")
        if not license_name or not license_name.endswith(".txt") or license_name == "NOTICE.txt":
            raise ValueError(f"invalid license reference for {font}")
        if license_name not in files:
            raise ValueError(f"missing license {license_name} for {font}")
        required.add(license_name)
        fonts.add(font)
    if unexpected := files.keys() - required:
        raise ValueError(f"unexpected notices: {', '.join(sorted(unexpected))}")
    if not fonts:
        raise ValueError("no fonts listed in the notices")
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--compare", type=Path, help="require byte equality with another bundle")
    parser.add_argument("--project-notice", type=Path, help="require NOTICE.txt to match the source file")
    parser.add_argument("--http", help="compare every notice against this app's HTTP responses")
    args = parser.parse_args()
    try:
        files = load_bundle(args.bundle)
        if args.compare and files != load_bundle(args.compare):
            raise ValueError("notice bundles differ")
        if args.project_notice and files["NOTICE.txt"] != args.project_notice.read_bytes():
            raise ValueError("NOTICE.txt differs from the release source")
        if args.http:
            for name, expected in sorted(files.items()):
                url = f"{args.http.rstrip('/')}/{ROOT}/{quote(name, safe='')}"
                with urlopen(url, timeout=15) as response:
                    if response.status != 200 or response.read(len(expected) + 1) != expected:
                        raise ValueError(f"HTTP notice bytes differ for {name}")
    except (OSError, ValueError, tarfile.TarError) as error:
        parser.exit(1, f"web notices: {error}\n")
    print(f"verified {len(files)} web notice files")


if __name__ == "__main__":
    main()
