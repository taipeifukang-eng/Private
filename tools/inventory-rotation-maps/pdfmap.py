"""從外盤公司的平面圖 PDF 取出貨架格子，並讀同資料夾的商品儲位表。"""
import collections, glob, math, os, re, sys, unicodedata
import openpyxl
import pymupdf

sys.path.append(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'inventory-rotation-sync'))
from locations import product_code

MIN_TABLE_ITEMS = 300  # 商品表超過這個筆數才算完整的一次大盤
# 圖上只保留這些固定設施的字樣（白名單，避免把底稿上的人名帶出來）
LABEL = re.compile(r'門|入口|出口|收銀|櫃|藥|冰箱|廁|洗手|倉|梯|辦公|調劑|諮詢|奶粉|尿|保健|醫材|美妝|開架|端架|花車|中島|層架|騎樓|落地|電')


def file_date(rel):
    """從路徑取大盤日期（民國或西元）。"""
    m = re.search(r'(11[45])\.(\d\d)\.(\d\d)', rel)
    if m:
        return f'{int(m[1]) + 1911}-{m[2]}-{m[3]}'
    name = os.path.basename(rel)
    year = 2025 if '114年' in rel else 2026 if '115年' in rel else None
    m = re.search(r'(202[56])[-_.年]?(\d{1,2})[-_.]?(\d{1,2})', name)
    if m:
        return f'{m[1]}-{int(m[2]):02d}-{int(m[3]):02d}'
    m = re.search(r'_(\d\d)_(\d\d)_', name)
    if m and year:
        return f'{year}-{m[1]}-{m[2]}'
    return f'{year or 2025}-??'


def read_table(path):
    """回傳 {品號: {貨架號碼}}；沒有貨架欄回傳 None。"""
    rows = openpyxl.load_workbook(path, data_only=True).worksheets[0].iter_rows(values_only=True)
    head = [str(x) for x in next(rows)]
    if '貨架' not in head or '貨號' not in head:
        return None
    a, b = head.index('貨號'), head.index('貨架')
    stock_file = '棚板' in head  # 外盤 Stock 明細檔含倉庫貨架，只取賣場（1 開頭）
    table = collections.defaultdict(set)
    for row in rows:
        if row[a] and row[b]:
            for shelf in re.findall(r'\d{3,5}', str(row[b])):
                if not stock_file or shelf[0] == '1':
                    table[product_code(int(row[a]) if isinstance(row[a], float) else row[a])].add(shelf)
    return dict(table)


def tables(folder):
    """{日期: 商品表}，只留超過門檻的。"""
    out = {}
    files = glob.glob(os.path.join(folder, '**', '*.xlsx'), recursive=True)
    for path in sorted(files):
        name = os.path.basename(path)
        if '平面圖' in name or '心玄' in name or name.startswith('~$'):
            continue
        table = read_table(path)
        if table and len(table) > MIN_TABLE_ITEMS:
            rel = os.path.relpath(path, folder).replace('\\', '/')
            out.setdefault(file_date(rel), {}).update(table)
    return out


def pick_pdfs(store, folder):
    """挑要用的平面圖（相對門市資料夾的路徑）。"""
    files = sorted(
        os.path.relpath(p, folder).replace('\\', '/')
        for p in glob.glob(os.path.join(folder, '**', '*.[pP][dD][fF]'), recursive=True))

    def has(word):
        return [f for f in files if word in f]
    special = {'023': '修正版', '022': '115.08.12', '008': '工作底稿_2026'}  # 其他檔是掃描或沒有號碼
    if store in special:
        return has(special[store])
    latest = ([f for f in files if re.search(r'(^|/)115(年|\.09|\.08)', f)]
              or [f for f in files if re.search(r'(^|/)115\.', f)]
              or [f for f in files if '修正' not in f])
    return sorted(latest, key=lambda f: ('上層' in f or '2樓' in f, f))


def segments(page):
    """頁面上的水平線、垂直線。"""
    hs, vs = [], []

    def line(x0, y0, x1, y1):
        if abs(y0 - y1) < 1.5 and abs(x0 - x1) > 3:
            hs.append((min(x0, x1), max(x0, x1), (y0 + y1) / 2))
        elif abs(x0 - x1) < 1.5 and abs(y0 - y1) > 3:
            vs.append((min(y0, y1), max(y0, y1), (x0 + x1) / 2))
    for d in page.get_drawings():
        for item in d['items']:
            if item[0] == 'l':
                line(item[1].x, item[1].y, item[2].x, item[2].y)
            elif item[0] in ('re', 'qu'):
                r = item[1] if item[0] == 're' else item[1].rect
                if r.width < 3.2 or r.height < 3.2:  # 細長方塊當線
                    cx, cy = (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2
                    line(r.x0, cy, r.x1, cy) if r.width > r.height else line(cx, r.y0, cx, r.y1)
                elif 's' in d['type'] or (d.get('fill') and min(d['fill']) < .97):
                    line(r.x0, r.y0, r.x1, r.y0)
                    line(r.x0, r.y1, r.x1, r.y1)
                    line(r.x0, r.y0, r.x0, r.y1)
                    line(r.x1, r.y0, r.x1, r.y1)
    return hs, vs


def box_around(hs, vs, x, y):
    """包住 (x, y) 的最近四條線。"""
    t = 2.5
    left = max((v[2] for v in vs if v[2] < x and v[0] - t <= y <= v[1] + t), default=None)
    right = min((v[2] for v in vs if v[2] > x and v[0] - t <= y <= v[1] + t), default=None)
    top = max((h[2] for h in hs if h[2] < y and h[0] - t <= x <= h[1] + t), default=None)
    bottom = min((h[2] for h in hs if h[2] > y and h[0] - t <= x <= h[1] + t), default=None)
    return None if None in (left, right, top, bottom) else (left, top, right, bottom)


def extract(page):
    """單頁 → {cells:[[號碼,x0,y0,x1,y1]], labels, h, v}（PDF 座標）。"""
    hs, vs = segments(page)
    width, height = page.rect.width, page.rect.height
    labels, ranges, singles = [], [], []
    for w in page.get_text('words'):
        x, y = (w[0] + w[2]) / 2, (w[1] + w[3]) / 2
        text = unicodedata.normalize('NFKC', w[4]).strip()  # 有些 PDF 用部首字元
        if re.fullmatch(r'\D*(?:1\d{3}){2,3}', text):  # 兩三個號碼黏在一起
            numbers = re.findall(r'\d{4}', text)
        else:
            numbers = re.findall(r'(?<!\d)\d{4}(?!\d)', text)
        if not numbers:
            if len(text) <= 8 and LABEL.search(text) and not re.search(r'藥局|平面圖|店$|\d', text):
                labels.append([text, x, y])
            continue
        m = re.search(r'(\d{4})\D{1,3}(\d{4})', text)
        if m and 0 < int(m[2]) - int(m[1]) < 100:
            ranges.append((w, int(m[1]), int(m[2])))
            continue
        for i, n in enumerate(numbers):
            singles.append((n, w[0] + (w[2] - w[0]) * (i + .5) / len(numbers), y, w))

    groups = {}  # 格子 → [(號碼們, x, y, 是否範圍寫法)]

    def put(numbers, x, y, w, is_range=False):
        box = box_around(hs, vs, x, y)
        too_big = False
        if box and not is_range:
            bw, bh = box[2] - box[0], box[3] - box[1]
            area = bw * bh / (width * height)
            if numbers[0][0] == '1':
                too_big = area > .05
            else:
                too_big = bw > .3 * width or bh > .3 * height or area > .012
        if not box or too_big:  # 找不到合理的框，用字的大小畫一格
            h = (w[3] - w[1]) * .6
            half = max(9, (w[2] - w[0]) / 2)
            box = (x - half, y - h, x + half, y + h)
        groups.setdefault(tuple(round(q, 1) for q in box), []).append((numbers, x, y, is_range))

    for n, x, y, w in singles:
        put([n], x, y, w)
    have = {s[0] for s in singles}
    for w, first, last in ranges:
        numbers = [str(n) for n in range(first, last + 1) if str(n) not in have]
        if numbers and numbers[0][0] == '1' and len(numbers) <= 40:
            put(numbers, (w[0] + w[2]) / 2, (w[1] + w[3]) / 2, w, True)

    cells = []
    for box, items in groups.items():
        x0, y0, x1, y1 = box
        if len(items) == 1 and not items[0][3]:
            cells.append([items[0][0][0], *box])
        elif any(i[3] for i in items):  # 範圍寫法：在框內排成格狀
            numbers = [n for i in items for n in i[0]]
            bw, bh = x1 - x0, y1 - y0
            cols = max(1, min(len(numbers), round(math.sqrt(len(numbers) * bw / max(bh, 1) / 1.6))))
            rows = math.ceil(len(numbers) / cols)
            for i, n in enumerate(numbers):
                c, r = i % cols, i // cols
                cells.append([n, x0 + c * bw / cols, y0 + r * bh / rows,
                              x0 + (c + 1) * bw / cols, y0 + (r + 1) * bh / rows])
        else:  # 同一框多個號碼：沿分布方向切開
            spread_x = max(i[1] for i in items) - min(i[1] for i in items)
            spread_y = max(i[2] for i in items) - min(i[2] for i in items)
            axis = 1 if spread_x >= spread_y else 2
            items.sort(key=lambda i: i[axis])
            edges = [box[axis - 1]]
            edges += [(a[axis] + b[axis]) / 2 for a, b in zip(items, items[1:])]
            edges.append(box[axis + 1])
            for k, item in enumerate(items):
                part = list(box)
                part[axis - 1], part[axis + 1] = edges[k], edges[k + 1]
                cells.append([item[0][0], *part])
    return {'cells': cells, 'labels': labels, 'h': hs, 'v': vs}


def store_pages(store, folder):
    """挑好的 PDF 中有賣場號碼（1 開頭）的頁面。"""
    for rel in pick_pdfs(store, folder):
        for index, page in enumerate(pymupdf.open(os.path.join(folder, rel))):
            data = extract(page)
            if any(c[0][0] == '1' for c in data['cells']):
                yield rel, index, data
