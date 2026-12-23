import struct


class IB1Stream:
    def __init__(self, data):
        self.data = data
        self.pos = 0
        self.n = len(data)

    def remaining(self):
        return self.n - self.pos

    def read_u8(self):
        val = self.data[self.pos]
        self.pos += 1
        return val

    def read_u16_le(self):
        val = struct.unpack_from("<H", self.data, self.pos)[0]
        self.pos += 2
        return val

    def read_u32_le(self):
        val = struct.unpack_from("<I", self.data, self.pos)[0]
        self.pos += 4
        return val

    def read_i64_le(self):
        val = struct.unpack_from("<q", self.data, self.pos)[0]
        self.pos += 8
        return val

    def read_u64_le(self):
        val = struct.unpack_from("<Q", self.data, self.pos)[0]
        self.pos += 8
        return val

    def read_f64_le(self):
        val = struct.unpack_from("<d", self.data, self.pos)[0]
        self.pos += 8
        return val

    def read_varint(self):
        result = 0
        shift = 0
        while True:
            b = self.read_u8()
            result += (b & 0x7F) << shift
            if b < 128:
                return result
            shift += 7

    def read_zigzag(self):
        k = self.read_varint()
        return (k >> 1) if (k % 2) == 0 else -(k >> 1) - 1

    def read_bytes(self, count):
        raw = self.data[self.pos:self.pos + count]
        self.pos += count
        return raw


class IB1Proto:
    def __init__(self):
        self.constants = []
        self.instructions = []
        self.protos = []
        self.upvalues = []
        self.lineinfo = []
        self.num_params = 0
        self.is_vararg = False
        self.max_stack = 0


def read_proto(stream):
    proto = IB1Proto()
    const_count = stream.read_varint()
    consts = []
    for _ in range(const_count):
        tag = stream.read_u8()
        if tag == 0:
            sub = stream.read_u8()
            if sub == 0:
                slen = stream.read_varint()
                val = stream.read_bytes(slen).decode("utf-8", errors="replace")
            else:
                val = None
        elif tag == 1:
            val = stream.read_i64_le()
        elif tag == 2:
            val = stream.read_u64_le()
        elif tag == 3:
            val = stream.read_f64_le()
        elif tag == 4:
            fval = stream.read_f64_le()
            val = int(fval) if fval.is_integer() else fval
        elif tag == 5:
            val = stream.read_u8() == 1
        else:
            val = None
        consts.append(val)
    proto.constants = consts

    inst_count = stream.read_varint()
    instrs = []
    for _ in range(inst_count):
        op = stream.read_varint()
        b1 = stream.read_u8() == 1
        b2 = stream.read_u8() == 1
        b3 = stream.read_u8() == 1
        mode = stream.read_u8()
        if mode == 1:
            cnt = stream.read_u16_le()
            a = [stream.read_u32_le() for _ in range(cnt)]
            b = [stream.read_u32_le() for _ in range(cnt)]
            c = [stream.read_u32_le() for _ in range(cnt)]
            d = [stream.read_u32_le() for _ in range(cnt)]
            e = [stream.read_u32_le() for _ in range(cnt)]
        elif mode == 2:
            cnt = stream.read_u16_le()
            a = [stream.read_u32_le() for _ in range(cnt)]
            b = [stream.read_u32_le() for _ in range(cnt)]
            c = None
            d = None
            e = None
        elif mode == 3:
            cnt = stream.read_u16_le()
            a = [stream.read_u32_le() for _ in range(cnt)]
            b = None
            c = None
            d = None
            e = None
        else:
            a = stream.read_u32_le()
            b = stream.read_u32_le()
            c = stream.read_u32_le()
            d = stream.read_u32_le()
            e = stream.read_u32_le()
        t1 = stream.read_u32_le()
        t2 = stream.read_u32_le()
        t3 = stream.read_u32_le()
        t4 = stream.read_u32_le()
        t5 = stream.read_u32_le()
        instrs.append({
            "op": op,
            "a": a,
            "b": b,
            "c": c,
            "d": d,
            "e": e,
            "mode": mode,
            "flags": (b1, b2, b3),
            "extra": (t1, t2, t3, t4, t5),
        })
    proto.instructions = instrs

    has_lines = stream.read_u8() != 0
    if has_lines:
        line_count = stream.read_varint()
        for _ in range(line_count):
            is_zero = stream.read_u8() != 0
            line = stream.read_u32_le()
            proto.lineinfo.append((0 if is_zero else 1, line))

    upval_count = stream.read_varint()
    for _ in range(upval_count):
        is_zero = stream.read_u8() != 0
        idx = stream.read_u32_le()
        proto.upvalues.append((0 if is_zero else 1, idx))

    proto.num_params = stream.read_u8()
    proto.is_vararg = stream.read_u8() == 1
    proto.max_stack = stream.read_varint()
    proto_count = stream.read_varint()
    proto.protos = [read_proto(stream) for _ in range(proto_count)]

    return proto


def read_v3_proto(stream):
    proto = IB1Proto()
    _hdr = [stream.read_u8() for _ in range(14)]
    proto.max_stack = stream.read_varint()
    proto.is_vararg = stream.read_u8() == 1

    proto_count = stream.read_varint()
    proto.protos = [read_v3_proto(stream) for _ in range(proto_count)]

    has_lines = stream.read_u8() != 0
    if has_lines:
        line_count = stream.read_varint()
        acc = 0
        for _ in range(line_count):
            is_zero = stream.read_u8() != 0
            acc += stream.read_zigzag()
            proto.lineinfo.append((1 if is_zero else 0, acc))

    proto.num_params = stream.read_u8()

    tbl_count = stream.read_varint()
    for _ in range(tbl_count):
        sub_count = stream.read_varint()
        for _ in range(sub_count):
            stream.read_varint()

    upval_count = stream.read_varint()
    acc_uv = 0
    for _ in range(upval_count):
        is_zero = stream.read_u8() != 0
        acc_uv += stream.read_zigzag()
        kind = stream.read_u8()
        proto.upvalues.append((1 if is_zero else 0, acc_uv, kind))

    const_count = stream.read_varint()
    consts = []
    for _ in range(const_count):
        tag = stream.read_u8()
        if tag == 0:
            sub = stream.read_u8()
            if sub == 0:
                slen = stream.read_varint()
                val = stream.read_bytes(slen).decode("utf-8", errors="replace") if slen > 0 else ""
            else:
                val = None
        elif tag == 1:
            sub = stream.read_u8()
            val = stream.read_zigzag() if sub == 1 else stream.read_i64_le()
        elif tag == 2:
            sub = stream.read_u8()
            val = stream.read_varint() if sub == 1 else stream.read_u64_le()
        elif tag == 3:
            val = stream.read_f64_le()
        elif tag == 4:
            sub = stream.read_u8()
            val = stream.read_zigzag() if sub == 1 else stream.read_f64_le()
        elif tag == 5:
            val = stream.read_u8() != 0
        else:
            val = None
        consts.append(val)
    proto.constants = consts

    inst_count = stream.read_varint()
    instrs = []
    s_acc = t_acc = y_acc = z_acc = 0
    for _ in range(inst_count):
        op = stream.read_varint()
        b1 = stream.read_u8() != 0
        b2 = stream.read_u8() == 1
        b3 = stream.read_u8() == 1
        mode = stream.read_u8()
        if mode == 1:
            cnt = stream.read_u16_le()
            a, b, c = [], [], []
            ka = kb = kc = 0
            for _ in range(cnt):
                kb += stream.read_zigzag()
                kc += stream.read_zigzag()
                ka += stream.read_zigzag()
                a.append(ka)
                b.append(kb)
                c.append(kc)
            d = e = None
        elif mode == 2:
            cnt = stream.read_u16_le()
            a, b = [], []
            ka = kb = 0
            for _ in range(cnt):
                kb += stream.read_zigzag()
                ka += stream.read_zigzag()
                a.append(ka)
                b.append(kb)
            c = d = e = None
        elif mode == 3:
            cnt = stream.read_u16_le()
            a = []
            ka = 0
            for _ in range(cnt):
                ka += stream.read_zigzag()
                a.append(ka)
            b = c = d = e = None
        elif mode == 4:
            cnt = stream.read_u16_le()
            a, b, c, d = [], [], [], []
            ka = kb = kc = kd = 0
            for _ in range(cnt):
                kb += stream.read_zigzag()
                kc += stream.read_zigzag()
                ka += stream.read_zigzag()
                kd += stream.read_zigzag()
                a.append(ka)
                b.append(kb)
                c.append(kc)
                d.append(kd)
            e = None
        else:
            t_acc += stream.read_zigzag()
            y_acc += stream.read_zigzag()
            s_acc += stream.read_zigzag()
            z_acc += stream.read_zigzag()
            a, b, c, d, e = s_acc, t_acc, y_acc, z_acc, None
        instrs.append({
            "op": op,
            "a": a,
            "b": b,
            "c": c,
            "d": d,
            "e": e,
            "mode": mode,
            "flags": (b1, b2, b3),
        })
    proto.instructions = instrs
    return proto


def decode_bytecode(raw_bytes, is_v3=False):
    if len(raw_bytes) >= 14:
        first14 = sorted(raw_bytes[:14])
        if first14 == list(range(14)) or first14 == list(range(1, 15)):
            is_v3 = True
    stream = IB1Stream(raw_bytes)
    if is_v3:
        proto = read_v3_proto(stream)
    else:
        proto = read_proto(stream)
    return proto, stream.remaining()
