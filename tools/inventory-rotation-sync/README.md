# 輪盤每日庫存同步

從 DPOS_FK 唯讀讀各店庫存（`Product_Detail` × `Domain` × `Product`），整理後逐店呼叫
`workspace_inv_rotation_stock_ingest` 整店取代菁英網的庫存快照。

## 規則

- 只送庫存 > 0、品號前兩碼不是 01、97、98、99 的品項；純數字品號補滿 8 碼。
- 停用門市（`Domain.State & 128`）不處理；菁英網沒有的門市由資料庫略過，只計數。
- 儲位只用 `StockPosition1`，代碼規則見 `locations.py`。
- DPOS 一律唯讀：SQL 經 `dpos_ro.py` 的 `check()`，NOLOCK、TOP 上限（達上限視為錯誤），交易一律 ROLLBACK。

## 設定

`%USERPROFILE%\.fukang\inventory-rotation.env`（內含 service_role 金鑰，不可提交 git、不可分享）：

```
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...
```

URL 不是 DEV 專案時，必須另外加一行 `ALLOW_PRODUCTION=1` 才會上傳。同名環境變數優先於檔案。

需要 `pyodbc`。`dpos_ro.py` 預設讀同層的 `富康門市工具系統/docs/dpos-db/tools/`，
可用 `--guard` 或 `INVROT_DPOS_GUARD` 指定；DPOS ini 可用 `--ini` 或 `INVROT_DPOS_INI` 指定。

## 使用

```
python main.py sync --dry-run              # 只看每店筆數
python main.py sync                        # 全部門市
python main.py sync --store 0002           # 單一門市
python main.py sync --store 0002 --force   # 筆數低於上次一半時資料庫會拒收，確認無誤才用
```

exit code：0 成功、1 有門市失敗（會列出）、2 設定或唯讀防護錯誤、3 其他錯誤。
log：`%LOCALAPPDATA%\fukang-inventory-rotation\logs\sync-YYYYMMDD.log`（保留 30 天）。

## 排程

`install_task.ps1`（`FukangInventoryRotation-StockSync`，每天 06:50；先用 `-WhatIf` 預覽，`-Remove` 移除）。
目前尚未註冊。

## 測試

```
python -m unittest discover -s tools/inventory-rotation-sync/tests -t tools/inventory-rotation-sync
```
