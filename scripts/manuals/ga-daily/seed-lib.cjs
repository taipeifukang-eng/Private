'use strict';
// 總務日常作業手冊的示範資料工具：只連 DEV。所有資料名稱／備註／標題以 GAP1M- 開頭，帳號 gap1m-test-、角色 gap1m_、門市 GAP1M01。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', '..', '..');
const { assertDevEnvironment } = require(path.join(root, 'tests', 'support', 'env-guard.cjs'));
const { createClient } = require(path.join(root, 'node_modules', '@supabase', 'supabase-js'));
const C = require('./cleanup.cjs');

const STATE_FILE = path.join(root, '.tmp-check', 'ga-daily-state.json');
const ACCOUNTS_FILE = path.join(root, '.tmp-check', 'ga-daily-accounts.json');
const { env } = assertDevEnvironment({ root });
if (!new URL(env.NEXT_PUBLIC_SUPABASE_URL).hostname.startsWith('mjpd')) throw new Error('不是 DEV');
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const loadState = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) : {});
const saveState = (s) => { fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2)); };
const patchState = (p) => { const s = { ...loadState(), ...p }; saveState(s); return s; };
const accounts = () => JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8')).accounts;

const ok = (r, what) => { if (r.error) throw new Error(`${what} 失敗：${r.error.code || ''} ${r.error.message}`); return r.data; };
const key = () => crypto.randomUUID();
const taipeiDay = (plus = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + plus * 86_400_000));
const yearsBack = (d, n) => `${Number(d.slice(0, 4)) - n}${d.slice(4)}`;

function taxIdOk(t) {
  const w = [1, 2, 1, 2, 1, 2, 4, 1];
  let sum = 0;
  for (let i = 0; i < 8; i += 1) { const p = Number(t[i]) * w[i]; sum += Math.floor(p / 10) + (p % 10); }
  return sum % 10 === 0 || (t[6] === '7' && (sum + 1) % 10 === 0);
}
function uniqueTaxId() {
  for (;;) { const t = String(90000000 + Math.floor(Math.random() * 9999999)); if (taxIdOk(t)) return t; }
}

const G = (c) => `general_affairs.${c}`;
const PERMS = {
  ga: ['service_center.access', 'work_order.manage', 'work_order.update', 'work_order.view_all', 'request.manage', 'request.view_all', 'request.create', 'work_order_cost.view', 'work_order_cost.manage',
    'purchase_payment.manage', 'purchase_payment.view', 'vendor.manage', 'vendor.view', 'service_center.force_close', 'equipment.manage', 'equipment.view', 'due_board.view', 'due_board.manage',
    'item_master.manage', 'item_master.view', 'purchase_review.manage', 'purchase_review.view', 'inventory_transaction.manage', 'part.view', 'part.manage', 'inventory_location.manage'].map(G),
  sm: ['service_center.access', 'request.create', 'request.view_own_store', 'request.confirm_own_store', 'request.comment_own_store', 'work_order.view_own_store', 'maintenance_request.create'].map(G),
};

async function mkPersona(k, fullName, storeId) {
  const perms = PERMS[k];
  const rows = ok(await admin.from('permissions').select('id,code').in('code', perms), `讀取權限碼 ${k}`);
  const missing = perms.filter((c) => !rows.some((r) => r.code === c));
  if (missing.length) throw new Error(`DEV 缺少權限碼：${missing.join('、')}`);
  const email = `${C.EMAIL_PREFIX}${k}@example.test`;
  const password = `${crypto.randomBytes(18).toString('base64url')}aA1!`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: fullName } });
  if (created.error) throw new Error(`建立帳號 ${k} 失敗：${created.error.message}`);
  const uid = created.data.user.id;
  ok(await admin.from('profiles').update({ role: 'member', job_title: k === 'ga' ? '總務' : '店長', department: null, full_name: fullName }).eq('id', uid), `profile ${k}`);
  const role = ok(await admin.from('roles').insert({ code: `${C.ROLE_PREFIX}${k}`, name: `GAP1M 手冊示範 ${k}`, description: '總務日常作業手冊示範用臨時角色', is_active: true, is_system: false }).select('id').single(), `角色 ${k}`);
  ok(await admin.from('role_permissions').insert(rows.map((p) => ({ role_id: role.id, permission_id: p.id, is_allowed: true }))), `角色權限 ${k}`);
  ok(await admin.from('user_roles').insert({ user_id: uid, role_id: role.id, is_active: true }), `user_roles ${k}`);
  if (storeId) ok(await admin.from('store_managers').insert({ user_id: uid, store_id: storeId, role_type: 'store_manager', is_primary: true }), `store_managers ${k}`);
  return { email, password, id: uid };
}

/** 以某個示範帳號登入（anon key），回傳 supabase client，用來呼叫需要使用者身分的 RPC。 */
async function clientFor(role) {
  const a = accounts()[role];
  const c = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const l = await c.auth.signInWithPassword({ email: a.email, password: a.password });
  if (l.error) throw new Error(`登入 ${role} 失敗：${l.error.message}`);
  return c;
}
/** 呼叫 RPC，失敗或 ok=false 一律丟錯。 */
async function fn(client, name, args) {
  const r = await client.rpc(name, args);
  if (r.error) throw new Error(`${name} 失敗：${r.error.message}`);
  if (r.data && r.data.ok === false) throw new Error(`${name} 被拒絕：${JSON.stringify(r.data).slice(0, 500)}`);
  return r.data;
}

module.exports = { admin, env, loadState, saveState, patchState, accounts, ok, key, taipeiDay, yearsBack, uniqueTaxId, PERMS, mkPersona, clientFor, fn, ACCOUNTS_FILE, STATE_FILE, root, C };
