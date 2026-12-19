#!/usr/bin/env python3
"""Batch static restoration CLI on top of tools/portable.py (stdlib only).

Usage:
    python tools/run_restore.py <file-or-folder> [...]
    python tools/run_restore.py            # interactive prompt

For every input, writes <file dir>/deob_output/<name>.out.lua (restored text)
and <name>.report.txt (static analysis report). Nothing is executed.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from portable import analyze, make_report, restore_text  # noqa: E402


def main(args):
    if not args:
        try:
            raw = input('Enter file or folder paths (space separated): ').strip()
        except EOFError:
            raw = ''
        args = [x.strip('"') for x in raw.split() if x.strip()]
    if not args:
        print('[!] nothing to do')
        return 2
    for raw in args:
        p = Path(raw)
        if p.is_dir():
            paths = [x for x in p.iterdir() if x.suffix.lower() in {'.lua', '.luau', '.txt'}]
        else:
            paths = [p]
        for src in paths:
            if not src.exists():
                print(f'[!] not found: {src}')
                continue
            outdir = src.parent / 'deob_output'
            outdir.mkdir(exist_ok=True)
            out = outdir / f'{src.stem}.out.lua'
            result = restore_text(src.read_text(encoding='utf-8', errors='replace'), True)
            out.write_text(result, encoding='utf-8')
            report = outdir / f'{src.stem}.report.txt'
            report.write_text(make_report(analyze(result)), encoding='utf-8')
            print(f'[+] {src} -> {out} ({report})')
    return 0


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
