"""產出輪盤儲位圖資料 data/<店號>.json 與統計 data/_stats.json。

  python build.py                 重新唯讀查 DPOS 後產出
  python build.py --use-cache     沿用上次查到的庫存（放在系統暫存資料夾）
"""
import argparse, collections, importlib.util, json, os, re, sys, tempfile
import pdfmap
from locations import is_excluded, location_key, product_code  # 與每日同步共用（pdfmap 已加路徑）

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SOURCE = os.path.join(ROOT, '盤點測試檔', '平面儲位圖(外盤公司)', '平面儲位圖(外盤公司)')
GUARD = os.environ.get('DPOS_GUARD') or os.path.join(
    os.path.dirname(ROOT), '富康門市工具系統', 'docs', 'dpos-db', 'tools', 'dpos_ro.py')
CACHE = os.path.join(tempfile.gettempdir(), 'fukang-inventory-rotation-maps', 'stock.json')
# 列入輪盤的門市（施工規格第 1 節）
IN_SCOPE = ('0002 0003 0004 0005B 0007 0008 0009B 0010 0012 0014 0015B 0017 0018 0019 0020 0021 0022B '
            '0023B 0024B 0025 0026B 0027 0028B 0029B 0030 0031B 0032 0033B 0034 0035 0036 0037B 0038 0039 '
            '0040 0041B 0042 0043 0044B 0045 0047 0048 0050 0051 0052 0053').split()
ROW_LIMIT = 20000

def fetch_stock(codes):
    """唯讀查各店有庫存商品的儲位1：{店號: [[品號, 儲位1]]}。"""
    spec = importlib.util.spec_from_file_location('dpos_ro', GUARD)
    if not spec or not os.path.isfile(GUARD):
        sys.exit(f'找不到唯讀防護工具：{GUARD}')
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    import pyodbc
    cn = pyodbc.connect(guard.conn_str(), autocommit=False, timeout=20)
    out = {}
    try:
        cn.timeout = 120
        cur = cn.cursor()
        cur.execute('SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED; SET LOCK_TIMEOUT 5000;')
        for code in codes:
            if not re.fullmatch(r'\d{4}B?', code):
                sys.exit(f'店號格式不對：{code}')
            sql = (f"SELECT TOP {ROW_LIMIT} p.ID, pd.StockPosition1 FROM Domain d WITH (NOLOCK) "
                   "JOIN Product_Detail pd WITH (NOLOCK) ON pd.Domain_Guid = d.Guid "
                   "JOIN Product p WITH (NOLOCK) ON p.Guid = pd.Product_Guid "
                   f"WHERE d.ID = N'{code}' AND d.State & 128 = 0 AND pd.Stock_Qty > 0")
            guard.check(sql)
            rows = cur.execute(sql).fetchall()
            if not rows or len(rows) >= ROW_LIMIT:
                sys.exit(f'{code} 查到 {len(rows)} 筆，不合理，停止')
            out[code] = [[r[0], r[1]] for r in rows]
            print('DPOS', code, len(rows), flush=True)
    finally:
        try:
            cn.rollback()
        finally:
            cn.close()
    return out


def normalize(data, door):
    """裁掉空白、寬度定為 1000、門口轉到下方。"""
    cells = data['cells']
    x0 = min(c[1] for c in cells) - 8
    x1 = max(c[3] for c in cells) + 8
    y0 = min(c[2] for c in cells) - 8
    y1 = max(c[4] for c in cells) + 8
    f = 1000 / (x1 - x0)
    w, h = 1000, (y1 - y0) * f
    turn = {'上': (lambda x, y: (w - x, h - y), w, h),
            '右': (lambda x, y: (h - y, x), h, w),
            '左': (lambda x, y: (y, w - x), h, w)}.get(door, (lambda x, y: (x, y), w, h))
    rotate, tw, th = turn
    g = 1000 / tw

    def point(x, y):
        a, b = rotate((x - x0) * f, (y - y0) * f)
        return round(a * g), round(b * g)

    def rect(a, b, c, d):
        (p, q), (r, s) = point(a, b), point(c, d)
        return [min(p, r), min(q, s), max(p, r), max(q, s)]

    lines = {tuple(rect(max(a, x0), c, min(b, x1), c)) for a, b, c in data['h'] if y0 <= c <= y1 and b > x0 and a < x1}
    lines |= {tuple(rect(c, max(a, y0), c, min(b, y1))) for a, b, c in data['v'] if x0 <= c <= x1 and b > y0 and a < y1}
    return {
        'h': round(th * g),
        'cells': sorted([c[0], *rect(*c[1:])] for c in cells),
        'labels': [[t, *point(x, y)] for t, x, y in data['labels'] if x0 <= x <= x1 and y0 <= y <= y1],
        'lines': sorted(map(list, lines)),
    }


def page_title(rel):
    for word, title in (('上層', '上層與抽屜'), ('2樓', '2 樓賣場'), ('倉庫', '倉庫')):
        if word in rel:
            return title
    return '賣場'


def make_links(items, table, on_map):
    """items: [(品號, 儲位代碼)] → (links, 代碼→未採用原因)。"""
    by_key = collections.defaultdict(list)
    for code, key in items:
        if key:
            by_key[key].append(code)
    links, skipped = [], {}
    for key, codes in sorted(by_key.items()):
        votes = collections.Counter()
        total = 0
        for code in codes:
            shelves = table.get(code)
            if shelves:
                total += 1
                votes.update(shelves)
        if not total:
            skipped[key] = '商品表沒有這些商品'
            continue
        cell = max(votes, key=lambda s: (votes[s], s == key, -int(s)))
        if cell in on_map and votes[cell] >= 3 and votes[cell] / total >= .5:
            links.append({'key': key, 'cell': cell, 'matched': votes[cell], 'total': total})
        elif key in on_map and votes[key] >= 1:
            links.append({'key': key, 'cell': key, 'matched': votes[key], 'total': total})
        else:
            skipped[key] = '最多票的貨架不在圖上' if cell not in on_map else '吻合太少'
    return links, skipped


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--use-cache', action='store_true')
    args = ap.parse_args()
    folders = {}
    for name in sorted(os.listdir(SOURCE)):
        number = name[:3]
        code = next((c for c in IN_SCOPE if c[:4] == '0' + number), None)
        if code:
            folders[number] = (code, name)
        else:
            print('不列入輪盤，略過', number)
    if args.use_cache:
        with open(CACHE, encoding='utf-8') as f:
            stock = json.load(f)
    else:
        stock = fetch_stock([c for c, _ in folders.values()])
        os.makedirs(os.path.dirname(CACHE), exist_ok=True)
        with open(CACHE, 'w', encoding='utf-8') as f:
            json.dump(stock, f, ensure_ascii=False)
    with open(os.path.join(HERE, 'door.json'), encoding='utf-8') as f:
        doors = json.load(f)
    out_dir = os.path.join(HERE, 'data')
    os.makedirs(out_dir, exist_ok=True)
    stats = []
    for number, (code, name) in folders.items():
        folder = os.path.join(SOURCE, name)
        found = list(pdfmap.store_pages(number, folder))
        if not found:
            stats.append({'storeCode': code, 'error': '沒有可用的平面圖'})
            continue
        map_year = 2026 if '115' in found[0][0] else 2025
        all_tables = pdfmap.tables(folder)
        same_year = [d for d in all_tables if d.startswith(str(map_year))]
        table_date = max(same_year or all_tables)
        titles = [page_title(rel) for rel, _, _ in found]
        pages, seen = [], collections.Counter()
        for title, (rel, index, data) in zip(titles, found):
            seen[title] += 1
            if titles.count(title) > 1:
                title = f'{title} {seen[title]}'
            pages.append({'title': title, **normalize(data, doors.get(number))})
        on_map = {c[0] for p in pages for c in p['cells']}
        items = [(product_code(p), location_key(loc)) for p, loc in stock[code]]
        items = [(p, k) for p, k in items if not is_excluded(p)]
        links, skipped = make_links(items, all_tables[table_date], on_map)
        linked = {l['key'] for l in links}
        result = {'storeCode': code, 'mapYear': map_year, 'tableDate': table_date, 'pages': pages, 'links': links}
        with open(os.path.join(out_dir, code + '.json'), 'w', encoding='utf-8', newline='\n') as f:
            json.dump(result, f, ensure_ascii=False, separators=(',', ':'))
            f.write('\n')
        with_location = sum(1 for _, k in items if k)
        covered = sum(1 for _, k in items if k in linked)
        stats.append({
            'storeCode': code, 'mapYear': map_year, 'tableDate': table_date,
            'yearDiffers': not table_date.startswith(str(map_year)),
            'sources': [f'{number}/{rel} p{index + 1}' for rel, index, _ in found],
            'cells': sum(len(p['cells']) for p in pages),
            'keys': len({k for _, k in items if k}), 'linked': len(linked),
            'items': len(items), 'withLocation': with_location, 'covered': covered,
            'skipped': skipped,
        })
        s = stats[-1]
        print(f"{code} 圖{map_year} 表{table_date} 頁{len(pages)} 格{s['cells']} "
              f"代碼{s['keys']} 對到{s['linked']} 品項涵蓋{covered * 100 // max(1, len(items))}%"
              + (' [圖表年度不同]' if s['yearDiffers'] else ''))
    with open(os.path.join(out_dir, '_stats.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(stats, f, ensure_ascii=False, indent=1)
    done = [s for s in stats if 'keys' in s]
    print(f"合計 {len(done)} 店，代碼 {sum(s['keys'] for s in done)}，對到 {sum(s['linked'] for s in done)}，"
          f"品項 {sum(s['items'] for s in done)}，涵蓋 {sum(s['covered'] for s in done)}")


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
