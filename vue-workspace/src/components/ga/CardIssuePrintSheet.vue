<script setup lang="ts">
import GaPrintOutput from "./GaPrintOutput.vue";
import { printDateTime, usePrintJob } from "../../lib/ga-print";
import { storeText, type CardIssue, type CardIssueRequestInfo } from "../../lib/ga-requests";

// 設備出庫單列印版（A4 直式）：出庫單號、需求單、領用門市、每張設備卡的卡號／財產編號／序號與來源位置，下方留總務與門市簽收欄（印出後手簽）。
// 只在按下列印時才掛載列印區（比照店長交接單）。
const props = defineProps<{ issue: CardIssue; request: CardIssueRequestInfo; label?: string }>();
const job = usePrintJob();
const printedAt = () => printDateTime(new Date().toISOString());
</script>

<template>
  <button type="button" :data-testid="'issue-print-' + issue.issue_no" @click="job.run()">{{ label || "列印出庫單" }}</button>
  <GaPrintOutput v-if="job.active.value" page="portrait" :footer="`設備出庫單 ${issue.issue_no}　列印 ${printedAt()}`">
    <div class="cip-sheet" data-testid="issue-print-sheet">
      <h1>設備出庫單</h1>
      <p class="cip-sub">{{ issue.issue_no }}　出庫：{{ printDateTime(issue.created_at) }}（{{ issue.created_by_name || "—" }}）</p>
      <table class="cip-info">
        <tbody>
          <tr><th>領用門市</th><td>{{ storeText(request.store) }}</td><th>出庫張數</th><td>{{ issue.issued_count }} 張</td></tr>
          <tr><th>需求單</th><td>{{ request.request_no }}</td><th>需求品號</th><td>{{ request.part?.name || "" }}<template v-if="request.part?.part_code">（{{ request.part.part_code }}）</template></td></tr>
          <tr><th>需求內容</th><td colspan="3">{{ request.title }}</td></tr>
          <tr v-if="issue.substitute_reason"><th>替代原因</th><td colspan="3">{{ issue.substitute_reason }}</td></tr>
          <tr v-if="issue.notes"><th>備註</th><td colspan="3">{{ issue.notes }}</td></tr>
        </tbody>
      </table>
      <table class="cip-items">
        <colgroup><col style="width: 10mm" /><col /><col style="width: 36mm" /><col style="width: 28mm" /><col style="width: 28mm" /><col style="width: 24mm" /></colgroup>
        <thead><tr><th>#</th><th>設備名稱</th><th>設備卡號</th><th>財產編號</th><th>序號</th><th>門市點收</th></tr></thead>
        <tbody>
          <tr v-for="(i, n) in issue.items" :key="i.id" data-testid="issue-print-row">
            <td class="c">{{ n + 1 }}</td>
            <td><b>{{ i.part_name || "" }}</b><template v-if="i.from_place"><br /><small>來源：{{ i.from_place }}</small></template></td>
            <td class="mono">{{ i.asset_code || "" }}</td>
            <td class="mono">{{ i.property_no || "" }}</td>
            <td class="mono">{{ i.serial_number || "" }}</td>
            <td>□ 無誤</td>
          </tr>
        </tbody>
      </table>
      <p class="cip-decl">上列設備卡已由總務自倉庫出庫並轉給門市，門市簽收即表示已點收設備與卡號。貼標未完成者，門市請依待辦完成貼標拍照。</p>
      <div class="cip-sign">
        <div><span>出庫人（總務）簽名</span><i></i><small>日期：　　年　　月　　日</small></div>
        <div><span>門市簽收　{{ storeText(request.store) }}</span><i></i><small>日期：　　年　　月　　日</small></div>
      </div>
    </div>
  </GaPrintOutput>
</template>

<style>
@media print {
  .cip-sheet h1 { font-size: 18pt; margin: 0 0 1mm; text-align: center; }
  .cip-sub { text-align: center; margin: 0 0 4mm; color: #444; font-size: 9pt; }
  .cip-sheet table { margin-bottom: 4mm; table-layout: fixed; }
  .cip-sheet th, .cip-sheet td { border: 1px solid #555; padding: 1.8mm 2mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; word-break: break-word; }
  .cip-sheet th { background: #e5e7eb; }
  .cip-info th { width: 22mm; white-space: nowrap; }
  .cip-items { font-size: 9pt; }
  .cip-items td.c { text-align: center; white-space: nowrap; }
  .cip-items td.mono { font-family: Consolas, "Courier New", monospace; }
  .cip-items small { color: #444; }
  .cip-decl { margin: 4mm 0; }
  .cip-sign { display: grid; grid-template-columns: 1fr 1fr; gap: 10mm; margin-top: 4mm; break-inside: avoid; }
  .cip-sign span { font-weight: 700; display: block; }
  .cip-sign i { display: block; height: 28mm; border-bottom: 1px solid #111; margin: 2mm 0; }
}
</style>
