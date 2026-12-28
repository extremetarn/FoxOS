// An opt-in, self-contained example for the local workbench.
// Stable operation IDs let an interrupted import continue where it stopped.
export async function example(send) {
  const prefix = 'foxos-local-demo-v3-'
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
  const card = async (code, moduleTitle, nodeId, choice, purpose, constraint, decide, cases, extras = {}) => {
    const { id: moduleId } = await register('module', 'module-' + code, moduleTitle, { projectId, code })
    return write('card', 'card-' + code, {
      choice,
      moduleId,
      nodeId,
      purpose,
      constraint,
      decision: 'adopted',
      decide,
      cases: cases.map((name, i) => ({ name, key: code.toLowerCase() + '-' + (i + 1) })),
      ...extras,
    })
  }
  const design = await card(
    'UI',
    '工作区',
    ui,
    'HTML Popover API',
    '如何按需打开跨项目工具菜单，保留目录的阅读空间？',
    '窄窗口要能打开工具，键盘用户应能关闭菜单。',
    '浏览器可以在顶层展示弹出内容，点击外部或按 Esc 即可关闭。',
    ['窄窗口', '键盘关闭'],
    {
      kind: '浏览器 API',
      decision: 'candidate',
      options: [{ name: 'React useState', cost: '需自行监听点击外部与焦点变化。' }],
      cost: '浏览器的弹出状态需要与应用侧栏的状态保持一致。',
      recheck: '菜单与其他抽屉需要互斥打开时重新评估。',
    },
  )
  const q = await write('idea', 'why', {
    text: '能让菜单和项目目录共用同一个展开状态，再把键盘焦点还给左上角图标吗？',
    link: { type: 'card', id: design.id, rev: 1 },
  })
  const v = await write(
    'card',
    'ui-revision',
    {
      decision: 'adopted',
      kind: '状态管理',
      choice: 'React useState',
      cases: [
        { key: 'ui-1', name: '窄窗口' },
        { key: 'ui-2', name: '键盘关闭' },
        { key: 'ui-3', name: '菜单与侧栏互斥' },
      ],
      decide: '菜单和侧栏共用一个 drawer 状态，一次只能打开一个。组件按状态显示菜单并管理键盘焦点。',
      options: [{ name: 'HTML Popover API', cost: '需要额外同步浏览器弹出状态与应用状态。' }],
      cost: '需处理点击外部、焦点移出和键盘关闭，并在收起时移除监听。',
      recheck: '菜单与侧栏改为允许同时展开时重新评估。',
      impl: 'FoxNavigation 根据 drawer 显示菜单，按 Esc 后关闭并将焦点移回图标。',
      paths: ['workbench/web/App.jsx'],
    },
    { id: design.id, baseRev: 1, reason: '菜单和侧栏需要互斥，并支持键盘操作。' },
  )
  await write(
    'idea',
    'response',
    { step: '处理', status: '已采纳', note: '菜单和侧栏已共享展开状态，需在窄窗口中验证焦点恢复。' },
    { id: q.id, baseRev: 1, reason: '记录菜单状态管理的调整。' },
  )
  const sqlite = await card(
    'DB',
    '本机存储',
    db,
    'SQLite',
    '保留修订、操作事件、凭据和附件。',
    '离线启动，两个宿主可能同时写入。',
    'Node.js 24 内置 SQLite 支持本机持久化，无须安装独立数据库服务。BEGIN IMMEDIATE 在检查基准版本前锁定写入顺序。',
    ['事务中断', '并发修订', '重启回查', '证据校验'],
    {
      kind: '关系型数据库',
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
    'Kahn 拓扑排序',
    '根据依赖排列项目节点。',
    '同一层允许并行，成环不能凭空编排先后。',
    '零入度队列能一并找出可并行节点，还能用剩余入度识别受阻节点。',
    ['并行分支', '汇合', '环检测'],
    {
      kind: '图算法',
      options: [{ name: '深度优先遍历', cost: '要额外记录访问状态并在回溯时计算层级。' }],
      cost: '需维护入度表和待处理队列。',
      recheck: '改为增量更新大型依赖图时重新评估。',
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
    'MCP 标准输入输出传输',
    '让助手在阶段变化时登记记录。',
    '写入结果丢失时不能重复生成修订。',
    '宿主可通过标准工具接口调用写入与回查操作，连接中断后可用同一请求号确认结果。',
    ['授权范围', '重复请求', '失效凭据'],
    {
      kind: '通信协议',
      options: [{ name: '本机 HTTP 接口', cost: '需要维护本机端口和宿主侧独立接入配置。' }],
      cost: '每个宿主都要启动并管理自己的服务进程。',
      recheck: '宿主不再支持拉起子进程或需要跨设备访问时重新评估。',
    },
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
