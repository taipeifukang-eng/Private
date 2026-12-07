// 品號的「適用料件」（相容性）與貼標位置說明、範例圖。第二批起相容性只剩「主設備品號 → 適用耗材品號」（targetType 固定 PART），
// 貼標位置說明與範例圖放在品號（原本放型號範本，範本已退場）。路由掛在 parts/:id/compat、parts/:id/label-hint、parts/:id/label-image。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { LABEL_HINT_MESSAGES, validateLabelNote } from "./label-hint-rules";
import { partLabelImages } from "./label-hints";
import { checkFile, fileExtension, isImageType } from "./upload-rules";
import { isUuid } from "./rules";
import { GaError, body, must, respond, rpc, validated, type Context } from "./server";

const LABEL_BUCKET = "general-affairs-attachments";

/** 取主設備品號目前的適用耗材清單與版本（版本用於儲存時偵測別人同時修改）。 */
export async function compatOf(ctx: Context, partId: string) {
  // 對應到已刪除料件的對照不顯示。
  const rows = (await must(
    (ctx.auth as any)
      .from("ga_part_target_compatibilities")
      .select("id,target_type,target_id,part_id,notes,part:ga_parts!inner(id,name,part_code,brand,model,specification,base_unit,is_active,deleted_at)")
      .eq("target_type", "PART")
      .eq("target_id", partId)
      .is("deleted_at", null)
      .is("part.deleted_at", null)
      .order("created_at", { ascending: true }),
  )) as any[];
  const { data: version } = await (ctx.auth as any).rpc("ga_ws_target_compat_version", { p_target_type: "PART", p_target_id: partId });
  return { parts: rows || [], version: typeof version === "string" ? version : "" };
}

export async function compatGet(ctx: Context, partId: string) {
  if (!dbCan(ctx.permissions, GA.partView, GA.partManage, GA.itemMasterView, GA.itemMasterManage)) throw new GaError(403, "沒有料件查看權限");
  return respond({ data: await compatOf(ctx, partId) });
}

/** 整批取代適用耗材（失敗全部回復；版本不符回 409 STALE）。 */
export async function compatPut(ctx: Context, request: NextRequest, partId: string) {
  if (!dbCan(ctx.permissions, GA.partManage, GA.itemMasterManage)) throw new GaError(403, "沒有料件管理權限");
  const b = await body(request);
  if (!Array.isArray(b.partIds) || !b.partIds.every(isUuid)) throw new GaError(400, "料件清單格式錯誤");
  if (b.partIds.includes(partId)) throw new GaError(400, "適用料件不能包含自己");
  const r = await rpc(ctx, "ga_ws_replace_target_compat", {
    p_target_type: "PART",
    p_target_id: partId,
    p_part_ids: b.partIds,
    p_expected_version: typeof b.expectedVersion === "string" ? b.expectedVersion : null,
  });
  return respond({ data: r.data });
}

function requireLabelManage(ctx: Context) {
  if (!dbCan(ctx.permissions, GA.itemMasterManage)) throw new GaError(403, LABEL_HINT_MESSAGES.noPermission);
}

export async function labelNoteSet(ctx: Context, request: NextRequest, id: string) {
  requireLabelManage(ctx);
  const b = await body(request);
  const note = validated(() => validateLabelNote(b.note));
  const r = await rpc(ctx, "ga_ws_part_label_note_set", { p_id: id, p_note: note, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
  return respond({ data: r.data });
}

export async function labelImageSet(ctx: Context, request: NextRequest, id: string) {
  requireLabelManage(ctx);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new GaError(400, "上傳內容格式錯誤，或檔案太大（單檔上限 4MB）");
  }
  const file = form.get("file");
  if (!file || typeof file !== "object" || !("arrayBuffer" in file)) throw new GaError(400, LABEL_HINT_MESSAGES.noFile);
  const f = file as File;
  if (!isImageType(f.type)) throw new GaError(400, LABEL_HINT_MESSAGES.notImage);
  const check = checkFile({ name: f.name, type: f.type, size: f.size });
  if (!check.ok) throw new GaError(400, check.message);
  // 先確認品號存在，避免替不存在的品號把檔案傳進儲存空間。
  const seen = (await must((adminClient() as any).from("ga_parts").select("id").eq("id", id).is("deleted_at", null).maybeSingle())) as any;
  if (!seen) throw new GaError(404, "找不到品號");
  const admin: any = adminClient();
  // 路徑必須在 parts/{品號 id}/label-position/ 底下（資料庫 ga_ws_part_label_image_set 會檢查）。
  const path = `parts/${id}/label-position/${Date.now()}-${crypto.randomUUID()}.${fileExtension(f.name, f.type)}`;
  const up = await admin.storage.from(LABEL_BUCKET).upload(path, await f.arrayBuffer(), { contentType: f.type, upsert: false });
  if (up.error) throw new GaError(503, "檔案上傳失敗，請稍後重試");
  try {
    const r = await rpc(ctx, "ga_ws_part_label_image_set", { p_id: id, p_path: path, p_file_name: f.name.trim().slice(0, 200) || "photo", p_content_type: f.type, p_size_bytes: f.size });
    const images = await partLabelImages([id]);
    return respond({ data: { ...r.data, label_image: images.get(id) ?? null } }, 201);
  } catch (error) {
    // 這個檔案還沒有任何紀錄指向它，移除剛傳的檔案（不是刪除既有附件）。
    await admin.storage.from(LABEL_BUCKET).remove([path]).catch(() => undefined);
    throw error;
  }
}

export async function labelImageClear(ctx: Context, id: string) {
  requireLabelManage(ctx);
  const r = await rpc(ctx, "ga_ws_part_label_image_clear", { p_id: id });
  return respond({ data: r.data });
}
