// 随机点名系统 —— 核心逻辑（纯函数，无 DOM 依赖，可直接单测）。
//
// 【为什么逻辑要单独一层】原版把抽取池、集合运算、动画状态全塞在 App 类里，
//   想验证「交集算得对不对」只能开窗口点鼠标。这里抽成纯函数，
//   命令行和浏览器都能调，回归测试不需要渲染。

/** 集合运算模式。 */
export const SetMode = Object.freeze({
  NONE: 'none',
  INTERSECT: 'and',
  DIFFERENCE: 'diff',
});

export const MODE_LABEL = {
  none: '普通',
  and: '交集',
  diff: '差集',
};

/**
 * 对名单做集合运算。保持 source 的顺序，不去重。
 *
 *   INTERSECT : source ∩ other  两个班都有的学生
 *   DIFFERENCE: source − other  本班有、对照班没有的（source 独有）
 *   NONE      : 原样返回
 *
 * 【差集方向固定 A − B】想要 B − A 就把当前班级和对照班级对调。
 */
export function computeSet(source, mode, other) {
  if (mode === SetMode.NONE || !other) return source.slice();
  const set = new Set(other);
  if (mode === SetMode.INTERSECT) return source.filter((n) => set.has(n));
  if (mode === SetMode.DIFFERENCE) return source.filter((n) => !set.has(n));
  return source.slice();
}

/** 解析名单文本：一行一个名字，忽略空行与 # 注释。 */
export function parseRoster(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#') && !s.startsWith('//'));
}

/**
 * 真正的抽取池：从 students 里排除规避名单。
 *
 * 【为什么单独一步】原版把规避逻辑散在滚动循环里，容易漏；
 *   这里统一成「先过滤、再随机」，语义等价但不会崩。
 */
export function eligiblePool(students, blocked) {
  if (!blocked || !blocked.length) return students.slice();
  const b = new Set(blocked);
  return students.filter((n) => !b.has(n));
}

/**
 * 选一个候选。
 *
 * 【指定模式】有一半概率直接给指定的人。
 *   原版在 while 里反复 random.choice 并在冲突时改池，既可能死循环也会把池改坏；
 *   这里先过滤候选再随机，语义等价且一定终止。
 */
export function pickCandidate(pool, { specified, specifiedName, rand = Math.random } = {}) {
  if (!pool.length) return null;
  if (specified && specifiedName && pool.includes(specifiedName) && rand() < 0.5) {
    return specifiedName;
  }
  return pool[Math.floor(rand() * pool.length)];
}

/**
 * 抽取池重建。返回新的池状态。
 *
 * 【修掉的 bug】原版切班级后 lxhnum / gbnum 不重置，
 *   students_all[gbnum] 直接 IndexError 把程序打崩。这里统一收敛索引。
 */
export function rebuildPool({ all, mode, otherRoster, avoidMode, avoidName, blocked, specified, specifiedName }) {
  const base = all.slice();
  let students = computeSet(base, mode, otherRoster);

  // 规避模式：把被规避的人从抽取池里拿掉
  if (avoidMode && avoidName) students = students.filter((n) => n !== avoidName);

  const pool = eligiblePool(students, blocked);
  const warnings = [];
  if (specified && specifiedName && !students.includes(specifiedName)) {
    warnings.push('指定人名 ' + specifiedName + ' 不在当前抽取池中');
  }
  return { base, students, pool, warnings };
}

/** 生成一行用于界面显示的运算说明。 */
export function setOpSummary(poolLen, baseLen, mode, otherName) {
  if (mode === SetMode.NONE || !otherName) return '无';
  const head = mode === SetMode.INTERSECT ? 'A ∩ B' : 'A − B';
  return head + '  < ' + otherName + ' >  ' + poolLen + '/' + baseLen;
}

/**
 * 滚动动画单帧推进。
 *
 * 返回 { done, state }：done=false 表示还在滚。
 * 原版的减速参数（speed 8→2、阈值 130-speed*22、y<145 换人）原样保留。
 */
export const ROLL = Object.freeze({
  Y_START: 290,
  TOP_LIMIT: 145,
});

export function rollTick(s) {
  const next = Object.assign({}, s);
  next.randomY -= Math.trunc(next.speed * (1.1 + next.speed * 0.2) * 2);

  if (next.speed > 2) {
    next.time += 1;
    if (next.time > 130 - next.speed * 22) {
      next.time = 0;
      next.speed -= 1;
    }
  }

  if (next.randomY >= ROLL.TOP_LIMIT) {
    return { done: false, state: next };
  }

  next.randomY = ROLL.Y_START;
  next.lastsec = next.last;
  next.last = next.current;

  if (next.speed > 2) {
    return { done: false, state: next, needNext: true };
  }

  // 最后一格：定格
  next.speed = 8;
  next.running = false;
  next.lastsec = '';
  return { done: true, state: next };
}

/** 避重模式：定格后把中签者移出池；剩余不足时重置。 */
export function applyAvoid(state, chosen) {
  const out = Object.assign({}, state);
  const notes = [];
  if (!out.avoid) return { state: out, notes };

  if (chosen && out.students.includes(chosen)) {
    out.students = out.students.filter((n) => n !== chosen);
    notes.push('避重：已从抽取池移除 ' + chosen + '，剩余 ' + out.students.length + ' 人');
  } else if (chosen) {
    notes.push('避重：' + chosen + ' 已不在池中');
  }

  const floor = Math.min(15, Math.max(1, Math.trunc(out.all.length / 3)));
  if (out.students.length <= floor) {
    out.students = out.base.slice();
    notes.push('避重：剩余不足，已重置抽取池');
  }
  return { state: out, notes };
}
