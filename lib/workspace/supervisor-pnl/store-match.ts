import type { Issue, ParsedSupFile, StoreRef } from './types';

export type MatchVia = 'alias' | 'exact' | 'code' | 'normalized' | 'contains' | 'none';
export interface StoreMatchResult {
  storeId: string | null;
  via: MatchVia;
}

/** 去掉前面 3 碼數字代碼與尾端「單一」個「店」字（避免「新店」被吃成「新」）。 */
export function normalizeStoreName(raw: string): string {
  let s = String(raw ?? '').trim();
  s = s.replace(/^\d{3}\s*/, '');
  if (s.endsWith('店') && s.length > 1) s = s.slice(0, -1);
  return s.trim();
}

function stripZeros(s: string): string {
  return s.replace(/^0+/, '');
}

/**
 * 門市比對順序：別名表 → 精確 short_name → 3 碼代碼前綴對 store_code →
 * 去前綴與尾端單一「店」後等於 short_name（或 short_name 去尾「店」後相等）→ store_name 包含（只在唯一時成立）。
 * aliases：別名（原樣或正規化後）→ store_id。
 */
export function matchStore(
  rawName: string,
  stores: StoreRef[],
  aliases: Record<string, string> = {},
): StoreMatchResult {
  const raw = String(rawName ?? '').trim();
  if (!raw) return { storeId: null, via: 'none' };
  const norm = normalizeStoreName(raw);

  const aliasId = aliases[raw] ?? aliases[norm];
  if (aliasId && stores.some((s) => s.id === aliasId)) return { storeId: aliasId, via: 'alias' };

  const exact = stores.filter((s) => s.shortName === raw);
  if (exact.length === 1) return { storeId: exact[0].id, via: 'exact' };

  const codeMatch = /^(\d{3})/.exec(raw);
  if (codeMatch) {
    const byCode = stores.filter((s) => s.storeCode && stripZeros(String(s.storeCode)) === stripZeros(codeMatch[1]));
    if (byCode.length === 1 && normalizeStoreName(byCode[0].shortName) === norm) {
      return { storeId: byCode[0].id, via: 'code' };
    }
  }

  const byNorm = stores.filter((s) => s.shortName === norm || normalizeStoreName(s.shortName) === norm);
  // 優先完全相等（避免「新店」與「新」類似名稱混淆）
  const strict = byNorm.filter((s) => s.shortName === norm);
  if (strict.length === 1) return { storeId: strict[0].id, via: 'normalized' };
  if (byNorm.length === 1) return { storeId: byNorm[0].id, via: 'normalized' };

  if (norm.length >= 2) {
    const inc = stores.filter((s) => (s.storeName ?? '').includes(norm));
    if (inc.length === 1) return { storeId: inc[0].id, via: 'contains' };
  }
  return { storeId: null, via: 'none' };
}

/** 把督導 Excel 解析結果內每家店做比對；對不到的加 STORE_UNMAPPED（block）。會就地修改 parsed。 */
export function applyStoreMatching(
  parsed: ParsedSupFile,
  stores: StoreRef[],
  aliases: Record<string, string> = {},
): ParsedSupFile {
  // 先清掉舊的比對問題，方便重複呼叫（畫面指定別名後重算）
  parsed.issues = parsed.issues.filter((i) => i.code !== 'STORE_UNMAPPED');
  for (const st of parsed.stores) {
    const r = matchStore(st.rawName, stores, aliases);
    st.matchedStoreId = r.storeId;
    if (!r.storeId) {
      parsed.issues.push({
        code: 'STORE_UNMAPPED',
        level: 'block',
        sheet: null,
        cell: null,
        store: st.rawName,
        month: null,
        message: `門市「${st.rawName}」對不到系統門市，請在畫面指定對應門市`,
      });
    }
  }
  return parsed;
}

/**
 * 同一家店出現在多份不同督導檔：以 store_managers 的督導為準，另一份該店略過並加 STORE_DUPLICATE（warn）。
 * ownerByStoreId：store_id → 督導名稱（store_managers 的主責督導）。
 * 回傳每份檔案被略過的 rawName 清單（會就地從 stores 移除並補上問題）。
 */
export function resolveDuplicateStores(
  files: ParsedSupFile[],
  ownerByStoreId: Record<string, string | null | undefined>,
): Array<{ supervisorLabel: string | null; skipped: string[] }> {
  const holders = new Map<string, number[]>();
  files.forEach((f, fi) =>
    f.stores.forEach((s) => {
      if (!s.matchedStoreId) return;
      const list = holders.get(s.matchedStoreId) ?? [];
      list.push(fi);
      holders.set(s.matchedStoreId, list);
    }),
  );
  const skippedBy: string[][] = files.map(() => []);
  for (const [storeId, fis] of Array.from(holders.entries())) {
    const distinct = Array.from(new Set(fis));
    if (distinct.length < 2) continue;
    const owner = ownerByStoreId[storeId] ?? null;
    let keep = distinct.find((fi) => owner && files[fi].supervisorLabel === owner);
    if (keep === undefined) keep = distinct[0];
    for (const fi of distinct) {
      if (fi === keep) continue;
      const f = files[fi];
      const idx = f.stores.findIndex((s) => s.matchedStoreId === storeId);
      if (idx < 0) continue;
      const raw = f.stores[idx].rawName;
      f.stores.splice(idx, 1);
      skippedBy[fi].push(raw);
      const iss: Issue = {
        code: 'STORE_DUPLICATE',
        level: 'warn',
        sheet: null,
        cell: null,
        store: raw,
        month: null,
        message: `門市「${raw}」同時出現在「${files[keep].supervisorLabel ?? '另一份檔案'}」與「${f.supervisorLabel ?? '本檔'}」，已採用「${files[keep].supervisorLabel ?? '另一份'}」的資料，本檔該店略過`,
      };
      f.issues.push(iss);
    }
  }
  return files.map((f, i) => ({ supervisorLabel: f.supervisorLabel, skipped: skippedBy[i] }));
}

/** 督導名下應有、檔案內卻沒有的門市（STORE_MISSING_IN_FILE，warn）。 */
export function findMissingInFile(parsed: ParsedSupFile, expected: StoreRef[]): Issue[] {
  const have = new Set(parsed.stores.map((s) => s.matchedStoreId).filter(Boolean) as string[]);
  return expected
    .filter((s) => !have.has(s.id))
    .map((s) => ({
      code: 'STORE_MISSING_IN_FILE',
      level: 'warn' as const,
      sheet: null,
      cell: null,
      store: s.shortName,
      month: null,
      message: `「${s.shortName}」屬於這位督導，但檔案裡沒有這家店`,
    }));
}
