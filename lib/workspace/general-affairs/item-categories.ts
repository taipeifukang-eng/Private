// 商品主檔 API：管理分類（改名稱）、品類（新增、編輯、停用；英文碼被品號用過就鎖住）、資產分類碼清單、下一個品號預覽。
// 寫入走資料庫函式（ga_ws_item_mgmt_category_rename、ga_ws_item_category_save；用登入者身分驗權限）；讀取在這裡驗權限後用服務端查詢。
// 權限（資料庫語意，無管理員後備）：看＝品類主檔檢視／管理；選品類（建料件用）＝另外接受料件檢視／管理。
import { NextRequest } from "next/server";
import { adminClient } from "../server";
import { dbCan, GA } from "./access";
import { CATEGORY_REQUIRE_FLAGS, ITEM_CATEGORY_CODE_PATTERN, LABEL_SPECS, formatPartCode } from "./item-master-rules";
import { isUuid } from "./rules";
import { GaError, body, must, respond, rpc, validated, type Context } from "./server";

const READ = [GA.itemMasterView, GA.itemMasterManage] as const;
const PICK = [GA.itemMasterView, GA.itemMasterManage, GA.partView, GA.partManage] as const;

function requireRead(ctx: Context, codes: readonly string[] = READ) {
  if (!dbCan(ctx.permissions, ...codes)) throw new GaError(403, "沒有查看商品主檔的權限（需要品類主檔檢視或管理）");
}
function requireManage(ctx: Context) {
  if (!dbCan(ctx.permissions, GA.itemMasterManage)) throw new GaError(403, "沒有管理商品主檔的權限（需要品類主檔管理）");
}

export async function itemMgmtCategoriesApi(ctx: Context, request: NextRequest, rest: string[]) {
  const [code] = rest;
  if (request.method === "GET" && !code) {
    requireRead(ctx, PICK);
    const rows = await must((adminClient() as any).from("ga_item_mgmt_categories").select("code,name,sort_order,is_active,updated_at").order("sort_order").order("code"));
    return respond({ data: rows || [], permissions: { manage: dbCan(ctx.permissions, GA.itemMasterManage) } });
  }
  if (request.method === "PATCH" && code) {
    requireManage(ctx);
    if (!/^[0-9]{2}$/.test(code)) throw new GaError(400, "管理分類碼格式錯誤");
    const b = await body(request);
    const name = String(b.name ?? "").trim();
    if (!name || name.length > 30) throw new GaError(400, "管理分類名稱請填 1 到 30 字");
    const r = await rpc(ctx, "ga_ws_item_mgmt_category_rename", { p_code: code, p_name: name, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
    return respond({ data: r.data });
  }
  throw new GaError(404, "找不到這個功能");
}

export async function assetClassesApi(ctx: Context, request: NextRequest) {
  if (request.method !== "GET") throw new GaError(405, "不支援的操作");
  requireRead(ctx, [...PICK, GA.propertyView, GA.propertyManage]);
  const rows = await must((adminClient() as any).from("ga_asset_classes").select("code,name,sort_order,is_active").order("sort_order").order("code"));
  return respond({ data: rows || [] });
}

export async function itemCategoriesApi(ctx: Context, request: NextRequest, rest: string[]) {
  const m = request.method;
  const [id, action] = rest;
  if (m === "GET" && !id) return list(ctx, new URL(request.url));
  if (m === "POST" && !id) return save(ctx, request, null);
  if (id && !isUuid(id)) throw new GaError(400, "品類 id 格式錯誤");
  if (m === "PATCH" && id && !action) return save(ctx, request, id);
  if (m === "GET" && id && action === "next-part-code") return nextPartCode(ctx, id);
  throw new GaError(404, "找不到這個功能");
}

async function list(ctx: Context, url: URL) {
  requireRead(ctx, PICK);
  const admin: any = adminClient();
  let q = admin.from("ga_item_categories").select("id,mgmt_code,code,name,default_asset_class_code,default_useful_life_years,is_info_storage,requires_brand,requires_model,requires_serial_number,requires_warranty,label_spec,is_active,sort_order,notes,updated_at");
  const mgmt = (url.searchParams.get("mgmt") || "").trim();
  if (mgmt) {
    if (!/^[0-9]{2}$/.test(mgmt)) throw new GaError(400, "管理分類碼格式錯誤");
    q = q.eq("mgmt_code", mgmt);
  }
  if (url.searchParams.get("active") === "true") q = q.eq("is_active", true);
  const [rows, seq] = await Promise.all([
    must(q.order("mgmt_code").order("sort_order").order("code")),
    must(admin.from("ga_item_part_seq").select("item_category_id,last_value").gt("last_value", 0)),
  ]);
  const used = new Map<string, number>(((seq as any[]) || []).map((s) => [s.item_category_id as string, Number(s.last_value)]));
  const search = (url.searchParams.get("search") || "").trim().toUpperCase();
  const data = ((rows as any[]) || [])
    .map((r) => ({ ...r, part_count: used.get(r.id) || 0, locked: (used.get(r.id) || 0) > 0 }))
    .filter((r) => !search || r.code.includes(search) || String(r.name).toUpperCase().includes(search));
  return respond({ data, permissions: { manage: dbCan(ctx.permissions, GA.itemMasterManage) } });
}

/** 把畫面欄位整理成資料庫函式要的內容（只放有帶的欄位；格式錯誤回 400 白話）。 */
export function categoryPayload(b: Record<string, any>, creating: boolean) {
  return validated(() => {
    const out: Record<string, unknown> = {};
    if (creating || "code" in b) {
      const code = String(b.code ?? "").trim().toUpperCase();
      if (!ITEM_CATEGORY_CODE_PATTERN.test(code)) throw new Error("品類英文碼必須是 4 個英文字母");
      out.code = code;
    }
    if (creating || "mgmt_code" in b) {
      const mgmt = String(b.mgmt_code ?? "");
      if (!/^[0-9]{2}$/.test(mgmt)) throw new Error("請選擇管理分類");
      out.mgmt_code = mgmt;
    }
    if (creating || "name" in b) {
      const name = String(b.name ?? "").trim();
      if (!name || name.length > 40) throw new Error("品類名稱請填 1 到 40 字");
      out.name = name;
    }
    if ("label_spec" in b || creating) {
      const spec = String(b.label_spec ?? "NONE");
      if (!(LABEL_SPECS as readonly string[]).includes(spec)) throw new Error("標籤規格只能是大標籤、小標籤或不貼標");
      out.label_spec = spec;
    }
    if ("default_asset_class_code" in b) {
      const c = String(b.default_asset_class_code ?? "").trim();
      if (c && !/^[0-9]{2}$/.test(c)) throw new Error("資產分類碼必須是 2 位數字");
      out.default_asset_class_code = c;
    }
    if ("default_useful_life_years" in b) {
      const raw = b.default_useful_life_years;
      if (raw === null || raw === "" || raw === undefined) out.default_useful_life_years = "";
      else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > 99) throw new Error("耐用年數請填 0 到 99 的數字");
        out.default_useful_life_years = String(n);
      }
    }
    if ("is_info_storage" in b) out.is_info_storage = b.is_info_storage === true;
    // 第二批：4 個必填旗標（品牌、型號、序號、保固）；有帶才送，沒帶就維持原值。
    for (const f of CATEGORY_REQUIRE_FLAGS) if (f.key in b) out[f.key] = b[f.key] === true;
    if ("is_active" in b) out.is_active = b.is_active === true;
    if ("sort_order" in b) {
      const n = Number(b.sort_order);
      if (!Number.isInteger(n) || n < 0 || n > 9999) throw new Error("排序請填 0 到 9999 的整數");
      out.sort_order = n;
    }
    if ("notes" in b) {
      const notes = String(b.notes ?? "").trim();
      if (notes.length > 300) throw new Error("備註不可超過 300 字");
      out.notes = notes;
    }
    return out;
  });
}

async function save(ctx: Context, request: NextRequest, id: string | null) {
  requireManage(ctx);
  const b = await body(request);
  const payload = categoryPayload(b, id === null);
  const r = await rpc(ctx, "ga_ws_item_category_save", { p_id: id, p_payload: payload, p_expected_updated_at: typeof b.expected_updated_at === "string" ? b.expected_updated_at : null });
  return respond({ data: r.data }, r.status === 201 ? 201 : 200);
}

/** 預覽下一個品號（只看，不取號；實際號碼在儲存時才由資料庫取，可能因同時有人新增而不同）。 */
async function nextPartCode(ctx: Context, id: string) {
  requireRead(ctx, PICK);
  const admin: any = adminClient();
  const cat = (await must(admin.from("ga_item_categories").select("id,mgmt_code,code,name,is_active").eq("id", id).maybeSingle())) as any;
  if (!cat) throw new GaError(404, "找不到品類");
  const prefix = `${cat.mgmt_code}${cat.code}`;
  const [seq, existing] = await Promise.all([
    must(admin.from("ga_item_part_seq").select("last_value").eq("item_category_id", id).maybeSingle()),
    must(admin.from("ga_parts").select("part_code").like("part_code", `${prefix}%`).order("part_code", { ascending: false }).limit(1)),
  ]);
  const maxExisting = Number(String(((existing as any[]) || [])[0]?.part_code || "").slice(6, 9)) || 0;
  const next = Math.max(Number((seq as any)?.last_value || 0), maxExisting) + 1;
  if (next > 999) throw new GaError(409, `品類「${cat.name}」的品號流水已達上限 999，請改用其他品類`);
  return respond({ data: { part_code: formatPartCode(cat.mgmt_code, cat.code, next), prefix, category: cat } });
}

