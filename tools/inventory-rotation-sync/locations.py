# -*- coding: utf-8 -*-
"""儲位代碼、品號正規化與排除規則。

locationKey 規則與 TypeScript 端相同，共用測試案例 tests/fixtures/inventory-rotation-locations.json；
改這裡要一起改另一邊。
"""
from __future__ import annotations

import re
import unicodedata

EXCLUDED_PREFIXES = ("01", "97", "98", "99")

_DATE_PATTERNS = tuple(re.compile(p, re.ASCII) for p in (
    r"\d{2,4}[./-]\d{1,2}[./-]\d{1,4}",   # 三段式
    r"\d{2,3}[./-]\d{1,2}",               # 兩段式，第一段 2～3 碼
    r"20[23]\d[./-](0?[1-9]|1[0-2])",     # 西元年-月
    r"\d{5,}",                            # 純數字 5 位以上（效期、誤植條碼）
))
_LEADING_FOUR = re.compile(r"\d{4}(?!\d)", re.ASCII)


def location_key(raw) -> str:
    """回傳儲位代碼；空字串代表未設儲位。"""
    s = "".join(unicodedata.normalize("NFKC", str(raw or "")).split()).upper()
    if not s or any(p.fullmatch(s) for p in _DATE_PATTERNS):
        return ""
    m = _LEADING_FOUR.match(s)
    return m.group(0) if m else s[:20]


def product_code(raw) -> str:
    """純數字品號補滿 8 碼。"""
    s = str(raw or "").strip()
    return s.zfill(8) if s and s.isascii() and s.isdigit() else s


def is_excluded(code: str) -> bool:
    return code.startswith(EXCLUDED_PREFIXES)
