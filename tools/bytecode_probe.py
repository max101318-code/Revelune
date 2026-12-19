#!/usr/bin/env python3
"""Inspect Lua/Luau/LuaJIT bytecode headers without executing the file.

Usage: python tools/bytecode_probe.py file.luac [...]
Exit codes: 0 all inspected, 2 bad usage.

The Luau branch reads src/signatures.json instead of carrying its own rule: Luau bytecode has
no magic string (its first byte IS the BCVersion), and the version range and the second-byte
test that keeps text files out of it are the same numbers the dispatcher, compatibility_check.py
and src/bytecode.js use.
"""
import json
import sys
from pathlib import Path

LUA_VERSIONS = {0x51: '5.1', 0x52: '5.2', 0x53: '5.3', 0x54: '5.4'}

SIG = json.loads((Path(__file__).resolve().parent.parent / "src" / "signatures.json")
                 .read_text(encoding="utf-8"))
LUAU = SIG["magic"]["luau"]
V_MIN = int(LUAU["version_byte_min"])
V_MAX = int(LUAU["version_byte_max"])
V_TEXT_FREE = int(LUAU["text_free_version_max"])


def is_luau_head(b: bytes) -> bool:
    if len(b) < 2:
        return False
    version = b[0]
    if not V_MIN <= version <= V_MAX:
        return False
    if version <= V_TEXT_FREE:
        return True
    return 1 <= b[1] <= V_TEXT_FREE


def inspect(p):
    b = Path(p).read_bytes()
    if b.startswith(b'\x1bLua'):
        version = b[4] if len(b) > 4 else None
        fmt = b[5] if len(b) > 5 else None
        vname = LUA_VERSIONS.get(version, f'0x{version:02x}' if version is not None else '?')
        extra = b'header truncated' if len(b) < 6 else f'version={vname} format={fmt}'
        return f'{p}: Lua bytecode, {extra}'
    if b.startswith(b'\x1bLJ'):
        version = b[3] if len(b) > 3 else None
        return f'{p}: LuaJIT bytecode, version={version}'
    if is_luau_head(b):
        note = '' if b[0] <= V_TEXT_FREE else f' types/proto byte={b[1]}'
        return f'{p}: Luau bytecode, BCVersion={b[0]}{note}'
    return f'{p}: not bytecode (source text or unknown binary)'


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print('usage: python bytecode_probe.py file.luac [...]')
        raise SystemExit(2)
    for name in sys.argv[1:]:
        try:
            print(inspect(name))
        except OSError as e:
            print(f'{name}: {e}')
