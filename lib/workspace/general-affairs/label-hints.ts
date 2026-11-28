// F3 型號貼標位置說明：依設備 id 帶出對應型號的「貼標位置說明」與「範例圖」（簽名網址）。
// 只回傳 { note, image }，不回傳型號其他欄位。範圍由呼叫端決定（店長待辦已被資料庫函式限縮在自己門市的設備；標籤列印限設備查看／管理權限）。
import { adminClient } from "../server";
import { SIGNED_URL_SECONDS } from "./upload-rules";
import type { LabelHint } from "./label-hint-rules";

const BUCKET = "general-affairs-attachments";

/** 取型號 id → 有效範例圖（簽名網址 10 分鐘）；沒圖的不在結果內。 */
export async function templateLabelImages(templateIds: string[]): Promise<Map<string, { url: string | null; file_name: string }>> {
  const out = new Map<string, { url: string | null; file_name: string }>();
  const ids = Array.from(new Set(templateIds.filter(Boolean)));
  if (!ids.length) return out;
  const admin: any = adminClient();
  const res = await admin.from("ga_equipment_template_label_images").select("template_id,storage_path,file_name").in("template_id", ids).is("deleted_at", null);
  if (res.error) return out;
  const rows = (res.data as any[]) || [];
  const paths = Array.from(new Set(rows.map((r) => r.storage_path as string)));
  const signed = new Map<string, string>();
  if (paths.length) {
    const s = await admin.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS.list);
    (s.data || []).forEach((item: any, i: number) => item?.signedUrl && signed.set(paths[i], item.signedUrl));
  }
  for (const r of rows) out.set(r.template_id, { url: signed.get(r.storage_path) || null, file_name: r.file_name });
  return out;
}

/**
 * 給含設備 id 的列補上 label_hint（沒有說明也沒有圖就是 null）。
 * pickId：取出設備 id 的方法（只處理設備，設施傳回 null 即可）。
 */
export async function attachTemplateHints<T extends Record<string, any>>(rows: T[], pickId: (row: T) => string | null = (r) => r.id ?? null): Promise<Array<T & { label_hint: LabelHint | null }>> {
  const ids = rows.map(pickId).filter((v): v is string => !!v);
  const hints = new Map<string, LabelHint>();
  if (ids.length) {
    const admin: any = adminClient();
    const eq = await admin.from("ga_equipment").select("id,template_id").in("id", ids);
    const templateOf = new Map<string, string>();
    for (const r of ((eq.data as any[]) || [])) if (r.template_id) templateOf.set(r.id, r.template_id);
    const templateIds = Array.from(new Set(Array.from(templateOf.values())));
    if (templateIds.length) {
      const tpl = await admin.from("ga_equipment_templates").select("id,label_position_note").in("id", templateIds).is("deleted_at", null);
      const images = await templateLabelImages(templateIds);
      const noteOf = new Map<string, string | null>(((tpl.data as any[]) || []).map((t) => [t.id as string, (t.label_position_note as string | null) || null]));
      templateOf.forEach((tid, equipmentId) => {
        const note = noteOf.get(tid) ?? null;
        const image = images.get(tid) ?? null;
        if (note || image) hints.set(equipmentId, { note, image });
      });
    }
  }
  return rows.map((r) => {
    const id = pickId(r);
    return { ...r, label_hint: (id && hints.get(id)) || null };
  });
}
