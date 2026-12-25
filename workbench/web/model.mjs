export const status = {
  done: '已完成',
  doing: '进行中',
  plan: '计划中',
  pass: '通过',
  insufficient: '证据不足',
  untested: '未测',
  fail: '失败',
}
export const two = (n) => String(n).padStart(2, '0')
export const title = (x) => x?.title || x?.t || x?.text || '整个项目'
export const caseInfo = ({ validation }) => ({
  ...validation,
  result: validation.status === '验证不通过' ? '未通过' : validation.status,
})
export const decision = (c) => (c.dec === 'adopted' ? '已采用' : '候选')
export function layers(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n.id, []])),
    degree = Object.create(null),
    depth = Object.create(null)
  for (const { id } of nodes) {
    degree[id] = 0
    depth[id] = 0
  }
  for (const [a, b] of edges) {
    if (!adj.has(a) || !adj.has(b)) throw Error('依赖引用的节点不存在')
    adj.get(a).push(b)
    degree[b]++
  }
  const q = nodes.filter((n) => !degree[n.id]).map((n) => n.id)
  for (let i = 0; i < q.length; i++) {
    const id = q[i]
    for (const next of adj.get(id)) {
      depth[next] = Math.max(depth[next], depth[id] + 1)
      if (!--degree[next]) q.push(next)
    }
  }
  const cols = [],
    blocked = []
  for (const n of nodes) {
    if (degree[n.id]) blocked.push(n.id)
    else (cols[depth[n.id]] ??= []).push(n)
  }
  return { cols, blocked }
}

export function find(p, id) {
  return id ? p.local.find((x) => x.id === id) : undefined
}
export function kind(x) {
  return x?.page || 'home'
}
export const timeLabel = (iso) =>
  iso
    ? new Date(iso).toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '时间未知'
export function category(row) {
  return row[2]
}
