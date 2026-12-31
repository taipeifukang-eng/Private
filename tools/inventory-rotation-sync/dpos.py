# -*- coding: utf-8 -*-
"""DPOS_FK 唯讀讀取門市庫存（只讀，絕不寫入、絕不 EXEC）。

做法同富康門市工具系統的 tools/derp-training-sync/dpos.py：
  1. 每道 SQL 先經 docs/dpos-db/tools/dpos_ro.py 的 check()（只放行單一 SELECT/WITH）。
  2. autocommit=False，查完一律 ROLLBACK；READ UNCOMMITTED + NOLOCK + LOCK_TIMEOUT。
"""
from __future__ import annotations

import importlib.util
import os
from typing import Optional

DEFAULT_INI = r"C:\DPOS\FK2025-DB.ini"
_HERE = os.path.dirname(os.path.abspath(__file__))
# 預設假設兩個專案放在同一層資料夾
DEFAULT_GUARD = os.path.normpath(os.path.join(
    _HERE, "..", "..", "..", "富康門市工具系統", "docs", "dpos-db", "tools", "dpos_ro.py"))

MAX_STORES = 500
MAX_STOCK_ROWS = 20000  # 單店上限；查到這個數量代表可能被截斷，視為錯誤

# Domain.State & 128 = 停用
SQL_STORES = (f"SELECT TOP {MAX_STORES} ID FROM Domain WITH (NOLOCK) "
              "WHERE (ISNULL(State, 0) & 128) = 0 ORDER BY ID")
SQL_STOCK = (f"SELECT TOP {MAX_STOCK_ROWS} p.ID, p.Name, p.Unit, pd.StockPosition1, pd.Stock_Qty "
             "FROM Product_Detail pd WITH (NOLOCK) "
             "INNER JOIN Domain d WITH (NOLOCK) ON d.Guid = pd.Domain_Guid "
             "INNER JOIN Product p WITH (NOLOCK) ON p.Guid = pd.Product_Guid "
             "WHERE d.ID = ? AND (ISNULL(d.State, 0) & 128) = 0 AND pd.Stock_Qty > 0")


class ReadOnlyViolation(Exception):
    pass


class TooManyRows(Exception):
    pass


def _load_guard(path: str):
    if not os.path.isfile(path):
        raise FileNotFoundError(f"找不到唯讀防護工具：{path}")
    spec = importlib.util.spec_from_file_location("dpos_ro_guard", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class DposReader:
    def __init__(self, ini_path: Optional[str] = None, guard_path: Optional[str] = None, query_timeout: int = 120):
        self._guard = _load_guard(guard_path or os.environ.get("INVROT_DPOS_GUARD") or DEFAULT_GUARD)
        self._guard.INI = ini_path or os.environ.get("INVROT_DPOS_INI") or DEFAULT_INI
        self.query_timeout = query_timeout
        self._cn = None

    def connect(self):
        if self._cn is None:
            import pyodbc  # 延後匯入，單元測試不需要驅動
            self._cn = pyodbc.connect(self._guard.conn_str(), autocommit=False, timeout=30)
            self._cn.timeout = self.query_timeout
            self._cn.cursor().execute("SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED; SET LOCK_TIMEOUT 5000;")
            self._cn.rollback()
        return self._cn

    def close(self):
        cn, self._cn = self._cn, None
        if cn is None:
            return
        # 連線已斷時 rollback／close 本身也會丟錯；關閉失敗不可讓整批同步中止
        for step in (cn.rollback, cn.close):
            try:
                step()
            except Exception:
                pass

    def __enter__(self):
        self.connect()
        return self

    def __exit__(self, *a):
        self.close()

    def _query(self, sql: str, limit: int, *params) -> list:
        try:
            self._guard.check(sql)
        except SystemExit as e:
            raise ReadOnlyViolation(str(e)) from None
        cn = self.connect()
        cur = cn.cursor()
        try:
            cur.execute(sql, *params)
            rows = [tuple(r) for r in cur.fetchall()]
        finally:
            try:
                cur.close()
            finally:
                cn.rollback()
        if len(rows) >= limit:
            raise TooManyRows(f"查詢結果達上限 {limit} 筆，資料可能不完整")
        return rows

    def fetch_store_codes(self) -> list:
        codes = (str(r[0] or "").strip() for r in self._query(SQL_STORES, MAX_STORES))
        return [c for c in codes if c]

    def fetch_stock(self, store_code: str) -> list:
        """回傳 [(品號, 品名, 單位, 儲位1, 庫存量), ...]。"""
        return self._query(SQL_STOCK, MAX_STOCK_ROWS, store_code)
