// 廠商統編官方查核（查詢核心，不含 Next.js 與資料庫相依，scripts/ga-vendor-registry-report.cjs 也直接載入這支）：呼叫財政部財政資訊中心 Open API 與經濟部商工登記 API。
// 兩個政府站都沒有金鑰也沒有 CORS，只能由我們的伺服器查；瀏覽器透過 GET /api/workspace/general-affairs/tax-registry/{ban}。
// 查詢順序：財政部稅籍 → 財政部非營利事業機關團體 → 各級學校 → 經濟部商工登記（取解散／撤銷狀態）。分支機構再查一次總機構名稱。
// 保護：每次外部呼叫逾時 5 秒、整體上限 8 秒；任何網路錯誤一律優雅降級成 UNAVAILABLE（不丟錯，表單不會壞）；
//   模組層記憶體快取（成功 24 小時、查無 1 小時、UNAVAILABLE 不快取、上限 500 筆）；政府站網路連不上時整站斷路 60 秒、某個端點回 5xx 或非 JSON 時只停該端點 60 秒，避免每次存檔都等逾時。
// 部署提醒：Vercel region 是 bom1（印度），政府站可能擋境外 IP；擋下時會顯示「暫時無法查核」，必須在 DEV 部署後實測一次。
import {
  banChecksumOk, cleanBan, emptyLookup, isCompleteBan, parseFiaBusiness, parseFiaNonBusiness, parseFiaSchool, parseGcis,
  type RegistryLookup,
} from "./tax-registry-rules";

export type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;
export type LookupOptions = { fetchImpl?: FetchLike; now?: () => number; perCallTimeoutMs?: number; totalTimeoutMs?: number; noCache?: boolean };

const FIA = "https://eip.fia.gov.tw/OAI/api";
const GCIS_URL = "https://data.gcis.nat.gov.tw/od/data/api/5F64D864-61CB-4D0D-8AD9-492047CC1EA6";
export const PER_CALL_TIMEOUT_MS = 5000;
export const TOTAL_TIMEOUT_MS = 8000;
const TTL_FOUND_MS = 24 * 3600_000;
const TTL_NOT_FOUND_MS = 3600_000;
const BREAKER_MS = 60_000;
const CACHE_MAX = 500;

// ---------------------------------------------------------------- 快取與斷路器（模組層記憶體；同一個伺服器實例內共用）
type CacheEntry = { value: RegistryLookup; expires: number };
const cache = new Map<string, CacheEntry>();
const downUntil = new Map<string, number>();
/** 測試用：清空快取與斷路器。 */
export function resetTaxRegistryState() {
  cache.clear();
  downUntil.clear();
}
export const taxRegistryCacheSize = () => cache.size;

function cacheGet(key: string, now: number): RegistryLookup | null {
  const e = cache.get(key);
  if (!e) return null;
  if (e.expires <= now) { cache.delete(key); return null; }
  return e.value;
}
function cacheSet(key: string, value: RegistryLookup, ttl: number, now: number) {
  if (cache.size >= CACHE_MAX) {
    Array.from(cache.entries()).forEach(([k, e]) => { if (e.expires <= now) cache.delete(k); });
    const keys = Array.from(cache.keys());
    for (let i = 0; cache.size >= CACHE_MAX && i < keys.length; i += 1) cache.delete(keys[i]);
  }
  cache.set(key, { value, expires: now + ttl });
}

// ---------------------------------------------------------------- 單次外部呼叫
type Step = { kind: "ok"; json: unknown } | { kind: "notfound" } | { kind: "bad" } | { kind: "error" };

/**
 * 單次外部呼叫。斷路器分兩層：host（網路層連不上、逾時，整個政府站一起停）與 path（這個端點回 5xx 或非 JSON，只停這個端點，不連累同站其他端點，例如非營利端點壞了不影響稅籍查詢）。
 */
async function callJson(url: string, host: string, path: string, ctx: { fetchImpl: FetchLike; now: () => number; deadline: number; perCall: number }): Promise<Step> {
  const t0 = ctx.now();
  if ((downUntil.get(host) ?? 0) > t0 || (downUntil.get(path) ?? 0) > t0) return { kind: "error" };
  const remaining = ctx.deadline - t0;
  if (remaining <= 0) return { kind: "error" };
  const ms = Math.min(ctx.perCall, remaining);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const res = await ctx.fetchImpl(url, { signal: ac.signal, headers: { Accept: "application/json" } });
    if (res.status === 404) return { kind: "notfound" };
    if (res.status === 400) return { kind: "bad" };
    if (!res.ok) { downUntil.set(path, ctx.now() + BREAKER_MS); return { kind: "error" }; }
    const text = (await res.text()).trim();
    if (!text) return { kind: "notfound" };
    try {
      return { kind: "ok", json: JSON.parse(text) };
    } catch {
      downUntil.set(path, ctx.now() + BREAKER_MS);
      return { kind: "error" };
    }
  } catch {
    downUntil.set(host, ctx.now() + BREAKER_MS);
    return { kind: "error" };
  } finally {
    clearTimeout(timer);
  }
}

/** 財政部稅籍單筆（總機構名稱也用這支，各自快取）。 */
async function fiaBusiness(ban: string, c: Parameters<typeof callJson>[3], useCache: boolean): Promise<{ r: RegistryLookup | null; step: Step["kind"] }> {
  const key = `FIA_BIZ:${ban}`;
  if (useCache) {
    const hit = cacheGet(key, c.now());
    if (hit) return { r: hit.status === "NOT_FOUND" ? null : hit, step: hit.status === "NOT_FOUND" ? "notfound" : "ok" };
  }
  const s = await callJson(`${FIA}/businessRegistration/${ban}`, "eip.fia.gov.tw", "eip.fia.gov.tw/businessRegistration", c);
  if (s.kind === "ok") {
    const r = parseFiaBusiness(ban, s.json);
    if (r) { cacheSet(key, r, TTL_FOUND_MS, c.now()); return { r, step: "ok" }; }
    return { r: null, step: "notfound" };
  }
  if (s.kind === "notfound") cacheSet(key, emptyLookup(ban, "NOT_FOUND"), TTL_NOT_FOUND_MS, c.now());
  return { r: null, step: s.kind };
}

// ---------------------------------------------------------------- 測試站假資料（GA_TAX_REGISTRY_MODE=mock）
const MOCK: Record<string, Partial<RegistryLookup>> = {
  "03795904": { status: "FOUND", source: "FIA_BIZ", name: "台灣電力股份有限公司", address: "臺北市中正區羅斯福路3段242號", status_desc: "營業中（稅籍有效）" },
  "04860092": { status: "FOUND", source: "FIA_BIZ", name: "台灣電力股份有限公司台北南區營業處", address: "新北市板橋區新民里縣民大道二段1號", hq_tax_id: "03795904", hq_name: "台灣電力股份有限公司", status_desc: "營業中（稅籍有效）" },
  "28453101": { status: "DISSOLVED", source: "GCIS", name: "日興隆纖維有限公司", address: "臺北市大同區貴德街38之3號1樓", status_desc: "解散" },
  "04595257": { status: "FOUND", source: "FIA_BIZ", name: "測試官方名稱有限公司", address: "臺北市測試區測試路1號", status_desc: "營業中（稅籍有效）" },
};
function mockLookup(ban: string): RegistryLookup {
  const hit = MOCK[ban];
  return hit ? emptyLookup(ban, hit.status as RegistryLookup["status"], hit) : emptyLookup(ban, "NOT_FOUND");
}

// ---------------------------------------------------------------- 主函式
/**
 * 查一個統編的官方登記。永遠回傳結果，不丟錯：
 *   CHECKSUM_INVALID（不連網）、FOUND、DISSOLVED、NOT_FOUND（四個來源都確定沒有）、UNAVAILABLE（連不上，或部分來源連不上又沒查到）。
 */
export async function lookupTaxRegistry(rawBan: unknown, opts: LookupOptions = {}): Promise<RegistryLookup> {
  const ban = cleanBan(rawBan);
  if (!isCompleteBan(ban) || !banChecksumOk(ban)) return emptyLookup(ban, "CHECKSUM_INVALID");
  // 環境開關（只有測試站啟動腳本會設）：off＝一律當政府網站連不上；mock＝用固定資料（不連外網，測試結果穩定）。測試傳入 fetchImpl 時不受影響。
  // 只在非 Vercel 環境生效（Vercel 一律設 VERCEL=1）：即使雲端環境變數誤設 mock，也不會把假資料寫進廠商的官方查核標示。
  const mode = opts.fetchImpl || process.env.VERCEL ? "" : process.env.GA_TAX_REGISTRY_MODE;
  if (mode === "off") return emptyLookup(ban, "UNAVAILABLE");
  if (mode === "mock") return mockLookup(ban);
  const now = opts.now ?? Date.now;
  const useCache = !opts.noCache;
  const t0 = now();
  if (useCache) {
    const hit = cacheGet(`LOOKUP:${ban}`, t0);
    if (hit) return hit;
  }
  const fetchImpl: FetchLike = opts.fetchImpl ?? ((url, init) => fetch(url, { ...init, cache: "no-store" }) as any);
  const c = { fetchImpl, now, deadline: t0 + (opts.totalTimeoutMs ?? TOTAL_TIMEOUT_MS), perCall: opts.perCallTimeoutMs ?? PER_CALL_TIMEOUT_MS };
  let anyError = false;
  const finish = (r: RegistryLookup): RegistryLookup => {
    if (useCache) cacheSet(`LOOKUP:${ban}`, r, r.status === "NOT_FOUND" ? TTL_NOT_FOUND_MS : TTL_FOUND_MS, now());
    return r;
  };

  // 1. 財政部稅籍
  const biz = await fiaBusiness(ban, c, useCache);
  if (biz.step === "bad") return emptyLookup(ban, "CHECKSUM_INVALID");
  if (biz.step === "error") anyError = true;
  if (biz.r) {
    const r = { ...biz.r };
    if (r.hq_tax_id) {
      const hq = await fiaBusiness(r.hq_tax_id, c, useCache);
      r.hq_name = hq.r?.name ?? null;
    }
    return finish(r);
  }

  // 2. 財政部非營利事業機關團體、3. 各級學校
  for (const [path, parse] of [["nonBusinessUnit", parseFiaNonBusiness], ["schoolBanData", parseFiaSchool]] as const) {
    const s = await callJson(`${FIA}/${path}/${ban}`, "eip.fia.gov.tw", `eip.fia.gov.tw/${path}`, c);
    if (s.kind === "ok") {
      const r = parse(ban, s.json);
      if (r) return finish(r);
    } else if (s.kind === "error") anyError = true;
  }

  // 4. 經濟部商工登記
  const g = await callJson(`${GCIS_URL}?$format=json&$filter=${encodeURIComponent(`Business_Accounting_NO eq ${ban}`)}&$skip=0&$top=5`, "data.gcis.nat.gov.tw", "data.gcis.nat.gov.tw/od", c);
  if (g.kind === "ok") {
    const r = parseGcis(ban, g.json);
    if (r) return finish(r);
  } else if (g.kind === "error") anyError = true;

  // 沒有任何來源查到：全部來源都正常回應才算「查無」，否則是連不上（不快取）。
  if (anyError) return emptyLookup(ban, "UNAVAILABLE");
  return finish(emptyLookup(ban, "NOT_FOUND"));
}

