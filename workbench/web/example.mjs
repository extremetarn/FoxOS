// An opt-in, self-contained example for the local workbench.
// Stable operation IDs let an interrupted import continue where it stopped.
export async function example(send) {
  const prefix = 'foxos-local-demo-v1-'
  const run = (tool, key, body) => send(tool, { ...body, requestId: prefix + key, eventTime: null })
  const register = (type, key, title, extra = {}) =>
    run('register', key, { type, key: prefix + key, title, ...extra })
  const { id: projectId } = await register('project', 'project', 'FoxOS · 规划回放', {
    goal: '沿着一次导航调整，查看需求如何变成界面、实现和验证记录。',
  })
  const { id: roundId } = await register('round', 'round', '第 1 轮 · 规划与实现', { projectId })
  const node = async (key, title, goal, done, deps = []) =>
    (await register('node', key, title, { projectId, roundId, goal, done, deps })).id
  const ui = await node(
    'design',
    '前端设计',
    '沿着项目理解实现过程。',
    '从技术卡发起追问并可回到当时的版本。',
  )
  const db = await node(
    'storage',
    '数据库开发',
    '工作台离线保存项目与修订。',
    '重启后完整读回项目、修订和附件。',
    [ui],
  )
  const flow = await node('diagram', '流程图实现', '让每个项目使用自己的开发顺序。', '分支和汇合可以追溯。', [
    db,
  ])
  const mcp = await node('host', '智能体登记', '将记录工作交给开发助手。', '两个宿主可分别登记和回查。', [db])
  await node('review', '联调验收', '在隔离项目中核对结果。', '保留失败与证据缺口。', [flow, mcp])
  const write = (type, key, fields, extra = {}) =>
    run('write', key, { projectId, roundId, type, fields, ...extra })
  const card = async (code, moduleTitle, nodeId, title, purpose, constraint, decide, cases, extras = {}) => {
    const { id: moduleId } = await register('module', 'module-' + code, moduleTitle, { projectId, code })
    return write('card', 'card-' + code, {
      title,
      moduleId,
      nodeId,
      kind: '技术',
      purpose,
      constraint,
      decision: 'adopted',
      decide,
      cost: '迭代时要维护历史版本与证据关联。',
      recheck: '使用范围或数据规模发生变化时重新评估。',
      cases: cases.map((name, i) => ({ name, key: code.toLowerCase() + '-' + (i + 1) })),
      ...extras,
    })
  }
  const design = await card(
    'UI',
    '工作区',
    ui,
    '工作台快捷导航',
    '保留项目目录的阅读空间，方便打开跨项目工具。',
    '窄窗口也要能访问常用工具。',
    '把工具和设置固定在目录底部，便于发现。',
    ['窄窗口', '项目切换'],
    { decision: 'candidate' },
  )
  const q = await write('idea', 'why', {
    text: '能把工具和设置放到左上角的菜单里，让目录多显示几条记录吗？',
    link: { type: 'card', id: design.id, rev: 1 },
  })
  const v = await write(
    'card',
    'ui-revision',
    {
      decision: 'adopted',
      decide: '左上角的狐狸图标打开实验室、技术储备池和项目设置。目录下方保留新增记录。',
      impl: '菜单浮在顶栏下方。按方向键选择，按 Esc 返回图标。',
    },
    { id: design.id, baseRev: 1, reason: '为目录留出更多空间。' },
  )
  await write(
    'idea',
    'response',
    { step: '处理', status: '已采纳', note: '快捷导航已移至左上角，另需核对小窗口下的可用性。' },
    { id: q.id, baseRev: 1, reason: '记录入口调整与待验证事项' },
  )
  const sqlite = await card(
    'DB',
    '本机存储',
    db,
    'SQLite 本机事务',
    '保留修订、操作事件、凭据和附件。',
    '离线启动，两个宿主可能同时写入。',
    'Node.js 24 内置 SQLite 支持本机持久化，无须安装独立数据库服务。BEGIN IMMEDIATE 在检查基准版本前锁定写入顺序。',
    ['事务中断', '并发修订', '重启回查', '证据校验'],
    {
      paths: ['workbench/src/store.ts'],
      options: [{ name: '独立数据库服务', cost: '首次使用还要配置和维护单独进程。' }],
      cost: '同一时刻只有一个写入方。',
      recheck: '附件增大、等待时间明显上升，或需要多主机写入时重新评估。',
    },
  )
  const alg = await card(
    'ALG',
    '项目流程',
    flow,
    'Kahn 拓扑分层',
    '根据依赖排列项目节点。',
    '同一层允许并行，成环不能凭空编排先后。',
    '按入度依次处理节点，深度取所有前驱的最大深度加一。',
    ['并行分支', '汇合', '环检测'],
    {
      kind: '算法',
      paths: ['workbench/web/model.mjs'],
      algorithm: {
        io: '输入有向图，输出分层节点与阻塞编号。',
        steps: [
          '统计入度，零入度节点入队。',
          '逐条移除出边，更新后继深度。',
          '按深度排版，列出仍有入度的节点。',
        ],
        example: 'A → B、A → C、B → D、C → D 得到 [A]、[B,C]、[D]。',
        complexity: '时间与辅助空间均为 O(V+E)。',
        edge: '成环及受环阻塞的节点无法正常排入流程。',
      },
    },
  )
  const tools = await card(
    'MCP',
    '智能体接入',
    mcp,
    '本机 MCP 与配套 Skill',
    '让助手在阶段变化时登记记录。',
    '写入结果丢失时不能重复生成修订。',
    'MCP 校验项目、身份和版本。Skill 引导助手先定位项目，再登记、写入并按请求号查结果。',
    ['授权范围', '重复请求', '失效凭据'],
  )
  await write('idea', 'open', {
    text: '两位助手并发修改时，如何确认旧版本没有被覆盖？',
    link: { type: 'card', id: sqlite.id, rev: 1 },
  })
  await write('report', 'summary', {
    title: '本地工作台的实施顺序',
    goal: '先验证本机可独立运行。',
    result: '界面方向已确定，工作台采用本机存储。该项目是规划回放，未导入模拟测试结果。',
    changes: '先完成建项与离线登记，再验证快捷导航和助手接入。',
    gaps: '大项目的目录性能与实际操作体验仍需验证。',
    decisionsNeeded: '确认哪些记录需要长期归档。',
    refs: [v, sqlite, alg, tools].map((r) => ({ id: r.id, rev: r.rev })),
  })
  return projectId
}
