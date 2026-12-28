import { useEffect, useRef, useState } from 'react'
import { X, Plus, ArrowUpRight, LockSimple } from '@phosphor-icons/react'
import { useApp, Status, LinkRow, WindowControls } from './App.jsx'
import { title, status } from './model.mjs'
import { MAX_CHOICE_LENGTH } from '../src/service/selection.ts'
import { api, save, installExample, exportProject, download, choiceKey } from './client.mjs'
import { LabRefPicker } from './Laboratory.jsx'
import { PoolRefPicker } from './Pool.jsx'

const labels = {
  project: '新建项目',
  projects: '切换项目',
  round: '新建轮次',
  node: '登记节点',
  card: '登记技术卡',
  supplement: '补充资料',
  idea: '记个想法',
  answer: '追加回应',
  report: '阶段报告',
  settings: '项目设置',
  keys: '键盘快捷键',
  archive: '项目档案',
  search: '搜索本项目',
  cases: '验证明细',
  create: '新增记录',
  test: '登记验证结果',
  first: 'FoxOS · 规划回放',
}
const options = ['node', 'card', 'idea', 'report', 'round', 'project']
export function Overlay() {
  const { modal: m, pop, notify, go, p, data, open, refresh } = useApp()
  const el = useRef(null),
    [err, fail] = useState(''),
    [busy, lock] = useState(false),
    [query, search] = useState('')
  const { type: t } = m
  const legacyExample = data.projects.find((item) =>
    ['foxos-local-demo-v1-project', 'foxos-local-demo-v2-project'].includes(item.key),
  )
  const run = async (task) => {
    if (busy) return
    lock(true)
    fail('')
    try {
      await task()
    } catch (e) {
      fail(e.message)
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    el.current.showModal()
    el.current.querySelector('input:not([type="checkbox"]),textarea')?.focus()
  }, [])
  return (
    <dialog
      ref={el}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) pop(null)
      }}
      onClick={(e) => {
        if (e.target === el.current && !busy) pop(null)
      }}
    >
      <WindowControls />
      <section>
        <div className="dialogtitle">
          <h2>
            {m.name || labels[t]}
            {m.record && !['answer', 'supplement'].includes(t) ? ' · 追加修订' : ''}
          </h2>
          <button className="icon" aria-label="关闭" disabled={busy} onClick={() => pop(null)}>
            <X />
          </button>
        </div>
        {t === 'projects' && (
          <>
            {data.projects.map((item) => (
              <button
                className={'option ' + (item.id === p.key ? 'highlight' : '')}
                key={item.id}
                onClick={() => go('home', '', '', '', item.id, '')}
              >
                <span>{item.name}</span>
                <small>{item.code}</small>
              </button>
            ))}
            <button className="option" onClick={() => pop({ type: 'project' })}>
              <Plus />
              新建项目
            </button>
            <button className="option" onClick={() => pop({ type: 'first' })}>
              查看 FoxOS 规划示例
              <ArrowUpRight />
            </button>
          </>
        )}
        {t === 'create' &&
          options.map((type) => (
            <button
              className="option"
              key={type}
              disabled={!p.roundId && !['project', 'round'].includes(type)}
              onClick={() => pop({ type })}
            >
              {labels[type]}
              <Plus />
            </button>
          ))}
        {t === 'keys' && (
          <p>按 J / K 选择，用 Enter 打开。按 N 记想法，V 对比版本，/ 搜索，Esc 关闭窗口。按 ? 回看本页。</p>
        )}
        {t === 'search' && (
          <input
            type="search"
            placeholder="输入编号、名称或正文"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        )}
        {['search', 'list', 'archive'].includes(t) && (
          <>
            {t === 'archive' && (
              <>
                <h3>{p.name}</h3>
                <p>
                  完整项目含 {p.rounds.length} 轮开发、{p.local.length} 条内容记录和 {p.attachments.length}{' '}
                  份附件。
                </p>
                <p className="summary">
                  ZIP 含全部轮次、历史修订和附件，未加密。请保存在可信位置。
                </p>
                <button className="outline" onClick={() => run(() => exportProject(p.key))}>
                  导出项目档案
                </button>
                <h3>轮次和证据</h3>
                {p.rounds.map((r) => (
                  <button className="option" key={r.id} onClick={() => go('home', '', '', '', p.key, r.id)}>
                    <small>{r.id}</small>
                    <span>{r.name}</span>
                  </button>
                ))}
                {p.attachments.map((a) => (
                  <button className="option" key={a.id} onClick={() => run(() => download(p.key, a))}>
                    {a.name}
                    <small>{a.size} B</small>
                  </button>
                ))}
                <h3>内容记录</h3>
              </>
            )}
            {m.name === '新决定' && m.list.length > 0 && (
              <button
                className="outline"
                onClick={() =>
                  run(async () => {
                    await api('seen', {
                      projectId: p.key,
                      items: m.list.map((x) => ({ id: x.id, rev: x.rev })),
                    })
                    await refresh()
                    pop(null)
                  })
                }
              >
                将这些决定标为已读
              </button>
            )}
            <div className="matches">
              {(m.list || p.local)
                .filter((x) => !query || JSON.stringify(x).toLowerCase().includes(query.trim().toLowerCase()))
                .map((x) => (
                  <LinkRow key={x.id} id={x.id} />
                ))}
            </div>
          </>
        )}
        {t === 'cases' && (
          <>
            <button className="option" onClick={() => open(m.c.id, m.c.rev)}>
              {m.c.code} · {m.c.title} r{m.c.rev}
              <ArrowUpRight />
            </button>
            {m.c.cases.map(([label, s, detail, caseKey], idx) => (
              <section key={caseKey} className={m.idx === idx ? 'summary' : 'case'}>
                <div className="option">
                  <span>{label}</span>
                  <Status value={status[s]} />
                </div>
                {detail && <p>{detail}</p>}
                <button
                  className="morelink"
                  onClick={() => pop({ type: 'idea', link: m.c, revision: m.c.rev, txt: label + '：' })}
                >
                  追问此项
                </button>
                {m.c.cases[idx][4] && (
                  <button className="morelink" onClick={() => open(m.c.cases[idx][4])}>
                    查看记录与证据
                  </button>
                )}
                <button
                  className="morelink"
                  onClick={() => pop({ type: 'test', target: m.c, scenario: label, caseKey })}
                >
                  登记验证结果
                </button>
              </section>
            ))}
            {!m.c.cases.length && <p>当前版本尚未登记应测场景。</p>}
          </>
        )}
        {t === 'settings' && <Settings run={run} />}
        {t === 'first' && (
          <>
            <p>从一次导航调整开始，查看技术档案、想法和阶段报告如何关联。</p>
            <p className="summary">
              {legacyExample
                ? '本机已有旧版规划回放，可直接查看原记录。'
                : '将在本机建立或打开独立的「FoxOS · 规划回放」项目。示例不含私人讨论和模拟验证结果。'}
            </p>
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const key = legacyExample?.id || (await installExample())
                  await refresh(key)
                  go('home', '', '', '', key, '')
                })
              }
            >
              {legacyExample ? '打开已有回放项目' : '建立回放项目'}
            </button>
          </>
        )}
        {[...options, 'test', 'answer', 'supplement'].includes(t) && <Editor key={t} busy={busy} run={run} />}
        {err && (
          <p className="problem" role="alert">
            {err}
          </p>
        )}
      </section>
    </dialog>
  )
}
function Settings({ run }) {
  const { p, pop, refresh, data } = useApp()
  const [receipt, display] = useState(null)
  const [hosts, set] = useState([]),
    [grant, show] = useState(null)
  const load = async () => set(await api('hosts'))
  useEffect(() => {
    run(load)
  }, [])
  return (
    <>
      {p.key && (
        <>
          <h3>{p.name}</h3>
          <p className="mono">{p.key}</p>
          <button
            className="option"
            onClick={() =>
              run(async () => {
                await api('mark', { projectId: p.key, restricted: !p.restricted })
                await refresh()
              })
            }
          >
            <LockSimple />
            {p.restricted ? '取消受限标记' : '标为受限项目'}
          </button>
          <p>受限项目不能向实验室提炼情景。宿主读取权限在下方单独管理。</p>
          {data.marks
            .slice(-3)
            .reverse()
            .map((mark) => (
              <p key={mark.at}>
                <small>
                  {mark.by} · {new Date(mark.at).toLocaleString()} ·{' '}
                  {mark.restricted ? '标为受限' : '取消受限'}
                </small>
              </p>
            ))}
          <details>
            <summary>登记文件变化并查找待复核技术卡</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const paths = new FormData(e.currentTarget)
                  .get('paths')
                  .split('\n')
                  .map((x) => x.trim())
                  .filter(Boolean)
                run(async () => {
                  await api('paths', { projectId: p.key, paths })
                  await refresh()
                  pop(null)
                })
              }}
            >
              <label>
                变更路径（每行一项）
                <textarea name="paths" required />
              </label>
              <button className="outline">登记变化</button>
            </form>
          </details>
          <button className="option" onClick={() => pop({ type: 'round' })}>
            新建轮次 <Plus />
          </button>
          <button className="option" onClick={() => run(() => exportProject(p.key))}>
            导出项目档案 <ArrowUpRight />
          </button>
        </>
      )}
      <details>
        <summary>查询界面写入回执</summary>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const requestId = new FormData(e.currentTarget).get('requestId')
            run(async () => display(await api('result', { requestId })))
          }}
        >
          <label>
            请求编号
            <input name="requestId" required />
          </label>
          <button className="outline">查询</button>
        </form>
        {receipt && (
          <p>
            {receipt.status} · {receipt.next} {receipt.receipt?.id}
          </p>
        )}
      </details>
      <h3>本机 MCP 宿主</h3>
      <p>每个宿主使用独立凭据。仅向可信任的宿主授权，随时可在此吊销。</p>
      {hosts.map((h) => (
        <div className="option" key={h.id}>
          <span>
            {h.name}
            <small> · {h.projectIds === '*' ? '所有项目' : h.projectIds.join('、') || '仅技术储备池'}</small>
          </span>
          {h.revokedAt ? (
            <small>已吊销</small>
          ) : (
            <button
              onClick={() =>
                run(async () => {
                  await api('revoke', { id: h.id })
                  show(null)
                  await load()
                })
              }
            >
              吊销
            </button>
          )}
        </div>
      ))}
      {grant ? (
        <>
          <p>仅显示一次。请在该宿主的私有配置中保管，勿发到群里。</p>
          <textarea
            aria-label="宿主配置"
            readOnly
            value={JSON.stringify(grant, null, 2)}
            onFocus={(e) => e.target.select()}
          />
          <button className="outline" onClick={() => show(null)}>
            已保存，隐藏凭据
          </button>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            run(async () => {
              const { token } = await api('issue', {
                name: f.get('name'),
                projectIds: f.get('scope') === 'all' ? '*' : f.get('scope') === 'pool' ? [] : [p.key],
              })
              const cfg = await api('config')
              show({ ...cfg, env: { ...cfg.env, FOXOS_TOKEN: token } })
              await load()
            })
          }}
        >
          <label>
            宿主名称
            <input name="name" required maxLength={60} placeholder="例如 Codex" />
          </label>
          <label>
            授权范围
            <select name="scope" required>
              {p.key ? (
                <option value="current">仅此项目 · {p.name}</option>
              ) : (
                <option value="">选择范围</option>
              )}
              <option value="all">所有项目，允许新建项目</option>
              <option value="pool">仅技术储备池</option>
            </select>
          </label>
          <p className="caption">
            所有宿主都能查写技术储备池。仅授权技术储备池时不能读取项目或实验室。单项目授权可读普通命题，全部项目授权还可读内部和受限命题。
          </p>
          <div className="actions">
            <button className="dark">签发本机凭据</button>
          </div>
        </form>
      )}
    </>
  )
}

function Editor({ run, busy }) {
  const { modal: m, p, go, refresh, notify, pop } = useApp()
  const { type: t, record: x } = m
  const id = useRef(crypto.randomUUID())
  const [moduleName, changeModule] = useState(x?.mod || '')
  const [timeMode, changeTime] = useState('now')
  const [category, choose] = useState(x?.category || '技术')
  const [noAlternative, setNoAlternative] = useState(!!x?.raw.noAlternativeReason)
  const [choice, setChoice] = useState(x?.raw.choice || '')
  const changing = !!x?.raw.choice && choiceKey(choice) !== choiceKey(x.raw.choice)
  const basis = changing ? undefined : x
  if (t === 'card' && !p.nodes.length)
    return (
      <>
        <p>本轮还没有流程节点。先登记节点，再从节点下方添加技术卡。旧卡可通过“修订选型”关联节点，补充资料可直接在卡片详情办理。</p>
        <button className="primary" onClick={() => pop({ type: 'node' })}>
          先登记流程节点
        </button>
      </>
    )
  async function submit(e) {
    e.preventDefault()
    const f = new FormData(e.currentTarget)
    await run(async () => {
      const next = await save(p, m, f, id.current)
      await refresh(next.key || p.key)
      go(next.page || 'home', next.id || '', next.rev || '', '', next.key || p.key, next.roundId || p.roundId)
      notify('已保存到本机')
    })
  }
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        {x && (
          <p>
            基于 {x.code} r{x.rev} · 历史版本会保留
          </p>
        )}
        {m.link && (
          <div className="summary">
            关联 {m.link.code} {m.revision && 'r' + m.revision} · {title(m.link)}
          </div>
        )}
        {t === 'card' && (
          <>
            <p className="summary">一张卡记录一个流程节点中的一次技术选型。同一节点有多项选择时，请分别建卡。</p>
            <label>
              本轮流程节点
              <select name="node" required defaultValue={x?.node || m.node?.id || ''}>
                <option value="">请选择流程节点</option>
                {p.nodes.map((n) => (
                  <option key={n.id} value={n.id}>{n.id} · {n.t}</option>
                ))}
              </select>
            </label>
            <div className="formPair">
              <label>
                技术名称（卡片标题）
                <input
                  name="choice"
                  required
                  maxLength={MAX_CHOICE_LENGTH}
                  value={choice}
                  onChange={(e) => setChoice(e.target.value)}
                  placeholder="例如，SQLite"
                />
              </label>
              <label>
                选型决定
                <select key={changing} name="decision" defaultValue={basis?.dec || 'candidate'}>
                  <option value="candidate">候选</option>
                  <option value="adopted">已采用</option>
                </select>
              </label>
            </div>
            <div className="formPair">
              <label>
                记录类型
                <select name="category" value={category} onChange={(e) => choose(e.target.value)}>
                  <option>技术</option>
                  <option>算法</option>
                </select>
              </label>
              <label>
                具体类别
                <input
                  key={category}
                  name="kind"
                  required
                  list="cardKinds"
                  placeholder="例如，关系型数据库"
                  defaultValue={x?.category === category ? x.kind : category === '算法' ? '算法' : ''}
                />
                <datalist id="cardKinds">
                  {(category === '算法'
                    ? ['算法', '图算法', '排序算法', '去重算法']
                    : ['关系型数据库', '通信协议', '数据结构', '前端框架', '状态管理', '浏览器 API']
                  ).map((kind) => <option key={kind} value={kind} />)}
                </datalist>
              </label>
            </div>
            {changing && (
              <p className="caption">更换技术后请重新填写选型依据和验证场景。旧版的引用和证据保留在原版本。</p>
            )}
            {x && !x.raw.choice && <p className="caption">旧版记录「{x.title}」。修订选型时请核实具体技术名称。</p>}
            <label>
              节点中要解决的具体问题
              <input name="purpose" required defaultValue={x?.raw.purpose} />
            </label>
            <label>
              当时的约束
              <input name="constraint" required defaultValue={x?.raw.constraint} />
            </label>
            <div key={changing}>
              <label>
                选型依据（为何适合这个节点）
                <textarea name="body" required defaultValue={basis?.raw.decide} />
              </label>
              <label>
                如何比较备选方案
                <select
                  name="alternatives"
                  value={noAlternative ? 'none' : 'compare'}
                  onChange={(e) => setNoAlternative(e.target.value === 'none')}
                >
                  <option value="compare">列出其他方案与代价</option>
                  <option value="none">没有其他可行方案，说明原因</option>
                </select>
              </label>
              <label hidden={noAlternative}>
                备选方案与代价（每行一项，用 | 分隔）
                <textarea
                  name="options"
                  disabled={noAlternative}
                  required={!noAlternative}
                  placeholder="PostgreSQL | 需要单独安装和维护服务"
                  defaultValue={basis?.raw.options?.map((o) => o.name + ' | ' + o.cost).join('\n')}
                />
              </label>
              <label hidden={!noAlternative}>
                为什么没有其他可行方案
                <textarea
                  name="noAlternativeReason"
                  disabled={!noAlternative}
                  required={noAlternative}
                  defaultValue={basis?.raw.noAlternativeReason}
                />
              </label>
              <label>
                采用该方案的代价
                <input name="cost" required defaultValue={basis?.raw.cost} />
              </label>
              <label>
                重新评估条件
                <input name="recheck" required defaultValue={basis?.raw.recheck} />
              </label>
              <label>
                应测场景（每行一项）
                <textarea name="cases" required defaultValue={basis?.cases.map((a) => a[0]).join('\n')} />
              </label>
            </div>
          </>
        )}
        {['project', 'node', 'round', 'report'].includes(t) && (
          <label>
            名称
            <input name="name" required maxLength={100} defaultValue={x?.title || x?.t} />
          </label>
        )}
        {t === 'project' && (
          <label>
            第一轮名称
            <input name="round" required defaultValue="第 1 轮开发" />
          </label>
        )}
        {t === 'node' && (
          <>
            <label>
              节点目标
              <textarea name="goal" required defaultValue={x?.goal} />
            </label>
            <label>
              完成条件
              <input name="done" required defaultValue={x?.raw.done} />
            </label>
            {x && (
              <>
                <label>
                  状态
                  <select name="status" defaultValue={x.st}>
                    <option value="plan">计划中</option>
                    <option value="doing">进行中</option>
                    <option value="done">已完成</option>
                  </select>
                </label>
                <label>
                  实际经过
                  <textarea name="work" required defaultValue={x.raw.work} />
                </label>
                <label>
                  变更原因
                  <input name="reason" required />
                </label>
              </>
            )}
            {!x && !!p.nodes.length && (
              <label>
                前置节点（可多选）
                <select multiple name="deps">
                  {p.nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.t}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {t === 'report' && (
          <>
            <label>
              本轮目标
              <input name="goal" required defaultValue={x?.raw.goal} />
            </label>
            <label>
              变更理由
              <input name="changes" required defaultValue={x?.raw.changes} />
            </label>
            <label>
              未完成项
              <input name="gaps" required defaultValue={x?.raw.gaps} />
            </label>
            <label>
              待决定事项
              <input name="decisionsNeeded" required defaultValue={x?.raw.decisionsNeeded} />
            </label>
            <label>
              引用记录（可多选）
              <select
                name="refs"
                multiple
                defaultValue={x?.refs.map((r) => JSON.stringify({ id: r.id, rev: r.rev }))}
              >
                {p.local
                  .filter((a) => a.type !== 'report')
                  .flatMap((a) =>
                    a.versions.map((v) => (
                      <option key={v.id + '-' + v.rev} value={JSON.stringify({ id: v.id, rev: v.rev })}>
                        {v.id} r{v.rev} · {title(v)}
                      </option>
                    )),
                  )}
              </select>
            </label>
          </>
        )}
        {t === 'answer' && (
          <div className="formPair">
            <label>
              环节
              <select name="step">
                {['分析', '处理', '落实', '复用', '重开'].map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
            <label>
              状态
              <select name="status" defaultValue={x.st}>
                {['待答', '试验中', '已采纳', '已落实', '暂缓', '不采纳'].map((a) => (
                  <option key={a}>{a}</option>
                ))}
              </select>
            </label>
          </div>
        )}
        {t === 'card' && (
          <>
            <div className="formPair">
              <label>
                归档模块
                <input
                  name="module"
                  required
                  list="modules"
                  value={moduleName}
                  readOnly={!!x}
                  onChange={(e) => changeModule(e.target.value)}
                />
                <datalist id="modules">
                  {p.modules.map((a) => (
                    <option key={a.id} value={a.title}>
                      {a.code}
                    </option>
                  ))}
                </datalist>
              </label>
              {!p.modules.some((a) => a.title === moduleName.trim()) && (
                <label>
                  新模块编号前缀
                  <input required name="prefix" placeholder="例如 DB" pattern="[a-zA-Z]{2,6}" />
                </label>
              )}
            </div>
            <div key={changing}>
              <LabRefPicker existing={basis?.raw.labRefs} />
              <PoolRefPicker existing={basis?.raw.techRefs} />
              {category === '算法' && (
                <>
                  <label>
                    输入与输出
                    <input name="io" required defaultValue={basis?.raw.algorithm?.io} />
                  </label>
                  <label>
                    算法步骤（每行一步）
                    <textarea name="steps" required defaultValue={basis?.raw.algorithm?.steps?.join('\n')} />
                  </label>
                  <label>
                    可复算示例
                    <input name="example" required defaultValue={basis?.raw.algorithm?.example} />
                  </label>
                  <label>
                    时间与空间复杂度
                    <input name="complexity" required defaultValue={basis?.raw.algorithm?.complexity} />
                  </label>
                  <label>
                    边界与反例
                    <input name="edge" required defaultValue={basis?.raw.algorithm?.edge} />
                  </label>
                </>
              )}
              <label>
                关联文件或目录（每行一项）
                <textarea name="paths" defaultValue={basis?.raw.paths?.join('\n')} />
              </label>
            </div>
          </>
        )}
        {t === 'test' && (
          <>
            <p>
              {m.target.code} r{m.target.rev} · {m.scenario}
            </p>
            <label>
              实测结果
              <select name="outcome">
                <option value="fail">未通过</option>
                <option value="pass">通过（须附证据）</option>
                <option value="insufficient">证据不足</option>
                <option value="untested">未测</option>
              </select>
            </label>
            <label>
              验证环境与版本
              <input name="env" required />
            </label>
          </>
        )}
        {t === 'supplement' && (
          <>
            <p className="summary">旧版记录「{x.title}」。补充资料会保留原有选型、关联和证据。</p>
            <label>
              补充实现情况
              <textarea name="impl" placeholder="可只上传证据或调整资料级别" />
            </label>
          </>
        )}
        {['card', 'supplement', 'idea', 'report', 'answer', 'test'].includes(t) && (
          <>
            {!['card', 'supplement'].includes(t) && (
              <label>
                {{ idea: '问题或想法', answer: '回应内容', report: '实际结果', test: '实测说明' }[t]}
                <textarea name="body" required defaultValue={x?.body || m.txt || ''} />
              </label>
            )}
            {x && t !== 'answer' && (
              <label>
                变更原因
                <input name="reason" required />
              </label>
            )}
            {['card', 'supplement', 'report', 'test'].includes(t) && (
              <label>
                证据附件（最大 8 MiB）
                <input type="file" name="file" />
              </label>
            )}
          </>
        )}
        {!['project', 'round', 'supplement'].includes(t) && (
          <div className="formPair">
            <label>
              发生时间
              <select name="timeMode" value={timeMode} onChange={(e) => changeTime(e.target.value)}>
                <option value="now">此刻</option>
                <option value="unknown">时间未知</option>
                <option value="custom">指定时间</option>
              </select>
            </label>
            {timeMode === 'custom' && (
              <label>
                本机时间
                <input name="eventTime" type="datetime-local" required />
              </label>
            )}
          </div>
        )}
        {!['project', 'round', 'answer'].includes(t) && (
          <label>
            资料级别
            <select name="level" defaultValue={x?.level || '普通'}>
              <option>普通</option>
              <option>内部</option>
              <option>受限</option>
            </select>
          </label>
        )}
        <div className="actions">
          <button type="submit" className="primary">
            {busy ? '正在保存…' : '保存到本机'}
          </button>
        </div>
      </fieldset>
    </form>
  )
}
