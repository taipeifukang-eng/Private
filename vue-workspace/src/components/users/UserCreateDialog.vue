<script setup lang="ts">
// 新增使用者（LINE 登入開啟時）：從員工名單帶入或手動輸入、選角色，建立後詢問要不要發 LINE 綁定連結。
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { api } from "../../api";
import Modal from "../Modal.vue";
type Employee = { employee_code: string; name: string; store?: string | null; position?: string | null; account_id?: string | null };
type Role = { id: string; code: string; name: string };
const props = defineProps<{ canInvite: boolean }>();
const emit = defineEmits<{
  close: [];
  created: [];
  invite: [id: string, employeeCode: string];
  find: [employeeCode: string];
  busy: [value: boolean];
  dirty: [value: boolean];
}>();
const step = ref<"search" | "form" | "done">("search"),
  keyword = ref(""),
  results = ref<Employee[]>([]),
  searching = ref(false),
  searched = ref(false),
  manual = ref(false),
  roles = ref<Role[]>([]),
  rolesLoading = ref(true),
  rolesError = ref(""),
  busy = ref(false),
  error = ref(""),
  discard = ref(false),
  createdId = ref(""),
  createdMessage = ref("");
const empty = () => ({ full_name: "", employee_code: "", department: "", job_title: "", email: "", role_ids: [] as string[] });
const form = ref(empty()),
  baseline = ref(JSON.stringify(form.value));
const dirty = computed(() => step.value === "form" && JSON.stringify(form.value) !== baseline.value);
watch(dirty, (v) => emit("dirty", v), { flush: "sync" });

let timer: ReturnType<typeof setTimeout> | undefined,
  request = 0;
watch(keyword, (value) => {
  clearTimeout(timer);
  const current = ++request;
  results.value = [];
  searched.value = false;
  error.value = "";
  const text = value.trim();
  searching.value = text.length >= 2;
  if (!searching.value) return;
  timer = setTimeout(async () => {
    try {
      const r = await api<{ employees: Employee[] }>(`users?employees=${encodeURIComponent(text)}`);
      if (current !== request) return;
      results.value = r.employees || [];
      searched.value = true;
    } catch (e) {
      if (current === request) error.value = (e as Error).message;
    } finally {
      if (current === request) searching.value = false;
    }
  }, 300);
});
function fill(person: Employee | null) {
  manual.value = !person;
  form.value = {
    ...empty(),
    full_name: person?.name || "",
    employee_code: person?.employee_code || "",
    department: person?.store || "",
    job_title: person?.position || "",
  };
  // 從名單帶入的內容也算尚未儲存，關閉前要提醒。
  baseline.value = JSON.stringify(empty());
  error.value = "";
  step.value = "form";
}
function back() {
  form.value = empty();
  baseline.value = JSON.stringify(form.value);
  error.value = "";
  step.value = "search";
}
async function loadRoles() {
  rolesLoading.value = true;
  rolesError.value = "";
  try {
    roles.value = (await api<{ roles: Role[] }>("users?roles=1")).roles || [];
  } catch (e) {
    rolesError.value = (e as Error).message;
  } finally {
    rolesLoading.value = false;
  }
}
const selectedRoles = computed(() => roles.value.filter((r) => form.value.role_ids.includes(r.id)));
const isStoreManager = computed(() =>
  [form.value.job_title, ...selectedRoles.value.map((r) => r.name)].some((v) => v.includes("店長")),
);
async function submit() {
  if (step.value !== "form") return true;
  if (busy.value) return false;
  error.value = "";
  if (!form.value.full_name.trim() || !form.value.employee_code.trim()) {
    error.value = "姓名及員工編號不可空白";
    return false;
  }
  busy.value = true;
  emit("busy", true);
  try {
    const r = await api<{ id?: string; user_id?: string; message?: string }>("users", {
      method: "POST",
      body: JSON.stringify({
        action: "create",
        ...form.value,
        employee_code: form.value.employee_code.trim().toUpperCase(),
      }),
    });
    createdId.value = r.id || r.user_id || "";
    createdMessage.value = r.message || "已建立使用者";
    form.value.employee_code = form.value.employee_code.trim().toUpperCase();
    step.value = "done";
    emit("created");
    return true;
  } catch (e) {
    error.value = (e as Error).message;
    return false;
  } finally {
    busy.value = false;
    emit("busy", false);
  }
}
function close() {
  if (busy.value) return;
  if (dirty.value) discard.value = true;
  else emit("close");
}
onMounted(loadRoles);
onBeforeUnmount(() => {
  clearTimeout(timer);
  emit("dirty", false);
});
defineExpose({ submit });
</script>
<template>
  <Modal title="新增使用者" :busy="busy" @cancel="close">
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <div v-if="step === 'search'" class="create">
      <label>從員工名單搜尋（員工編號或姓名，至少 2 個字）<input v-model="keyword" type="search" autocomplete="off" data-testid="employee-search" /></label>
      <p v-if="searching" role="status">搜尋中…</p>
      <ul v-if="results.length" class="results">
        <li v-for="p in results" :key="p.employee_code">
          <span><strong>{{ p.employee_code }} {{ p.name }}</strong><small>{{ [p.store, p.position].filter(Boolean).join("・") || "—" }}</small></span>
          <button v-if="p.account_id" type="button" @click="emit('find', p.employee_code)">已有帳號，查看</button>
          <button v-else type="button" class="primary" @click="fill(p)">帶入</button>
        </li>
      </ul>
      <p v-else-if="searched">員工名單找不到符合的人。</p>
      <div class="dialog-actions">
        <button type="button" @click="close">取消</button>
        <button type="button" data-testid="manual-input" @click="fill(null)">手動輸入</button>
      </div>
    </div>
    <form v-else-if="step === 'form'" class="create" @submit.prevent="submit">
      <p v-if="manual" class="notice">手動輸入：此人不在員工名單，請確認員工編號正確。</p>
      <fieldset :disabled="busy">
        <label>姓名<input v-model="form.full_name" required maxlength="100" /></label>
        <label>員工編號<input v-model="form.employee_code" required maxlength="20" autocapitalize="characters" /></label>
        <label>部門／門市<input v-model="form.department" maxlength="200" /></label>
        <label>職位<input v-model="form.job_title" maxlength="200" /></label>
        <label class="wide-field">Email（可不填）<input v-model="form.email" type="email" maxlength="254" autocomplete="off" /></label>
        <div class="wide-field roles" role="group" aria-label="角色">
          <span class="roles-title">角色</span>
          <p v-if="rolesLoading" role="status">載入角色…</p>
          <p v-else-if="rolesError" class="notice error" role="alert">
            {{ rolesError }}<button type="button" @click="loadRoles">重試</button>
          </p>
          <p v-else-if="!roles.length">沒有可指派的角色，建立後請由有權限的人指派。</p>
          <label v-for="r in roles" v-else :key="r.id" class="check-row">
            <input v-model="form.role_ids" type="checkbox" :value="r.id" />{{ r.name }}
          </label>
          <small>管理員等級的角色不在這裡指派，請等本人完成 LINE 綁定後，再到角色管理加入。</small>
        </div>
      </fieldset>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="back">重新搜尋</button>
        <button type="button" :disabled="busy" @click="close">取消</button>
        <button class="primary" :disabled="busy">{{ busy ? "建立中…" : "建立使用者" }}</button>
      </div>
    </form>
    <div v-else class="create" data-testid="create-done">
      <p class="notice success" role="status">{{ createdMessage }}：{{ form.employee_code }} {{ form.full_name }}</p>
      <p v-if="isStoreManager">這位是店長，請另外到「店長管理」指派門市。</p>
      <p v-if="!form.role_ids.length">尚未指派角色；指派角色後才能發 LINE 綁定連結。</p>
      <p v-else-if="!canInvite">LINE 綁定連結要由管理員發送，請通知管理員。</p>
      <p v-else>要現在發 LINE 綁定連結嗎？之後也可以從使用者清單發送。</p>
      <div class="dialog-actions">
        <button type="button" @click="emit('close')">{{ form.role_ids.length && canInvite ? "稍後再說" : "關閉" }}</button>
        <button
          v-if="form.role_ids.length && props.canInvite"
          type="button"
          class="primary"
          @click="emit('invite', createdId, form.employee_code)"
        >
          發送 LINE 綁定連結
        </button>
      </div>
    </div>
  </Modal>
  <Modal v-if="discard" title="放棄未儲存內容？" @cancel="discard = false">
    <p>關閉後將清除這次輸入的內容。</p>
    <div class="dialog-actions">
      <button type="button" @click="discard = false">繼續編輯</button>
      <button type="button" class="danger" @click="emit('close')">放棄變更</button>
    </div>
  </Modal>
</template>
<style scoped>
.create {
  display: grid;
  gap: 14px;
}
.create p {
  margin: 0;
}
.create fieldset {
  border: 0;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
.wide-field {
  grid-column: 1 / -1;
}
.results {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 300px;
  overflow: auto;
}
.results li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);
}
.results small {
  display: block;
  color: var(--muted);
}
.roles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 14px;
}
/* 沒有空格的長角色名稱要能換行，不能蓋到隔壁欄 */
.roles > label {
  min-width: 0;
  overflow-wrap: anywhere;
}
.roles > :not(label) {
  grid-column: 1 / -1;
}
.roles-title {
  font-size: 13px;
  font-weight: 600;
}
.roles small {
  color: var(--muted);
}
@media (max-width: 560px) {
  .create fieldset,
  .roles {
    grid-template-columns: 1fr;
  }
}
</style>
