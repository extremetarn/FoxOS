import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  ArrowsLeftRight,
  Books,
  Check,
  ClockCounterClockwise,
  DownloadSimple,
  Flask,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  SlidersHorizontal,
  UploadSimple,
  X,
} from '@phosphor-icons/react'
import { WindowControls } from './App.jsx'
import { openLab } from './Laboratory.jsx'
import { api, saveFile, send } from './client.mjs'
import './pool.css'

let returnTo = ''
export function openPool(id, revision, section, extra) {
  if (!location.hash.startsWith('#pool')) returnTo = location.hash
  location.hash = ['pool', id, revision, section, extra].filter(Boolean).map(encodeURIComponent).join('/')
}
const label = {
  title: '技术名称',
  problem: '解决的问题',
  applies: '适用情景',
  excludes: '禁用情景',
  env: '运行环境',
  preconditions: '前置条件',
  principle: '实现原理',
  metrics: '性能指标',
  comparison: '与主流方案对比',
  recheck: '重新评估条件',
  summary: '项目概略',
  scenario: '实际情景',
  scale: '使用规模',
  why: '采用理由',
  expected: '预期效果',
  actual: '实际效果',
  difference: '与预期或基线的差异',
  defect: '缺陷表现',
  reproduce: '复现条件与证据',
  text: '记录内容',
  criterion: '通过判据',
  reason: '修订原因',
  evidence: '实验室证据编号（每行一个）',
}
const hints = {
  title: '用一句话概括方法',
  problem: '输入、输出和需要保证的结果',
  applies: '什么输入规模和约束下有效？',
  excludes: '写清反例、失效条件或不可接受的代价',
  env: '硬件、系统、运行时及依赖版本',
  preconditions: '调用方应保证的数据特性或资源',
  principle: '关键步骤、复杂度与最小复现样例',
  metrics: '版本、硬件、规模、并发、测法和单位。未测项写明原因',
  comparison: '同等正确性要求下的收益和代价',
  recheck: '何时要回实验室重新验证？',
  summary: '描述项目类型，隐去名称和私有信息',
  evidence: '引用实验室已登记的证据，验证通过时必填',
  reproduce: '只写可共享的复现步骤和结果',
}
const cardKeys = [
  'title',
  'problem',
  'applies',
  'excludes',
  'env',
  'preconditions',
  'principle',
  'metrics',
  'comparison',
  'recheck',
]
const adoptKeys = ['summary', 'scenario', 'env', 'scale', 'why', 'expected']
const visitKeys = ['actual', 'difference', 'defect', 'reproduce']
const kinds = { verify: '验证', failure: '反例', impl: '实现' }
const outcomes = { confirmed: '符合预期', partial: '部分符合', counterexample: '发现反例', dropped: '已弃用' }
const sections = {
  overview: '适用边界',
  principle: '原理与环境',
  metrics: '性能对比',
  records: '验证记录',
  feedback: '项目实践',
  source: '来源与版本',
}
const stamp = (at) => new Date(at).toLocaleDateString('zh-CN')
const split = (str) =>
  (str || '')
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean)

function useLoad(route, body, tick = 0) {
  const key = JSON.stringify([route, body, tick])
  const [result, set] = useState({})
  useEffect(() => {
    let live = true
    if (route)
      api(route, body).then(
        (data) => {
          if (live) set({ key, data })
        },
        (e) => {
          if (live) set({ key, error: e.message })
        },
      )
    return () => {
      live = false
    }
  }, [key])
  return result.key === key ? result : {}
}

export function PoolRefPicker({ existing = [] }) {
  const { data, error } = useLoad('poolIndex', { picker: true })
  const [picked, choose] = useState(existing)
  const [q, search] = useState('')
  const matches =
    data?.items.filter(
      (x) =>
        !picked.some((y) => x.id === y.id) &&
        (x.id + ' ' + x.title).toLowerCase().includes(q.trim().toLowerCase()),
    ) || []
  return (
    <details className="poolPicker" open={!!existing.length}>
      <summary>引用技术储备卡 · {picked.length}</summary>
      <p>保存时固定所选版本。实际采用后，请在项目技术卡详情登记实践。</p>
      {picked.map((r) => {
        const versions = data?.items.find((x) => x.id === r.id)?.versions || []
        return (
          <div className="poolRow" key={r.id}>
            <input type="hidden" name="techRefs" value={JSON.stringify(r)} />
            <span>{r.id}</span>
            {versions.length ? (
              <select
                aria-label={r.id + ' 引用版本'}
                value={r.op}
                onChange={(e) => {
                  const v = versions.find((x) => x.op === e.target.value)
                  choose(picked.map((x) => (x === r ? { id: r.id, rev: v.rev, op: v.op } : x)))
                }}
              >
                {versions.map((v) => (
                  <option key={v.op} value={v.op}>
                    第 {v.rev} 版 · {v.title} {v.current ? '（当前）' : ' · ' + v.op.slice(0, 6)}
                  </option>
                ))}
              </select>
            ) : (
              <span>第 {r.rev} 版</span>
            )}
            <button
              type="button"
              aria-label={'移除 ' + r.id}
              onClick={() => choose(picked.filter((p) => p !== r))}
            >
              <X />
            </button>
          </div>
        )
      })}
      {error ||
        (data?.items.length === 0 ? (
          <p>本机还没有技术储备卡。</p>
        ) : (
          <>
            <input
              type="search"
              aria-label="筛选储备卡"
              placeholder="输入技术名称或卡号"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <div className="poolChoices">
              {matches.map((x) => (
                <button
                  type="button"
                  key={x.id}
                  onClick={() => choose([...picked, { id: x.id, rev: x.rev, op: x.op }])}
                >
                  <Plus />
                  {x.title} · 第 {x.rev} 版 {x.paused ? ' · 暂停推荐' : ''}
                </button>
              ))}
            </div>
          </>
        ))}
    </details>
  )
}
export function PoolLinks({ refs, projectId, card }) {
  const [entry, edit] = useState(null)
  if (!refs?.length) return null
  return (
    <section className="poolLinks">
      {refs.map((r) => (
        <div className="poolRow" key={r.id}>
          <button className="morelink" onClick={() => openPool(r.id, r.rev, 'overview', r.op)}>
            <Books />
            {r.id} · 第 {r.rev} 版 <ArrowSquareOut />
          </button>
          {card.raw.decision === 'adopted' && (
            <button
              className="outline"
              onClick={() =>
                edit({
                  type: 'adopt',
                  id: r.id,
                  cardRev: r.rev,
                  op: r.op,
                  projectId,
                  projectCard: { id: card.id, rev: card.rev },
                })
              }
            >
              登记实际采用
            </button>
          )}
        </div>
      ))}
      {entry && (
        <Writer
          entry={entry}
          close={() => edit(null)}
          saved={() => {
            edit(null)
            openPool(entry.id, entry.cardRev, 'feedback', entry.op)
          }}
        />
      )}
    </section>
  )
}

function Dialog({ title, close, busy, children }) {
  const dialog = useRef()
  useEffect(() => {
    dialog.current.showModal()
  }, [])
  return (
    <dialog
      className="labDialog poolDialog"
      ref={dialog}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <WindowControls />
      <section>
        <div className="dialogtitle">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" onClick={close} disabled={busy}>
            <X />
          </button>
        </div>
        {children}
      </section>
    </dialog>
  )
}
function Inputs({ names, defaults, optional = [] }) {
  return names.map((name) => {
    const attrs = {
      name,
      required: !optional.includes(name),
      placeholder: hints[name],
      defaultValue: defaults?.[name] || '',
      maxLength: name === 'title' ? 200 : 20000,
    }
    return (
      <label key={name}>
        {label[name]}
        {optional.includes(name) && name !== 'evidence' ? '（选填）' : ''}
        {name === 'title' ? (
          <input {...attrs} />
        ) : (
          <textarea {...attrs} rows={name === 'principle' ? 4 : 2} />
        )}
      </label>
    )
  })
}
function Writer({ entry, close, saved, revision, branches = [], open = [] }) {
  const [verdict, judge] = useState('')
  const [outcome, report] = useState('')
  const [kind, change] = useState('verify')
  const [error, fail] = useState('')
  const [busy, set] = useState(false)
  const request = useRef()
  const { type } = entry
  const create = type === 'card' && !entry.id
  const [subject, select] = useState(entry.subject || '')
  const library = useLoad(create ? 'labRead' : null, { limit: 1000 })
  const source = useLoad(create && subject ? 'labRead' : null, { id: subject })
  const maturity = source.data?.maturity
  const title = {
    card: create ? '收录技术' : '修订储备卡',
    record: '追加记录',
    adopt: '登记实际采用',
    visit: '追加回访',
  }[type]
  const submit = async (e) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const fields = Object.fromEntries(
      [...form]
        .map(([k, v]) => [k, v.trim()])
        .filter(([k, v]) => v && !['reason', 'resolves', 'evidence'].includes(k)),
    )
    const args = { ...entry, fields }
    if (create) args.subject = subject
    if (revision) {
      args.reason = form.get('reason').trim()
    }
    const resolves = form.getAll('resolves')
    if (resolves.length) args.resolves = resolves
    if (fields.kind === 'failure') fields.verdict = 'fail'
    if (form.get('evidence')) args.evidence = split(form.get('evidence'))
    const key = JSON.stringify(args)
    if (key !== request.current?.key) request.current = { key, id: crypto.randomUUID() }
    set(true)
    fail('')
    try {
      saved(await send('techWrite', { ...args, requestId: request.current.id }))
    } catch (e) {
      fail(e.message)
      if (e.confirmed) request.current = null
    } finally {
      set(false)
    }
  }
  return (
    <Dialog title={title} busy={busy} close={close}>
      <form onSubmit={submit}>
        <fieldset disabled={busy}>
          <p className="poolNotice">
            {entry.id && entry.id + ' · 第 ' + (entry.cardRev || entry.baseRev) + ' 版　'}
            {entry.adoptionId} 所有接入助手都能查阅。请隐去项目名、路径、凭据和私有样本。
          </p>
          {create && (
            <>
              <label>
                研发命题
                <select required value={subject} onChange={(e) => select(e.target.value)}>
                  <option value="">选择已完成验证的命题</option>
                  {library.data?.items.map((s) => (
                    <option value={s.id} key={s.id}>
                      {s.id} · {s.title}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {library.error ||
                  source.error ||
                  (maturity
                    ? [maturity.status, '已验证 ' + maturity.count + ' 个情景', ...maturity.gaps].join(' · ')
                    : '须经实验室研发，至少 3 个不同情景实测，适用边界稳定。')}
              </p>
              {(!maturity || maturity.gaps.length > 0) && (
                <button type="button" className="morelink" onClick={() => openLab(subject)}>
                  <Flask />
                  前往思维实验室
                </button>
              )}
            </>
          )}
          {type === 'card' &&
            (!create || (maturity && !maturity.gaps.length && maturity.count >= maturity.required)) && (
              <>
                {!!branches.length && (
                  <p>先核对各版本的差异。勾选本次已解决的并存版本，并在修订原因中记录处理过程。</p>
                )}
                {branches.map((b) => (
                  <label key={b.op}>
                    <input type="checkbox" name="resolves" value={b.op} /> 收拢 {b.fields.title} · {b.op}
                  </label>
                ))}
                <Inputs names={cardKeys} defaults={revision?.fields} />
                {revision && <Inputs names={['reason']} />}
              </>
            )}
          {type === 'record' && (
            <>
              <label>
                记录类型
                <select
                  name="kind"
                  value={kind}
                  onChange={(e) => {
                    change(e.target.value)
                    judge('')
                  }}
                >
                  {Object.entries(kinds).map(([k, v]) => (
                    <option value={k} key={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {kind !== 'impl' && <Inputs names={['scenario', 'criterion']} />}
              {kind === 'verify' && (
                <label>
                  实测结果
                  <select name="verdict" value={verdict} onChange={(e) => judge(e.target.value)} required>
                    <option value="">选择结果</option>
                    <option value="pass">通过</option>
                    <option value="fail">未通过</option>
                  </select>
                </label>
              )}
              <Inputs names={['text', 'evidence']} optional={verdict === 'pass' ? [] : ['evidence']} />
              {verdict === 'pass' && (
                <>
                  <p>通过须提供实验室实测证据。勾选本次已经复核的反例，所有反例关闭后才能恢复推荐。</p>
                  {open.map((item) => (
                    <label key={item.id}>
                      <input type="checkbox" name="resolves" value={item.id} /> 第 {item.rev} 版 ·{' '}
                      {item.scenario} · {item.id}
                    </label>
                  ))}
                </>
              )}
            </>
          )}
          {type === 'adopt' && <Inputs names={adoptKeys} />}
          {type === 'visit' && (
            <>
              <label>
                回访结论
                <select name="outcome" required value={outcome} onChange={(e) => report(e.target.value)}>
                  <option value="">选择实践结果</option>
                  {Object.entries(outcomes).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <Inputs
                names={visitKeys}
                optional={visitKeys
                  .slice(1)
                  .filter(
                    (k) =>
                      !(k === 'defect' && outcome === 'counterexample') &&
                      !(k === 'difference' && outcome === 'partial'),
                  )}
              />
            </>
          )}
          {error && (
            <p role="alert" className="problem">
              {error}
            </p>
          )}
          <div className="actions">
            <button type="button" className="outline" onClick={close}>
              取消
            </button>
            <button
              className="primary"
              disabled={create && (!maturity || !!maturity.gaps.length || maturity.count < maturity.required)}
            >
              {busy ? '正在保存…' : title}
              <ArrowRight />
            </button>
          </div>
        </fieldset>
      </form>
    </Dialog>
  )
}

function Sheet({ names, fields }) {
  return (
    <dl className="poolSheet">
      {names
        .filter((k) => fields[k])
        .map((k) => (
          <div key={k}>
            <dt>{label[k]}</dt>
            <dd>{fields[k]}</dd>
          </div>
        ))}
    </dl>
  )
}
function Details({ data, section, edit }) {
  const { card, revision, versions, branches, records, adoptions, basis, paused, localOrigin } = data
  const { id, rev, fields: f } = revision
  const tab = Object.hasOwn(sections, section) ? section : 'overview'
  const current = card.head === revision.op
  return (
    <article className="poolArticle">
      <div className="poolRow">
        <span className="poolCode">{id}</span>
        <select
          aria-label="储备卡版本"
          value={revision.op}
          onChange={(e) => {
            const v = versions.find((v) => v.op === e.target.value)
            openPool(id, v.rev, tab, v.op)
          }}
        >
          {versions.map((v) => (
            <option key={v.op} value={v.op}>
              第 {v.rev} 版 {v.op === card.head ? '· 当前' : v.branch ? '· 分支 ' + v.op.slice(0, 6) : ''}
            </option>
          ))}
        </select>
        <small>{stamp(revision.at)} 更新</small>
        <span className="poolSpace" />
        <button
          className="outline"
          onClick={() => edit({ type: 'record', id, cardRev: rev, op: revision.op })}
        >
          <Plus />
          追加记录
        </button>
        {current && (
          <button className="outline" onClick={() => edit({ type: 'card', id, baseRev: rev })}>
            <PencilSimple />
            修订
          </button>
        )}
      </div>
      <h1>{f.title}</h1>
      <p className="poolLead">{f.problem}</p>
      {!current && (
        <div className="poolNotice">
          正在查看历史版本。
          <button onClick={() => openPool(id, card.rev, tab)}>
            查看当前第 {card.rev} 版 <ArrowRight />
          </button>
        </div>
      )}
      {paused && (
        <div className="poolNotice">
          已暂停推荐，请回实验室复核适用边界。
          <button onClick={() => openLab(localOrigin ? basis?.subject : undefined)}>
            前往实验室 <ArrowRight />
          </button>
        </div>
      )}
      {!!branches.length && (
        <div className="poolNotice">
          有 {branches.length} 个并存版本。
          <button onClick={() => openPool(id, card.rev, 'source')}>
            比较版本并记录处理结论 <ArrowRight />
          </button>
        </div>
      )}
      <nav className="poolNav" aria-label="储备卡段落">
        {Object.entries(sections).map(([key, title]) => (
          <button key={key} aria-pressed={tab === key} onClick={() => openPool(id, rev, key, revision.op)}>
            {title}
            {key === 'records' ? ' ' + records.length : key === 'feedback' ? ' ' + adoptions.length : ''}
          </button>
        ))}
      </nav>
      {tab === 'overview' && (
        <>
          <div className="poolLimits">
            <section>
              <h3>
                <Check />
                适用情景
              </h3>
              <p>{f.applies}</p>
            </section>
            <section>
              <h3>
                <X />
                禁用情景
              </h3>
              <p>{f.excludes}</p>
            </section>
          </div>
          <Sheet names={['recheck']} fields={f} />
          {basis && (
            <button className="poolTrace" onClick={() => openPool(id, rev, 'source', revision.op)}>
              <Flask />
              <span>
                入池依据 · {basis.subject} · {basis.count} 个情景实测 ·{' '}
                {basis.projectCount ? '含项目验证' : '实验室研发'}
              </span>
              <ArrowRight />
            </button>
          )}
        </>
      )}
      {tab === 'principle' && <Sheet names={['env', 'preconditions', 'principle']} fields={f} />}
      {tab === 'metrics' && <Sheet names={['metrics', 'comparison']} fields={f} />}
      {tab === 'records' && (
        <>
          {!records.length && <p>该版暂无追加记录。入池时的实测依据可在“来源与版本”查看。</p>}
          {records.map((r) => (
            <section key={r.id} className="poolLog">
              <div className="poolRow">
                <b>
                  {kinds[r.kind]} {r.verdict === 'pass' ? ' · 通过' : r.verdict === 'fail' ? ' · 未通过' : ''}
                </b>
                <small>{stamp(r.at)}</small>
              </div>
              <Sheet names={['scenario', 'criterion', 'text']} fields={r} />
              {!!r.evidence.length && <small>证据摘要　{r.evidence.join('、')}</small>}
            </section>
          ))}
        </>
      )}
      {tab === 'feedback' && (
        <>
          {!adoptions.length && <p>该版暂无实践。请在项目技术卡中固定引用此版，实际使用后再登记采用。</p>}
          {adoptions.map((a) => (
            <section key={a.id} className="poolLog">
              <div className="poolRow">
                <b>
                  {a.id} · {outcomes[a.status] || '待回访'}
                </b>
                <small>{stamp(a.at)}</small>
                <span className="poolSpace" />
                <button
                  className="outline"
                  disabled={!a.local}
                  title={a.local ? '追加回访' : '请在登记采用的设备回访'}
                  onClick={() => edit({ type: 'visit', adoptionId: a.id })}
                >
                  <Plus />
                  追加回访
                </button>
              </div>
              <Sheet names={adoptKeys} fields={a.fields} />
              {a.visits.map((v) => (
                <section className="poolVisit" key={v.id}>
                  <b>
                    {outcomes[v.outcome]} · {stamp(v.at)}
                  </b>
                  <Sheet names={visitKeys} fields={v} />
                </section>
              ))}
            </section>
          ))}
        </>
      )}
      {tab === 'source' && (
        <>
          {basis && (
            <section className="poolLog">
              <h3>
                {basis.subject} · 第 {basis.subjectRev} 版
              </h3>
              <p>
                入池时有 {basis.count} 个情景通过实测，其中 {basis.projectCount} 个来自实际项目。
              </p>
              {!localOrigin && <p>来自其他设备。本机仅显示入池依据，无法核验来源原件。</p>}
              <div className="poolRow">
                {revision.origin.lab.map((r) => (
                  <button
                    className="outline"
                    disabled={!localOrigin}
                    key={r.round}
                    onClick={() => openLab(r.id, r.round, r.rev)}
                  >
                    第 {r.round} 轮 · 第 {r.rev} 版 <ArrowSquareOut />
                  </button>
                ))}
              </div>
              {revision.origin.project && (
                <p>
                  来源锚点　{revision.origin.project.projectId} / {revision.origin.project.cardId} · 第{' '}
                  {revision.origin.project.cardRev} 版
                </p>
              )}
              {revision.origin.note && <p>{revision.origin.note}</p>}
            </section>
          )}
          {branches.map((b) => (
            <details className="poolLog" key={b.op}>
              <summary>
                并存 · {b.fields.title} · {b.op}
              </summary>
              <p>{b.reason}</p>
              <Sheet names={cardKeys} fields={b.fields} />
            </details>
          ))}
          <h3>修订历史</h3>
          {versions.map((v) => (
            <button className="poolTrace" key={v.op} onClick={() => openPool(id, v.rev, 'overview', v.op)}>
              <ClockCounterClockwise />
              <span>
                第 {v.rev} 版　{stamp(v.at)}　{v.reason || '首次收录'}
                {v.branch ? ' · 分支 ' + v.op.slice(0, 6) : ''}
                {v.resolves.length ? ' · 已收拢 ' + v.resolves.join('、') : ''}
              </span>
              <ArrowRight />
            </button>
          ))}
        </>
      )}
    </article>
  )
}
function Empty({ create }) {
  return (
    <section className="poolEmpty">
      <svg viewBox="0 0 270 165" fill="none" aria-hidden="true">
        <defs>
          <pattern id="poolDots" width="12" height="12" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r=".9" fill="#b9b9af" />
          </pattern>
        </defs>
        <rect x="3" y="4" width="264" height="156" fill="url(#poolDots)" />
        <g stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round">
          <path d="M33 141h208M71 92V24h49l10 11h73v86H71Z" fill="white" />
          <path d="M58 119V46h155v80H58Z" fill="var(--orange)" />
          <path d="M67 116V57h136v74H67Z" fill="white" />
          <path d="M47 72h177l-11 69H58Z" fill="white" />
          <path d="M117 85h38v10h-38z" fill="var(--orange)" />
          <path d="M110 118h49M231 29v20m-10-10h20" />
        </g>
      </svg>
      <h1>把验证过的方法留给下一个项目</h1>
      <p>
        从思维实验室选一道成熟命题。至少 3
        个不同情景通过实测，适用和禁用条件明确后，即可收录第一张技术储备卡。
      </p>
      <div className="poolRow">
        <button className="primary" onClick={create}>
          <Plus />
          收录技术
        </button>
        <button className="outline" onClick={() => openLab()}>
          <Flask />
          思维实验室
        </button>
      </div>
    </section>
  )
}
function Finder({ items, select, selected, tick }) {
  const [filter, change] = useState('all')
  const [q, search] = useState('')
  const [criteria, apply] = useState({})
  const [cursors, turn] = useState([])
  const [advanced, toggle] = useState(false)
  const result = useLoad(
    q ? 'techSearch' : null,
    { query: q, includePaused: true, limit: 10, ...criteria, cursor: cursors.at(-1) },
    tick,
  )
  const page = q
    ? result.data?.items.map((x) => ({ ...items.find((i) => i.id === x.id), ...x })) || []
    : items
  const list =
    filter === 'pending'
      ? page.flatMap((x) => (x.followups || []).map((r) => ({ ...x, ...r, feedback: true })))
      : page.filter((x) => filter === 'all' || x.paused)
  return (
    <aside className="poolFinder">
      <div className="labFilters">
        <div className="poolRow">
          <h2>储备卡</h2>
          <small>{q ? result.data?.total || 0 : items.length}</small>
          <span className="poolSpace" />
          <button
            className="icon"
            aria-label="检索条件"
            aria-pressed={advanced}
            onClick={() => toggle(!advanced)}
          >
            <SlidersHorizontal />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            const query = f.get('query').trim()
            search(query)
            turn([])
            change('all')
            apply({
              env: f.get('env').trim() || undefined,
              constraints: split(f.get('constraints')),
              goals: split(f.get('goals')),
            })
          }}
        >
          <div className="labSearch">
            <button type="submit" aria-label="检索">
              <MagnifyingGlass />
            </button>
            <input
              type="search"
              name="query"
              aria-label="检索储备卡"
              placeholder="输入问题或关键词，回车检索"
              onChange={(e) => {
                if (!e.target.value) {
                  search('')
                  turn([])
                }
              }}
            />
          </div>
          <div hidden={!advanced} className="poolAdvanced">
            <input name="env" placeholder="运行环境" aria-label="运行环境" />
            <input name="constraints" placeholder="硬约束，用逗号分隔" aria-label="硬约束" />
            <input name="goals" placeholder="目标，用逗号分隔" aria-label="目标" />
            <button className="dark">按条件检索</button>
          </div>
        </form>
        <div className="labTabs">
          {Object.entries({ all: '全部', pending: '待回访', paused: '暂停推荐' }).map(([k, v]) => (
            <button key={k} aria-pressed={k === filter} onClick={() => change(k)}>
              {v}
            </button>
          ))}
        </div>
      </div>
      <div className="poolList">
        {result.error && <p role="alert">{result.error}</p>}
        {!list.length && !result.error && (
          <p>{q && !result.data ? '检索中…' : !items.length ? '尚未收录技术' : '没有匹配的技术储备卡'}</p>
        )}
        {list.map((x) => (
          <button key={x.op || x.id} aria-current={selected === x.id} onClick={() => select(x)}>
            <small>
              {x.id} · 第 {x.rev} 版 {x.paused ? ' · 暂停推荐' : x.waiting ? ' · 待回访 ' + x.waiting : ''}
            </small>
            <strong>{x.title}</strong>
            {x.why && <span>{x.why}</span>}
            {x.evidence && <span>{x.evidence} · {x.checkedAt ? stamp(x.checkedAt)+' 复核' : '暂无后续复核'}</span>}
            {x.limit && <span>限制 · {x.limit}</span>}
            {!!x.unknown?.length && <span>待核实 · {x.unknown.join('、')}</span>}
          </button>
        ))}
        {q && (
          <div className="poolRow">
            {!!cursors.length && (
              <button className="outline" onClick={() => turn(cursors.slice(0, -1))}>
                上一页
              </button>
            )}
            {result.data?.nextCursor && (
              <button className="outline" onClick={() => turn([...cursors, result.data.nextCursor])}>
                下一页
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}

function Exchange({ close, refresh, tick }) {
  const { data, error } = useLoad('poolStatus', {}, tick)
  const [busy, set] = useState(false)
  const [message, notify] = useState('')
  const transfer = async (file) => {
    set(true)
    notify('')
    try {
      if (file) {
        if (file.size > 11 * 1024 * 1024) throw Error('交换包过大，本机暂支持 11 MiB 以内的文件。')
        const pack = JSON.parse(await file.text())
        const result = await api('poolImport', { pack })
        notify('合并完成，新增 ' + result.added + ' 项操作，待对端确认 ' + result.pending + ' 项。')
        refresh()
      } else {
        const result = await api('poolExport')
        saveFile(JSON.stringify(result), 'FoxOS-Pool-' + result.digest.slice(0, 10) + '.json')
        notify('已生成交换包。对端导入后，请带回那一端的新交换包以确认接收。')
      }
    } catch (e) {
      notify(e instanceof SyntaxError ? '无法识别交换包，请检查文件是否完整。' : e.message)
    } finally {
      set(false)
    }
  }
  return (
    <Dialog title="交换技术储备池" close={close} busy={busy}>
      <p>通过本地 JSON 文件手动导入和导出，应用不会自动联网。</p>
      <p className="poolNotice">
        只与可信设备交换。文件包含可共享的储备卡、版本、验证记录与实践反馈。原项目、命题正文、附件原件和授权凭据留在本机。
      </p>
      <p>{error || (data && '共 ' + data.total + ' 项操作 · 待对端确认 ' + data.pending + ' 项')}</p>
      <p>先从一端导出，在另一端合并，再从另一端导出并带回。并存修订会保留，需手动比较后处理。</p>
      <p role="status">{message}</p>
      <div className="actions">
        <button className="outline" disabled={busy} onClick={() => transfer()}>
          <DownloadSimple />
          导出交换包
        </button>
        <label className="dark poolUpload">
          <UploadSimple />
          合并交换包
          <input
            type="file"
            aria-label="合并交换包"
            accept=".json"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files[0]
              e.target.value = ''
              if (f) transfer(f)
            }}
          />
        </label>
      </div>
    </Dialog>
  )
}

export function Pool({ route }) {
  const [tick, update] = useState(0)
  const [entry, edit] = useState(null)
  const [exchange, show] = useState(false)
  const [notice, notify] = useState('')
  const refresh = () => update((x) => x + 1)
  const index = useLoad('poolIndex', {}, tick)
  const items = index.data?.items || []
  const creating = route.cardId === 'new'
  const id = creating ? null : route.cardId || items[0]?.id
  const detail = useLoad(
    id ? 'poolCard' : null,
    { id, rev: route.version ? Number(route.version) : undefined, op: route.extra },
    tick,
  )
  useEffect(() => {
    let live = true
    const poll = async () => {
      if (!index.data || document.hidden || entry || creating || exchange) return
      const v = await api('version').catch(() => null)
      if (live && v && v !== index.data.version) refresh()
    }
    const timer = setInterval(poll, 4000)
    window.addEventListener('focus', poll)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener('focus', poll)
    }
  }, [index.data, entry, creating, exchange])
  useEffect(() => {
    if (!notice) return
    const timeout = setTimeout(() => notify(''), 4000)
    return () => clearTimeout(timeout)
  }, [notice])
  const create = () => edit({ type: 'card' })
  const close = () => {
    edit(null)
    if (creating) location.hash = returnTo || 'pool'
  }
  const saved = (r) => {
    edit(null)
    refresh()
    if (r.type === 'card') openPool(r.id, r.rev)
    else
      openPool(
        id,
        detail.data.revision.rev,
        r.type === 'visit' ? 'feedback' : 'records',
        detail.data.revision.op,
      )
    notify(
      (r.hint || (r.created === false && r.type === 'adopt' ? '已登记过该采用' : '已保存到本机')) +
        ' · ' +
        r.code,
    )
  }
  const problem = index.error || detail.error
  return (
    <div className="pool">
      <header>
        <button
          className="labBack"
          aria-label="返回"
          onClick={() => {
            location.hash = returnTo
          }}
        >
          <ArrowLeft />
          <span>返回{returnTo.startsWith('#lab') ? '实验室' : '工作台'}</span>
        </button>
        <div className="labTitle">
          <Books weight="fill" />
          技术储备池
        </div>
        <button className="poolSync" aria-label="交换技术储备池" onClick={() => show(true)}>
          <ArrowsLeftRight />
          <span>手动交换</span>
        </button>
        <button className="primary" aria-label="收录技术" onClick={create}>
          <Plus />
          <span>收录技术</span>
        </button>
        <WindowControls />
      </header>
      <Finder
        items={items}
        selected={id}
        select={(x) => openPool(x.id, x.rev, x.feedback ? 'feedback' : 'overview', x.op)}
        tick={tick}
      />
      <main key={id + '-' + route.version}>
        {problem ? (
          <div className="poolEmpty">
            <p role="alert">{problem}</p>
            <button
              className="outline"
              onClick={() => {
                openPool()
                refresh()
              }}
            >
              返回储备池
            </button>
          </div>
        ) : detail.data ? (
          <Details data={detail.data} section={route.section} edit={edit} />
        ) : index.data && !id ? (
          <Empty create={create} />
        ) : (
          <p className="poolEmpty">正在读取本机技术储备池…</p>
        )}
      </main>
      {(entry || creating) && (
        <Writer
          entry={entry || { type: 'card', subject: route.version }}
          revision={entry?.baseRev ? detail.data?.revision : null}
          branches={detail.data?.branches}
          open={detail.data?.open}
          close={close}
          saved={saved}
        />
      )}
      {exchange && <Exchange refresh={refresh} tick={tick} close={() => show(false)} />}
      {notice && (
        <div className="poolToast" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}
