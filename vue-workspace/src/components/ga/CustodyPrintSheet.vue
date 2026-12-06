<script setup lang="ts">
import { formatDateTime } from "../../lib/ga-transfers";
import { CUSTODY_REASON_LABEL, itemSpec, type CustodyDetail } from "../../lib/ga-handovers";

// 人員設備交接單列印版（A4）：人員、原部門職位、設備清單，下方留簽名欄（交出人、接手人／總務、經辦）。
defineProps<{ d: CustodyDetail }>();
</script>

<template>
  <div class="ch-sheet">
    <h1>人員設備交接單</h1>
    <p class="sub">{{ d.handover_no }}　列印時間 {{ formatDateTime(new Date().toISOString()) }}</p>
    <table class="info">
      <tbody>
        <tr><th>交出人員</th><td>{{ d.employee_name }}（{{ d.employee_code || "無員編" }}）</td><th>交接原因</th><td>{{ CUSTODY_REASON_LABEL[d.reason_kind as keyof typeof CUSTODY_REASON_LABEL] || d.reason_kind }}</td></tr>
        <tr><th>原部門</th><td>{{ d.department_name || "—" }}</td><th>職位</th><td>{{ d.position || "—" }}</td></tr>
        <tr><th>接手人</th><td colspan="3">{{ d.receiver_name || "無（轉總務暫管清單，新人到職時再整份轉移）" }}</td></tr>
        <tr v-if="d.note"><th>備註</th><td colspan="3">{{ d.note }}</td></tr>
      </tbody>
    </table>
    <table class="items">
      <thead><tr><th>#</th><th>設備名稱</th><th>設備卡號</th><th>財產編號</th><th>規格／序號</th><th>使用單位</th><th>備註</th></tr></thead>
      <tbody>
        <tr v-for="(i, n) in d.items" :key="i.id">
          <td>{{ n + 1 }}</td><td>{{ i.name }}</td><td>{{ i.asset_code || "" }}</td><td>{{ i.property_no || "" }}</td><td>{{ itemSpec(i) }}</td><td>{{ i.use_department_name || i.location_name || "" }}</td><td>{{ i.note || "" }}</td>
        </tr>
      </tbody>
    </table>
    <p class="decl">本人確認上列設備交接內容無誤，設備已依規定交還或移交。</p>
    <div class="sign">
      <div><span>交出人簽名</span><i><img v-if="d.signature" :src="d.signature" alt="簽名" /></i><small>日期：{{ d.signed_at ? formatDateTime(d.signed_at) : "　　年　　月　　日" }}</small></div>
      <div><span>接手人／總務簽名</span><i></i><small>日期：　　年　　月　　日</small></div>
      <div><span>經辦（總務）</span><i></i><small>日期：　　年　　月　　日</small></div>
    </div>
  </div>
</template>

<style scoped>
.ch-sheet { color: #111; background: #fff; font-family: Arial, "Noto Sans TC", sans-serif; font-size: 10pt; padding: 8px; }
h1 { font-size: 18pt; margin: 0 0 2px; text-align: center; }
.sub { text-align: center; margin: 0 0 10px; color: #444; font-size: 9pt; }
table { width: 100%; border-collapse: collapse; margin-bottom: 10px; }
th, td { border: 1px solid #555; padding: 4px 6px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { background: #eee; white-space: nowrap; }
.items th:first-child, .items td:first-child { width: 32px; text-align: center; white-space: nowrap; }
tbody tr:last-child th, tbody tr:last-child td { border-bottom: 1px solid #555; }
tr { break-inside: avoid; }
thead { display: table-header-group; }
.decl { margin: 12px 0; }
.sign { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin-top: 14px; break-inside: avoid; }
.sign span { font-weight: 700; display: block; }
.sign i { display: block; height: 22mm; border-bottom: 1px solid #111; margin: 4px 0; }
.sign img { max-height: 20mm; max-width: 100%; }
</style>
