# -*- coding: utf-8 -*-
"""輪盤每日庫存同步 CLI。

  python main.py sync --dry-run [--store 0002]   只印每店筆數，不上傳
  python main.py sync [--store 0002] [--force]   唯讀讀 DPOS 庫存 → workspace_inv_rotation_stock_ingest

exit code：0 成功、1 有門市失敗、2 設定或唯讀防護錯誤、3 其他錯誤。
"""
from __future__ import annotations

import argparse
import datetime as dt
import logging
import os
import sys
import uuid
from typing import List

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import dpos as dpos_mod  # noqa: E402
import locations  # noqa: E402
import upload  # noqa: E402

log = logging.getLogger("inventory-rotation-sync")

LOG_DIR = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "fukang-inventory-rotation", "logs")
LOG_KEEP_DAYS = 30


def build_rows(stock) -> List[dict]:
    """DPOS 原始列 → 上傳列：去掉排除品項與庫存 <= 0，同品號合併加總。

    鍵名照資料庫函式：code、name、unit、locationRaw、locationKey、qty。
    """
    rows: dict = {}
    for pid, name, unit, position, qty in stock:
        code = locations.product_code(pid)
        if not code or locations.is_excluded(code) or qty is None or qty <= 0:
            continue
        if code in rows:
            rows[code]["qty"] += int(qty)
            continue
        raw = str(position or "").strip()
        rows[code] = {"code": code, "name": str(name or "").strip(),
                      "unit": str(unit or "").strip(), "locationRaw": raw,
                      "locationKey": locations.location_key(raw), "qty": int(qty)}
    return list(rows.values())


def sync(reader, sb, store=None, force=False) -> int:
    """逐店讀取並上傳；sb 為 None 代表 dry-run。單店失敗不影響其他店。"""
    codes = [store] if store else reader.fetch_store_codes()
    run = str(uuid.uuid4())
    failed, empty, unknown, done, total = [], [], 0, 0, 0
    for code in codes:
        try:
            rows = build_rows(reader.fetch_stock(code))
            if not rows:
                # 空清單資料庫一律拒收；指定單店卻查不到資料視為失敗
                (failed if store else empty).append(code)
                log.info(f"{code}: 0 筆，未上傳")
                continue
            if sb is None:
                log.info(f"{code}: {len(rows)} 筆")
            else:
                res = sb.stock_ingest(run, code, rows, force)
                if res.get("skipped"):
                    unknown += 1
                    continue
                log.info(f"{code}: {len(rows)} 筆（新增 {res.get('inserted')}、更新 {res.get('updated')}、"
                         f"刪除 {res.get('deleted')}）")
            done += 1
            total += len(rows)
        except dpos_mod.ReadOnlyViolation:
            raise
        except Exception as e:
            failed.append(code)
            log.error(f"{code}: 失敗：{type(e).__name__}: {e}")
            reader.close()  # 下一店重新連線
    log.info(f"完成 {done} 店、{total} 筆；菁英網沒有的門市 {unknown} 店")
    if empty:
        log.info(f"沒有應盤庫存（未上傳）：{', '.join(empty)}")
    if failed:
        log.error(f"失敗門市：{', '.join(failed)}")
        return 1
    return 0


def setup_logging(log_dir: str = LOG_DIR) -> None:
    """每日一個 log 檔、保留 30 天；有主控台時也印出。排程用 pythonw 時 sys.stdout 是 None。"""
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.handlers.clear()
    try:
        os.makedirs(log_dir, exist_ok=True)
        fh = logging.FileHandler(os.path.join(log_dir, f"sync-{dt.date.today():%Y%m%d}.log"), encoding="utf-8")
        fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        root.addHandler(fh)
        cutoff = dt.datetime.now().timestamp() - LOG_KEEP_DAYS * 86400
        for f in os.listdir(log_dir):
            fp = os.path.join(log_dir, f)
            if f.startswith("sync-") and f.endswith(".log") and os.path.getmtime(fp) < cutoff:
                os.remove(fp)
    except OSError:
        pass
    if sys.stdout is not None:
        sh = logging.StreamHandler(sys.stdout)
        sh.setFormatter(logging.Formatter("%(message)s"))
        root.addHandler(sh)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="輪盤每日庫存同步")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sync")
    s.add_argument("--dry-run", action="store_true", help="只印每店筆數，不上傳")
    s.add_argument("--store", help="只處理一個門市代碼")
    s.add_argument("--force", action="store_true", help="筆數低於上次一半時仍然上傳")
    s.add_argument("--ini", help="DPOS 連線 ini（預設 C:\\DPOS\\FK2025-DB.ini）")
    s.add_argument("--guard", help="dpos_ro.py 路徑")
    s.add_argument("--env", help="env 檔（預設 %%USERPROFILE%%\\.fukang\\inventory-rotation.env）")
    args = ap.parse_args(argv)
    setup_logging()
    log.info("開始同步" + ("（dry-run）" if args.dry_run else ""))
    try:
        # 先檢查上傳設定，設定不對就不必查 DPOS
        sb = None if args.dry_run else upload.Supabase.from_env(args.env)
        with dpos_mod.DposReader(args.ini, args.guard) as reader:
            return sync(reader, sb, args.store, args.force)
    except (dpos_mod.ReadOnlyViolation, upload.UploadError, FileNotFoundError) as e:
        log.error(f"失敗：{e}")
        return 2
    except Exception as e:  # 排程沒有主控台，連線失敗等錯誤也要留在 log
        log.error(f"失敗：{type(e).__name__}: {e}")
        return 3


if __name__ == "__main__":
    sys.exit(main())
