'use strict';
// 產生三份手冊 HTML 與 PDF：node scripts/manuals/ga-stocktake/build-manuals.cjs [--no-pdf]
const path = require('node:path');
const os = require('node:os');
const sharp = require('sharp');
const fs = require('node:fs');
const M = require('./manual-lib.cjs');
const { chapter, permChapter, tip, warn, bad, page, writeHtml } = M;
const OUT = path.resolve(__dirname, '..', '..', '..', 'docs', 'vue-workspace', 'manuals', 'ga-stocktake');
const legend = '<p class="legend">圖中的紅框與 <span class="dot">1</span> <span class="dot">2</span> 編號，對應文字裡的「①②」重點。</p>';
const META = '版本 2026-12-06　·　適用：新版總務服務中心（工作台）';

// ============================================================ 總務版
function ga() {
  const s = 'shots/';
  const ch = [];
  ch.push(chapter('0', 'start', '開始前先看', '這份手冊帶你把紙本財產資料建進系統，並完成第一次盤點與交接。',
    [
      { t: '整體流程', html: '<p>下載範本填寫 → 匯入（先預檢）→ 建檔確認 → 看財產目錄 → 列印貼標 → 建盤點計畫 → 店長手機初盤 → 複盤、送審 → 人資主管核准 → 處理盤虧與盤盈 → 店長交接單 → 人員設備交接與總務暫管清單。</p>' },
      { t: '本手冊的示範', html: '<p>每個流程只示範<b>一個例子</b>：門市用「示範中山店」，總部人員用「王建國（行政部）」。其他門市、部門、人員做法完全一樣，不再重複。截圖畫面上方有「測試區」字樣，資料都是虛構的。</p>' + legend },
      { t: '相關檔案', html: '<ul><li><a href="期初建檔填寫範本.xlsx">期初建檔填寫範本.xlsx</a>（空白範本，系統匯入頁也能下載同一份）</li><li><a href="期初建檔填寫說明.html">期初建檔填寫說明.html</a>（每個欄位怎麼填）</li><li><a href="期初建檔示範資料.xlsx">期初建檔示範資料.xlsx</a>（填好的示範，21 列、33 件）</li><li><a href="../hr/index.html">人資主管版手冊</a>、<a href="../store/index.html">店長手機初盤說明</a></li></ul>' },
    ]));
  ch.push(chapter('1', 'template', '下載範本與填寫', '資料要先整理成 Excel。系統只收 .xlsx，一列代表「一款設備」，同款多件用「數量」。', [
    { t: '到「期初建檔」，按「下載 Excel 範本」', html: '<p>左側選單：<b>商品與財產 → 期初建檔</b>。①按右上角「下載 Excel 範本」。②填好後再回來「選擇 Excel 檔」。</p>', img: s + '01-opening-page.png', cap: '期初建檔頁' },
    { t: '打開檔案，只填「填寫」分頁', html: '<p>檔案有 4 個分頁：<b>說明</b>（白話填寫說明）、<b>填寫</b>（要填的地方）、<b>代碼對照</b>（查品類、門市、單位、庫存位置代碼）、清單（隱藏，下拉選單用，請勿刪）。「填寫」第 2、3 列是範例，匯入時自動略過；<b>你的資料從第 4 列開始</b>。</p>', img: s + '02-template-sheet.png', cap: '示範資料「填寫」分頁（前 8 列）' },
    { t: '重點欄位', html: `<ul><li><b>名稱</b>、<b>取得日期</b>一定要填；表頭有「△」的欄位是「二擇一／三選一」。</li><li><b>放在哪裡</b>三選一：<b>門市代碼</b>（門市設備，保管人自動帶現任店長）、<b>使用單位＋保管人</b>（總部設備）、<b>庫存位置</b>（放倉庫，保管人顯示總務）。</li><li><b>含稅金額</b>是「單件」價格，不是整列合計；<b>數量</b>大於 1 時，序號、舊財產編號要留空（要填就分列）。<b>單一列的數量最多 999 件</b>，超過請分成多列（例如 1,500 件同款填 999 ＋ 501 兩列）；整份檔案合計仍可到 2,000 件。</li><li>沒有品號就留空、填<b>品類代碼</b>（例如 MONI 螢幕），系統會自動建立品號。</li><li>設備卡號、財產編號都由系統自動產生，不用填。</li></ul>
<div class="tablewrap"><table class="t"><thead><tr><th>單件含稅金額</th><th>系統判斷</th></tr></thead><tbody><tr><td>80,000 以上，且耐用年數 2 年以上</td><td>列帳（有財產編號）</td></tr><tr><td>20,000 以上、未滿 80,000（或 80,000 以上但耐用未滿 2 年）</td><td>列管（有財產編號）</td></tr><tr><td>未滿 20,000</td><td>不編財產編號（仍有設備卡號）</td></tr><tr><td>資訊儲存設備（硬碟、NAS 等）</td><td>不論金額，至少列管</td></tr></tbody></table></div>` + tip('小提醒：<b>單一列的數量最多 999 件</b>，超過請分成多列；一次最多 2,000 列、整份檔案數量合計最多 2,000 件、檔案 4MB 以內，超過請分檔。預檢若出現「單一列的數量最多 999 件」，就是某一列的數量填太大，照提示把那一列拆開即可。') },
  ]));
  ch.push(chapter('2', 'import', '匯入（先預檢，再確認）', '上傳後系統會「逐列預檢」，這時還不會寫入任何資料。<b>任何一列有錯，整批都不會匯入</b>。', [
    { t: '先看一份有錯的：預檢錯誤怎麼看', html: '<p>示範故意放了 3 個錯：①「有問題的列」顯示 3，②「確認匯入」按鈕是灰的、不能按。勾「只看有問題的列」，每一列都會寫出原因：</p>', img: [s + '03-precheck-errors.png', s + '03b-precheck-error-rows.png'], caps: ['預檢結果：3 列有問題', '只看有問題的列：照原因修改 Excel'] },
    { t: '照原因修改後重新上傳', html: '<table class="t"><thead><tr><th>Excel 列</th><th>系統說</th><th>怎麼改</th></tr></thead><tbody><tr><td>5</td><td>找不到品類代碼「MNTR」</td><td>改成「代碼對照」裡的正確代碼（螢幕是 MONI）</td></tr><tr><td>8</td><td>「取得日期」必填</td><td>補上日期，格式 YYYY-MM-DD</td></tr><tr><td>11</td><td>找不到門市代碼「DEMO9」</td><td>改成正確門市代碼（示範中山店是 DEMO1）</td></tr></tbody></table><p>改好存檔，再按「重新選擇檔案」上傳，一直到「有問題的列」變 0。</p>' },
    { t: '預檢通過：看摘要，再按「確認匯入」', html: '<p>①摘要六格：總列數 21、設備件數 33、列帳 4、列管 17、不編財產編號 12、有問題 0。②「已略過 2 列範例」是正常的。③按「確認匯入 33 件」。</p>', img: s + '04-precheck-ok.png', cap: '預檢通過' },
    { t: '匯入完成', html: '<p>匯入的設備現在是「<b>草稿</b>」，下一步到「建檔確認」檢查。如果同一份檔案已匯入過，系統會提示、不會重複建立。</p>', img: s + '05-import-done.png', cap: '匯入完成' },
  ]));
  ch.push(chapter('3', 'confirm', '建檔確認', '檢查草稿設備，沒問題再「確認」。確認後財產欄位鎖定，之後只能走異動流程修改。', [
    { t: '按「前往建檔確認」', html: '<p>①只顯示剛匯入的這一批；②上方三格是待確認件數；③每列可「編輯」欄位或「改判斷」（改列帳／列管／不編號，要填原因）。</p>', img: s + '06-confirm-list.png', cap: '建檔確認' },
    { t: '勾選、確認', html: '<p>①勾「全選本頁」（或只勾要確認的列），②按右上「確認選取的 N 件」。</p>', img: [s + '07-confirm-selected.png', s + '08-confirm-dialog.png'], caps: ['勾選後按確認', '再確認一次'] },
    { t: '完成', html: '', img: s + '09-confirm-done.png', cap: '已確認 33 件' },
  ]));
  ch.push(chapter('4', 'catalog', '財產目錄', '唯讀的總清單，會計也看這一頁（只需要 property.view 權限）。', [
    { t: '篩選與匯出', html: '<p>①搜尋財產編號、設備卡號、名稱、舊編號；②依財產類別、分類碼、門市、使用單位篩選；③筆數；④「匯出 Excel」。</p>', img: s + '10-catalog.png', cap: '財產目錄' },
    { t: '點一列看詳細與事件紀錄', html: '<p>可以看到財產編號怎麼產生、哪天誰確認建檔。</p>', img: s + '11-catalog-detail.png', cap: '財產詳細' },
  ]));
  ch.push(chapter('5', 'label', '貼標', '設備貼上 QR 標籤，之後才能用手機掃描盤點。', [
    { t: '列印設備 QR 標籤', html: '<p>左側：<b>設備管理 → QR 標籤列印</b>。①先挑門市；②標籤分大標、小標等尺寸，不同尺寸不能一起印；③按「列印 N 張」。測試環境的標籤會有「測試」浮水印，正式站沒有。</p>', img: s + '12-labels.png', cap: 'QR 標籤列印' },
    { t: '看貼標進度', html: '<p>店長在「貼標待辦」拍設備照片與貼標位置照片，總務到「貼標複核」檢查。整體進度看這一頁。</p>', img: s + '13-onboarding-progress.png', cap: '上線貼標進度' },
  ]));
  ch.push(chapter('6', 'plan', '建立盤點計畫', '建立後系統立刻產生「盤點清冊快照」，之後設備異動不會影響這份清冊。', [
    { t: '新增盤點計畫', html: '<p>左側：<b>盤點作業 → 盤點計畫</b>，右上按「新增盤點計畫」。</p>', img: s + '20-plans-list.png', cap: '盤點計畫清單' },
    { t: '填名稱、選範圍', html: '<p>①盤點名稱；②範圍可選門市、部門、倉庫，可混選（示範選「示範中山店」）；③「建立並產生清冊」。全盤是全部，抽盤可填比例。</p>', img: s + '21-plan-create.png', cap: '新增盤點計畫' },
    { t: '建立完成', html: '<p>計畫直接進入「初盤」，顯示清冊 13 件，等店長盤點。</p>', img: s + '22-plan-detail.png', cap: '盤點計畫內容' },
  ]));
  ch.push(chapter('7', 'count', '追蹤初盤（含列印盤點表）', '店長用手機初盤，做法請他看 <a href="../store/index.html">店長手機初盤說明</a>。', [
    { t: '需要紙本時，列印盤點表', html: '<p>在計畫內容按「列印盤點表」，每個盤點單位一份 A4 橫式，有實盤勾選欄與盤點人、複盤人簽名欄。</p>', img: s + '23-print-stocktake.png', cap: '盤點表（A4 橫式預覽）' },
    { t: '看各單位進度', html: '<p>每個單位顯示「已盤 / 總數」與是否回報完成。店長盤完按「回報完成」；店長要補盤時，可在這裡按「重新開放」。</p>', img: s + '24-progress-done.png', cap: '示範中山店 13 / 13、盤盈 1、已回報完成' },
  ]));
  ch.push(chapter('8', 'recount', '複盤', '總務對有差異的項目再核對一次。', [
    { t: '按「結束初盤，進入複盤」', html: '<p>全部單位回報後才能按；還有單位沒盤完時，要勾「仍要繼續」才能往下。</p>', img: [s + '25-detail-counting.png', s + '26-start-recount.png'], caps: ['差異摘要：盤虧、盤盈、資料不符、毀損', '確認進入複盤'] },
    { t: '點差異類別，逐項複盤', html: '<p>①點「盤虧」只看不在的設備；②看店長的註記；③按「複盤／設定處理」。</p>', img: s + '27-recount-missing.png', cap: '複盤清單' },
    { t: '填複盤結果與處理方式', html: '<p>①選「沿用初盤」「在」或「不在」，再選<b>核准後的處理方式</b>（盤虧預設「轉報廢」）；②儲存。保管人不符只會記在報告，不會自動更改。</p>', img: s + '28-review-dialog.png', cap: '複盤視窗' },
  ]));
  ch.push(chapter('9', 'submit', '差異報告與送核', '送審後由人資主管核准（總務不能自己核准）。', [
    { t: '按「送審」', html: '', img: s + '29-before-submit.png', cap: '複盤完成，按送審' },
    { t: '寫說明，送出', html: '<p>送出後狀態變成「待核准」，人資主管會在盤點計畫頁看到提醒。</p>', img: [s + '30-submit-dialog.png', s + '31-submitted.png'], caps: ['送審視窗', '待核准'] },
    { t: '核准後可匯出差異報告', html: '<p>在計畫內容按「匯出 Excel」，檔案有 3 個分頁：摘要、差異明細、全部盤點明細（含處理結果、核准人與時間）。</p>', img: s + '32-export-xlsx.png', cap: '匯出檔（Excel 開啟的樣子）' },
  ]));
  ch.push(chapter('10', 'after', '盤虧（報廢草稿）與盤盈（補建卡待辦）', '人資主管核准後，系統自動接手後續。', [
    { t: '盤虧 → 報廢單草稿', html: '<p>判定不在的設備（示範：外接硬碟）自動建立<b>報廢單草稿</b>，原因帶計畫號。請總務確認內容再送出。①看這份清單；②「查看報廢單」。</p>', img: [s + '33-scrap-drafts.png', s + '34-scrap-detail.png'], caps: ['盤虧產生的報廢單', '報廢單草稿'] },
    { t: '盤盈 → 補建卡待辦', html: '<p>清冊外找到的物品（示範：電子血壓計）列入「補建卡待辦」。要建卡就按②「補建設備卡」，系統帶入資料到期初建檔單筆新增；不需要建卡就「取消待辦」並寫原因。</p>', img: [s + '35-card-todos.png', s + '36-card-todo-build.png'], caps: ['補建卡待辦', '帶入期初建檔單筆新增'] },
    { t: '資料不符、毀損', html: '<p>毀損或地點不符的設備（示範：門市電腦）核准後會更新設備狀態與位置說明。保管人不符要用「交接單」更改（下一章）。</p>' },
  ]));
  ch.push(chapter('11', 'handover', '店長交接單', '店長異動時由總務建單，兩位店長在手機逐項點收、簽名，雙方簽完總務結案。全程不用紙本（也能列印）。', [
    { t: '建立交接單', html: '<p>左側：<b>交接作業 → 店長交接單</b>，右上「建立交接單」。</p>', img: s + '40-handover-list.png', cap: '店長交接單' },
    { t: '選門市、交出與接收店長', html: '<p>①門市；②交出店長（目前名單上的店長）；③接收店長（用姓名或 Email 搜尋）；④建立。同一間門市同時只能有一張進行中的單。</p>', img: s + '41-handover-create.png', cap: '建立店長交接單' },
    { t: '單據內容與 QR', html: '<p>系統帶出該店 13 件設備快照。①基本資料；②QR，兩位店長用手機掃描開啟簽收頁；③「列印交接單」。</p>', img: s + '42-handover-detail.png', cap: '交接單內容' },
    { t: '需要紙本時列印（A4 直式）', html: '', img: s + '43-print-handover.png', cap: '店長交接單列印版面' },
    { t: '兩位店長在手機簽收', html: '<p>每位店長在手機逐項選「無誤」或「有差異」（有差異要寫說明），畫簽名後送出。做法與畫面見下方；總務不能代簽。</p>', img: [M.esc ? 'store-sign-1' : ''].filter(() => false), boxes: [`<div class="phones"><figure><img src="../store/shots/20-sign-page.png" alt="點收簽名"/><figcaption>點收簽名頁</figcaption></figure><figure><img src="../store/shots/21-sign-diff.png" alt="有差異"/><figcaption>有差異要寫說明</figcaption></figure><figure><img src="../store/shots/22-sign-pad.png" alt="簽名"/><figcaption>手指簽名</figcaption></figure><figure><img src="../store/shots/24-sign-done.png" alt="完成"/><figcaption>簽收完成</figcaption></figure></div>`] },
    { t: '總務結案', html: '<p>雙方都簽完後，單據出現「結案」按鈕：①兩位店長的簽名與時間；②按「結案」，填說明後確定。</p>', img: [s + '44-handover-signed.png', s + '46-handover-closed.png'], caps: ['雙方簽完，等總務結案', '已結案'] },
  ]));
  ch.push(chapter('12', 'custody', '總部人員交接與總務暫管清單', '總部人員離職或異動時，把他保管的設備交接出去。示範：行政部王建國離職，沒有接手人。', [
    { t: '建立人員設備交接單', html: '<p>左側：<b>交接作業 → 人員設備交接單</b>，右上「建立交接單」。（人資在異動畫面看到提醒時，也會通知總務來建單。）</p>', img: s + '50-custody-list.png', cap: '人員設備交接單' },
    { t: '選人員，系統帶出保管中的設備', html: '<p>搜尋只列「有保管設備」的人。①選人員、接手人（沒有就留空）；②建立。</p>', img: s + '51-custody-create.png', cap: '建立人員設備交接單' },
    { t: '交接單內容', html: '<p>列出 3 件保管中的設備（可寫備註如「配件不齊」）。①設備清單；②可「列印（含簽名欄）」；③「簽名」。</p>', img: s + '52-custody-detail.png', cap: '交接單' },
    { t: '紙本：列印給離職人員簽', html: '', img: s + '53-print-custody.png', cap: '人員設備交接單列印版面' },
    { t: '電子簽名（或登記紙本已簽）', html: '<p>①「開啟簽名板」請離職人員直接簽；已經列印簽好的，按②「登記紙本已簽」。簽完按「確認電子簽名」。</p>', img: [s + '54-custody-sign-choice.png', s + '55-custody-sign-pad.png', s + '56-custody-sign-drawn.png'], caps: ['選簽名方式', '在簽名板簽名', '確認電子簽名'] },
    { t: '結案', html: '<p>沒簽名不能結案。結案後：有接手人就轉給接手人；<b>沒有接手人，轉成「總務暫管清單」</b>，保管人清空（設備實體仍在原座位）。</p>', img: [s + '57-custody-signed.png', s + '59-custody-closed.png'], caps: ['簽名完成，可結案', '已結案，轉入暫管清單'] },
    { t: '新人到職：整份轉給新人', html: '<p>左側：<b>交接作業 → 總務暫管清單</b>。每份保留原部門、職位、原保管人與當時的設備內容，彼此不混。①選到該份；②搜尋接手的新人（示範：李美玲）；③「整份轉給新人」，再確認一次。</p>', img: [s + '60-holding-list.png', s + '61-holding-detail.png', s + '62-holding-transfer.png', s + '63-holding-transferred.png'], caps: ['暫管清單', '清單內容', '選新人', '轉移完成'] },
  ]));
  ch.push(permChapter('13', ['ga', 'hr', 'store', 'acct'], '總務 → 總務人員角色；人資主管 → 管人事異動的主管角色；店長 → 門市店長（名單身分）；會計 → 會計角色'));
  const toc = [['start', '開始前先看'], ['template', '下載範本與填寫'], ['import', '匯入（含預檢錯誤）'], ['confirm', '建檔確認'], ['catalog', '財產目錄'], ['label', '貼標'], ['plan', '建立盤點計畫'], ['count', '追蹤初盤與列印盤點表'], ['recount', '複盤'], ['submit', '差異報告與送核'], ['after', '盤虧與盤盈'], ['handover', '店長交接單'], ['custody', '總部人員交接與總務暫管清單'], ['perm', '正式區上線時的權限設定']];
  return { file: path.join(OUT, 'ga', 'index.html'), html: page({ title: '總務版手冊：期初建檔、盤點與交接', subtitle: '給總務同仁：從 Excel 匯入到盤點結案、店長與人員交接的每一步', meta: META, tocItems: toc, body: ch.join('') }) };
}

// ============================================================ 人資主管版
function hr() {
  const s = 'shots/';
  const ch = [];
  ch.push(chapter('1', 'reminder', '人員異動、離職畫面的保管設備提醒', '登錄離職或異動時，系統會提醒他還保管哪些設備。這只是提醒，<b>不會擋住</b>你的異動作業。要查「某個人現在保管哪些設備」，用這個畫面最快。', [
    { t: '進「人員異動管理 → 批次輸入異動」', html: '', img: s + '10-movement-page.png', cap: '人員異動管理' },
    { t: '輸入員編、選異動類型', html: '<p>①輸入員編（示範 DEMO001）；②異動類型選「離職」；③出現黃色提醒：<b>王建國 目前保管 3 件設備</b>，列出設備名稱、設備卡號與財產編號。請通知總務辦人員設備交接，之後再儲存異動。</p>', img: s + '11-custody-reminder.png', cap: '保管設備提醒' },
  ]));
  ch.push(chapter('2', 'handover', '人員設備交接單（只能看）', '總務建單、離職人員簽名（紙本或電子）後結案；人資主管有「查看」權限，可以隨時看進度與內容。<b>你的畫面不會有「建立交接單」「簽名」「結案」「取消」按鈕</b>，這些由總務處理。', [
    { t: '看清單與狀態', html: '<p>①每張單有單號、人員、設備件數與簽名狀況，狀態分進行中、已結案、已取消；②列表上的按鈕是「<b>查看</b>」（總務看到的是「處理」）。畫面右上角沒有「建立交接單」。</p>', img: s + '12-custody-list.png', cap: '人員設備交接單清單（人資畫面：只有「查看」）' },
    { t: '點「查看」看單據內容', html: '<p>①列出這個人保管的設備清單與備註；②可以「列印」。沒有簽名、結案、取消按鈕。</p>', img: s + '12b-custody-detail.png', cap: '單據內容（只能看與列印）' },
  ]));
  ch.push(chapter('3', 'holding', '總務暫管清單（只能看）', '沒有接手人的離職設備，結案後轉成暫管清單，新人到職時由總務整份轉給新人。人資主管只能查看，<b>不能「整份轉給新人」</b>，新人到職後請通知總務辦理轉移。', [
    { t: '查看暫管中與已轉出的清單', html: '<p>①每份保留原部門、職位、原保管人與當時的設備內容。</p>', img: s + '13-holding-list.png', cap: '總務暫管清單' },
    { t: '點開看設備內容', html: '<p>①看當時保管的設備清單；畫面上沒有「整份轉給新人」。</p>', img: s + '13b-holding-detail.png', cap: '暫管清單內容（只能看）' },
  ]));
  ch.push(chapter('4', 'approve', '核准盤點差異報告', '總務複盤並送審後，會在這裡等你核准。<b>核准權限只在人資主管</b>。', [
    { t: '進「盤點作業 → 盤點計畫」', html: '<p>①黃色提示「有 N 份盤點等你核准」；②按「查看並核准」。</p>', img: s + '01-plans-pending.png', cap: '待核准的盤點' },
    { t: '看差異報告摘要', html: '<p>①差異類別：盤虧 1、盤盈 1、資料不符 1、毀損 1；②「核准」按鈕。點類別卡片可只看該類。</p>', img: s + '02-report-summary.png', cap: '差異報告摘要' },
    { t: '逐類檢查', html: '<p>盤盈是清冊外找到的物品；資料不符、毀損是店長標示的狀況。複盤時總務填的說明都在項目下面。</p>', img: [s + '03-report-surplus.png', s + '04-report-mismatch.png'], caps: ['盤盈', '資料不符、毀損'] },
    { t: '按「核准」，寫意見', html: '<p>核准後，系統會依處理方式更新設備資料：盤虧自動建報廢單草稿、盤盈列入補建卡待辦、毀損設備暫停使用。有疑問可「駁回」退回總務複盤，並寫原因。</p>', img: [s + '05-approve-dialog.png', s + '06-approved.png'], caps: ['核准視窗', '已結案：顯示核准人與時間'] },
  ]));
  ch.push(chapter('5', 'export', '匯出差異報告', '核准（結案）後可匯出 Excel 留存。', [
    { t: '在計畫內容按「匯出 Excel」', html: '<p>檔案三個分頁：<b>摘要</b>（計畫號、核准人、核准時間）、<b>差異明細</b>（差異類型、處理結果如「報廢單 ES…（草稿）」）、<b>全部盤點明細</b>。</p>', img: s + '07-export-xlsx.png', cap: '匯出檔（Excel 開啟的樣子）' },
  ]));
  ch.push(permChapter('6', ['hr'], '人資主管 → 管人事異動的主管角色'));
  const toc = [['reminder', '異動、離職畫面的保管設備提醒'], ['handover', '人員設備交接單（只能看）'], ['holding', '總務暫管清單（只能看）'], ['approve', '核准盤點差異報告'], ['export', '匯出差異報告'], ['perm', '正式區上線時的權限設定']];
  return { file: path.join(OUT, 'hr', 'index.html'), html: page({ title: '人資主管版手冊：保管設備查詢與盤點核准', subtitle: '給人資主管：看異動提醒、查看交接單與暫管清單、核准盤點差異報告', meta: META, tocItems: toc, body: ch.join('') }) };
}

// ============================================================ 店長一頁手機初盤
function store() {
  const s = 'shots/';
  const cell = (n, t, img, d, pos) => `<div class="cell"><img src="${s}${img}" alt="${t}"${pos ? ` style="--pos:${pos}"` : ''}/><div class="ct"><b>${n}</b> ${t}</div><div class="cd">${d}</div></div>`;
  const css = `<style>
.one{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
.cell{background:#fff;border:1px solid var(--line);border-radius:10px;padding:8px;break-inside:avoid}
.cell img{width:100%;height:auto;border:1px solid var(--line);border-radius:6px;display:block}
.ct{margin-top:6px;font-weight:700;font-size:.95rem}.ct b{display:inline-block;background:var(--accent);color:#fff;border-radius:50%;width:1.5em;height:1.5em;text-align:center;line-height:1.5em;font-size:.85em}
.cd{font-size:.85rem;color:var(--muted);line-height:1.5}
.sm{font-size:.88rem}.sm table.t{font-size:.82rem;margin:6px 0}
@media (max-width:760px){.one{grid-template-columns:repeat(2,1fr)}}
@media print{@page{margin:9mm 9mm 9mm}body{font-size:9pt;line-height:1.45}.one{gap:6px;grid-template-columns:repeat(4,1fr)}.cell{padding:4px}.cell img{aspect-ratio:1/1.25;object-fit:cover;object-position:50% var(--pos,0%)}.cd{font-size:7.5pt}.ct{font-size:8.5pt}header.cover{padding:10px 14px;margin-bottom:8px}header.cover h1{font-size:15pt}header.cover p{margin:2px 0;font-size:8.5pt}.sm{font-size:8pt}.box{margin:5px 0;padding:5px 9px;font-size:8pt}section.chapter{margin:0 0 6px}section.chapter>h2{font-size:10.5pt;margin:0}}
</style>`;
  const grid = `<div class="one">${[
    cell(1, '進掃描初盤', '03-count-units.png', '總務服務中心 → 盤點作業 → 掃描初盤，按「開始初盤」。', '40%'),
    cell(2, '掃 QR', '06-mark-present.png', '按相機圖示對準設備標籤的 QR，掃到後選「在」，按儲存。'),
    cell(3, '手動輸入', '07-manual-code.png', '標籤掉了：輸入設備卡號，按「找設備」。'),
    cell(4, '標記不在', '08-mark-absent.png', '找不到就選「不在」，備註寫原因。', '46%'),
    cell(5, '毀損／地點不符', '09-mark-damaged.png', '設備狀況選「毀損」；放錯位置勾「地點不符」並填實際位置。', '21%'),
    cell(6, '清冊外的盤盈', '10-surplus.png', '現場有、清冊沒有的東西：「清冊外的物品」，填名稱。'),
    cell(7, '沒盤完不能回報', '11-finish-error.png', '還有沒標的項目，系統會提醒；全部標完才能回報。'),
    cell(8, '回報完成', '13-finish-dialog.png', '全部標完，按「回報本單位初盤完成」，總務會接著複盤。', '45%'),
  ].join('')}</div>`;
  const body = `<section class="chapter"><h2><span class="no">初盤</span>用手機一件一件核對</h2><p class="lead">手機用瀏覽器開新版工作台並登入。示範：示範中山店（13 件）。</p>${grid}
${tip('「在」「不在」都按「儲存」才算盤過；右上「未盤／已盤」可切換看。標籤脫落勾「標籤脫落」請總務補貼。保管人不符只記錄，不會自動更改。')}</section>
<section class="chapter sm"><h2><span class="no">上線</span>正式區上線時的權限設定</h2><p class="lead" style="margin:2px 0">由管理者在「角色權限管理」勾給店長角色（名單身分：店長、督導、區經理）：</p>${M.permTable(['store'])}${tip('沒勾 <code>service_center.access</code>，店長看不到總務服務中心。核准盤點是人資主管的權限，店長不勾。')}</section>`;
  return { file: path.join(OUT, 'store', 'index.html'), html: page({ title: '店長手機初盤說明', subtitle: '一頁看完：掃 QR、手動輸入、標記不在／毀損、盤盈、回報完成', meta: META, tocItems: [], body: css + body }) };
}

(async () => {
  const outs = [ga(), hr(), store()];
  for (const o of outs) { const miss = writeHtml(o.file, o.html); console.log('HTML', o.file, miss.length ? `缺圖：${miss.join(',')}` : 'OK'); }
  if (process.argv.includes('--no-pdf')) return;
  const { chromium } = require(path.join(__dirname, '..', '..', '..', 'node_modules', '@playwright/test'));
  const b = await chromium.launch();
  const jobs = [[outs[0], 'ga/總務版手冊.pdf', '總務版手冊'], [outs[1], 'hr/人資主管版手冊.pdf', '人資主管版手冊'], [outs[2], 'store/店長手機初盤說明.pdf', '店長手機初盤說明']];
  for (const [o, pdf, name] of jobs) {
    // PDF 用 JPEG 版截圖（體積約縮到 1/3～1/2）；HTML 仍用原 PNG。轉檔放在暫存資料夾，不動手冊資料夾。
    const tmp = path.join(os.tmpdir(), 'ga-manual-pdf', path.basename(path.dirname(o.file)));
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(path.join(tmp, 'shots'), { recursive: true });
    const srcShots = path.join(path.dirname(o.file), 'shots');
    for (const f of fs.readdirSync(srcShots).filter((x) => x.endsWith('.png'))) await sharp(path.join(srcShots, f)).resize({ width: 1600, withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toFile(path.join(tmp, 'shots', f.replace(/\.png$/, '.jpg')));
    const tmpHtml = path.join(tmp, 'index.html');
    fs.writeFileSync(tmpHtml, o.html.replace(/(src="shots\/[^"]+)\.png"/g, '$1.jpg"'));
    const p = await b.newPage({ viewport: { width: 1000, height: 1400 } });
    await p.goto('file:///' + tmpHtml.split(path.sep).join('/'), { waitUntil: 'networkidle' });
    await p.evaluate(() => Promise.all(Array.from(document.images).map((i) => (i.complete ? 1 : new Promise((r) => { i.onload = i.onerror = r; })))));
    const one = name.includes('店長');
    await p.pdf({ path: path.join(OUT, pdf), format: 'A4', printBackground: true, displayHeaderFooter: !one, margin: one ? undefined : { top: '16mm', bottom: '16mm', left: '12mm', right: '12mm' },
      headerTemplate: `<div style="font-size:8px;color:#666;width:100%;padding:0 12mm;text-align:left">${name}</div>`,
      footerTemplate: '<div style="font-size:8px;color:#666;width:100%;padding:0 12mm;text-align:center">第 <span class="pageNumber"></span> 頁 / 共 <span class="totalPages"></span> 頁</div>' });
    console.log('PDF', pdf, (fs.statSync(path.join(OUT, pdf)).size / 1048576).toFixed(1) + 'MB');
    await p.close();
  }
  await b.close();
})();
