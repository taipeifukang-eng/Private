<script setup lang="ts">
// 管理工作圈（manage 權限）：圈的新增與改名、成員加入／移出／上下移、移出時選接手人。看不到任何工作內容。
import { computed, nextTick, onMounted, ref, watch } from "vue";
import Modal from "../Modal.vue";
import { api, ApiError } from "../../api";
import type { PlannerStore } from "../../lib/work-planner-store";

type Member = { id: string; name: string; title: string | null; isActive: boolean };
type Circle = { id: string; name: string; members: Member[] };
type Person = { id: string; name: string; title?: string | null; employeeCode?: string | null };

const props = defineProps<{ planner: PlannerStore }>();
const circles = ref<Circle[]>([]);
const selected = ref("");
const loading = ref(true);
const busy = ref(false);
const error = ref("");
const message = ref("");
const newName = ref("");
const rename = ref("");
const query = ref("");
const people = ref<Person[] | null>(null);
const removing = ref<Member | null>(null);
const successor = ref("");
const status = ref<HTMLElement>();
// 成員多時視窗會捲動，訊息要捲到看得到的地方
watch([error, message], async () => {
  await nextTick();
  status.value?.scrollIntoView?.({ block: "nearest" });
});

const circle = computed(() => circles.value.find((c) => c.id === selected.value));
const active = computed(() => circle.value?.members.filter((m) => m.isActive) || []);
watch(circle, (c) => (rename.value = c?.name || ""));
watch(selected, () => {
  removing.value = null;
  people.value = null;
  error.value = message.value = "";
});

async function load() {
  loading.value = true;
  try {
    circles.value = (await api<{ circles: Circle[] }>("work-planner/admin")).circles;
    if (!circle.value) selected.value = circles.value[0]?.id || "";
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function write(path: string, method: string, body: unknown, done: string): Promise<boolean> {
  if (busy.value) return false;
  busy.value = true;
  error.value = message.value = "";
  try {
    const result = await api<{ id?: string }>(`work-planner/admin/${path}`, { method, body: JSON.stringify(body) });
    await load();
    // 新增工作圈後直接切到新的那一個，避免接著把人加進原本選著的圈
    if (path === "circles" && result?.id) {
      selected.value = result.id;
      await nextTick();
    }
    await props.planner.reload();
    message.value = done;
    return true;
  } catch (e) {
    error.value = (e as Error).message;
    if (e instanceof ApiError && e.data?.code === "not_found") await load();
    return false;
  } finally {
    busy.value = false;
  }
}

async function addCircle() {
  const name = newName.value.trim();
  if (name && (await write("circles", "POST", { name }, `已新增工作圈「${name}」`))) newName.value = "";
}
async function renameCircle() {
  const name = rename.value.trim();
  if (name && name !== circle.value?.name) await write(`circles/${selected.value}`, "PATCH", { name }, "已改名");
}
async function search() {
  const q = query.value.trim();
  people.value = null;
  if (q.length < 2) {
    error.value = "請至少輸入 2 個字（姓名或員編）。";
    return;
  }
  error.value = "";
  try {
    const result = await api<any>(`work-planner/admin/people?q=${encodeURIComponent(q)}`);
    people.value = Array.isArray(result) ? result : result.people || [];
  } catch (e) {
    error.value = (e as Error).message;
  }
}
const isMember = (id: string) => active.value.some((m) => m.id === id);
const add = (person: Person) => write(`circles/${selected.value}/members`, "POST", { userId: person.id }, `已加入${person.name}`);
async function move(index: number, step: number) {
  const ids = active.value.map((m) => m.id);
  [ids[index], ids[index + step]] = [ids[index + step], ids[index]];
  await write(`circles/${selected.value}/members`, "PUT", { userIds: ids }, "已更新排序");
}
async function remove() {
  const member = removing.value;
  if (!member) return;
  const body = successor.value ? { successorId: successor.value } : {};
  if (await write(`circles/${selected.value}/members/${member.id}`, "DELETE", body, `已移出${member.name}`)) removing.value = null;
}
function askRemove(member: Member) {
  removing.value = member;
  successor.value = "";
  error.value = message.value = "";
}
const composing = (event: KeyboardEvent) => {
  if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault();
};
</script>

<template>
  <Modal title="管理工作圈" :busy="busy" dialog-class="planner-dialog" @cancel="planner.closeDialog()">
    <p v-if="error && !removing" ref="status" class="planner-error" role="alert">{{ error }}</p>
    <p v-if="message" ref="status" role="status">{{ message }}</p>
    <div v-if="loading && !circles.length" class="planner-empty" role="status">載入中…</div>
    <template v-else>
      <form class="planner-inline" @submit.prevent="addCircle" @keydown="composing">
        <input v-model="newName" name="newCircle" maxlength="30" placeholder="新工作圈名稱" aria-label="新工作圈名稱" />
        <button type="submit" :disabled="busy || !newName.trim()">新增工作圈</button>
      </form>
      <template v-if="circle">
        <label>工作圈
          <select v-model="selected" name="circle">
            <option v-for="c in circles" :key="c.id" :value="c.id">{{ c.name }}</option>
          </select>
        </label>
        <form class="planner-inline" @submit.prevent="renameCircle" @keydown="composing">
          <input v-model="rename" name="rename" maxlength="30" aria-label="工作圈名稱" />
          <button type="submit" :disabled="busy || !rename.trim() || rename.trim() === circle.name">改名</button>
        </form>
        <h3>成員（{{ active.length }} 人）</h3>
        <div v-if="!active.length" class="planner-empty">這個工作圈還沒有成員。</div>
        <ul v-else class="planner-list">
          <li v-for="(m, i) in active" :key="m.id">
            <div><strong>{{ m.name }}</strong><span class="planner-note">{{ m.title }}</span></div>
            <span class="planner-inline">
              <button type="button" :disabled="busy || i === 0" :aria-label="`${m.name}上移`" @click="move(i, -1)">上移</button>
              <button type="button" :disabled="busy || i === active.length - 1" :aria-label="`${m.name}下移`" @click="move(i, 1)">下移</button>
              <button type="button" class="danger" :disabled="busy" @click="askRemove(m)">移出</button>
            </span>
          </li>
        </ul>
        <div v-if="removing" class="notice" data-testid="planner-remove">
          <p>移出{{ removing.name }}。如果他還有未完成的工作，要指定一位接手人；已完成的工作不動。</p>
          <label>接手人
            <select v-model="successor" name="successor">
              <option value="">不指定</option>
              <option v-for="m in active.filter((x) => x.id !== removing!.id)" :key="m.id" :value="m.id">{{ m.name }}</option>
            </select>
          </label>
          <span class="planner-inline">
            <button type="button" class="primary danger" :disabled="busy" @click="remove">確定移出</button>
            <button type="button" :disabled="busy" @click="removing = null">先不要</button>
          </span>
          <p v-if="error" ref="status" class="planner-error" role="alert">{{ error }}</p>
        </div>
        <h3>加入成員</h3>
        <form class="planner-inline" @submit.prevent="search" @keydown="composing">
          <input v-model="query" name="q" placeholder="姓名或員編" aria-label="姓名或員編" />
          <button type="submit" :disabled="busy">搜尋</button>
        </form>
        <div v-if="people && !people.length" class="planner-empty">找不到符合的人。</div>
        <ul v-else-if="people" class="planner-list">
          <li v-for="p in people" :key="p.id">
            <div><strong>{{ p.name }}</strong><span class="planner-note">{{ [p.title, p.employeeCode].filter(Boolean).join("・") }}</span></div>
            <button type="button" :disabled="busy || isMember(p.id)" @click="add(p)">{{ isMember(p.id) ? "已是成員" : "加入" }}</button>
          </li>
        </ul>
      </template>
    </template>
    <div class="dialog-actions"><button type="button" :disabled="busy" @click="planner.closeDialog()">關閉</button></div>
  </Modal>
</template>
