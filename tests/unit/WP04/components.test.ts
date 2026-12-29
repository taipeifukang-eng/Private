// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeepAlive, defineComponent, h, ref, shallowRef } from 'vue';
import type { PlannerBoard, PlannerTask } from '../../../lib/workspace/work-planner/types';
import { PLANNER, loadSfc } from './load-sfc';

const Gantt = loadSfc('PlannerGantt.vue');
const Mine = loadSfc('PlannerMine.vue');
const Load = loadSfc('PlannerLoad.vue');

const task = (id: string, patch: Partial<PlannerTask> = {}): PlannerTask => ({
  id, projectId: 'p1', title: `工作${id}`, description: '', ownerId: 'me', requesterId: 'me',
  startDate: '2026-12-30', dueDate: '2027-01-05', agreedDue: '2027-01-05', status: 'doing',
  blockReason: null, returnReason: null, lastMoveReason: null, doneDate: null, isPrivate: false, checks: [], version: 1, ...patch,
});

function setup(Component: any, tasks: PlannerTask[], opts: { edit?: boolean; narrow?: boolean } = {}) {
  const board = shallowRef<PlannerBoard>({
    me: 'me', today: '2026-12-29', caps: { edit: opts.edit ?? true, manage: false },
    circles: [{ id: 'c', name: '高階主管' }], circle: { id: 'c', name: '高階主管' },
    members: [
      { id: 'me', name: '王一', title: '總經理', isActive: true },
      { id: 'boss', name: '李二', title: null, isActive: true },
      { id: 'gone', name: '張三', title: null, isActive: false },
    ],
    projects: [{ id: 'p1', name: '新店開幕', archived: false }, { id: 'p9', name: '舊專案', archived: true }],
    tasks,
    holidays: [{ date: '2027-01-01', name: '元旦', type: 'national_holiday' }, { date: '2027-01-02', name: '補班', type: 'makeup_workday' }],
  });
  const planner = {
    board, loading: ref(false), error: ref(''), busy: ref(false), narrow: ref(opts.narrow ?? false),
    reload: vi.fn(), memberName: (id: string) => board.value.members.find((m) => m.id === id)?.name ?? '',
    setStatus: vi.fn(async () => {}), setDates: vi.fn(async () => true), returnTask: vi.fn(async () => {}),
    openTask: vi.fn(), newTask: vi.fn(), assign: vi.fn(), newProject: vi.fn(), editProject: vi.fn(), openTrash: vi.fn(),
  };
  const wrapper = mount(Component, { global: { provide: { [PLANNER as symbol]: planner } }, attachTo: document.body });
  mounted.push(wrapper);
  return { wrapper, planner };
}
const mounted: { unmount(): void }[] = [];
afterEach(() => { mounted.splice(0).forEach((w) => w.unmount()); });

const pointer = (target: EventTarget, type: string, clientX = 0, pointerType = 'mouse') =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX, pointerId: 1, button: 0, pointerType }));
const barOf = (w: ReturnType<typeof setup>['wrapper'], id = '1') => w.find<HTMLButtonElement>(`[data-bar="${id}"]`);

describe('甘特圖', () => {
  it('拖曳移動：放開後用新日期呼叫 setDates，隨後的 click 不開視窗', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1')]);
    const bar = barOf(wrapper);
    const left = bar.element.style.left;
    pointer(bar.element, 'pointerdown', 100);
    pointer(document, 'pointermove', 100 + 28 * 2);
    await flushPromises();
    expect(parseFloat(bar.element.style.left)).toBe(parseFloat(left) + 56);
    expect(wrapper.text()).toContain('截止 1/7（四）');
    pointer(document, 'pointerup', 156);
    bar.element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    await flushPromises();
    expect(planner.setDates).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }), '2027-01-01', '2027-01-07');
    expect(planner.openTask).not.toHaveBeenCalled();
  });

  it('拖右緣只改截止日', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1')]);
    pointer(barOf(wrapper).find('[data-grip]').element, 'pointerdown', 200);
    pointer(document, 'pointermove', 200 - 28);
    pointer(document, 'pointerup', 172);
    await flushPromises();
    expect(planner.setDates).toHaveBeenCalledWith(expect.anything(), '2026-12-30', '2027-01-04');
  });

  it('setDates 回 false（取消原因視窗或失敗）時工作條彈回；等待中先停在新位置', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1')]);
    let answer!: (ok: boolean) => void;
    planner.setDates.mockImplementation(() => new Promise<boolean>((r) => { answer = r; }));
    const bar = barOf(wrapper);
    const left = bar.element.style.left;
    pointer(bar.element, 'pointerdown', 0);
    pointer(document, 'pointermove', 84);
    pointer(document, 'pointerup', 84);
    await flushPromises();
    expect(parseFloat(bar.element.style.left)).toBe(parseFloat(left) + 84);
    answer(false);
    await flushPromises();
    expect(bar.element.style.left).toBe(left);
  });

  it('pointercancel：彈回且不送出', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1')]);
    const bar = barOf(wrapper);
    const left = bar.element.style.left;
    pointer(bar.element, 'pointerdown', 0);
    pointer(document, 'pointermove', 84);
    pointer(document, 'pointercancel', 84);
    pointer(document, 'pointerup', 84);
    await flushPromises();
    expect(bar.element.style.left).toBe(left);
    expect(planner.setDates).not.toHaveBeenCalled();
  });

  it('觸控不拖曳，點一下開視窗', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1')]);
    const bar = barOf(wrapper);
    pointer(bar.element, 'pointerdown', 0, 'touch');
    pointer(document, 'pointermove', 84, 'touch');
    pointer(document, 'pointerup', 84, 'touch');
    await bar.trigger('click');
    expect(planner.setDates).not.toHaveBeenCalled();
    expect(planner.openTask).toHaveBeenCalledWith('1');
  });

  it('不是負責人也不是交辦人：拖不動並說明原因', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1', { ownerId: 'boss', requesterId: 'boss' })]);
    const bar = barOf(wrapper);
    expect(bar.classes()).toContain('ro');
    expect(bar.find('[data-grip]').exists()).toBe(false);
    pointer(bar.element, 'pointerdown', 0);
    pointer(document, 'pointermove', 84);
    pointer(document, 'pointerup', 84);
    await flushPromises();
    expect(planner.setDates).not.toHaveBeenCalled();
    expect(wrapper.find('[role="status"]').text()).toContain('只能查看');
  });

  it('只有檢視權：沒有新增、編輯、拖曳入口', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1')], { edit: false });
    expect(wrapper.find('.new-project').exists()).toBe(false);
    expect(wrapper.find('.add-task').exists()).toBe(false);
    expect(wrapper.find('.edit-project').exists()).toBe(false);
    expect(wrapper.find('[data-grip]').exists()).toBe(false);
    expect(wrapper.find('.archived').exists()).toBe(false);
    pointer(barOf(wrapper).element, 'pointerdown', 0);
    pointer(document, 'pointermove', 84);
    pointer(document, 'pointerup', 84);
    await flushPromises();
    expect(planner.setDates).not.toHaveBeenCalled();
  });

  it('逾期紅框、今天直線、假日底色（補班日不算）、落後訊息、收合', async () => {
    const { wrapper } = setup(Gantt, [task('1', { startDate: '2026-12-20', dueDate: '2026-12-22' })]);
    expect(barOf(wrapper).classes()).toContain('late');
    expect(wrapper.find('.nowline').exists()).toBe(true);
    const hol = wrapper.findAll('.ghead .tick.hol').map((x) => x.element as HTMLElement);
    const lefts = hol.map((x) => parseFloat(x.style.left));
    expect(lefts).toContain(31 * 28); // 2027-01-01 元旦
    expect(lefts).not.toContain(32 * 28); // 2027-01-02 週六補班
    expect(wrapper.find('.proj').classes()).toContain('behind');
    expect(wrapper.find('.proj').text()).toContain('落後 1 件・完成 0／1');
    await wrapper.find('.fold').trigger('click');
    expect(wrapper.find('[data-bar="1"]').exists()).toBe(false);
  });

  it('週／月縮放、封存專案只列在下方可取消封存', async () => {
    const { wrapper, planner } = setup(Gantt, [task('1')]);
    const width = parseFloat(barOf(wrapper).element.style.width);
    await wrapper.find('[data-zoom="month"]').trigger('click');
    expect(parseFloat(barOf(wrapper).element.style.width)).toBeLessThan(width);
    expect(wrapper.findAll('[data-project]')).toHaveLength(1);
    await wrapper.find('.archived button').trigger('click');
    expect(planner.editProject).toHaveBeenCalledWith(expect.objectContaining({ id: 'p9' }));
  });
});

describe('甘特圖分頁保留', () => {
  it('切到別的分頁再切回來，捲動位置還在', async () => {
    const show = ref(true);
    const Host = defineComponent(() => () => h(KeepAlive, null, { default: () => (show.value ? h(Gantt) : h('p')) }));
    const { wrapper } = setup(Host, [task('1')]);
    await flushPromises();
    const wrap = () => wrapper.find('.gantt-wrap').element as HTMLElement;
    wrap().scrollLeft = 123;
    await wrapper.find('.gantt-wrap').trigger('scroll');
    show.value = false;
    await flushPromises();
    show.value = true;
    await flushPromises();
    expect(wrap().scrollLeft).toBe(123);
  });
});

describe('我的工作', () => {
  const tasks = [
    task('late', { dueDate: '2026-12-22', startDate: null }),
    task('week', { dueDate: '2027-01-03', startDate: null, requesterId: 'boss', agreedDue: '2027-01-01' }),
    task('none', { dueDate: null, startDate: null, agreedDue: null }),
    task('done', { status: 'done' }),
    task('out', { ownerId: 'boss', status: 'done' }),
  ];

  it('分組、件數、狀態按鈕與已刪除入口', async () => {
    const { wrapper, planner } = setup(Mine, tasks);
    expect(wrapper.findAll('[data-tab]').map((b) => b.text())).toEqual(['我要做的 3', '別人交辦給我的 1', '我交辦出去的 0']);
    expect(wrapper.findAll('.sect h2').map((h) => h.text())).toEqual(['逾期1 件', '今天與本週1 件', '未排日期1 件']);
    expect(wrapper.find('[data-task="late"]').text()).toContain('逾期 7 天');
    expect(wrapper.find('[data-task="week"]').text()).toContain('日期改過');
    await wrapper.find('[data-task="late"] [data-status="doing"]').trigger('click');
    expect(planner.setStatus).not.toHaveBeenCalled();
    await wrapper.find('[data-task="late"] [data-status="done"]').trigger('click');
    expect(planner.setStatus).toHaveBeenCalledWith(expect.objectContaining({ id: 'late' }), 'done');
    await wrapper.find('.trash').trigger('click');
    expect(planner.openTrash).toHaveBeenCalled();
  });

  it('交辦人對已完成的工作看得到「退回」；只有檢視權時沒有任何寫入入口', async () => {
    const { wrapper, planner } = setup(Mine, tasks);
    await wrapper.find('[data-tab="out"]').trigger('click');
    await wrapper.find('[data-task="out"] .send-back').trigger('click');
    expect(planner.returnTask).toHaveBeenCalled();

    const view = setup(Mine, tasks, { edit: false }).wrapper;
    expect(view.find('[data-status]').exists()).toBe(false);
    expect(view.find('.trash').exists()).toBe(false);
  });
});

describe('工作量', () => {
  const tasks = [
    task('a', { dueDate: '2026-12-22', startDate: null }),
    task('b', { status: 'blocked', blockReason: '等廠商', dueDate: '2026-12-31' }),
    task('c', { status: 'done', doneDate: '2026-12-29' }),
    task('d', { ownerId: 'boss' }),
  ];

  it('件數、預設展開自己、交辦入口；已移出且沒有未完成工作的人不列', async () => {
    const { wrapper, planner } = setup(Load, tasks);
    expect(wrapper.findAll('[data-member]').map((c) => c.attributes('data-member'))).toEqual(['me', 'boss']);
    expect(wrapper.find('[data-member="me"]').findAll('dd').map((d) => d.text())).toEqual(['2', '1', '1', '1', '1']);
    expect(wrapper.find('.expanded h2').text()).toBe('王一未完成的工作');
    await wrapper.find('[data-member="boss"] .pname').trigger('click');
    expect(wrapper.find('.expanded h2').text()).toBe('李二未完成的工作');
    await wrapper.find('[data-member="boss"] .assign').trigger('click');
    expect(planner.assign).toHaveBeenCalledWith('boss');
  });

  it('只有檢視權沒有交辦按鈕；手機的清單接在該人卡片後面', () => {
    const { wrapper } = setup(Load, tasks, { edit: false, narrow: true });
    expect(wrapper.find('.assign, .assign-all').exists()).toBe(false);
    expect(wrapper.find('[data-member="me"]').element.nextElementSibling?.className).toContain('expanded');
  });
});
