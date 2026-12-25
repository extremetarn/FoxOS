import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ArrowClockwise,
  Books,
  CaretRight,
  Check,
  Copy,
  Flask,
  Lightbulb,
  MagnifyingGlass,
  Plus,
  Scales,
  X,
  PencilSimple,
  ClockCounterClockwise,
} from '@phosphor-icons/react'
import { WindowControls } from './App.jsx'
import { openPool } from './Pool.jsx'
import { api, send, downloadLab } from './client.mjs'
import './laboratory.css'

let returnTo = ''
export function openLab(id, round, version) {
  if (!location.hash.startsWith('#lab')) returnTo = location.hash
  location.hash = ['lab', id, round, version].filter(Boolean).join('/')
}
function Back() {
  return (
    <button
      className="labBack"
      onClick={() => {
        location.hash = returnTo
      }}
    >
      <ArrowLeft /> 返回工作台
    </button>
  )
}

function LabIllustration() {
  return (
    <svg className="labFigure" viewBox="0 0 270 160" fill="none" aria-hidden="true">
      <defs>
        <pattern id="labDots" width="12" height="12" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="0.9" fill="#bebeb5" />
        </pattern>
      </defs>
      <rect x="8" y="6" width="254" height="147" fill="url(#labDots)" />
      <g stroke="#191917" strokeWidth="2" strokeLinejoin="round">
        <path d="M26 127H245M45 127V39" />
        <path d="M45 127C82 81 142 104 230 33" strokeDasharray="5 4" />
        <path d="M45 127C86 126 95 49 148 53S207 111 233 87" stroke="var(--orange)" strokeWidth="3.5" />
        <circle cx="45" cy="127" r="5" fill="white" />
        <circle cx="230" cy="33" r="5" fill="white" />
        <circle cx="233" cy="87" r="6" fill="var(--orange)" />
        <path
          d="M108 26h31m-27 0v32l-31 51q-6 12 9 12h67q14 0 8-12l-31-51V26"
          strokeWidth="3.5"
          fill="#fff"
        />
        <path d="M103 82c14 10 25-9 41 0l16 29q2 4-4 4H91q-5 0-3-4z" fill="var(--orange)" stroke="none" />
        <path d="M136 69h-10m17 12h-10m17 12h-10" />
        <circle cx="115" cy="102" r="4" fill="white" stroke="none" />
        <circle cx="122" cy="61" r="3" />
      </g>
    </svg>
  )
}

function FirstSubject({ create }) {
  return (
    <section className="labFirst">
      <div className="labIntro">
        <div>
          <span className="labKicker">思维实验室</span>
          <h1>从一个情景开始</h1>
          <p>给出一个实际难题和你在意的目标。把新思路和主流算法放在相同条件下比较，看看哪一种更合适。</p>
          <button className="primary" onClick={create}>
            <Plus weight="bold" />
            新建命题
          </button>
        </div>
        <LabIllustration />
      </div>
      <div className="labSteps">
        <section>
          <Lightbulb />
          <h3>提出命题</h3>
          <p>自己出题，或让助手从项目技术卡中提炼可共享的新情景。</p>
        </section>
        <section>
          <Scales />
          <h3>点名实验</h3>
          <p>告诉助手“去做 S-01 思维实验”，由助手补齐基线、指标和反例。</p>
        </section>
        <section>
          <Books />
          <h3>评估技术成熟度</h3>
          <p>至少实测 3 个不同情景，确认适用与禁用条件，再评估能否复用。</p>
        </section>
      </div>
    </section>
  )
}

function LabDialog({ title, children, cancel, busy, submit, error, action }) {
  const dialog = useRef()
  useEffect(() => {
    dialog.current.showModal()
    dialog.current.querySelector('input,textarea')?.focus()
  }, [])
  return (
    <dialog
      ref={dialog}
      className="labDialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) cancel()
      }}
    >
      <WindowControls />
      <section>
        <div className="dialogtitle">
          <h2>{title}</h2>
          <button className="icon" aria-label="关闭" disabled={busy} onClick={cancel}>
            <X />
          </button>
        </div>
        <form onSubmit={submit}>
          <fieldset disabled={busy}>
            {children}
            {error && (
              <p role="alert" className="problem">
                {error}
              </p>
            )}
            <div className="actions">
              <button type="button" className="outline" onClick={cancel}>
                取消
              </button>
              <button className="primary">
                {busy ? '正在保存…' : action}
                <ArrowRight />
              </button>
            </div>
          </fieldset>
        </form>
      </section>
    </dialog>
  )
}

function Prompt({ id }) {
  const text = '去做 ' + id + ' 思维实验'
  const [copied, change] = useState('')
  return (
    <div className="labPrompt">
      <div>
        <small>向助手发送这句话</small>
        <strong>{text}</strong>
      </div>
      <button
        className="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            change('已复制')
          } catch {
            change('请手动复制')
          }
        }}
      >
        {copied === '已复制' ? <Check /> : <Copy />}
        {copied || '复制指令'}
      </button>
    </div>
  )
}

function SubjectForm({ close, saved, subject }) {
  const [busy, lock] = useState(false),
    [error, fail] = useState('')
  const request = useRef({})
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const { level, reason, ...fields } = Object.fromEntries(
      [...new FormData(e.currentTarget)].map(([k, v]) => [k, v.trim()]),
    )
    if (Object.values(fields).some((v) => !v)) return fail('请写明命题名称、情景和目标。')
    if (subject && !reason) return fail('请写明修改原因。')
    const payload = {
      type: 'subject',
      fields,
      level,
      ...(subject ? { id: subject.id, baseRev: subject.rev, reason } : {}),
    }
    const body = JSON.stringify(payload)
    if (request.current.body !== body) request.current = { body, id: crypto.randomUUID() }
    lock(true)
    fail('')
    try {
      const result = await send('labWrite', { ...payload, requestId: request.current.id })
      saved(result.id)
    } catch (error) {
      fail(error.message)
      lock(false)
    }
  }
  return (
    <LabDialog
      title={subject ? '修订命题' : '新建命题'}
      action="保存命题"
      cancel={close}
      busy={busy}
      error={error}
      submit={submit}
    >
      <p>命题保存在本机实验室，供跨项目使用。请使用可共享的描述，隐去受限来源和样本。</p>
      <label>
        命题名称
        <input
          required
          name="title"
          defaultValue={subject?.title}
          maxLength={200}
          placeholder="例如，怎样快速定位需要复核的技术卡？"
        />
      </label>
      <label>
        情景
        <textarea
          required
          name="scenario"
          defaultValue={subject?.scenario}
          maxLength={20000}
          rows={5}
          placeholder="描述当前做法、数据规模和限制条件。"
        />
      </label>
      <label>
        目标
        <textarea
          required
          name="goal"
          defaultValue={subject?.goal}
          maxLength={20000}
          rows={3}
          placeholder="希望改进什么？哪些条件必须满足？"
        />
      </label>
      <label>
        可见级别
        <select name="level" defaultValue={subject?.level || '普通'}>
          {['普通', '内部', '受限'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <p>普通命题对本机已授权助手可见。内部和受限命题仅负责人及获全部项目授权的助手可见。</p>
      {subject && (
        <label>
          修订原因
          <input required name="reason" maxLength={200} />
          <small>只改题名或可见级别会保留成熟度。改动情景或目标后，按新条件统计，原实验保留在历史中。</small>
        </label>
      )}
    </LabDialog>
  )
}

function SubjectIndex({ items, total, active, create, choose, close }) {
  const [query, search] = useState(''),
    [filter, setFilter] = useState('全部')
  const shown = items.filter((s) => {
    const haystack = [s.id, s.title, s.scenario, s.goal].join(' ').toLowerCase()
    return (
      haystack.includes(query.trim().toLowerCase()) &&
      (filter === '全部' || (filter === '待实验' ? !s.count : s.measured))
    )
  })
  return (
    <aside className="labSide">
      <div className="labFilters">
        <div className="labBar">
          <h2>
            命题库<small>{total ?? items.length}</small>
          </h2>
          <button className="dark" onClick={create}>
            <Plus />
            新建命题
          </button>
          <button className="icon labMobile" aria-label="收起命题库" onClick={close}>
            <X />
          </button>
        </div>
        <label className="labSearch">
          <MagnifyingGlass />
          <input
            type="search"
            aria-label="搜索命题"
            placeholder="搜索题号或关键词"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <div className="labTabs">
          {['全部', '待实验', '有实测'].map((t) => (
            <button key={t} onClick={() => setFilter(t)} aria-pressed={t === filter}>
              {t}
            </button>
          ))}
        </div>
      </div>
      <div className="labIndex">
        {total > items.length && <p>当前显示前 {items.length} 题，可输入完整题号直接打开。</p>}
        {total > items.length && /^s-\d{2,}$/i.test(query.trim()) && !shown.length && (
          <button onClick={() => choose(query.trim().toUpperCase())}>
            打开 {query.trim().toUpperCase()} <ArrowRight />
          </button>
        )}
        {!shown.length && <p className="empty">{items.length ? '没有匹配的命题' : '尚未创建命题'}</p>}
        {shown.map((s) => (
          <button key={s.id} aria-current={active === s.id} onClick={() => choose(s.id)}>
            <div className="labMeta">
              <small>{s.id}</small>
              <small>{s.count ? (s.measured ? '有实测 · ' : '') + s.count + ' 轮' : '待实验'}</small>
            </div>
            <strong>{s.title}</strong>
          </button>
        ))}
      </div>
    </aside>
  )
}

export function Laboratory({ route }) {
  const { subject, experiment, version } = route
  const [data, show] = useState(null),
    [error, fail] = useState(''),
    [editor, edit] = useState(null)
  const [tick, refresh] = useState(0),
    [sidebar, display] = useState(false)
  const main = useRef()
  useEffect(() => {
    display(false)
    edit(null)
    main.current?.scrollTo(0, 0)
  }, [subject, experiment, version])
  useEffect(() => {
    let disposed = false,
      reading = false,
      last
    const load = async (force = false) => {
      if (disposed || reading) return
      reading = true
      try {
        const current = await api('version')
        if (!force && current === last) return
        const library = await readLab(subject, experiment, version)
        if (!disposed) {
          show({ ...library, routeKey: [subject, experiment, version].join('/') })
          last = current
          fail('')
        }
      } catch (e) {
        if (!disposed) {
          last = undefined
          fail(e.message)
        }
      } finally {
        reading = false
      }
    }
    load(true)
    const check = () => {
      if (!document.hidden) load()
    }
    const timer = setInterval(check, 4000)
    window.addEventListener('focus', check)
    return () => {
      disposed = true
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [subject, experiment, version, tick])
  const create = () => edit({ type: 'subject' })
  const reload = () => refresh((n) => n + 1)
  const saved = (id, round, rev) => {
    edit(null)
    display(false)
    openLab(id, round, rev)
    reload()
  }
  const ready = data?.routeKey === [subject, experiment, version].join('/')
  return (
    <div className={'lab' + (sidebar ? ' showIndex' : '')}>
      <header className="labHeader">
        <Back />
        <div className="labTitle">
          <Flask weight="fill" />
          思维实验室
        </div>
        <small>本机 · 跨项目</small>
        <WindowControls />
      </header>
      <SubjectIndex
        items={data?.items || []}
        total={data?.total}
        close={() => display(false)}
        active={subject || data?.subject?.id}
        create={create}
        choose={(id) => {
          display(false)
          openLab(id)
        }}
      />
      <main ref={main} className="labMain">
        <div className="labMobile labBar">
          <button className="outline" onClick={() => display(true)}>
            命题库 <CaretRight />
          </button>
          <button className="icon" aria-label="新建命题" onClick={create}>
            <Plus />
          </button>
        </div>
        {error && (
          <p role="alert" className="problem">
            {error}{' '}
            <button onClick={reload}>
              <ArrowClockwise />
              重试
            </button>
          </p>
        )}
        {!ready ? (
          !error && <p>正在读取实验室…</p>
        ) : data.problem ? (
          <p className="problem" role="alert">
            {data.problem} <button onClick={reload}>重试</button>
          </p>
        ) : data.subject ? (
          <SubjectView key={data.subject.id} data={data} edit={edit} />
        ) : (
          <FirstSubject create={create} />
        )}
      </main>
      {editor?.type === 'subject' && (
        <SubjectForm subject={editor.subject} close={() => edit(null)} saved={saved} />
      )}
    </div>
  )
}

function refLabel(r) {
  return r.id + ' · 第 ' + r.round + ' 轮 · 第 ' + r.rev + ' 版'
}
export function LabLinks({ refs }) {
  if (!refs?.length) return null
  return (
    <section>
      <h3>引用的思维实验</h3>
      {refs.map((r) => (
        <button className="labLinkRow" key={refLabel(r)} onClick={() => openLab(r.id, r.round, r.rev)}>
          <Flask className="accent" />
          {refLabel(r)}
          <ArrowUpRight />
        </button>
      ))}
    </section>
  )
}
export function LabRefPicker({ existing = [] }) {
  const [options, update] = useState([]),
    [problem, fail] = useState(''),
    [loaded, setLoaded] = useState(false),
    [selected, select] = useState(existing),
    [query, search] = useState('')
  const sameRound = (a, b) => a.id === b.id && a.round === b.round
  const pin = (r, rev) => {
    const remaining = selected.filter((x) => !sameRound(x, r))
    select(rev ? [...remaining, { ...r, rev }] : remaining)
  }
  const available = options.filter((r) =>
    (r.id + ' ' + r.title).toLowerCase().includes(query.trim().toLowerCase()),
  )
  async function load(e) {
    if (!e.currentTarget.open || loaded) return
    try {
      const rows = await readLabRefs()
      update(rows)
      setLoaded(true)
      fail('')
    } catch (err) {
      fail(err.message)
    }
  }
  return (
    <details className="labRefPicker" onToggle={load}>
      <summary>引用思维实验{selected.length ? '（已关联 ' + selected.length + ' 项）' : '（可选）'}</summary>
      <p>固定引用所选轮次的版本。实验室不会收到项目内容。</p>
      {selected.map(({ id, round, rev }) => (
        <input
          key={refLabel({ id, round, rev })}
          type="hidden"
          name="labRefs"
          value={JSON.stringify({ id, round, rev })}
        />
      ))}
      {options.length > 5 && (
        <input
          type="search"
          placeholder="筛选题号或命题名称"
          aria-label="筛选实验引用"
          value={query}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {problem ? (
        <p role="alert">{problem}</p>
      ) : !loaded ? (
        <p>正在读取…</p>
      ) : (
        !options.length && !existing.length && <p>尚无实验轮次。</p>
      )}
      <div className="labRefList">
        {selected
          .filter((r) => !available.some((a) => sameRound(a, r)))
          .map((r) => (
            <label key={refLabel(r)}>
              <input type="checkbox" checked onChange={() => select(selected.filter((x) => x !== r))} />
              {refLabel(r)}
            </label>
          ))}
        {available.map((r) => {
          const chosen = selected.find((x) => sameRound(x, r))
          return (
            <div key={refLabel(r)}>
              <label>
                <input
                  type="checkbox"
                  checked={!!chosen}
                  onChange={(e) => pin(r, e.target.checked ? r.rev : 0)}
                />
                {refLabel(chosen || r)} · {r.title}
              </label>
              {chosen && r.rev > 1 && (
                <select
                  aria-label={r.id + ' 第 ' + r.round + ' 轮引用版本'}
                  value={chosen.rev}
                  onChange={(e) => pin(r, Number(e.target.value))}
                >
                  {Array.from({ length: r.rev }, (_, i) => (
                    <option key={i} value={i + 1}>
                      第 {i + 1} 版{i + 1 === r.rev ? '（最新）' : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )
        })}
      </div>
    </details>
  )
}

const listLab = () => api('labRead', { limit: 1000 })
const asSubject = (row) => ({ ...row, ...row.fields })
async function readLabRefs() {
  const { items } = await listLab()
  return items.flatMap((s) => s.rounds.map(({ round, rev }) => ({ id: s.id, title: s.title, round, rev })))
}
async function readLab(id, number, revision) {
  const { items: rows, total } = await listLab()
  const items = rows.map((item) => ({
    ...item,
    count: item.rounds.length,
    measured: item.rounds.some((r) => r.tier === '实测'),
  }))
  const index = { items, total }
  const selected = id || items.at(-1)?.id
  if (!selected) return index
  try {
    if (!/^S-\d{2,}$/.test(selected)) throw Error('请核对命题编号。')
    const detail = await api('labRead', { id: selected, history: true })
    const subject = asSubject(detail.subject)
    const latest = number ? detail.rounds.find((r) => r.round === Number(number)) : detail.rounds.at(-1)
    if (number && !latest) throw Error('找不到指定轮次，请从命题库重新选择。')
    let active = latest,
      evidence = detail.evidence,
      versions = []
    if (latest && (revision || latest.rev > 1 || latest.evidence.length)) {
      const result = await api('labRead', {
        id: selected,
        round: latest.round,
        ...(revision ? { rev: Number(revision) } : {}),
        history: true,
      })
      active = result.round
      versions = result.history || []
      evidence = result.evidence
    }
    return {
      ...index,
      subject,
      maturity: detail.maturity,
      history: (detail.history || []).map(asSubject),
      rounds: detail.rounds,
      latest,
      active,
      evidence,
      versions,
    }
  } catch (e) {
    return { ...index, problem: e.message }
  }
}

function Maturity({ value, subject, rounds }) {
  if (!value) return null
  const { count, required, status, gaps, projectCount, excluded } = value
  const reasons = new Map(excluded.map(({ round, reason }) => [round, reason]))
  return (
    <section className="labMaturity" aria-label="技术成熟度">
      <div className="labMeter">
        <div>
          <b>技术成熟度</b>
          <strong>
            {count}
            <small> / {required} 个情景</small>
          </strong>
        </div>
        <div
          className="labSegments"
          role="meter"
          aria-label="已验证情景"
          aria-valuemin={0}
          aria-valuemax={required}
          aria-valuenow={Math.min(count, required)}
          aria-valuetext={`已验证 ${count} 个不同情景，至少需要 ${required} 个`}
        >
          {Array.from({ length: required }, (_, i) => (
            <span key={i} data-filled={i < count} />
          ))}
        </div>
      </div>
      <div className="labAssessment">
        <b>{status}</b>
        <p>{gaps.length ? gaps.join(' · ') : '实测情景与边界条件已齐备，仍须结合实际环境复核。'}</p>
        {!gaps.length && count >= required && (
          <button className="outline" style={{ marginTop: 10 }} onClick={() => openPool('new',subject.id)}>
            <Books/> 复核并收录技术
          </button>
        )}
        <details className="labBasis">
          <summary>查看判定依据</summary>
          {subject.source && (
            <p>
              {subject.source.projectId} / {subject.source.cardId} · 第 {subject.source.cardRev} 版
            </p>
          )}
          <p>按相同情景和目标下的每轮最新版计算。样本或证据重复只计一次。还需人工核对情景差异和适用边界。</p>
          {subject.fromProject && (
            <p>
              来源项目 · {projectCount ? '实测通过，计入 1 个情景' : '未计入，请核对提炼版次和项目验证结果'}
            </p>
          )}
          {rounds.map(({ round, fields }) => (
            <button key={round} onClick={() => openLab(subject.id, round)}>
              <span>
                第 {round} 轮 · {fields.scenario || fields.title || '原情景'}
              </span>
              <small>{reasons.get(round) || '已计入'}</small>
            </button>
          ))}
        </details>
      </div>
    </section>
  )
}

function SubjectView({ data, edit }) {
  const { subject: s, rounds, latest, active, history, versions, evidence } = data
  const [problem, fail] = useState('')
  const past = active && active.subjectRev !== s.rev && history.find((x) => x.rev === active.subjectRev)
  const row = active?.fields
  const refs = new Set(active?.evidence?.map((ref) => ref.toLowerCase()))
  const files = (evidence || []).filter((a) => refs.has(a.id.toLowerCase()) || refs.has(a.sha256))
  return (
    <article className="labPage">
      <div className="labBar">
        <span className="labKicker">
          {s.id}　/　{s.fromProject ? '项目提炼' : '自主命题'} · {s.level} · 题面第 {s.rev} 版
        </span>
        <button className="outline" onClick={() => edit({ type: 'subject', subject: s })}>
          <PencilSimple />
          修订命题
        </button>
      </div>
      <h1>{s.title}</h1>
      <p>{s.scenario}</p>
      <div className="labGoal">
        <b>目标</b>
        <p>{s.goal}</p>
      </div>
      {s.rev > 1 && (
        <details className="labHistory">
          <summary>题面历史 · {s.rev} 版</summary>
          {history.map((h) => (
            <section key={h.rev}>
              <strong>
                第 {h.rev} 版 · {h.title}
              </strong>
              <p>{h.scenario}</p>
              <p>目标　{h.goal}</p>
              <small>
                {h.actor?.name} · {h.reason || '提出命题'}
              </small>
            </section>
          ))}
        </details>
      )}
      <Maturity value={data.maturity} subject={s} rounds={rounds} />
      <Prompt key={s.id} id={s.id} />
      <div className="labBand labBar">
        <h2>
          实验记录<small>{rounds.length} 轮</small>
        </h2>
        {active && (
          <div className="labTools">
            <select
              aria-label="选择实验轮次"
              value={active.round}
              onChange={(e) => openLab(s.id, e.target.value)}
            >
              {rounds.map((r) => (
                <option key={r.round} value={r.round}>
                  第 {r.round} 轮 · {r.round === active.round ? active.tier : r.tier}
                </option>
              ))}
            </select>
            {latest.rev > 1 && (
              <select
                aria-label="选择实验版本"
                value={active.rev}
                onChange={(e) => openLab(s.id, active.round, e.target.value)}
              >
                {Array.from({ length: latest.rev }, (_, i) => (
                  <option key={i} value={i + 1}>
                    第 {i + 1} 版{i + 1 === latest.rev ? '（最新）' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>
      {!active ? (
        <p className="muted">等待首次实验。助手提交结果后，这里会显示方案、对照指标和结论。</p>
      ) : (
        <>
          {active.subjectRev !== s.rev && (
            <div className="summary">
              <b>本轮依据第 {active.subjectRev} 版题面，当前题面已修订。</b>
              {past && (
                <details>
                  <summary>查看当时的情景和目标</summary>
                  <p>{past.title}</p>
                  <p>{past.scenario}</p>
                  <p>目标　{past.goal}</p>
                </details>
              )}
            </div>
          )}
          <div className="labByline">
            <span data-tier={active.tier}>{active.tier}</span>
            <small>
              第 {active.round} 轮 · 第 {active.rev} 版　{active.actor.name} ·{' '}
              {new Date(active.at).toLocaleString('zh-CN', { hour12: false })}
            </small>
          </div>
          {active.reason && <p className="muted">修订原因　{active.reason}</p>}
          {row.title && <h2>{row.title}</h2>}
          <p className="labConclusion">{row.conclusion}</p>
          {row.limits && (
            <div className="labGoal">
              <b>前提</b>
              <p>{row.limits}</p>
            </div>
          )}
          <div className="labColumns">
            <section>
              <h3>主流方案</h3>
              {!row.baselines?.length && <p>尚未登记基线</p>}
              {row.baselines?.map((b, i) => (
                <div key={i}>
                  <strong>{b.name}</strong>
                  <p>{b.summary}</p>
                  {b.complexity && <p>复杂度　{b.complexity}</p>}
                  {b.source && <p className="muted">来源　{b.source}</p>}
                </div>
              ))}
            </section>
            <section>
              <h3>实验方案</h3>
              <p>{row.proposal}</p>
              <p>复杂度　{row.complexity}</p>
            </section>
          </div>
          {!!row.metrics?.length && (
            <section>
              <h3>指标对照</h3>
              <div className="labTable">
                <table>
                  <thead>
                    <tr>
                      <th>指标</th>
                      <th>主流方案</th>
                      <th>实验方案</th>
                      <th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {row.metrics.map((m, i) => (
                      <tr key={i}>
                        <th scope="row">{m.name}</th>
                        <td>{m.mainstream || '—'}</td>
                        <td>{m.ours || '—'}</td>
                        <td>{m.note || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <dl className="labDetails">
            {[
              ['验证情景', row.scenario],
              ['实测判据', row.criterion],
              ['判定结果', row.verdict && (row.verdict === 'pass' ? '达到判据' : '未达到判据')],
              ['推演依据', row.reasoning],
              ['反例与失败', row.counterexamples],
              ['适用范围', row.applies],
              ['禁用情景', row.excludes],
              ['验证缺口', row.gaps],
              ['文献依据', row.literature?.map((l) => l.citation + '\n' + l.claim).join('\n\n')],
              ['运行环境', row.measurement?.env],
              ['复现步骤', row.measurement?.steps?.map((s, i) => i + 1 + '. ' + s).join('\n')],
              ['样本数据', row.measurement?.data],
              ['测量结果', row.measurement?.result],
            ].map(
              ([k, v]) =>
                v && (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ),
            )}
          </dl>
          {!!files.length && (
            <section>
              <h3>实验附件</h3>
              {files.map((a) => (
                <button
                  className="labLinkRow"
                  key={a.id}
                  onClick={() => downloadLab(a).catch((e) => fail(e.message))}
                >
                  <ArrowUpRight />
                  {a.name}
                  <small>{a.size} B</small>
                </button>
              ))}
              {problem && <p role="alert">{problem}</p>}
            </section>
          )}
          {versions.length > 1 && (
            <details className="labHistory">
              <summary>修订记录</summary>
              {versions.map((v) => (
                <button key={v.rev} className="labLinkRow" onClick={() => openLab(s.id, active.round, v.rev)}>
                  <ClockCounterClockwise /> 第 {v.rev} 版 · {v.actor.name} · {v.reason || '首次登记'}
                  <CaretRight />
                </button>
              ))}
            </details>
          )}
        </>
      )}
    </article>
  )
}
