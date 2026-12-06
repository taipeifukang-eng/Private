import crypto from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import { adminDb, cleanupM7Users, M7_EMAIL_PREFIX, M7_ROLE_PREFIX, stores } from './m7m8-fixtures';
import { apiForUser } from './cv01-fixtures';
import { clientForCredentials } from './m7m8-po-fixtures';

// 第一批（商品主檔、期初建檔、盤點、交接）整合劇本共用工具：
//  - mkPersona：建立「一個角色一個帳號」的測試人物（臨時角色 m7m8_test_gaj_*，帳號 m7m8-test-gaj-*），可掛門市名單身分，回傳可呼叫 API 的 request context 與 Supabase 客戶端。
//  - callApi：用某個人物的身分打 /api/workspace/general-affairs/**。
//  - 清除交接、盤點、期初建檔批次與測試員工的函式在 gaj-sweep.ts（cleanupM7M8 呼叫；獨立檔案避免循環載入）。
const BASE = '/api/workspace/general-affairs';

export type Persona = { key: string; id: string; email: string; password: string; client: any; api: APIRequestContext; state: any };

const must = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
  if (res.error) throw new Error(`${what} 失敗：${res.error.message}`);
  return res.data;
};

/** 建立人物：臨時角色只掛指定的權限碼；storeCode 有給就登錄為該門市的店長名單身分。 */
export async function mkPersona(key: string, perms: string[], opts: { storeCode?: string; fullName?: string } = {}): Promise<Persona> {
  const db = adminDb();
  const rows = must(await db.from('permissions').select('id,code').in('code', perms), `讀取權限碼 ${key}`) as { id: string; code: string }[];
  const have = new Set(rows.map((r) => r.code));
  const missing = perms.filter((c) => !have.has(c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);
  const email = `${M7_EMAIL_PREFIX}gaj-${key.replace(/_/g, '-')}@example.test`;
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: opts.fullName || `GAJ ${key}` } });
  if (created.error) throw new Error(`建立帳號 ${key} 失敗：${created.error.message}`);
  const uid = created.data.user.id as string;
  must(await db.from('profiles').update({ role: 'member', job_title: '測試', department: null, full_name: opts.fullName || `GAJ ${key}` }).eq('id', uid), `profile ${key}`);
  const role = must(await db.from('roles').insert({ code: `${M7_ROLE_PREFIX}gaj_${key}`, name: `GAJ 測試 ${key}`, description: '整合劇本測試臨時角色', is_active: true, is_system: false }).select('id').single(), `建立角色 ${key}`) as { id: string };
  if (rows.length) must(await db.from('role_permissions').insert(rows.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${key}`);
  must(await db.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${key}`);
  if (opts.storeCode) {
    const st = await stores();
    must(await db.from('store_managers').insert({ user_id: uid, store_id: st[opts.storeCode].id, role_type: 'store_manager', is_primary: true }), `store_managers ${key}`);
  }
  const api = await apiForUser({ key, id: uid, email, password, client: null } as any);
  return { key, id: uid, email, password, client: await clientForCredentials(email, password), api, state: await api.storageState() };
}

export async function disposePersonas(list: Persona[]) {
  for (const p of list) await p.api.dispose().catch(() => undefined);
  return cleanupM7Users();
}

export type ApiResult = { status: number; body: any };
/** 用人物身分打 API（path 不含 /api/workspace/general-affairs 前綴）。 */
export async function callApi(p: Persona, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, data?: unknown, extra: { multipart?: Record<string, any> } = {}): Promise<ApiResult> {
  const r = await p.api.fetch(`${BASE}/${path}`, { method, ...(extra.multipart ? { multipart: extra.multipart } : data !== undefined ? { data } : {}) });
  let body: any = null;
  const text = await r.text();
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: r.status(), body };
}
