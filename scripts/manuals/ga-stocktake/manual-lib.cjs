'use strict';
// 三份手冊共用：HTML 外框與樣式、步驟／圖片／提示框元件、權限設定一節。純字串組裝，不用任何外部資源（無 CDN、無外部字型）。
const fs = require('node:fs');
const path = require('node:path');

const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const CSS = `
:root{--bg:#f6f5f0;--card:#fff;--ink:#23291f;--muted:#5d655a;--accent:#4a6a3a;--accent-d:#34502a;--line:#dcdfd3;--red:#e11d48;--tip:#eef4e8;--warn:#fdf2d9;--bad:#fbe7ea}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.75 "Microsoft JhengHei","PingFang TC","Noto Sans TC",system-ui,sans-serif;-webkit-text-size-adjust:100%}
.wrap{max-width:980px;margin:0 auto;padding:20px 16px 64px}
header.cover{background:var(--accent);color:#fff;border-radius:14px;padding:28px 24px;margin-bottom:18px}
header.cover h1{margin:0 0 6px;font-size:1.7rem;line-height:1.3}
header.cover p{margin:4px 0;opacity:.95}
header.cover .meta{font-size:.88rem;opacity:.85}
nav.toc{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 20px;margin-bottom:22px}
nav.toc h2{margin:0 0 6px;font-size:1.05rem}
nav.toc ol{margin:0;padding-left:1.4em;columns:2;column-gap:28px}
nav.toc li{break-inside:avoid;padding:1px 0}
nav.toc a{color:var(--accent-d);text-decoration:none}
nav.toc a:hover{text-decoration:underline}
section.chapter{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px 22px;margin:0 0 20px}
section.chapter>h2{margin:0 0 4px;font-size:1.3rem;color:var(--accent-d);border-bottom:2px solid var(--accent);padding-bottom:6px}
section.chapter>h2 .no{display:inline-block;background:var(--accent);color:#fff;border-radius:6px;min-width:1.9em;text-align:center;margin-right:8px;font-size:1rem;padding:0 6px}
.lead{color:var(--muted);margin:8px 0 12px}
ol.steps{list-style:none;counter-reset:step;margin:14px 0 0;padding:0}
ol.steps>li{counter-increment:step;position:relative;margin:0 0 20px;padding:0 0 0 46px}
ol.steps>li::before{content:counter(step);position:absolute;left:0;top:1px;width:32px;height:32px;border-radius:50%;background:var(--accent);color:#fff;font-weight:700;text-align:center;line-height:32px}
ol.steps>li>.t{font-weight:700;margin:0 0 4px}
ol.steps>li p{margin:4px 0}
ol.steps>li ul{margin:4px 0;padding-left:1.3em}
figure{margin:10px 0 4px;padding:0}
figure img{display:block;max-width:100%;height:auto;border:1px solid var(--line);border-radius:8px;box-shadow:0 1px 6px rgba(0,0,0,.08);background:#fff}
figure figcaption{font-size:.88rem;color:var(--muted);margin-top:5px}
figure.phone img{max-width:300px;margin:0 auto}
.phones{display:flex;flex-wrap:wrap;gap:14px;justify-content:flex-start;margin:10px 0}
.phones figure{flex:1 1 200px;max-width:260px;margin:0}
.phones figure img{max-width:100%}
.box{border-radius:10px;padding:10px 14px;margin:10px 0;font-size:.95rem}
.box.tip{background:var(--tip);border:1px solid #cfdcc4}
.box.warn{background:var(--warn);border:1px solid #ecd9a0}
.box.bad{background:var(--bad);border:1px solid #f0c2ca}
.box b.k{display:inline-block;margin-right:.4em}
table.t{border-collapse:collapse;width:100%;margin:10px 0;font-size:.93rem}
table.t th,table.t td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}
table.t th{background:#eef0e6}
table.t td.code{font-family:Consolas,"Courier New",monospace;font-size:.85rem;word-break:break-all}
.tablewrap{overflow-x:auto}
code,.mono{font-family:Consolas,"Courier New",monospace;font-size:.88em;background:#f0f1ea;padding:1px 5px;border-radius:4px}
.legend{font-size:.88rem;color:var(--muted)}
.legend .dot{display:inline-block;background:var(--red);color:#fff;border-radius:50%;width:1.4em;height:1.4em;text-align:center;line-height:1.4em;font-weight:700;font-size:.85em}
footer.end{color:var(--muted);font-size:.85rem;text-align:center;margin-top:24px}
a{color:var(--accent-d)}
@media (max-width:640px){
  body{font-size:16px}
  .wrap{padding:12px 10px 48px}
  header.cover{padding:20px 16px}
  header.cover h1{font-size:1.4rem}
  nav.toc ol{columns:1}
  section.chapter{padding:14px 13px}
  ol.steps>li{padding-left:40px}
}
@page{size:A4;margin:16mm 12mm 16mm}
@media print{
  body{background:#fff;font-size:10.5pt;line-height:1.6}
  .wrap{max-width:none;padding:0}
  header.cover{border-radius:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  section.chapter{border:none;border-radius:0;padding:0;margin:0 0 14px}
  section.chapter.pb{break-before:page}
  section.chapter>h2,section.chapter>.lead{break-after:avoid;margin-top:6px}
  section.chapter>h2+.lead{margin-top:8px}
  table.t th:nth-child(1){width:14%}
  table.t th:nth-child(2){width:36%}
  table.t td.code{font-size:.78rem;word-break:normal;overflow-wrap:anywhere}
  ol.steps>li{break-inside:avoid}
  figure,.box,table.t tr{break-inside:avoid}
  figure img{box-shadow:none}
  nav.toc{break-inside:avoid;border-radius:0}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  a{color:inherit;text-decoration:none}
}
`;

/** 步驟：{ t: 標題, html: 說明(HTML), img: 'shots/xx.png' 或陣列, cap: 圖說, phone: 手機圖 } */
function step(s) {
  const imgs = [].concat(s.img || []);
  const fig = imgs.length === 0 ? '' : imgs.length === 1
    ? `<figure class="${s.phone ? 'phone' : ''}"><img src="${imgs[0]}" alt="${esc(s.cap || s.t || '')}"/>${s.cap ? `<figcaption>${s.cap}</figcaption>` : ''}</figure>`
    : `<div class="phones">${imgs.map((i, n) => `<figure><img src="${i}" alt="${esc(s.t || '')}"/>${s.caps && s.caps[n] ? `<figcaption>${s.caps[n]}</figcaption>` : ''}</figure>`).join('')}</div>`;
  return `<li>${s.t ? `<div class="t">${s.t}</div>` : ''}${s.html || ''}${fig}${(s.boxes || []).join('')}</li>`;
}
const box = (kind, html, label) => `<div class="box ${kind}"><b class="k">${label || { tip: '小提醒', warn: '注意', bad: '不要這樣做' }[kind]}</b>${html}</div>`;
const tip = (h) => box('tip', h);
const warn = (h) => box('warn', h);
const bad = (h) => box('bad', h);

function chapter(no, id, title, lead, steps, extraHtml = '', pb = false) {
  return `<section class="chapter${pb ? ' pb' : ''}" id="${id}"><h2><span class="no">${no}</span>${title}</h2>${lead ? `<p class="lead">${lead}</p>` : ''}${steps && steps.length ? `<ol class="steps">${steps.map(step).join('')}</ol>` : ''}${extraHtml}</section>`;
}

// ---------------------------------------------------------------- 權限設定一節
const P = (c) => `<code>general_affairs.${c}</code>`;
const ROLE_ROWS = {
  ga: {
    role: '總務（總務人員）',
    perms: [
      ['service_center.access', '進入總務服務中心（總開關）'],
      ['item_master.view', '看商品主檔（管理分類、品類、品號）'],
      ['item_master.manage', '維護商品主檔'],
      ['property.manage', '期初建檔、建檔確認、改列帳／列管判斷'],
      ['property.view', '看財產目錄、匯出 Excel'],
      ['stocktake.manage', '建立盤點計畫、結束初盤進入複盤、複盤、送審、取消、列印盤點表'],
      ['stocktake.view', '看盤點計畫與差異報告、匯出差異報告'],
      ['handover.manage', '建立店長交接單、人員設備交接單、簽名登記、結案、取消、管理總務暫管清單（整份轉給新人）；也包含查看'],
      ['equipment.view', '看設備資料（盤點、貼標頁面要用）'],
      ['equipment.manage', '改設備資料、處理報廢與補建卡（盤點後續要用）'],
    ],
  },
  hr: {
    role: '人資主管',
    perms: [
      ['stocktake.approve', '核准或駁回盤點差異報告、匯出差異報告（核准權限只給人資主管，總務不勾）'],
      ['custody.view', '在人員異動、離職畫面看到「保管設備」提醒'],
      ['handover.view', '只能看：店長交接單、人員設備交接單、總務暫管清單（進度、內容、列印）。不能建單、簽名登記、結案、取消，也不能把暫管清單轉給新人'],
    ],
    extra: [['employee.promotion.batch', '人員異動管理的「批次輸入異動」頁（不是 general_affairs. 開頭；人資主管通常已經有，沒有才補勾）']],
  },
  store: {
    role: '店長',
    perms: [
      ['service_center.access', '進入總務服務中心（總開關）'],
      ['stocktake.count', '用手機初盤（掃描初盤）'],
      ['handover.sign', '店長交接單的點收與電子簽名'],
    ],
  },
  acct: {
    role: '會計',
    perms: [['property.view', '只看財產目錄與匯出（不能改）']],
  },
};

function permTable(keys) {
  const rows = [];
  for (const k of keys) {
    const r = ROLE_ROWS[k];
    r.perms.forEach((p, i) => rows.push(`<tr>${i === 0 ? `<td rowspan="${r.perms.length + (r.extra ? r.extra.length : 0)}"><b>${r.role}</b></td>` : ''}<td class="code">${P(p[0])}</td><td>${p[1]}</td></tr>`));
    (r.extra || []).forEach((p) => rows.push(`<tr><td class="code"><code>${p[0]}</code></td><td>${p[1]}</td></tr>`));
  }
  return `<div class="tablewrap"><table class="t"><thead><tr><th>要勾給誰</th><th>權限代碼</th><th>用途</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

/** 「正式區上線時的權限設定」：keys = ['ga','hr','store','acct'] 的子集；mainRole 決定前言與注意事項。 */
function permChapter(no, keys, who) {
  const stepsHtml = `<ol class="steps">${[
    { t: '打開「角色權限管理」', html: '<p>用有管理權限的帳號登入正式網站，從全站選單進入<b>「角色權限管理」</b>（權限勾選頁）。</p>' },
    { t: '選到對應的角色', html: `<p>正式區的角色代碼和名稱可能和這份手冊不同，請用<b>職務名稱</b>對照：${who}。如果還沒有對應的角色，先在同一頁新增角色，再把人加進去。</p>` },
    { t: '勾選下表的權限', html: '<p>勾選「顯示權限代碼」可以用代碼對照。權限代碼完整名稱都是 <code>general_affairs.</code> 開頭（下表已列出完整代碼）。</p>' },
    { t: '檢視變更並儲存', html: '<p>按「檢視變更並儲存」，確認清單只有你要勾的項目後再送出。勾好後請該角色的同仁重新整理網頁或重新登入。</p>' },
  ].map(step).join('')}</ol>`;
  const notes = [];
  if (keys.includes('ga')) notes.push(warn('<b>總務不能核准盤點。</b>盤點差異報告的核准（<code>stocktake.approve</code>）只勾給人資主管，總務角色不要勾；系統會擋，也能避免「自己盤、自己核准」。'));
  if (keys.includes('hr')) notes.push(warn('<b>人資主管勾的是 <code>handover.view</code>（只看），不要勾 <code>handover.manage</code>。</b>勾 view 就能進「人員設備交接單」「總務暫管清單」查看內容、進度與列印，但看不到「建立交接單」「簽名」「結案」「取消」「整份轉給新人」這些按鈕，系統也不接受這些動作。建單與結案由總務（<code>handover.manage</code>）負責。如果人資原本是靠 <code>handover.manage</code> 進這兩頁，請改勾 <code>handover.view</code>。'));
  if (keys.includes('store')) notes.push(tip('店長用的是<b>門市名單身分</b>（店長、督導、區經理）；名單身分要勾 <code>service_center.access</code> 才看得到總務服務中心。正式區預設都不勾，勾好前店長進不來。'));
  notes.push(tip('這些權限在正式區<b>由你自己在權限勾選頁勾</b>；工程人員不會代勾。DEV（測試環境）已用示範角色驗證過同一份清單。'));
  return chapter(no, 'perm', '正式區上線時的權限設定', '上線前，在權限勾選頁把下面的權限勾給對應的角色。沒有勾的人，選單裡就不會看到那些功能。', null, stepsHtml + permTable(keys) + notes.join(''), true);
}

function page({ title, subtitle, meta, tocItems, body, mobileOnly }) {
  const toc = tocItems && tocItems.length ? `<nav class="toc" aria-label="目錄"><h2>目錄</h2><ol>${tocItems.map(([id, t]) => `<li><a href="#${id}">${t}</a></li>`).join('')}</ol></nav>` : '';
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body><div class="wrap">
<header class="cover"><h1>${esc(title)}</h1><p>${subtitle}</p><p class="meta">${meta}</p></header>
${toc}${body}
<footer class="end">${esc(title)}　·　截圖為測試環境的示範資料，人名、設備皆為虛構</footer>
</div></body></html>`;
}

function writeHtml(file, html) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, html);
  const missing = [];
  for (const m of html.matchAll(/src="(shots\/[^"]+)"/g)) if (!fs.existsSync(path.join(path.dirname(file), m[1]))) missing.push(m[1]);
  return missing;
}

module.exports = { esc, CSS, step, box, tip, warn, bad, chapter, permChapter, permTable, page, writeHtml, P };
