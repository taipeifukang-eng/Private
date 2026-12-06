'use strict';
/**
 * DEV 專用「人資主管（示範）」角色：手冊截圖與 GAJ4 劇本使用。只連 DEV，可重複執行。
 *
 * 用法：
 *   node scripts/seed-ga-demo-hr-role-dev.cjs                 建立／更新角色與權限（重複執行會把權限校正成下面清單）
 *   node scripts/seed-ga-demo-hr-role-dev.cjs --with-account  另外建立示範帳號 ga-demo-hr@example.test（密碼隨機，只存在 .tmp-check/ga-demo-hr-account.json，不進版控）
 *   node scripts/seed-ga-demo-hr-role-dev.cjs --rollback      完整刪除（示範帳號、成員、角色權限、角色本身）
 *   node scripts/seed-ga-demo-hr-role-dev.cjs --list          只列出目前 DEV 的 roles 代碼與名稱（唯讀，用於查撞名）
 *
 * 撞名防護：代碼 ga_demo_hr_manager 不與角色矩陣（vue_workspace_ 前綴）、測試臨時角色（m7m8_test_ 前綴）撞名；
 * 若 DEV 已有同代碼但不是本腳本建立的角色（description 不含標記），一律停止、不覆蓋。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createClient } = require('@supabase/supabase-js');
const { assertDevEnvironment } = require('../tests/support/env-guard.cjs');

const root = path.resolve(__dirname, '..');
const ROLE_CODE = 'ga_demo_hr_manager';
const ROLE_NAME = '人資主管（示範）';
const MARK = '[DEV示範角色]';
const ROLE_DESC = `${MARK} 總務盤點上線手冊示範：人資主管（盤點核准、保管設備查詢、人員設備交接）。只存在 DEV。`;
const EMAIL = 'ga-demo-hr@example.test';
const CRED_FILE = path.join(root, '.tmp-check', 'ga-demo-hr-account.json');
// 最少權限（理由見回報）：
const PERMS = [
  'general_affairs.stocktake.approve', // 核准盤點差異報告、匯出差異報告、進盤點計畫頁
  'general_affairs.custody.view', // 異動畫面的保管設備提醒
  'general_affairs.handover.view', // 人員設備交接單、總務暫管清單兩頁（只看不能建單、結案、轉給新人；不給 manage）
  'employee.promotion.batch', // 保管設備提醒顯示在「批次異動驗證」頁
];

const rollback = process.argv.includes('--rollback');
const listOnly = process.argv.includes('--list');
const withAccount = process.argv.includes('--with-account');
const ok = (r, what) => { if (r.error) throw new Error(`${what} 失敗：${r.error.code || ''} ${r.error.message}`); return r.data; };

(async () => {
  const { env } = assertDevEnvironment({ root });
  const ref = new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
  if (!ref.startsWith('mjpd')) throw new Error('連線目標不是 DEV（ref 不是 mjpd 開頭），停止');
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

  if (listOnly) {
    const rows = ok(await db.from('roles').select('code,name,is_active').order('code'), '讀取 roles');
    for (const r of rows) console.log(`${r.code}\t${r.name}\t${r.is_active ? '' : '(停用)'}`);
    console.log(`共 ${rows.length} 個角色；撞名檢查：${rows.some((r) => r.code === ROLE_CODE) ? '已有 ' + ROLE_CODE : ROLE_CODE + ' 目前不存在'}`);
    return;
  }

  const existing = ok(await db.from('roles').select('id,code,description').eq('code', ROLE_CODE).maybeSingle(), '查角色');
  if (existing && !String(existing.description || '').includes(MARK)) throw new Error(`DEV 已有代碼 ${ROLE_CODE} 的角色但不是本腳本建立的，停止（不覆蓋）`);

  if (rollback) {
    const users = (await db.auth.admin.listUsers({ page: 1, perPage: 1000 })).data?.users || [];
    const u = users.find((x) => x.email === EMAIL);
    if (u) {
      ok(await db.from('user_roles').delete().eq('user_id', u.id), '刪 user_roles');
      const d = await db.auth.admin.deleteUser(u.id);
      if (d.error) throw new Error(`刪帳號失敗：${d.error.message}`);
    }
    if (existing) {
      ok(await db.from('user_roles').delete().eq('role_id', existing.id), '刪角色成員');
      ok(await db.from('role_permissions').delete().eq('role_id', existing.id), '刪角色權限');
      ok(await db.from('roles').delete().eq('id', existing.id), '刪角色');
    }
    try { fs.rmSync(CRED_FILE, { force: true }); } catch { /* ignore */ }
    console.log('已清除：示範帳號、角色成員、角色權限、角色');
    return;
  }

  const perms = ok(await db.from('permissions').select('id,code').in('code', PERMS), '讀權限碼');
  const missing = PERMS.filter((c) => !perms.some((p) => p.code === c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);

  let roleId = existing?.id;
  if (!roleId) roleId = ok(await db.from('roles').insert({ code: ROLE_CODE, name: ROLE_NAME, description: ROLE_DESC, is_active: true, is_system: false }).select('id').single(), '建角色').id;
  else ok(await db.from('roles').update({ name: ROLE_NAME, description: ROLE_DESC, is_active: true }).eq('id', roleId), '更新角色');
  ok(await db.from('role_permissions').delete().eq('role_id', roleId), '重設角色權限');
  ok(await db.from('role_permissions').insert(perms.map((p) => ({ role_id: roleId, permission_id: p.id, is_allowed: true }))), '寫角色權限');
  console.log(`角色 ${ROLE_CODE}（${ROLE_NAME}）已就緒，權限：${PERMS.join('、')}`);

  if (withAccount) {
    const users = (await db.auth.admin.listUsers({ page: 1, perPage: 1000 })).data?.users || [];
    let u = users.find((x) => x.email === EMAIL);
    const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
    if (!u) {
      const c = await db.auth.admin.createUser({ email: EMAIL, password, email_confirm: true, user_metadata: { full_name: '示範人資主管' } });
      if (c.error) throw new Error(`建立帳號失敗：${c.error.message}`);
      u = c.data.user;
    } else {
      const c = await db.auth.admin.updateUserById(u.id, { password });
      if (c.error) throw new Error(`重設密碼失敗：${c.error.message}`);
    }
    ok(await db.from('profiles').update({ role: 'member', job_title: '人資主管（示範）', department: '人資部', full_name: '示範人資主管' }).eq('id', u.id), '更新 profile');
    ok(await db.from('user_roles').delete().eq('user_id', u.id), '重設帳號角色');
    ok(await db.from('user_roles').insert({ user_id: u.id, role_id: roleId, is_active: true }), '綁角色');
    fs.mkdirSync(path.dirname(CRED_FILE), { recursive: true });
    fs.writeFileSync(CRED_FILE, JSON.stringify({ email: EMAIL, password, note: 'DEV 示範人資主管；用 --rollback 清除' }, null, 2));
    console.log(`示範帳號 ${EMAIL} 已建立，密碼存在 .tmp-check/ga-demo-hr-account.json`);
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
