import { useState } from 'react'
import {
  Plus,
  ArrowLeft,
  ArrowUpRight,
  FileText,
  Paperclip,
  GitDiff,
  LockSimple,
} from '@phosphor-icons/react'
import { useApp, Status, LinkRow } from './App.jsx'
import { Overview, Archives, Switch, Diagram, Heading } from './Pages.jsx'
import { status, title, find, caseInfo, decision } from './model.mjs'
import { download } from './client.mjs'
import { LabLinks } from './Laboratory.jsx'
import { PoolLinks } from './Pool.jsx'

export function Content() {
  const { p, page, sel, pop } = useApp()
  if (!p.roundId)
    return (
      <>
        <h1>{p.name}</h1>
        <p>先登记一轮开发，再添加流程、技术档案和想法。</p>
        <button className="primary" onClick={() => pop({ type: 'round' })}>
          新建轮次
        </button>
      </>
    )
  if (page === 'flow') return <Flow />
  if (sel) return <RecordView />
  if (page === 'home') return <Overview />
  if (page === 'cards') return <Archives />
  const idea = page === 'ideas',
    list = idea ? p.ideas : p.reports
  return (
    <>
      <Heading>{idea ? '想法记录' : '阶段报告'}</Heading>
      {!list.length && (
        <p className="empty">{idea ? '把想法记在这里，或从一张技术卡发起追问。' : '尚未登记本轮报告。'}</p>
      )}
      {list
        .slice()
        .reverse()
        .map((x) => (
          <Row key={x.id} x={x} />
        ))}
    </>
  )
}
function Row({ x }) {
  const { open } = useApp()
  return (
    <button className="recordRow" data-step onClick={() => open(x.id)}>
      <div>
        <small>
          {x.code} · {x.by} · {x.at}
        </small>
        <h3>{title(x)}</h3>
        {x.purpose && <p>{x.purpose}</p>}
      </div>
      {x.st && <Status value={x.st} />}
      <ArrowUpRight />
    </button>
  )
}
function interval(previous, current) {
  if (!previous || !current) return ''
  const seconds = Math.floor((Date.parse(current) - Date.parse(previous)) / 1000)
  if (seconds < 1) return current === previous ? '同时发生' : '相隔不足 1 秒'
  const parts = [
    [Math.floor(seconds / 86400), '天'],
    [Math.floor(seconds / 3600) % 24, '小时'],
    [Math.floor(seconds / 60) % 60, '分钟'],
    [seconds % 60, '秒'],
  ]
  return (
    '相隔 ' +
    parts
      .filter(([n]) => n)
      .map(([n, unit]) => n + ' ' + unit)
      .join(' ')
  )
}
function Flow() {
  const { p, sel: x, pop, route, open, ask, rev } = useApp()
  const viewed = x?.versions.find((v) => v.rev === rev) || x
  const time = route.mode === 'time'
  const ordered = p.nodes.slice().sort((a, b) => {
    if (!a.occurredAt || !b.occurredAt) return Number(!a.occurredAt) - Number(!b.occurredAt)
    return Date.parse(a.occurredAt) - Date.parse(b.occurredAt)
  })
  const select = (id) => open(id, '', time ? 'time' : '')
  return (
    <>
      <Heading>项目流程</Heading>
      <div className="sectionHead">
        <h2>{p.round}</h2>
        {x && (
          <Switch
            labels={['前置依赖', '实际经过']}
            value={time ? '实际经过' : '前置依赖'}
            onChange={(v) => open(x.id, '', v === '实际经过' ? 'time' : '')}
          />
        )}
      </div>
      {!x ? (
        <p className="empty">还没有流程节点。添加第一个节点，记录目标和完成条件。</p>
      ) : (
        <>
          <div className="board">
            {time ? (
              <div className="chronology">
                {ordered.map((n, i) => (
                  <button
                    className={x.id === n.id ? 'highlight' : ''}
                    data-step
                    onClick={() => select(n.id)}
                    key={n.id}
                  >
                    <small>
                      {n.occurredAt ? new Date(n.occurredAt).toLocaleString() : '时间未知'}
                      <span className="interval">{interval(ordered[i - 1]?.occurredAt, n.occurredAt)}</span>
                    </small>
                    <b>{n.t}</b>
                    <Status value={status[n.st]} />
                  </button>
                ))}
              </div>
            ) : (
              <Diagram select={select} chosen={x} />
            )}
          </div>
          <div className="caption">
            {time ? '按发生时间排列。缺少可靠时间的记录单独列在末尾。' : '箭头表示前置依赖，同列节点可并行。'}
          </div>
          <div className="sectionHead">
            <b className="accent mono">{x.code}</b>
            <h2>{viewed.t}</h2>
            <Status value={status[viewed.st]} />
            <button className="morelink" onClick={() => ask(x)}>
              追问 <ArrowUpRight />
            </button>
          </div>
          <NodeChoices node={x} viewed={viewed} />
          <Fields fields={viewed.fields} />
          <Links record={viewed} />
        </>
      )}
      <div className="toolbar">
        <button className="outline" onClick={() => pop({ type: 'node' })}>
          <Plus />
          登记节点
        </button>
        {x && (
          <>
            {rev === x.rev ? (
              <button className="outline" onClick={() => pop({ type: 'node', record: x })}>
                更新节点
              </button>
            ) : (
              <button className="outline" onClick={() => open(x.id)}>
                查看最新节点
              </button>
            )}
          </>
        )}
      </div>
    </>
  )
}
function NodeChoices({ node, viewed }) {
  const { p, pop, open } = useApp()
  const next = node.versions.find((v) => v.rev === viewed.rev + 1)
  const active = [], moved = []
  for (const card of p.cards) {
    const current = next ? card.versions.findLast((v) => v.sequence < next.sequence) : card
    if (!current) continue
    if (current.node === node.id) active.push(current)
    else {
      const earlier = card.versions.findLast((v) => v.rev < current.rev && v.node === node.id)
      if (earlier) moved.push(earlier)
    }
  }
  const row = (card) => (
    <button className="nodeChoice" key={card.id} onClick={() => open(card.id, card.rev)}>
      <span>
        <b>{card.title}</b>
        <small>{card.id} · r{card.rev}{!card.choice && ' · 旧版记录'}</small>
      </span>
      <Status value={decision(card)} />
      <Status value={caseInfo(card).result} />
      <ArrowUpRight />
    </button>
  )
  return (
    <section className="nodeChoices" aria-label="本节点的技术选型">
      <div className="sectionHead">
        <h3>本节点的技术选型 <small>{active.length}</small></h3>
        {!next && (
          <button className="morelink" onClick={() => pop({ type: 'card', node })}>
            <Plus /> 添加技术卡
          </button>
        )}
      </div>
      {next && <p className="caption">按本节点第 {viewed.rev} 版结束前收到的技术卡显示。</p>}
      {active.length ? active.map(row) : <p className="caption">该节点暂无技术选型。</p>}
      {!!moved.length && (
        <details>
          <summary>已转到其他节点的选型 · 查看原版本（{moved.length}）</summary>
          {moved.map(row)}
        </details>
      )}
    </section>
  )
}
function CardNode({ card }) {
  const { p, open } = useApp()
  const node = find(p, card.node)
  return node?.type === 'node' ? (
    <button className="cardNode" onClick={() => open(node.id)}>
      <span>流程节点</span>
      <b>{card.nodeLabel}</b>
      <ArrowUpRight />
    </button>
  ) : (
    <p className="caption">{card.node ? '关联的流程节点不可用' : '此版本尚未关联流程节点'}</p>
  )
}
function Fields({ fields }) {
  return (
    <dl className="recordData">
      {Object.entries(fields || {}).map(
        ([k, v]) =>
          v != null &&
          v !== '' && (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{String(v)}</dd>
            </div>
          ),
      )}
    </dl>
  )
}
function Links({ record: x }) {
  const { p, notify } = useApp()
  const refs = x.refs.filter((r) => x.type !== 'card' || r.id !== x.node)
  const related = p.local.filter(
    (y) =>
      !(x.type === 'node' && y.type === 'card') &&
      y.refs?.some((r) => r.id === x.id && (!r.rev || r.rev === x.rev)) &&
      !x.refs.some((z) => z.id === y.id),
  )
  if (!refs.length && !related.length && !x.evidence.length) return null
  return (
    <>
      {x.type !== 'node' && <h3>关联记录与证据</h3>}
      {refs.map((r) => (
        <LinkRow key={r.id + ':' + r.rev} id={r.id} r={r.rev} />
      ))}
      {related.map((y) => (
        <LinkRow key={y.id} id={y.id} />
      ))}
      {x.evidence?.map((a) => (
        <button
          key={a.id}
          className="option"
          onClick={() => download(p.key, a).catch((e) => notify(e.message))}
        >
          <Paperclip />
          <span>{a.name}</span>
          <small>{a.size} B</small>
        </button>
      ))}
    </>
  )
}
function RecordView() {
  const { p, sel: x, rev, route, go, open, compare, ask, pop } = useApp()
  const card = x.page === 'cards',
    idea = x.page === 'ideas'
  const current = x.versions?.find((v) => v.rev === rev) || x
  const diff = route.mode === 'diff' && x.rev > 1
  const prev = x.versions?.find((v) => v.rev === (rev === 1 ? 2 : rev - 1))
  return (
    <>
      <div className="detailbar">
        <button className="back" onClick={() => go(x.page)}>
          <ArrowLeft />
          {card ? '技术档案' : idea ? '想法记录' : x.type === 'result' ? '验证结果' : '阶段报告'}
        </button>
        <small>{x.code}</small>
        {x.versions?.length > 0 && (
          <select
            aria-label="选择版本"
            value={rev}
            onChange={(e) => open(x.id, Number(e.target.value), route.mode)}
          >
            {x.versions.map((v) => (
              <option key={v.rev} value={v.rev}>
                第 {v.rev} 版
              </option>
            ))}
          </select>
        )}
        {x.rev > 1 && (
          <button className="outline" onClick={compare}>
            <GitDiff />
            {diff ? '退出对比' : '版本对比'}
          </button>
        )}
      </div>
      <div className="detailTitle">
        <h1>{diff ? '修订对比' : title(current)}</h1>
        {card && <Status value={caseInfo(current).result} />}
      </div>
      {diff && prev ? (
        <div className="compareGrid">
          {[prev, current]
            .sort((a, b) => a.rev - b.rev)
            .map((v) => (
              <section key={v.rev}>
                <h3>
                  r{v.rev} · {v.reason || '首次登记'}
                </h3>
                <h2>{title(v)}</h2>
                {card && <CardNode card={v} />}
                <Fields fields={v.fields} />
              </section>
            ))}
        </div>
      ) : (
        <>
          {card && <CardNode card={current} />}
          <p className="caption">
            {current.by} · {current.at} {current.level && '· ' + current.level}
          </p>
          <Fields fields={current.fields} />
          {card && (
            <>
              <LabLinks refs={current.raw.labRefs} />
              <PoolLinks refs={current.raw.techRefs} projectId={p.key} card={current} />
              <div className="sectionHead">
                <h2>应测场景</h2>
                <Status value={decision(current)} />
              </div>
              {!current.cases.length && <p>未登记场景，暂不能判定通过。</p>}
              {!!current.cases.length && (
                <p className="caption">
                  通过 {current.validation.passed} · 未通过 {current.validation.failed} · 证据不足{' '}
                  {current.validation.insufficient} · 未测 {current.validation.untested}
                </p>
              )}
              {current.cases.map(([name, s, , key], idx) => (
                <button className="option" key={key} onClick={() => pop({ type: 'cases', c: current, idx })}>
                  <span>{name}</span>
                  <Status value={status[s]} />
                </button>
              ))}
            </>
          )}
          {idea &&
            x.replies?.slice(0, rev - 1).map((a, i) => (
              <div className="summary" key={i}>
                <small>
                  {a.by} · {a.at}
                </small>
                <p>{a.text}</p>
              </div>
            ))}
          <Links record={current} />
          <div className="toolbar">
            {idea && rev === x.rev ? (
              <button className="primary" onClick={() => pop({ type: 'answer', record: x })}>
                追加回应
              </button>
            ) : (
              <button className="primary" onClick={() => ask(x)}>
                追问此版
              </button>
            )}
            {card && !x.choice && rev === x.rev && (
              <button className="outline" onClick={() => pop({ type: 'supplement', record: x })}>
                补充资料
              </button>
            )}
            {!idea && x.type !== 'result' && rev === x.rev && (
              <button className="outline" onClick={() => pop({ type: card ? 'card' : 'report', record: x })}>
                {card && !x.choice ? '修订选型' : '追加修订'}
              </button>
            )}
            {rev !== x.rev && (
              <button className="outline" onClick={() => open(x.id)}>
                查看最新版
              </button>
            )}
          </div>
        </>
      )}
    </>
  )
}
