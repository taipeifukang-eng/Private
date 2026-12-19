<script setup lang="ts">
// 單店單月補改：覆蓋督導填的數字（manual），以及範本科目的門市例外（fixed_override）。
// 空白＝沒有補改（沿用督導檔／範本）；只送出有變動的欄位。
import { computed, reactive, ref } from "vue";
import Modal from "../Modal.vue";
import { effectiveSup } from "../../../../lib/workspace/supervisor-pnl/calc";
import type { StoreMonthRow, TemplateValues } from "../../../../lib/workspace/supervisor-pnl/types";
import {
  MANUAL_FIELDS,
  OVERRIDE_FIELDS,
  issueLabel,
  parseNumberInput,
  planEditOps,
  type WireOp,
} from "../../lib/supervisor-pnl-view";

const props = defineProps<{
  storeId: string;
  storeName: string;
  month: number;
  row: StoreMonthRow | null;
  template: TemplateValues;
  busy: boolean;
}>();
const emit = defineEmits<{ cancel: []; save: [ops: WireOp[]] }>();

const text = (v: unknown) => (v == null ? "" : String(v));
const manual = reactive<Record<string, string>>({});
const override = reactive<Record<string, string>>({});
for (const f of MANUAL_FIELDS) manual[f.key] = text(props.row?.manual?.[f.key]);
for (const f of OVERRIDE_FIELDS) override[f.key] = text(props.row?.fixed_override?.[f.key]);
const error = ref("");

const fileSup = computed(() => props.row?.sup ?? null);
const effective = computed(() => effectiveSup(props.row?.sup ?? null, props.row?.manual ?? null));
const issues = computed(() => fileSup.value?.issues ?? []);

function submit() {
  const m: Record<string, number | null> = {};
  const o: Record<string, number | null> = {};
  for (const f of MANUAL_FIELDS) {
    const v = parseNumberInput(manual[f.key]);
    if (v === undefined) return void (error.value = `「${f.label}」不是數字`);
    m[f.key] = v;
  }
  for (const f of OVERRIDE_FIELDS) {
    const v = parseNumberInput(override[f.key]);
    if (v === undefined) return void (error.value = `「${f.label}」不是數字`);
    if (v != null && v < 0) return void (error.value = `「${f.label}」不可為負數`);
    o[f.key] = v;
  }
  error.value = "";
  const ops = [
    ...planEditOps(props.storeId, props.month, "manual", props.row?.manual, m),
    ...planEditOps(props.storeId, props.month, "fixed_override", props.row?.fixed_override, o),
  ];
  if (!ops.length) return void (error.value = "沒有任何變動");
  emit("save", ops);
}
</script>

<template>
  <Modal :title="`補改：${storeName} ${month} 月`" :busy="busy" wide @cancel="emit('cancel')">
    <p class="muted-note">
      空白＝沿用督導檔的數字（或統一範本）。這裡改的是系統內補改值，督導重交檔案時會保留。
    </p>
    <p v-if="issues.length" class="muted-note">
      匯入問題：<span v-for="c in issues" :key="c" class="issue">{{ issueLabel(c) }}</span>
    </p>
    <div class="edit-grid">
      <fieldset>
        <legend>督導填的數字</legend>
        <label v-for="f in MANUAL_FIELDS" :key="f.key" class="edit-row">
          <span>{{ f.label }}<small v-if="f.hint"> {{ f.hint }}</small></span>
          <input
            v-model="manual[f.key]"
            inputmode="decimal"
            :placeholder="effective && (effective as any)[f.key] != null ? String((effective as any)[f.key]) : '空白'"
          />
        </label>
      </fieldset>
      <fieldset>
        <legend>範本科目的這店例外</legend>
        <label v-for="f in OVERRIDE_FIELDS" :key="f.key" class="edit-row">
          <span>{{ f.label }}</span>
          <input
            v-model="override[f.key]"
            inputmode="numeric"
            :placeholder="template[f.key] != null ? `範本 ${template[f.key]}` : '範本空白'"
          />
        </label>
        <p class="muted-note">填 0 代表這店此項費用就是 0（有別於範本）；清空代表取消例外。</p>
      </fieldset>
    </div>
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <div class="dialog-actions">
      <button type="button" :disabled="busy" @click="emit('cancel')">取消</button>
      <button type="button" class="primary" :disabled="busy" @click="submit">{{ busy ? "儲存中…" : "儲存補改" }}</button>
    </div>
  </Modal>
</template>

<style scoped>
.edit-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 14px;
  max-height: 60vh;
  overflow: auto;
  margin-bottom: 10px;
}
fieldset {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 12px;
  margin: 0;
}
legend {
  font-weight: 600;
  padding: 0 4px;
}
.edit-row {
  display: grid;
  grid-template-columns: 1fr 140px;
  gap: 8px;
  align-items: center;
  margin: 6px 0;
}
.edit-row input {
  text-align: right;
  width: 100%;
}
.muted-note {
  color: var(--muted);
  font-size: 13px;
  margin: 4px 0 8px;
}
.issue {
  display: inline-block;
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 0 6px;
  margin: 0 4px 2px 0;
  font-size: 12px;
}
small {
  color: var(--muted);
}
</style>
