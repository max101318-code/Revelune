#!/usr/bin/env python3
"""Self-running tests for tools/benchmark_pairs.py (the ground-truth benchmark).

The full benchmark run drives the dispatcher over 38 vendored fixture pairs and is a
manual/daily measurement, not an npm-test step. What npm test pins here is the measuring
instrument itself: the four comparison tiers must separate exactly the cases they claim
to separate (a renamed identifier must NOT pass T2, but MUST pass T3_ir when nothing else
changed; a reformatted file must NOT fail T2; a dropped statement must NOT pass T3_ir),
the header stripper must eat only our own report and never the user's own comments, and
every pair in the committed list must exist on disk - a benchmark that silently drops
pairs would report a better number than the truth. The negative controls below pin the
fake-FULLY boundary: structure/constant/call/upvalue/vararg drift can never be renamed
away into FULLY_EVIDENCED.
"""
from __future__ import annotations

import importlib.util
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("benchmark_pairs", ROOT / "tools" / "benchmark_pairs.py")
bp = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(bp)

HDR = ("-- Devirtualization status: PARTIALLY_RESOLVED (部分還原)\n"
       "-- obfuscator: TestBrand\n"
       "-- note line\n"
       "\n"
       "-- devirt: marker line\n")
HDR_FULL = ("-- Devirtualization status: FULLY_RESOLVED (完全還原)\n"
            "-- obfuscator: TestBrand\n"
            "\n"
            "-- devirt: marker line\n")


def t_tier_exact_is_byte_equality_after_crlf():
    ans = "local x = 1\nprint(x)\n"
    r = bp.compare(HDR + ans.replace("\n", "\r\n"), ans)
    assert r["tier"] == "T1_exact", r
    assert r["literal_coverage"] == 1.0


def t_tier_tokens_ignores_comments_and_whitespace():
    ans = "local x = 1 -- answer comment\nprint( x )\n"
    delivery = HDR + "-- our extra comment\nlocal x=1\nprint(x)\n"
    r = bp.compare(delivery, ans)
    assert r["tier"] == "T2_tokens", r


def t_renamed_identifier_reaches_ir_not_tokens():
    ans = "local sum = 0\nfor i = 1, 10 do sum = sum + i end\nprint(sum)\n"
    delivery = HDR + "local v1 = 0\nfor v2 = 1, 10 do v1 = v1 + v2 end\nprint(v1)\n"
    r = bp.compare(delivery, ans)
    assert r["tier"] == "T3_ir", r
    assert r["ir_equal"] is True and r["ir_state"] == "equal" and r["ir_diff"] == [], r
    # numbers survive renaming; the string literal inventory is empty on both sides
    assert r["literal_coverage"] == 1.0, r
    # measurement verdict is not the delivery header: this file says PARTIAL
    assert r["benchmark_verdict"] == "PARTIAL_NOT_PROVEN", r
    assert bp.compare(HDR_FULL + delivery[len(HDR):], ans)["benchmark_verdict"] == \
        "FULLY_EVIDENCED"


def t_literal_coverage_counts_missing_strings():
    ans = 'print("alpha")\nprint("beta")\nprint("gamma")\n'
    delivery = HDR + 'print("alpha")\nprint("beta")\n'
    r = bp.compare(delivery, ans)
    assert r["tier"] == "T4_literals"
    assert r["ir_equal"] is False and "statements" in r["ir_diff"], r
    assert abs(r["literal_coverage"] - 2 / 3) < 1e-3, r


def t_ir_negative_controls_block_fake_full_evidence():
    """只有區域名改過才算 T3_ir；少一條語句／改控制流／改常數／改呼叫／改 vararg／
    local 降成 global／shadowing／複合指派，都不能被正規化成 FULLY_EVIDENCED。"""
    ans = "local sum = 0\nfor i = 1, 10 do sum = sum + i end\nprint(sum)\n"
    good = "local v1 = 0\nfor v2 = 1, 10 do v1 = v1 + v2 end\nprint(v1)\n"
    assert bp.compare(HDR_FULL + good, ans)["tier"] == "T3_ir"
    cases = {
        "dropped statement": (good.replace("print(v1)\n", ""), "statements"),
        "global renamed": (good.replace("print", "warn"), "calls"),
        "control changed": (good.replace("for v2 = 1, 10 do", "while v2 < 10 do"), "control"),
        "constant changed": (good.replace("10", "9"), "constants"),
        "call changed": (good.replace("print(v1)", "print(v1, 0)"), "structure"),
        "vararg changed": (good.replace("print(v1)", "print(v1, ...)"), "vararg"),
        "local vs global": (good.replace("local v1", "v1"), "bindings"),
        "shadowed local": (good.replace("for v2 =", "for v1 ="), "bindings"),
        "compound assignment": (good.replace("v1 = v1 + v2", "v1 += v2"), "effects"),
    }
    for name, (delivery, dim) in cases.items():
        r = bp.compare(HDR_FULL + delivery, ans)
        assert r["tier"] == "T4_literals", (name, r)
        assert r["ir_equal"] is False and r["ir_state"] == "different", (name, r)
        assert r["benchmark_verdict"] == "PARTIAL_NOT_PROVEN", (name, r)
        assert dim in r["ir_diff"], (name, dim, r["ir_diff"])


def t_ir_upvalue_capture_is_part_of_the_comparison():
    """改名一致不算 capturing 一致：捕獲到不同 upper local 必須擋下來。"""
    ans = "local x = 1\nlocal function f() return x end\nreturn f()\n"
    same = "local y = 1\nlocal function g() return y end\nreturn g()\n"
    other = "local y = 1\nlocal z = 2\nlocal function g() return z end\nreturn g()\n"
    assert bp.compare(HDR_FULL + same, ans)["tier"] == "T3_ir"
    r = bp.compare(HDR_FULL + other, ans)
    assert r["tier"] == "T4_literals" and "upvalues" in r["ir_diff"], r
    assert r["benchmark_verdict"] == "PARTIAL_NOT_PROVEN", r


def t_ir_abstains_on_ambiguous_syntax_instead_of_guessing():
    """不平衡區塊／未關閉字串不該被當成『改名後相等』。"""
    ans = "local x = 1\nprint(x)\n"
    r = bp.compare(HDR_FULL + "local y = 1\nend\nprint(y)\n", ans)
    assert r["ir_state"] == "unavailable" and r["tier"] == "T4_literals", r
    assert r["ir_diff"] == ["ir_unavailable"], r
    assert r["benchmark_verdict"] == "PARTIAL_NOT_PROVEN", r
    assert bp.ir_canonical('print("unclosed)') is None


def t_same_string_value_in_different_notation_is_covered():
    # p692h run3 的假零：unluau String01 答案用 "...\r\n..."、交付用 [[...]] 真換行，
    # 同一個值不該記成覆蓋率缺口。
    ans = 'print("line1\\r\\nline2")\n'
    delivery = HDR + 'print([[line1\nline2]])\n'
    r = bp.compare(delivery, ans)
    assert r["literal_coverage"] == 1.0, r
    # 負控制：值真的不同（空白 vs 換行）還是要算缺口
    r2 = bp.compare(HDR + 'print([[line1 line2]])\n', ans)
    assert r2["literal_coverage"] == 0.0, r2


def t_index_punctuation_is_not_a_literal():
    # 裸 `[` 是索引運算子，不是字串：不進字面值庫存（run4 的 crash 回歸）
    inv = bp.literals('t[1] = "real"\n')
    assert set(inv) == {"real", "1.0"}, inv


def t_string_decoder_escape_and_long_bracket_rules():
    sv = bp.string_value
    assert sv('"a\\nb"') == "a\nb"
    assert sv('"\\65\\x42\\u{43}"') == "ABC"
    assert sv('"a\\z   \n  b"') == "ab"
    assert sv('"a\\qb"') == "aqb"          # 未知 escape 保留字元
    assert sv("'it\\'s'") == "it's"
    assert sv("[[\nfirst\nsecond]]") == "first\nsecond"  # 開括號後緊接的換行不計
    assert sv("[[first\nsecond]]") == "first\nsecond"    # 不是換行開頭就原樣保留
    assert sv("[[only]]") == "only"
    assert sv("[=[a\nb]=]") == "a\nb"               # 層級括號
    assert sv('"a\\r\\nb"') == sv("[[a\r\nb]]")     # CRLF 歸一後同值


def t_header_stripper_keeps_the_users_own_comments():
    body = "-- user's own comment\nlocal x = 1\n"
    assert bp.strip_report_header(HDR + body) == body
    # a file WITHOUT our header is returned untouched, comments and all
    plain = "-- just a script\nprint(1)\n"
    assert bp.strip_report_header(plain) == plain


def t_long_strings_and_comments_tokenize_as_one_unit():
    ans = 'local s = [[hello\nworld]] -- trailing\nprint(s)\n'
    delivery = HDR + 'local s=[[hello\nworld]]\nprint(s)\n'
    r = bp.compare(delivery, ans)
    assert r["tier"] == "T2_tokens", r
    # a commented-out literal must NOT count into the inventory
    assert bp.literals('-- print("ghost")\nprint("real")') == bp.literals('print("real")')


def t_every_committed_pair_exists_on_disk():
    pairs = bp.build_pairs()
    # 43 = 37（44 - 7 opsleuthjit，LuaJIT 2.1 外層 guard 拒絕，理由寫在 build_pairs）＋
    # 1 組 Luraph v15.0（2026-12-04 P3）＋5 組 v15.1（2026-12-14 P1 找到的上游
    # byte-exact regression 期望結果）。下限跟著釘住：再少就是 silent drop，
    # 會稀釋／膨脹分數；只升不降，不放寬。
    assert len(pairs) >= 43, f"pair list shrank to {len(pairs)} - a silent drop inflates the score"
    for p in pairs:
        assert p["artifact"].is_file(), p["artifact"]
        assert p["answer"].is_file(), p["answer"]
    groups = {p["group"] for p in pairs}
    assert groups == {"ironveil", "unluau", "luau_probe", "opsleuth51",
                      "77fuscator", "hercules", "luraph", "luraph151"}, groups


def t_luraph_ground_truth_pair_is_real_source_not_upstream_output():
    """P3：Strong 學的答案是原始碼，不是 vendored 工具自己 deobf 過的結果。
    artifact 檔頭必須明寫 Luraph v15.0；answer 必須是 559 B 的原始 VM-dispatch，
    且內含 assert —— 這樣 cov 量到的是「還原到原始程式」，不是抄襲別人的產出。"""
    lp = [p for p in bp.build_pairs() if p["group"] == "luraph"]
    assert len(lp) == 1, lp
    art, ans = lp[0]["artifact"], lp[0]["answer"]
    assert art.name == "001_vm_like_dispatch-obfuscated.lua", art
    assert ans.name == "001_vm_like_dispatch.lua", ans
    assert "Luraph Obfuscator v15.0" in art.read_text(encoding="utf-8", errors="replace")[:400]
    atext = ans.read_text(encoding="utf-8")
    assert len(atext.encode("utf-8")) < 1000 and "assert(sp==1" in atext, len(atext)
    # measurement 本身要能分辨「字串一樣但識別符全改」——P3 改名不敏感契約
    renamed = atext.replace("program", "tbl").replace("stack", "st").replace("sp", "n")
    r = bp.compare(HDR + renamed, atext)
    assert r["literal_coverage"] == 1.0 and r["tier"] == "T3_ir", r
    assert r["ir_equal"] is True, r


def t_luraph_v151_ground_truth_is_upstream_expected_source_not_deob_output():
    """P1：五對 v15.1 的答案是上游 regression runner 明定的 byte-exact 期望結果，
    不是別人 deob 過的交付。擋住再把 v15.1 量測悄悄移除或換成 trace。"""
    lp = [p for p in bp.build_pairs() if p["group"] == "luraph151"]
    assert len(lp) == 5, lp
    stems = {p["artifact"].name[:-len("_obfuscated.lua")] for p in lp}
    assert stems == {"2153b779fa7a87f2", "390ea6acb88b8f9f", "99ba879f8b2ec51c",
                     "cf96f658de290478", "e20f3887d419069f"}, stems
    for p in lp:
        art = p["artifact"].read_text(encoding="utf-8", errors="replace")
        assert "Luraph Obfuscator v15.1" in art[:200], p["artifact"]
        assert len(art.encode("utf-8")) > 200000, p["artifact"]
        ans = p["answer"].read_text(encoding="utf-8")
        assert ans and len(ans.encode("utf-8")) < 800000, p["answer"]
        assert "-- Devirtualization status:" not in ans, p["answer"]
        assert "-- [" not in ans and "PARTIALLY_RESOLVED" not in ans, p["answer"]
        assert "print(" in ans or "assert(" in ans or "local function" in ans, p["answer"]


def t_delivery_selection_follows_the_out_lua_rule():
    with tempfile.TemporaryDirectory() as d:
        gout = Path(d)
        # engine lengthened the name: obf.lua -> obf_ironveil.out.lua (measured p692h run1)
        (gout / "obf_ironveil.out.lua").write_text("x", encoding="utf-8")
        (gout / "deob_output").mkdir()
        (gout / "deob_output" / "obf.out.lua").write_text("intermediate", encoding="utf-8")
        got, amb = bp.find_delivery(gout, "obf")
        assert got is not None and got.name == "obf_ironveil.out.lua" and not amb
        # exact name wins over a lengthened sibling
        (gout / "obf.out.lua").write_text("final", encoding="utf-8")
        got, amb = bp.find_delivery(gout, "obf")
        assert got.name == "obf.out.lua"
        # two lengthened candidates: deterministic first + ambiguous flag, never max(size)
        (gout / "obf.out.lua").unlink()
        (gout / "obf_zeta.out.lua").write_text("bigger bytes here", encoding="utf-8")
        got, amb = bp.find_delivery(gout, "obf")
        assert got.name == "obf_ironveil.out.lua" and amb
        assert bp.find_delivery(gout, "absent")[0] is None


def t_work_dir_must_be_fresh():
    with tempfile.TemporaryDirectory() as d:
        work = Path(d) / "already"
        work.mkdir()
        r = subprocess.run([sys.executable, str(ROOT / "tools" / "benchmark_pairs.py"),
                            f"--work={work}", f"--report={Path(d) / 'r.json'}"],
                           capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r.returncode != 0 and "已存在" in r.stderr + r.stdout, (r.returncode, r.stderr)
        r2 = subprocess.run([sys.executable, str(ROOT / "tools" / "benchmark_pairs.py"),
                             "--work=rel", "--report=rel.json"],
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
        assert r2.returncode != 0 and "絕對路徑" in r2.stderr + r2.stdout


def main():
    tests = sorted((k, v) for k, v in globals().items()
                   if k.startswith("t_") and callable(v))
    failed = []
    for name, fn in tests:
        try:
            fn()
            print(f"PASS {name}")
        except Exception:
            failed.append(name)
            print(f"FAIL {name}")
            traceback.print_exc()
    print(f"{len(tests) - len(failed)} tests passed")
    if failed:
        print(f"{len(failed)} FAILED: {', '.join(failed)}")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())