import struct


def extract_payload(src):
    best = ""
    pos = 0
    n = len(src)
    while True:
        idx = src.find("([", pos)
        if idx == -1:
            break
        eq = idx + 2
        while eq < n and src[eq] == "=":
            eq += 1
        if eq < n and src[eq] == "[":
            closing = "]" + ("=" * (eq - idx - 2)) + "]"
            end = src.find(closing, eq + 1)
            if end != -1:
                body = src[eq + 1:end]
                if len(body) > len(best):
                    best = body
                pos = end + len(closing)
                continue
        pos = idx + 2
    if not best:
        raise ValueError("Could not locate long-bracket payload")
    return best


def decode_ascii85(text):
    out = bytearray()
    n = len(text)
    i = 0
    while i < n:
        chunk = text[i:i + 5]
        i += 5
        clen = len(chunk)
        if clen == 0:
            break
        padded = chunk + ("u" * (5 - clen))
        a, b, c, d, e = (ord(ch) for ch in padded)
        val = ((((a - 33) * 85 + (b - 33)) * 85 + (c - 33)) * 85 + (d - 33)) * 85 + (e - 33)
        raw = [
            (val >> 24) & 0xFF,
            (val >> 16) & 0xFF,
            (val >> 8) & 0xFF,
            val & 0xFF,
        ]
        take = 4 if clen == 5 else (clen - 1)
        out.extend(raw[:take])
    return bytes(out)


class _BitReader:
    def __init__(self, data):
        self.data = data
        self.n = len(data)
        self.pos = 0
        self.byte = 0
        self.mask = 256

    def read_bit(self):
        if self.mask > 128:
            if self.pos >= self.n:
                raise EOFError("Unexpected end of bit stream")
            self.byte = self.data[self.pos]
            self.pos += 1
            self.mask = 1
        bit = 1 if (self.byte & self.mask) != 0 else 0
        self.mask <<= 1
        return bit

    def read_bits(self, count):
        val = 0
        for p in range(count):
            if self.read_bit() == 1:
                val += 1 << p
        return val

    def read_unary_int(self):
        zeros = 0
        while self.read_bit() == 0:
            zeros += 1
            if zeros > 64:
                raise ValueError("Invalid unary integer")
        val = 1
        for _ in range(zeros):
            val = (val << 1) + self.read_bit()
        return val


def _read_sym(br, tree):
    node = tree
    while True:
        bit = br.read_bit()
        node = node.get(bit)
        if node is None:
            return None
        if "val" in node:
            return node["val"]


def _decode_huffman_canonical(chunk):
    br = _BitReader(chunk)
    out_len = br.read_bits(32)
    if out_len == 0:
        return b""
    if out_len > 20_000_000:
        raise ValueError("Invalid canonical output length")
    root = {}
    count = br.read_unary_int() - 1
    if count > 512:
        raise ValueError("Invalid canonical symbol count")
    if count > 0:
        pairs = []
        for _ in range(count):
            sym = br.read_unary_int() - 1
            length = br.read_unary_int()
            if length > 64:
                raise ValueError("Invalid canonical code length")
            pairs.append((sym, length))
        pairs.sort(key=lambda x: (x[1], x[0]))
        code = 0
        cur_len = pairs[0][1]
        for sym, length in pairs:
            if length > cur_len:
                code <<= (length - cur_len)
                cur_len = length
            node = root
            for b in range(length - 1, -1, -1):
                bit = (code >> b) & 1
                if bit not in node:
                    node[bit] = {}
                node = node[bit]
            node["val"] = sym
            code += 1

    out = bytearray()
    while len(out) < out_len:
        sym = _read_sym(br, root)
        if sym is None:
            break
        if sym == 256:
            val = _read_sym(br, root)
            if val is None:
                break
            run_len = br.read_unary_int()
            if val < 0 or val > 255:
                raise ValueError("Invalid canonical RLE value")
            out.extend([val] * run_len)
        else:
            if sym < 0 or sym > 255:
                raise ValueError("Invalid canonical symbol")
            out.append(sym)
    return bytes(out)


def _decode_huffman_explicit(chunk):
    br = _BitReader(chunk)
    out_len = br.read_bits(32)
    if out_len == 0:
        return b""
    if out_len > 20_000_000:
        raise ValueError("Invalid explicit output length")
    root = {}
    count = br.read_unary_int() - 1
    if count > 512:
        raise ValueError("Invalid explicit symbol count")
    if count > 0:
        for _ in range(count):
            sym = br.read_unary_int()
            bit_len = br.read_unary_int()
            if bit_len > 64:
                raise ValueError("Invalid explicit code length")
            node = root
            for _ in range(bit_len):
                bit = br.read_bit()
                if bit not in node:
                    node[bit] = {}
                node = node[bit]
            node["val"] = sym

    out = bytearray()
    while len(out) < out_len:
        sym = _read_sym(br, root)
        if sym is None:
            break
        if sym < 256:
            out.append(sym)
        else:
            runa_count = 0
            cur = sym
            while cur == 256:
                runa_count += 1
                cur = _read_sym(br, root)
            if cur != 257:
                raise ValueError("Invalid RUNB marker")
            acc = 0
            for _ in range(runa_count):
                b_sym = _read_sym(br, root)
                bit = 0 if b_sym == 256 else 1
                acc = acc * 2 + bit
            total_zeros = (1 << runa_count) + acc
            out.extend([0] * total_zeros)
    return bytes(out)


def _decode_mtf(data):
    table = list(range(256))
    out = bytearray(len(data))
    for idx, b in enumerate(data):
        val = table[b]
        out[idx] = val
        if b > 0:
            table.pop(b)
            table.insert(0, val)
    return bytes(out)


def _decode_bwt(data, primary_idx):
    n = len(data)
    if n == 0:
        return b""
    counts = [0] * 256
    for b in data:
        counts[b] += 1
    starts = [0] * 256
    total = 0
    for b in range(256):
        starts[b] = total
        total += counts[b]
    lf = [0] * n
    for idx, b in enumerate(data):
        lf[starts[b]] = idx
        starts[b] += 1
    out = bytearray(n)
    p = primary_idx
    for idx in range(n):
        p = lf[p]
        out[idx] = data[p]
    return bytes(out)


def _decode_mtf_ctx1(data):
    tables = [list(range(256)) for _ in range(256)]
    out = bytearray(len(data))
    prev = 0
    for idx, b in enumerate(data):
        tbl = tables[prev]
        val = tbl[b]
        out[idx] = val
        if b > 0:
            tbl.pop(b)
            tbl.insert(0, val)
        prev = val
    return bytes(out)


class _V3Decoder:
    def __init__(self):
        self.e = 0
        self.f = 0
        self.k = 0
        self.l = 0

    def decode_chunk(self, chunk):
        br = _BitReader(chunk)

        def read_unary():
            zeros = 0
            while br.read_bit() == 0:
                zeros += 1
                if zeros > 31:
                    break
            if zeros == 0:
                return 1
            val = 1
            for _ in range(zeros):
                val = (val << 1) + br.read_bit()
            return val

        def read_golomb(k_bits):
            q = 0
            while br.read_bit() == 0:
                q += 1
                if q > 1_000_000:
                    raise ValueError("Invalid Golomb quotient")
            if k_bits == 0:
                return q
            rem = br.read_bits(k_bits)
            return q * (1 << k_bits) + rem

        def read_tree(is_byte_tree):
            root = {}
            count = read_unary() - 1
            if count > 512:
                raise ValueError("Invalid v3 symbol count")
            if count <= 0:
                return root
            by_len = {}
            max_len = 0
            prev_sym = -1
            prev_len = 0
            for idx in range(1, count + 1):
                if is_byte_tree:
                    if idx == 1:
                        sym = br.read_bits(8)
                    else:
                        sym = prev_sym + read_unary()
                else:
                    delta = read_unary()
                    sym = (delta - 1) if idx == 1 else (prev_sym + delta)
                if idx == 1:
                    blen = read_unary()
                else:
                    blen = prev_len if br.read_bit() == 1 else read_unary()
                if blen > 64:
                    raise ValueError("Invalid v3 code length")
                if blen > max_len:
                    max_len = blen
                by_len.setdefault(blen, []).append(sym)
                prev_sym = sym
                prev_len = blen

            code = 0
            cur_len = 0
            for blen in range(1, max_len + 1):
                syms = by_len.get(blen)
                if syms:
                    syms.sort()
                    if blen > cur_len:
                        code <<= (blen - cur_len)
                        cur_len = blen
                    for sym in syms:
                        node = root
                        for b in range(blen - 1, -1, -1):
                            bit = (code >> b) & 1
                            if bit not in node:
                                node[bit] = {}
                            node = node[bit]
                        node["val"] = sym
                        code += 1
            return root

        t_main = read_tree(False)
        t_zero = read_tree(False)
        t_after = read_tree(False)
        t_rep = read_tree(True)
        t_rep0 = read_tree(True)

        mode_flag = br.read_bits(2)
        if mode_flag == 0:
            ce, cf, cg, ch = self.e, self.f, self.k, self.l
        elif mode_flag == 1:
            dmap = {0: -1, 1: 0, 2: 1, 3: 2}
            ce = self.e + dmap[br.read_bits(2)]
            cf = self.f + dmap[br.read_bits(2)]
            cg = self.k + dmap[br.read_bits(2)]
            ch = self.l + dmap[br.read_bits(2)]
            self.e, self.f, self.k, self.l = ce, cf, cg, ch
        else:
            ce = br.read_bits(4)
            cf = br.read_bits(4)
            cg = br.read_bits(4)
            ch = br.read_bits(4)
            self.e, self.f, self.k, self.l = ce, cf, cg, ch

        out = bytearray()
        is_zero = False
        is_after = False
        while True:
            tree = t_after if is_after else (t_zero if is_zero else t_main)
            sym = _read_sym(br, tree)
            if sym is None or sym == 260:
                break
            if sym == 256:
                rtree = t_rep0 if is_zero else t_rep
                val = _read_sym(br, rtree)
                if val is None:
                    break
                sel = br.read_bit()
                run_len = read_golomb(cg if sel == 0 else ch) + 1
                out.extend([val] * run_len)
                is_zero = (val == 0)
                is_after = True
            elif sym == 257:
                sel = br.read_bit()
                run_len = read_golomb(ce if sel == 0 else cf) + 1
                out.extend([0] * run_len)
                is_zero = True
                is_after = True
            elif sym == 258:
                run_len = 2 + br.read_bits(5)
                out.extend([0] * run_len)
                is_zero = True
                is_after = True
            elif sym == 259:
                rtree = t_rep0 if is_zero else t_rep
                val = _read_sym(br, rtree)
                if val is None:
                    break
                run_len = 2 + br.read_bits(3)
                out.extend([val] * run_len)
                is_zero = (val == 0)
                is_after = True
            else:
                out.append(sym)
                is_zero = (sym == 0)
                is_after = False
        return bytes(out)


def decode_payload(text, mode=None):
    raw = decode_ascii85(text)
    n = len(raw)
    pos = 0
    chunks = []
    v3_dec = _V3Decoder()
    while pos + 8 <= n:
        primary_idx, comp_len = struct.unpack_from("<II", raw, pos)
        pos += 8
        if pos + comp_len > n:
            break
        comp = raw[pos:pos + comp_len]
        pos += comp_len
        if mode == "canonical":
            huf = _decode_huffman_canonical(comp)
            mtf = _decode_mtf(huf)
        elif mode == "explicit":
            huf = _decode_huffman_explicit(comp)
            mtf = _decode_mtf(huf)
        elif mode == "v3":
            huf = v3_dec.decode_chunk(comp)
            mtf = _decode_mtf_ctx1(huf)
        else:
            try:
                huf = _decode_huffman_canonical(comp)
                mtf = _decode_mtf(huf)
                mode = "canonical"
            except Exception:
                try:
                    huf = _decode_huffman_explicit(comp)
                    mtf = _decode_mtf(huf)
                    mode = "explicit"
                except Exception:
                    v3_dec = _V3Decoder()
                    huf = v3_dec.decode_chunk(comp)
                    mtf = _decode_mtf_ctx1(huf)
                    mode = "v3"
        bwt = _decode_bwt(mtf, primary_idx)
        chunks.append(bwt)
    return b"".join(chunks)
