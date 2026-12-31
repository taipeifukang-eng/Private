# -*- coding: utf-8 -*-
"""假連線、假上傳：不連 DPOS、不連 Supabase。"""
import io
import json
import os
import sys
import unittest
import urllib.error
from unittest import mock

_HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(_HERE, ".."))
import dpos  # noqa: E402
import locations  # noqa: E402
import main  # noqa: E402
import upload  # noqa: E402

FIXTURE = os.path.join(_HERE, "..", "..", "..", "tests", "fixtures", "inventory-rotation-locations.json")
DEV_URL = "https://mjpdfpxqttbhzeimmtqr.supabase.co"


class Locations(unittest.TestCase):
    def test_shared_cases(self):
        with open(FIXTURE, encoding="utf-8") as f:
            cases = json.load(f)
        for c in cases:
            self.assertEqual(locations.location_key(c["raw"]), c["key"], repr(c["raw"]))

    def test_product_code(self):
        self.assertEqual(locations.product_code(" 1234567 "), "01234567")
        self.assertEqual(locations.product_code("AB12"), "AB12")
        self.assertTrue(locations.is_excluded("01234567"))
        self.assertFalse(locations.is_excluded("10000001"))


class BuildRows(unittest.TestCase):
    def test_filter_merge_and_keys(self):
        rows = main.build_rows([
            ("10000001", " 甲 ", "盒", " 1018-3 ", 2),
            ("10000001", "甲", "盒", "", 3),
            ("97000001", "贈品", "個", "1001", 5),
            ("1000001", "補零後排除", "個", "1001", 5),
            ("20000001", "無庫存", "個", "1001", 0),
            ("20000002", "乙", None, None, 1),
        ])
        self.assertEqual(rows, [
            {"code": "10000001", "name": "甲", "unit": "盒",
             "locationRaw": "1018-3", "locationKey": "1018", "qty": 5},
            {"code": "20000002", "name": "乙", "unit": "",
             "locationRaw": "", "locationKey": "", "qty": 1},
        ])


class FakeCursor:
    def __init__(self, cn):
        self.cn = cn

    def execute(self, sql, *params):
        self.cn.executed.append((sql, params))

    def fetchall(self):
        return self.cn.rows

    def close(self):
        pass


class FakeCn:
    def __init__(self, rows):
        self.rows, self.executed, self.rollbacks = rows, [], 0

    def cursor(self):
        return FakeCursor(self)

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        pass


@unittest.skipUnless(os.path.isfile(dpos.DEFAULT_GUARD), "找不到 dpos_ro.py")
class Reader(unittest.TestCase):
    def reader(self, rows):
        rd = dpos.DposReader()
        rd._cn = FakeCn(rows)
        return rd

    def test_queries_pass_guard_and_rollback(self):
        rd = self.reader([("0002  ",)])
        cn = rd._cn
        self.assertEqual(rd.fetch_store_codes(), ["0002"])
        rd.fetch_stock("0002")
        self.assertEqual(cn.rollbacks, 2)
        self.assertEqual(cn.executed[1][1], ("0002",))
        for sql, _ in cn.executed:
            self.assertIn("NOLOCK", sql)
            self.assertIn("SELECT TOP ", sql)

    def test_limit_is_error(self):
        with self.assertRaises(dpos.TooManyRows):
            self.reader([("x",)] * dpos.MAX_STORES).fetch_store_codes()

    def test_guard_blocks_write(self):
        rd = self.reader([])
        cn = rd._cn
        with self.assertRaises(dpos.ReadOnlyViolation):
            rd._query("DELETE FROM Product", 10)
        self.assertEqual(cn.executed, [])

    def test_close_on_broken_connection_is_silent(self):
        class Broken(FakeCn):
            closed = False

            def rollback(self):
                raise RuntimeError("連線已中斷")

            def close(self):
                Broken.closed = True
                raise RuntimeError("連線已中斷")

        rd = self.reader([])
        rd._cn = Broken([])
        rd.close()
        self.assertIsNone(rd._cn)   # 下一店會重新連線
        self.assertTrue(Broken.closed)

    def test_missing_guard(self):
        with self.assertRaises(FileNotFoundError):
            dpos.DposReader(guard_path=os.path.join(_HERE, "nope.py"))


class FakeReader:
    def __init__(self, data):
        self.data = data

    def fetch_store_codes(self):
        return list(self.data)

    def fetch_stock(self, code):
        v = self.data.get(code, [])
        if isinstance(v, Exception):
            raise v
        return v

    def close(self):
        pass


class FakeSb:
    def __init__(self, results=None):
        self.results, self.calls = results or {}, []

    def stock_ingest(self, run, code, rows, force=False):
        self.calls.append((run, code, len(rows), force))
        r = self.results.get(code, {"inserted": len(rows), "updated": 0, "deleted": 0})
        if isinstance(r, Exception):
            raise r
        return r


ROW = [("10000001", "甲", "盒", "1001", 1)]


class Sync(unittest.TestCase):
    def test_one_failure_does_not_stop_others(self):
        sb = FakeSb({"A": upload.UploadError("x"), "B": {"skipped": True}})
        rd = FakeReader({"A": ROW, "B": ROW, "C": RuntimeError("db"), "D": [], "E": ROW})
        with self.assertLogs(main.log, "INFO") as logs:
            self.assertEqual(main.sync(rd, sb), 1)
        self.assertEqual([c[1] for c in sb.calls], ["A", "B", "E"])   # 空清單不上傳
        self.assertEqual(len({c[0] for c in sb.calls}), 1)            # 同一輪共用 run
        text = "\n".join(logs.output)
        self.assertIn("失敗門市：A, C", text)
        self.assertIn("菁英網沒有的門市 1 店", text)

    def test_dry_run_and_single_store(self):
        with self.assertLogs(main.log, "INFO") as logs:
            self.assertEqual(main.sync(FakeReader({"A": ROW}), None), 0)
        self.assertIn("A: 1 筆", "\n".join(logs.output))
        sb = FakeSb()
        with self.assertLogs(main.log, "INFO"):
            self.assertEqual(main.sync(FakeReader({"A": ROW, "B": ROW}), sb, store="B", force=True), 0)
            self.assertEqual(main.sync(FakeReader({}), sb, store="Z"), 1)
        self.assertEqual([(c[1], c[3]) for c in sb.calls], [("B", True)])


class Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class Upload(unittest.TestCase):
    def test_production_needs_flag(self):
        with self.assertRaises(upload.UploadError):
            upload.Supabase("https://other.supabase.co", "K")
        upload.Supabase("https://other.supabase.co", "K", allow_production=True)
        upload.Supabase(DEV_URL, "K")

    def test_request_shape(self):
        seen = {}

        def fake(req, timeout=None):
            seen["url"], seen["body"] = req.full_url, json.loads(req.data)
            return Resp(b'{"rows":1}')
        with mock.patch("urllib.request.urlopen", fake):
            upload.Supabase(DEV_URL, "K").stock_ingest("r", "0002", [{"qty": 1}])
        self.assertEqual(seen["url"], DEV_URL + "/rest/v1/rpc/workspace_inv_rotation_stock_ingest")
        self.assertEqual(seen["body"], {"p_run": "r", "p_store_code": "0002", "p_rows": [{"qty": 1}], "p_force": False})

    def test_error_message_keeps_only_coded_text(self):
        for body, expected, hidden in (
            ('{"message":"invalid|筆數過少"}', "筆數過少", None),
            ('{"message":"secret-body"}', "HTTP 400", "secret-body"),
        ):
            def fake(req, timeout=None):
                raise urllib.error.HTTPError(req.full_url, 400, "x", {}, io.BytesIO(body.encode("utf-8")))
            with mock.patch("urllib.request.urlopen", fake):
                with self.assertRaises(upload.UploadError) as c:
                    upload.Supabase(DEV_URL, "SECRETKEY").stock_ingest("r", "0002", [])
            self.assertIn(expected, str(c.exception))
            self.assertNotIn("SECRETKEY", str(c.exception))
            if hidden:
                self.assertNotIn(hidden, str(c.exception))

    def test_5xx_retries(self):
        calls = []

        def fake(req, timeout=None):
            calls.append(1)
            raise urllib.error.HTTPError(req.full_url, 503, "x", {}, io.BytesIO(b""))
        with mock.patch("urllib.request.urlopen", fake), mock.patch("time.sleep"):
            with self.assertRaises(upload.UploadError):
                upload.Supabase(DEV_URL, "K").stock_ingest("r", "0002", [])
        self.assertEqual(len(calls), 3)


if __name__ == "__main__":
    unittest.main()
