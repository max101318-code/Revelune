"""Bounded decoding of Luau string.unpack's binary format."""
import math
import struct
import sys

MAX_DATA = 16 * 1024 * 1024
MAX_FORMAT = 4096
MAX_RESULTS = 1024


def unpack_values(fmt, data, position=1):
    if not isinstance(fmt, bytes) or not isinstance(data, bytes):
        raise ValueError("binary format and data must be strings")
    if len(fmt) > MAX_FORMAT or len(data) > MAX_DATA:
        raise ValueError("binary string input exceeds limit")
    if position is None:
        position = 1
    if type(position) not in (int, float) or type(position) is float and not math.isfinite(position) \
            or not -(1 << 31) <= position < 1 << 31:
        raise ValueError("invalid initial position")
    position = int(position)
    if position < 0:
        position += len(data) + 1
    pos = max(position - 1, 0)
    if pos > len(data):
        raise ValueError("initial position out of string")
    # Luau reads the format as a C string, while data remains binary.
    fmt = fmt.split(b"\0", 1)[0]
    cursor, endian, maxalign = 0, sys.byteorder, 1
    result = []

    def size(default, integral=False):
        nonlocal cursor
        start = cursor
        while cursor < len(fmt) and 48 <= fmt[cursor] <= 57:
            cursor += 1
        digits = fmt[start:cursor]
        if len(digits) > 10:
            raise ValueError("size specifier is too large")
        value = int(digits) if digits else default
        if value < 0 or value > 2147483647:
            raise ValueError("missing or excessive size specifier")
        if integral and not 1 <= value <= 16:
            raise ValueError("integral size out of limits")
        return value

    def option():
        nonlocal cursor, endian, maxalign
        if cursor >= len(fmt):
            raise ValueError("missing format option")
        code = chr(fmt[cursor])
        cursor += 1
        if code in "<>=":
            endian = "little" if code == "<" else "big" if code == ">" else sys.byteorder
        elif code == "!":
            maxalign = size(8, True)
        elif code in "bBhHlLjJT":
            widths = {"b": 1, "B": 1, "h": 2, "H": 2, "l": 8, "L": 8,
                      "j": 4, "J": 4, "T": 4}
            return ("int" if code in "bhlj" else "uint"), widths[code]
        elif code in "iIs":
            return {"i": "int", "I": "uint", "s": "string"}[code], size(4, True)
        elif code in "fdn":
            return "float", 4 if code == "f" else 8
        elif code == "c":
            return "char", size(-1)
        elif code in "zxX":
            return {"z": "zero", "x": "padding", "X": "align"}[code], int(code == "x")
        elif code != " ":
            raise ValueError("invalid binary format option")
        return "nop", 0

    def integer(raw, signed):
        value = int.from_bytes(raw, endian, signed=signed)
        if len(raw) > 8 and not (-(1 << 63) <= value < 1 << 63 if signed else 0 <= value < 1 << 64):
            raise ValueError("integer does not fit into Luau integer")
        return value

    while cursor < len(fmt):
        kind, width = option()
        alignment = width
        if kind == "align":
            following, alignment = option()
            if following == "char" or alignment == 0:
                raise ValueError("invalid next option for X")
        padding = 0
        if alignment > 1 and kind != "char":
            alignment = min(alignment, maxalign)
            if alignment & (alignment - 1):
                raise ValueError("alignment is not a power of two")
            padding = (-pos) & (alignment - 1)
        if padding + width > len(data) - pos:
            raise ValueError("data string too short")
        pos += padding
        if kind in ("int", "uint"):
            # All Luau numbers are doubles, including unpacked 64-bit integers.
            value = float(integer(data[pos:pos + width], kind == "int"))
            result.append(int(value) if abs(value) < 1 << 63 else value)
        elif kind == "float":
            result.append(struct.unpack(("<" if endian == "little" else ">") +
                                        ("f" if width == 4 else "d"), data[pos:pos + width])[0])
        elif kind == "char":
            result.append(data[pos:pos + width])
        elif kind == "string":
            length = integer(data[pos:pos + width], False)
            if length > len(data) - pos - width:
                raise ValueError("data string too short")
            result.append(data[pos + width:pos + width + length])
            pos += length
        elif kind == "zero":
            end = data.find(b"\0", pos)
            if end < 0:
                raise ValueError("unfinished string for z")
            result.append(data[pos:end])
            pos = end + 1
        pos += width
        if len(result) > MAX_RESULTS:
            raise ValueError("too many unpacked results")
    return result + [pos + 1]
