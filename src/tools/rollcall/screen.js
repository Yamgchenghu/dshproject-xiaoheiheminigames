/**
 * 随机点名系统 —— 小程序版。
 *
 * 【为什么和网页版结构不同】网页版是一个独立页面，可以直接 document.body
 *   当容器、可以给 body 加 class 做小窗。小程序里没有自己的 body，
 *   所有东西都得挂在工具页给的一个 div 里，所以这里全部用作用域内的
 *   局部引用，不碰 document.body、不用 #id 全局查。
 *
 * 【算法一个字都没改】滚动减速、50% 指定、避重阈值、集合运算方向，
 *   全部照抄 core.js —— 那是用户手写的算法，改一个数都会变味道。
 *   这里只负责「把同样的状态画到 DOM 上」。
 *
 * 【名单是隐私】原版的班级名单是真实学生姓名，不进代码、不进仓库。
 *   这里只用示例姓名（张一、王二…），用户要用的名单由他自己导入。
 */
import { h } from '../../core/util.js';
import { toast } from '../../ui/toast.js';
import { openGlobalSettings } from '../../ui/global.js';
import { readScope, writeScope } from '../../core/save.js';
import { importText } from '../../sdk/files.js';
import {
  SetMode, computeSet, parseRoster, eligiblePool, pickCandidate,
  rebuildPool, setOpSummary, ROLL,
} from './core.js';
import './rollcall.css';

// 滚动一格的行高。原版三行名字间距恒为 145，这里不变。
const LINE_H = 145;
const DEV_UNLOCK_CLICKS = 7;

/* 示例名单。故意用「张一 / 王二」这种明显的假名，
 * 避免任何人把示例当成真实数据。 */
const DEMO = {
  '示例 A 班': ['张一', '王二', '李三', '赵四', '钱五', '孙六', '周七', '吴八'],
  '示例 B 班': ['张一', '王二', '李三', '郑九', '冯十', '陈十一'],
  '示例 C 班': ['林十二', '何十三', '高十四', '罗十五', '梁十六'],
};

export async function openRollcallScreen({ onExit }) {
  const state = {
    classes: [],
    curIndex: 0,
    cmpIndex: -1,
    mode: SetMode.NONE,
    avoid: false,
    guard: false,
    guardName: '',
    spec: false,
    specName: '',
    drawn: new Set(),
    base: [],
    students: [],
    pool: [],
    rolling: false,
    speed: 8,
    time: 0,
    y: ROLL.Y_START,
    sec: '',
    mid: '',
    cur: '',
    result: '',
    devUnlocked: false,
    devClicks: 0,
    devLog: [],
  };

  /* ---------------- 壳 ---------------- */

  const header = h('div', { class: 'tool-header' }, [
    h('button', { class: 'hud-back', onclick: () => exit() }, '‹'),
    h('h1', {}, '随机点名'),
    h('button', { class: 'icon-btn', title: '设置', onclick: () => openSettings() }, '⚙'),
  ]);

  const root = h('div', { class: 'roll-root' });
  const screen = h('div', {
    style: {
      position: 'fixed', inset: '0', background: 'var(--bg)', zIndex: '60',
      display: 'flex', flexDirection: 'column',
    },
  }, [header, root]);
  document.body.appendChild(screen);

  function exit() {
    stopRoll();
    saveState();
    screen.remove();
    if (onExit) onExit();
  }

  /* ---------------- DOM ---------------- */

  const classList = h('ul', { class: 'class-list' });
  const btnImport = h('button', { class: 'btn btn-mini wide', onclick: () => doImport() }, '导入名单 .txt');
  const classesPanel = h('aside', { class: 'panel classes' }, [
    h('div', { class: 'panel-head' }, [
      h('h2', {}, '班级'),
      h('button', { class: 'btn btn-mini', title: '重算抽取池', onclick: () => { refreshPool(); renderAll(); toast('已刷新'); } }, '⟳'),
    ]),
    classList,
    h('div', { class: 'panel-foot' }, [btnImport]),
  ]);

  const rlSec = h('div', { class: 'roll-line' });
  const rlMid = h('div', { class: 'roll-line' }, '点 击 此 处 开 始');
  const rlCur = h('div', { class: 'roll-line' });
  const rollBox = h('div', {
    class: 'roll-box', role: 'button', tabindex: '0',
    onclick: () => startDraw(),
  }, [h('div', { class: 'roll-window' }, [rlSec, rlMid, rlCur])]);

  const btnIntersect = h('button', { class: 'btn btn-mode', onclick: () => setMode(SetMode.INTERSECT) }, '交集模式');
  const btnDiff = h('button', { class: 'btn btn-mode', onclick: () => setMode(SetMode.DIFFERENCE) }, '差集模式');
  const btnCompare = h('button', { class: 'compare-chip', title: '切换对照班级' }, '对照：—');
  const tAvoid = h('button', { class: 'chip', onclick: () => { state.avoid = !state.avoid; refreshPool(); renderAll(); } }, '避重');
  const tGuard = h('button', { class: 'chip', onclick: () => {
    if (!state.guard && state.pool.length) state.guardName = state.pool[0];
    state.guard = !state.guard;
    refreshPool(); renderAll();
  } }, '规避');
  const tSpec = h('button', { class: 'chip', onclick: () => pickSpecified() }, '指定');

  const classMeta = h('span', { class: 'meta' }, '—');

  const stagePanel = h('section', { class: 'panel stage' }, [
    rollBox,
    h('div', { class: 'stage-foot' }, [
      h('div', { class: 'mode-row' }, [btnIntersect, btnDiff, btnCompare]),
      h('div', { class: 'toggle-row' }, [tAvoid, tGuard, tSpec]),
    ]),
  ]);

  const shell = h('div', { class: 'rc-shell' }, [
    h('div', { class: 'topbar' }, [
      h('div', { class: 'brand' }, [
        h('span', { class: 'brand-mark' }, '🎲'),
        h('div', {}, [h('h1', {}, '随机点名'), h('p', {}, 'v2.1.2.8.pre2')]),
      ]),
      h('div', { class: 'topbar-right' }, [classMeta]),
    ]),
    h('main', { class: 'layout' }, [classesPanel, stagePanel]),
  ]);
  root.appendChild(shell);
  btnCompare.addEventListener('click', () => {
    if (state.mode === SetMode.NONE) setMode(SetMode.INTERSECT);
    else cycleCompare();
  });
  /* ---------------- 名单与抽取池 ---------------- */

  function curClass() { return state.classes[state.curIndex] || null; }
  function cmpClass() {
    if (state.mode === SetMode.NONE) return null;
    return state.classes[state.cmpIndex] || null;
  }
  function cmpName() { const c = cmpClass(); return c ? c.name : ''; }

  /** 重算抽取池。任何影响范围的操作都要调它。 */
  function refreshPool() {
    const c = curClass();
    if (!c) { state.base = []; state.students = []; state.pool = []; return; }

    const r = rebuildPool({
      all: c.students,
      mode: state.mode,
      otherRoster: cmpClass() ? cmpClass().students : null,
      avoidMode: state.guard,
      avoidName: state.guardName,
      blocked: [],
      specified: state.spec,
      specifiedName: state.specName,
    });

    state.base = r.base;
    state.students = r.students;

    /* 避重为什么在这里过滤：refreshPool 每次都从原始名单重算，
     * 如果只在抽取后改 students，下一次重算就会把移除结果冲掉。
     * 所以已抽中的人记在 drawn 里，重算时统一排除。 */
    let pool = r.pool;
    if (state.avoid && state.drawn.size) {
      pool = pool.filter((n) => !state.drawn.has(n));
    }
    state.pool = pool;
    for (const w of r.warnings) toast(w);
  }

  /* ---------------- 渲染 ---------------- */

  function renderClasses() {
    classList.innerHTML = '';
    if (!state.classes.length) {
      classList.appendChild(h('li', { class: 'class-item' }, '没有可用的班级名单'));
      return;
    }
    state.classes.forEach((c, i) => {
      const isSel = i === state.curIndex;
      const isCmp = state.mode !== SetMode.NONE && i === state.cmpIndex;
      const li = h('li', {
        class: 'class-item' + (isSel ? ' sel' : '') + (isCmp ? ' cmp' : ''),
        onclick: () => chooseClass(i),
      }, [
        h('span', { class: 'cname' }, c.name),
        h('span', { class: 'ccount' }, c.students.length + ' 人'),
      ]);
      classList.appendChild(li);
    });
  }

  function renderStage() {
    if (!state.rolling) rlMid.textContent = state.result || '点 击 此 处 开 始';
    btnIntersect.classList.toggle('on', state.mode === SetMode.INTERSECT);
    btnDiff.classList.toggle('on', state.mode === SetMode.DIFFERENCE);
    tAvoid.classList.toggle('on', state.avoid);
    tGuard.classList.toggle('on', state.guard);
    tSpec.classList.toggle('on', state.spec);
    btnCompare.textContent = '对照：' + (cmpName() || '—');
    btnCompare.classList.toggle('on', state.mode !== SetMode.NONE);
    const c = curClass();
    classMeta.textContent = c
      ? c.name + ' · ' + state.pool.length + ' / ' + state.base.length + ' 人'
        + (state.avoid && state.drawn.size ? '（已抽 ' + state.drawn.size + '）' : '')
      : '—';
  }

  function renderAll() { renderClasses(); renderStage(); }

  /* ---------------- 抽取 ---------------- */

  /* 滚动过程中一律纯随机。
   * 【为什么指定只在定格时生效】滚动一次会换十几个名字，如果每次换名都按 50%
   * 给指定的人，最终命中的概率会被放大到 56% 以上，而且越滚越偏。
   * 原版的 50% 是「这一次抽取」的概率，所以只在最后一格应用。 */
  function nextName() { return pickCandidate(state.pool) || ''; }

  let rafId = 0;

  function stopRoll() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    state.rolling = false;
  }

  function startDraw() {
    if (state.rolling) return;
    refreshPool();
    if (!state.pool.length) { toast('抽取池为空：检查班级名单与规避设置'); return; }

    /* 原版 start_draw：y=290, speed=8, time=0, 先随机一个人放进「当前」行 */
    state.rolling = true;
    state.result = '';
    state.y = ROLL.Y_START;
    state.speed = 8;
    state.time = 0;
    state.sec = '';
    state.mid = '';
    state.cur = nextName();
    loop();
  }

  function loop() {
    /* 【逐行照抄 main-0922old.py 的滚动算法】
     *    random_y -= random_speed*(1.1+random_speed*0.2)*2      ← 浮点，不取整
     *    if random_speed > 2: random_time += 1
     *         if random_time > 130 - random_speed*22: 归零、speed -= 1
     *    if random_y < 145: 复位 290、三层名字下移、换人
     *         if random_speed == 2: 再等 3 格才把 speed 降 1（这才是最后的顿挫）
     *         if random_speed == 1: 定格
     *
     * 【为什么最后会有明显的「拖一下」】因为 speed 到 2 之后并不立刻停，
     * 还要再滚 3 整格，期间 random_time 数到 3 才降到 1。
     * 这个停顿是原版手感的核心，不是 bug，不能优化掉。 */
    const step = state.speed * (1.1 + state.speed * 0.2) * 2;
    state.y -= step;

    if (state.speed > 2) {
      state.time += 1;
      if (state.time > 130 - state.speed * 22) {
        state.time = 0;
        state.speed -= 1;
      }
    }

    if (state.y >= ROLL.TOP_LIMIT) {
      paintTrack(state.y);
      rafId = requestAnimationFrame(loop);
      return;
    }

    // 走完一格
    state.y = ROLL.Y_START;
    state.sec = state.mid;
    state.mid = state.cur;
    state.cur = nextName();

    if (state.speed === 2) {
      state.time += 1;
      if (state.time === 3) { state.speed = 1; state.time = 0; }
    }

    if (state.speed === 1) {
      // 定格：中奖的是中间那行（random_student_last）
      state.speed = 8;
      state.time = 0;
      state.rolling = false;
      state.sec = '';
      if (state.spec) {
        // 指定模式只在最终定格时应用一次
        const pick = pickCandidate(state.pool, { specified: true, specifiedName: state.specName });
        if (pick) state.mid = pick;
      }
      state.cur = '';
      state.result = state.mid;
      paintTrack(ROLL.Y_START);
      onSettled(state.result);
      return;
    }

    paintTrack(state.y);
    rafId = requestAnimationFrame(loop);
  }

  /** 把 y 换算成三条名字的位置，与原版三个 moutput 调用一一对应。
   *  原版：random_student 画在 random_y-20，_last 在 -165，_lastsec 在 -310。 */
  function paintTrack(y) {
    /* 【三行位置】原版：random_student 画在 random_y-20（最下），
     * _last 在 -165（中间），_lastsec 在 -310（最上）。行距恒为 145。
     * 所以以「中间行」为基准：它随 y 走，另两行各偏 ±145。 */
    const shift = y - ROLL.Y_START;
    rlMid.style.transform = 'translateY(' + shift.toFixed(2) + 'px)';
    rlCur.style.transform = 'translateY(' + (shift + LINE_H).toFixed(2) + 'px)';
    rlSec.style.transform = 'translateY(' + (shift - LINE_H).toFixed(2) + 'px)';
    rlCur.textContent = state.cur || '';
    rlMid.textContent = state.mid || '';
    rlSec.textContent = state.sec || '';
  }

  function onSettled(name) {
    if (!name) return;
    if (state.avoid) {
      state.drawn.add(name);
      /* 剩余不足时重置：阈值与原版一致 min(15, max(1, 总人数/3)) */
      const floor = Math.min(15, Math.max(1, Math.trunc(state.base.length / 3)));
      const left = state.base.length - state.drawn.size;
      if (left <= floor) {
        state.drawn.clear();
        toast('避重：剩余不足，已重置抽取池');
      } else {
        toast('避重：已移除 ' + name + '，剩余 ' + left + ' 人');
      }
      refreshPool();
    }
    paintTrack(ROLL.Y_START);
    renderAll();
    saveState();
  }

  /* ---------------- 交互 ---------------- */

  function chooseClass(i) {
    if (i < 0 || i >= state.classes.length) return;
    if (state.rolling) return;
    state.curIndex = i;
    state.drawn.clear();
    // 对照班不能是本班，自动挪一个
    if (state.cmpIndex === i) state.cmpIndex = (i + 1) % state.classes.length;
    state.result = '';
    refreshPool();
    renderAll();
    saveState();
  }

  function ensureCompare() {
    if (state.cmpIndex >= 0 && state.cmpIndex !== state.curIndex) return true;
    if (state.classes.length < 2) { toast('只有一个班级，无法做集合运算'); return false; }
    state.cmpIndex = (state.curIndex + 1) % state.classes.length;
    return true;
  }

  function setMode(m) {
    if (state.rolling) return;
    if (state.mode === m) { state.mode = SetMode.NONE; }
    else {
      if (!ensureCompare()) return;
      state.mode = m;
    }
    refreshPool();
    renderAll();
    saveState();
  }

  function cycleCompare() {
    if (state.classes.length < 2) return;
    let n = state.cmpIndex;
    for (let k = 0; k < state.classes.length; k++) {
      n = (n + 1) % state.classes.length;
      if (n !== state.curIndex) break;
    }
    state.cmpIndex = n;
    refreshPool();
    renderAll();
    saveState();
  }

  /* ---------------- 指定模式 ---------------- */

  /* 【原版是怎么做的】指定模式写死了一个人名，打开后有一半概率抽到那个人。
   * 这里把名字做成可选的，语义不变。
   * 【为什么是 50%】原版就是 50%：既要「保证能抽到」，又不能每次都点同一个人，
   * 否则全班立刻看出来。这个概率是有意为之，不是随手写的。 */
  function pickSpecified() {
    if (state.spec) {
      state.spec = false;
      refreshPool(); renderAll(); saveState();
      toast('指定模式已关闭');
      return;
    }
    if (!state.pool.length) { toast('抽取池为空'); return; }

    const names = state.pool.slice();
    const wrap = h('div', { class: 'pick-grid' });
    for (const n of names) {
      wrap.appendChild(h('button', {
        class: 'pick-chip',
        onclick: () => {
          state.specName = n;
          state.spec = true;
          box.remove();
          refreshPool(); renderAll(); saveState();
          toast('指定模式 → ' + n);
        },
      }, n));
    }
    const box = h('div', { class: 'overlay' }, [
      h('div', { class: 'overlay-card', style: { width: 'min(460px, 100%)' } }, [
        h('div', { class: 'overlay-head' }, [
          h('h2', {}, '指定模式：选一个人'),
          h('button', { class: 'btn btn-mini', onclick: () => box.remove() }, '取消'),
        ]),
        h('div', { class: 'overlay-body' }, [
          h('p', { class: 'dev-tip' }, '开启后每次抽取有 50% 概率抽到这个人。'),
          wrap,
        ]),
      ]),
    ]);
    box.addEventListener('click', (e) => { if (e.target === box) box.remove(); });
    root.appendChild(box);
  }

  /* ---------------- 设置页 ---------------- */

  function modeDesc(m) {
    if (state.mode !== m) return '关';
    return '开  < ' + (cmpName() || '?') + '>  ' + state.students.length + ' 人';
  }

  function settingRows() {
    return [
      { key: 'spec', label: '指定模式', value: state.spec ? '开' : '关', on: state.spec },
      { key: 'avoid', label: '避重模式', value: state.avoid ? '开' : '关', on: state.avoid },
      { key: 'guard', label: '规避模式', value: state.guard ? (state.guardName || '开') : '关', on: state.guard },
      { key: 'and', label: '交集模式', value: modeDesc(SetMode.INTERSECT), on: state.mode === SetMode.INTERSECT },
      { key: 'diff', label: '差集模式', value: modeDesc(SetMode.DIFFERENCE), on: state.mode === SetMode.DIFFERENCE },
      { key: 'reload', label: '重载名单', value: '重新扫描并清空缓存', on: false },
      { key: 'back', label: '返回主页', value: '', on: false },
    ];
  }

  function openSettings() {
    const rowsBox = h('div', { class: 'setting-rows' });
    for (const r of settingRows()) {
      rowsBox.appendChild(h('div', {
        class: 'srow' + (r.on ? ' on' : ''),
        onclick: () => { onSettingClick(r.key); card.remove(); openSettings(); },
      }, [
        h('span', { class: 'slabel' }, r.label),
        h('span', { class: 'svalue' }, r.value),
      ]));
    }

    const tb = h('table', { class: 'roster-table' });
    state.classes.forEach((c, i) => {
      const mark = i === state.curIndex ? '→'
        : (state.mode !== SetMode.NONE && i === state.cmpIndex ? '*' : ' ');
      tb.appendChild(h('tr', { class: i === state.curIndex ? 'cur' : '' }, [
        h('td', {}, mark), h('td', {}, c.name), h('td', {}, c.students.length + ' 人'),
      ]));
    });

    const opLine = h('p', { class: 'setop-line' },
      state.mode === SetMode.NONE ? '' : setOpSummary(state.students.length, state.base.length, state.mode, cmpName()));

    const card = h('div', { class: 'overlay-card' }, [
      h('div', { class: 'overlay-head' }, [
        h('h2', {}, '设 置'),
        h('button', { class: 'btn btn-mini', onclick: () => card.remove() }, '关闭'),
      ]),
      h('div', { class: 'overlay-body' }, [
        rowsBox,
        h('h3', { class: 'sub-title' }, '班级 / 人数'),
        tb,
        opLine,
      ]),
    ]);
    const box = h('div', { class: 'overlay' }, [card]);
    box.addEventListener('click', (e) => { if (e.target === box) card.remove(); });
    root.appendChild(box);
  }

  function onSettingClick(key) {
    switch (key) {
      case 'spec': state.spec = !state.spec; refreshPool(); break;
      case 'avoid': state.avoid = !state.avoid; refreshPool(); break;
      case 'guard':
        if (!state.guard) {
          if (!state.pool.length) { toast('抽取池为空，无法设置规避'); break; }
          state.guardName = state.pool[0];
        }
        state.guard = !state.guard;
        refreshPool();
        break;
      case 'and': setMode(SetMode.INTERSECT); break;
      case 'diff': setMode(SetMode.DIFFERENCE); break;
      case 'reload': refreshPool(); toast('已重算抽取池'); break;
      case 'back': return;
    }
    renderAll();
    saveState();
  }

  /* ---------------- 名单导入 ---------------- */

  /* 【为什么必须先 await importText】Host 要求文件选择发生在用户手势内，
   * 如果中间插了别的 await，会返回 USER_GESTURE_REQUIRED。
   * 所以这里第一件事就是 importText。 */
  async function doImport() {
    const r = await importText(['.txt']);
    if (!r || !r.data) return;
    const names = parseRoster(r.data);
    if (!names.length) { toast('文件里没有读到名字'); return; }
    const name = (r.name || '导入名单').replace(/\.txt$/i, '');
    state.classes.push({ name, students: names });
    state.curIndex = state.classes.length - 1;
    state.result = '';
    refreshPool();
    renderAll();
    saveState();
    toast('已导入 ' + name + '（' + names.length + ' 人）');
  }

  /* ---------------- 云存储 ---------------- */

  /* 【为什么拆三个域】名单、盘面、抽取记录的大小和写入频率差一个量级：
   * 名单改一次全量重写但很少改；记录每抽一次就变但很小。
   * 混在一个 value 里，抽一次就要把整份名单重写一遍，手机上会卡。
   * 详见 src/core/save.js 里 roll.roster / roll.wheel / roll.state 的注释。 */

  let saveTimer = 0;

  function saveState() {
    /* 【防抖】saveState 在每次抽取、每次切班都会调，而云存储每个 key
     * 都是整值替换，写太频会撞限流。合并成 800ms 一次，用户感知不到。 */
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushState, 800);
  }

  function flushState() {
    /* 【只写 roll.state】抽取记录 + 模式开关是最小、最高频的那份。
     * 名单（roll.roster）只在导入/删除时写，盘面（roll.wheel）只在编辑时写。 */
    writeScope('roll.state', {
      v: 1,
      cur: state.curIndex,
      cmp: state.cmpIndex,
      mode: state.mode,
      avoid: state.avoid,
      guard: state.guard,
      guardName: state.guardName,
      spec: state.spec,
      specName: state.specName,
      drawn: [...state.drawn],
      result: state.result,
    }).catch(() => { /* 存不上不影响抽取 */ });
  }

  async function loadState() {
    try {
      const st = await readScope('roll.state');
      if (st && st.v === 1) {
        state.curIndex = Number.isInteger(st.cur) ? st.cur : 0;
        state.cmpIndex = Number.isInteger(st.cmp) ? st.cmp : -1;
        if (st.mode === SetMode.INTERSECT || st.mode === SetMode.DIFFERENCE) state.mode = st.mode;
        state.avoid = !!st.avoid;
        state.guard = !!st.guard;
        state.guardName = st.guardName || '';
        state.spec = !!st.spec;
        state.specName = st.specName || '';
        state.drawn = new Set(Array.isArray(st.drawn) ? st.drawn : []);
        state.result = st.result || '';
      }
    } catch { /* 读不到就用默认 */ }

    try {
      const rs = await readScope('roll.roster');
      if (rs && rs.v === 1 && Array.isArray(rs.classes) && rs.classes.length) {
        state.classes = rs.classes
          .filter((c) => c && Array.isArray(c.students))
          .map((c) => ({ name: String(c.name || '未命名'), students: c.students.map(String) }));
      }
    } catch { /* 读不到就用示例 */ }

    // 名单读不到才用示例，避免把示例覆盖掉用户数据
    if (!state.classes.length) {
      state.classes = Object.keys(DEMO).map((name) => ({ name, students: DEMO[name].slice() }));
      state.curIndex = 0;
      state.cmpIndex = state.classes.length > 1 ? 1 : -1;
    }
    if (state.curIndex >= state.classes.length) state.curIndex = 0;
    if (state.cmpIndex >= state.classes.length) state.cmpIndex = -1;
  }

  function saveRoster() {
    writeScope('roll.roster', {
      v: 1,
      classes: state.classes.map((c) => ({ name: c.name, students: c.students.slice() })),
    }).catch(() => { /* 存不上不影响使用 */ });
  }

  /* ---------------- 启动 ---------------- */

  await loadState();
  refreshPool();
  renderAll();


  return {
    destroy() {
      stopRoll();
      clearTimeout(saveTimer);
      flushState();
      saveRoster();
      screen.remove();
    },
  };
}

