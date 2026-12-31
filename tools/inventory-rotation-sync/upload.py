# -*- coding: utf-8 -*-
"""以 PostgREST 呼叫 workspace_inv_rotation_stock_ingest（service_role）。只用標準庫 urllib。

SUPABASE_URL、SUPABASE_SERVICE_ROLE_KEY 從環境變數或 %USERPROFILE%\\.fukang\\inventory-rotation.env 讀取。
金鑰只放在 HTTP 標頭，不印出、不寫 log、不進例外訊息。
"""
from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Dict, List, Optional

DEV_HOST = "mjpdfpxqttbhzeimmtqr.supabase.co"
DEFAULT_ENV_FILE = os.path.join(os.path.expanduser("~"), ".fukang", "inventory-rotation.env")
ENV_KEYS = ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "ALLOW_PRODUCTION")
RPC = "workspace_inv_rotation_stock_ingest"


class UploadError(Exception):
    pass


def load_env(path: Optional[str] = None) -> Dict[str, str]:
    """讀 env 檔；同名環境變數優先。"""
    vals: Dict[str, str] = {}
    p = path or DEFAULT_ENV_FILE
    if os.path.isfile(p):
        with open(p, encoding="utf-8-sig") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                vals[k.strip()] = v.strip().strip('"').strip("'")
    for k in ENV_KEYS:
        if os.environ.get(k):
            vals[k] = os.environ[k]
    return vals


def _error_detail(e: urllib.error.HTTPError) -> str:
    """只取資料庫自訂的「代碼|中文」訊息，其他回應內容一律不帶出。"""
    try:
        msg = json.loads(e.read().decode("utf-8")).get("message")
    except Exception:
        return ""
    return f"（{msg[:200]}）" if isinstance(msg, str) and re.match(r"[a-z_]+\|", msg) else ""


class Supabase:
    def __init__(self, url: str, key: str, allow_production: bool = False, timeout: int = 60, retries: int = 3):
        if not url or not key:
            raise UploadError("缺少 SUPABASE_URL 或 SUPABASE_SERVICE_ROLE_KEY（請見 README 的 env 檔設定）")
        u = urllib.parse.urlparse(url)
        if u.scheme != "https":
            raise UploadError("SUPABASE_URL 必須是 https://")
        if u.hostname != DEV_HOST and not allow_production:
            raise UploadError("SUPABASE_URL 不是 DEV 專案；要上傳到其他專案必須另外設定 ALLOW_PRODUCTION=1")
        self.base = url.rstrip("/") + "/rest/v1/rpc/"
        self._key = key
        self.timeout = timeout
        self.retries = retries

    @classmethod
    def from_env(cls, path: Optional[str] = None) -> "Supabase":
        v = load_env(path)
        return cls(v.get("SUPABASE_URL", ""), v.get("SUPABASE_SERVICE_ROLE_KEY", ""),
                   v.get("ALLOW_PRODUCTION") == "1")

    def rpc(self, name: str, params: dict):
        """429、5xx、連線失敗會重試（整店取代，重送結果相同）。"""
        body = json.dumps(params, ensure_ascii=False).encode("utf-8")
        for attempt in range(self.retries):
            req = urllib.request.Request(self.base + name, data=body, method="POST", headers={
                "apikey": self._key, "Authorization": "Bearer " + self._key,
                "Content-Type": "application/json", "Accept": "application/json"})
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as r:
                    raw = r.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else None
            except urllib.error.HTTPError as e:
                err = UploadError(f"上傳失敗 HTTP {e.code}{_error_detail(e)}")
                if e.code != 429 and e.code < 500:
                    raise err from None
            except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
                err = UploadError(f"上傳連線失敗：{type(e).__name__}")
            if attempt + 1 < self.retries:
                time.sleep(2 ** attempt * 2)
        raise err

    def stock_ingest(self, run: str, store_code: str, rows: List[dict], force: bool = False) -> dict:
        res = self.rpc(RPC, {"p_run": run, "p_store_code": store_code, "p_rows": rows, "p_force": force})
        if not isinstance(res, dict):
            raise UploadError("上傳回應格式不正確")
        return res
