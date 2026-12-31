"""人工檢查用（輸出放暫存，不進版控）。

  python check.py preview <輸出資料夾> 0002 0012 …   左邊 PDF 原圖、右邊產出的格子圖
  python check.py nangang                            和南港儲位更新對照表比對
"""
import json, os, sys
import openpyxl
import pymupdf
from PIL import Image, ImageDraw, ImageFont
import build

DATA = os.path.join(build.HERE, 'data')


def load(code):
    with open(os.path.join(DATA, code + '.json'), encoding='utf-8') as f:
        return json.load(f)


def preview(out_dir, codes):
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(DATA, '_stats.json'), encoding='utf-8') as f:
        stats = {s['storeCode']: s for s in json.load(f)}
    font = ImageFont.truetype('C:/Windows/Fonts/msjh.ttc', 14)
    folders = {n[:3]: n for n in os.listdir(build.SOURCE)}
    for code in codes:
        data = load(code)
        linked = {l['cell'] for l in data['links']}
        for i, (page, source) in enumerate(zip(data['pages'], stats[code]['sources'])):
            rel, no = source.rsplit(' p', 1)
            number, rel = rel.split('/', 1)
            src = pymupdf.open(os.path.join(build.SOURCE, folders[number], rel))[int(no) - 1]
            pix = src.get_pixmap(matrix=pymupdf.Matrix(1000 / src.rect.width, 1000 / src.rect.width))
            left = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
            img = Image.new('RGB', (2030, max(pix.height, page['h'])), 'white')
            img.paste(left, (0, 0))
            d, x = ImageDraw.Draw(img), 1030
            d.line([1015, 0, 1015, img.height], fill='red', width=4)
            for a, b, c, e in page['lines']:
                d.line([x + a, b, x + c, e], fill='#bbb')
            for n, a, b, c, e in page['cells']:
                d.rectangle([x + a, b, x + c, e], fill='#cfe6b8' if n in linked else None, outline='#396', width=2)
                d.text((x + (a + c) / 2, (b + e) / 2), n, fill='black', font=font, anchor='mm')
            for t, a, b in page['labels']:
                d.text((x + a, b), t, fill='blue', font=font, anchor='mm')
            img.save(os.path.join(out_dir, f'{code}_{i}.png'))
            print(code, i, source)


def nangang():
    path = os.path.join(build.ROOT, '盤點測試檔', '南港店儲位更新對照表_改用外盤號碼_20261228.xlsx')
    rows = openpyxl.load_workbook(path, data_only=True)['貨架號碼對照'].iter_rows(min_row=4, values_only=True)
    sheet = {str(r[0]): (str(r[1]), r[2], r[3], r[4]) for r in rows if r[0] and r[1]}
    data = load('0002')
    mine = {l['key']: l for l in data['links']}
    on_map = {c[0] for p in data['pages'] for c in p['cells']}
    with open(os.path.join(DATA, '_stats.json'), encoding='utf-8') as f:
        skipped = next(s for s in json.load(f) if s['storeCode'] == '0002')['skipped']
    same = 0
    for key in sorted(set(sheet) | set(mine)):
        a, b = sheet.get(key), mine.get(key)
        if a and b and a[0] == b['cell']:
            same += 1
            continue
        left = f'對照表 {a[0]}（{a[1]} {a[2]}/{a[3]}）' if a else '對照表沒有'
        right = f"本程式 {b['cell']}（{b['matched']}/{b['total']}）" if b else f"本程式不對（{skipped.get(key, '沒有有庫存的非排除品項')}）"
        print(key, left, right, '' if not a or a[0] in on_map else '對照表號碼不在圖上')
    print(f'對照表 {len(sheet)} 個代碼，本程式 {len(mine)} 個，兩邊相同 {same}')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    if sys.argv[1] == 'preview':
        preview(sys.argv[2], sys.argv[3:])
    else:
        nangang()
