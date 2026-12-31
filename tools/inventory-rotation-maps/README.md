# 輪盤儲位圖資料

把外盤公司的平面圖 PDF 與大盤商品儲位表，轉成菁英網可畫的格子資料。規格見 `docs/vue-workspace/parity-plan/inventory-rotation-batch1-plan.md` 第 3 節。

```
python build.py                 唯讀查 DPOS 後產出 data/<店號>.json 與 data/_stats.json
python build.py --use-cache     沿用上次查到的庫存（存在系統暫存資料夾，不進版控）
python check.py preview <暫存資料夾> 0002 0012   原圖與產出並排，人工檢查用
python check.py nangang         和南港儲位更新對照表比對
node --experimental-websocket load.cjs [店號…]   匯入 DEV（只准 DEV）
```

- 來源檔在 `盤點測試檔/平面儲位圖(外盤公司)/`（git 忽略）。需要 openpyxl、pymupdf、pillow、pyodbc。
- DPOS 只做 SELECT，先經 `富康門市工具系統/docs/dpos-db/tools/dpos_ro.py` 檢查；位置可用環境變數 `DPOS_GUARD` 指定。
- `door.json`：原圖的門口在哪一邊，產出時一律轉到下方。新增門市要補一筆。判斷依據：圖上的「門」字、牆外的傘架／外架、倉庫與辦公室的對面。
- 圖上文字只保留 `pdfmap.py` 的 `LABEL` 白名單（固定設施），避免帶出人名。
- `links` 採用條件：最多票的貨架在圖上，且吻合 3 項以上、占一半以上；代碼本身就是圖上號碼時，吻合 1 項即採用。
