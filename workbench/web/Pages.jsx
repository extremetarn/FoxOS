import React, { useState, useRef, useLayoutEffect } from 'react'
import {
  ArrowUpRight,
  ArrowRight,
  ArrowLeft,
  CaretRight,
  CaretDown,
  CaretUp,
  Plus,
  Stack,
  GitDiff,
  ChatCircleText,
  TerminalWindow,
  Lightbulb,
  ArrowsLeftRight,
  SortDescending,
  Flask,
  Laptop,
  SealQuestion,
  GitCommit,
  Check,
  Minus,
  Link,
  LockSimple,
} from '@phosphor-icons/react'
import { useApp, TechIcon, Status, NodeIcon } from './App.jsx'
import { timeLabel, status, two, category, find, title, caseInfo, decision, layers } from './model.mjs'
export function Heading({ children, tools }) {
  const { ask, pop } = useApp()
  return (
    <div className="heading">
      <h1>{children}</h1>
      {tools}
      <button className="outline" onClick={() => pop({ type: 'create' })}>
        <Plus />
        新增
      </button>
      <button className="dark write" onClick={() => ask()}>
        <Plus weight="bold" />
        记个想法
      </button>
    </div>
  )
}
export function Switch({ labels, value, onChange }) {
  return (
    <div className="switch">
      {labels.map((k) => (
        <button key={k} aria-pressed={k === value} onClick={() => onChange(k)}>
          {k}
        </button>
      ))}
    </div>
  )
}
export function Overview() {
  const { p, open, go, pop } = useApp()
  const [filter, set] = useState('全部')
  const adopted = p.cards.filter((c) => c.unread),
    waiting = p.ideas.filter((i) => i.st === '待答'),
    review = p.cards.filter((c) => p.review.includes(c.id))
  const stats = [
    ['新决定', GitCommit, adopted],
    ['待复核', SealQuestion, review],
    ['待答问题', ChatCircleText, waiting],
    ['项目记录', Laptop, p.local],
  ]
  const total = p.cards.reduce((sum, c) => sum + c.validation.total, 0)
  const pass = p.cards.reduce((sum, c) => sum + c.validation.passed, 0)
  const shown = p.cards.filter((c) => {
    const { result } = caseInfo(c)
    return filter === '全部' || result === filter || (filter === '待验证' && result === '未测')
  })
  return (
    <>
      <Heading>项目总览</Heading>
      <div className="metrics">
        {stats.map(([name, I, list], i) => (
          <button key={name} onClick={() => pop(i === 3 ? { type: 'archive' } : { type: 'list', name, list })}>
            <div>
              <I />
              {name}
            </div>
            <strong className={i === 2 && list.length ? 'accent' : ''}>
              {two(list.length)}
            </strong>
            <ArrowUpRight className="jumper" />
          </button>
        ))}
      </div>
      <section className="matrix">
        <div className="sectionHead">
          <h2>验证矩阵</h2>
          <span className="total">
            <b>{pass}</b> / {total} 场景通过
          </span>
          <Switch labels={['全部', '待验证', '未通过', '验证通过']} value={filter} onChange={set} />
        </div>
        <div className="matrixrow colnames">
          <span>技术卡</span>
          <span>选型决定</span>
          <span>应测场景</span>
          <span>验证结果</span>
          <span />
        </div>
        {shown.length ? (
          shown.map((c) => {
            const { result } = caseInfo(c)
            return (
              <div key={c.id} className="matrixrow entry">
                <button data-step className="cardlink" onClick={() => open(c.id)}>
                  <TechIcon c={c} />
                  <span>
                    <b>{c.title}</b>
                    <small>
                      {c.code} <i /> r{c.rev} <span className="tinyDec">{decision(c)}</span>
                    </small>
                  </span>
                </button>
                <button className="decision" onClick={() => open(c.id)}>
                  {decision(c)}
                </button>
                <div className="cases">
                  {c.cases.slice(0, 4).map(([label, s, , key], idx) => (
                    <button
                      key={key}
                      className={s}
                      title={label + ' · ' + status[s]}
                      aria-label={c.id + ' ' + label + ' ' + status[s]}
                      onClick={() => pop({ type: 'cases', c, idx })}
                    >
                      {s === 'pass' ? (
                        <Check weight="bold" />
                      ) : s === 'insufficient' ? (
                        <SealQuestion weight="bold" />
                      ) : (
                        <>{s === 'fail' ? '×' : <Minus />}</>
                      )}
                    </button>
                  ))}
                </div>
                <button onClick={() => pop({ type: 'cases', c })}>
                  <Status value={result} />
                </button>
                <button className="icon" aria-label={'打开 ' + c.id} onClick={() => open(c.id)}>
                  <CaretRight />
                </button>
              </div>
            )
          })
        ) : (
          <p className="empty">
            {p.cards.length
              ? '当前筛选没有匹配的技术卡。'
              : '尚无技术卡。登记节点后，添加选型依据和应测场景。'}
          </p>
        )}
        <div className="legend">
          <span>
            <Check weight="bold" />
            通过
          </span>
          <span>
            <SealQuestion weight="bold" />
            证据不足
          </span>
          <span>
            <Minus />
            未测
          </span>
          <button onClick={() => go('cards')}>
            全部档案 <ArrowRight />
          </button>
        </div>
      </section>
    </>
  )
}
export function Events() {
  const { p, open, pop, logOpen, toggleLog } = useApp()
  const [mode, filter] = useState('全部'),
    [recv, sort] = useState(false)
  const logs = p.logs
    .filter((row) => mode === '全部' || category(row) === mode)
    .sort((a, b) => (b[+recv] || '').localeCompare(a[+recv] || ''))
  return (
    <section className={'events ' + (logOpen ? 'expanded' : '')}>
      <div className="bar">
        <button className="barTitle" onClick={() => toggleLog(!logOpen)} aria-expanded={logOpen}>
          <TerminalWindow weight="bold" />
          事件台 <small>{p.logs.length}</small>
        </button>
        {logOpen && (
          <>
            <Switch labels={['全部', '技术卡', '想法', '流程']} value={mode} onChange={filter} />
            <button className="order" onClick={() => sort(!recv)} title="切换排序依据">
              <SortDescending />
              {recv ? '接收时间' : '发生时间'}
            </button>
          </>
        )}
        <button
          className="icon"
          aria-label={logOpen ? '折叠事件台' : '展开事件台'}
          onClick={() => toggleLog(!logOpen)}
        >
          {logOpen ? <CaretDown /> : <CaretUp />}
        </button>
      </div>
      {logOpen && (
        <div className="stream">
          {logs.length ? (
            logs.map(([time, received, label, text, id, actor, rev], idx) => {
              const x = find(p, id),
                I = x?.title ? Stack : x?.text ? Lightbulb : ArrowsLeftRight
              return (
                <button
                  key={idx}
                  onClick={() =>
                    id ? open(id, rev || '') : pop({ type: 'list', name: text, list: p.local })
                  }
                  title={'发生 ' + (time || '未知') + ' / 接收 ' + received + ' · ' + text}
                >
                  <time>{timeLabel(recv ? received : time)}</time>
                  <span className="eventType">
                    <I />
                    {label}
                  </span>
                  <span className="eventText">
                    <b>{x?.code}</b> {text}
                  </span>
                  <small>{actor || x?.by || '未记录'}</small>
                </button>
              )
            })
          ) : (
            <p className="empty">还没有{mode}事件</p>
          )}
        </div>
      )}
    </section>
  )
}
export function Diagram({ select, chosen }) {
  const { p } = useApp(),
    ref = useRef(),
    canvas = useRef()
  const { cols, blocked } = layers(p.nodes, p.edges)
  const choices = new Map()
  for (const card of p.cards) {
    if (!choices.has(card.node)) choices.set(card.node, [])
    choices.get(card.node).push(card.choice || card.title)
  }
  useLayoutEffect(() => {
    const board = ref.current?.parentElement
    const node = ref.current?.querySelector('[data-n="' + CSS.escape(chosen.id) + '"]')
    if (board && node && board.clientWidth < board.scrollWidth)
      board.scrollLeft = node.offsetLeft - (board.clientWidth - node.offsetWidth) / 2
  }, [chosen.id])
  useLayoutEffect(() => {
    const el = ref.current,
      cv = canvas.current
    if (!el || !cv) return
    const paint = () => {
      const w = el.offsetWidth,
        h = el.offsetHeight,
        dpr = window.devicePixelRatio || 1
      cv.width = w * dpr
      cv.height = h * dpr
      const ctx = cv.getContext('2d')
      ctx.scale(dpr, dpr)
      for (const [a, b] of p.edges) {
        const from = el.querySelector('[data-n="' + CSS.escape(a) + '"]'),
          to = el.querySelector('[data-n="' + CSS.escape(b) + '"]')
        if (!from || !to) continue
        const x = from.offsetLeft + from.offsetWidth,
          y = from.offsetTop + from.offsetHeight / 2,
          x2 = to.offsetLeft - 2,
          y2 = to.offsetTop + to.offsetHeight / 2
        const accent = chosen.id === a || chosen.id === b
        ctx.lineWidth = accent ? 2 : 1.3
        ctx.strokeStyle = accent ? '#ff4c00' : '#8c8c88'
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.bezierCurveTo((x + x2) / 2, y, (x2 + x) / 2, y2, x2, y2)
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(x2 - 5, y2 - 4)
        ctx.lineTo(x2, y2)
        ctx.lineTo(x2 - 5, y2 + 4)
        ctx.stroke()
      }
    }
    const obs = new ResizeObserver(paint)
    obs.observe(el)
    paint()
    return () => obs.disconnect()
  }, [chosen, p])
  if (blocked.length) return <p>依赖成环，以下节点未能排入流程：{blocked.join('、')}</p>
  return (
    <div className="diagram" ref={ref}>
      <canvas ref={canvas} aria-hidden="true" />
      {cols.map((col, i) => (
        <div className="layer" key={i}>
          {col.map((n) => (
            <button
              data-step
              data-n={n.id}
              key={n.id}
              className={'node ' + n.st + (chosen === n ? ' selected' : '')}
              onClick={() => select(n.id)}
            >
              <small>
                {n.code}
                <NodeIcon n={n} />
              </small>
              <b>{n.t}</b>
              <span>{status[n.st]}</span>
              {choices.has(n.id) && (
                <span className="choiceCount" title={choices.get(n.id).join('、')}>
                  <span>{choices.get(n.id)[0]}</span>
                  {choices.get(n.id).length > 1 && <strong>+{choices.get(n.id).length - 1}</strong>}
                </span>
              )}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}
export function Archives() {
  const { p, open, pop } = useApp(),
    [mode, set] = useState('全部')
  const groups = new Map(p.nodes.map((node) => [node.id, { node, cards: [] }]))
  groups.set(null, { node: null, cards: [] })
  for (const card of p.cards) {
    if (mode === '全部' || decision(card) === mode)
      (groups.get(card.node) || groups.get(null)).cards.push(card)
  }
  const visible = [...groups.values()].filter((group) => group.cards.length)
  return (
    <>
      <Heading>技术档案</Heading>
      <div className="sectionHead">
        <h2>按流程节点查看选型</h2>
        <Switch labels={['全部', '已采用', '候选']} value={mode} onChange={set} />
      </div>
      {visible.map(({ node, cards }) => (
        <section className="choiceGroup" key={node?.id || 'unlinked'}>
          <div className="sectionHead">
            {node ? (
              <>
                <button className="choiceNode" onClick={() => open(node.id)}>
                  <small className="accent">{node.id}</small>
                  <b>{node.t}</b>
                  <ArrowUpRight />
                </button>
                <button className="morelink" onClick={() => pop({ type: 'card', node })}>
                  <Plus /> 添加技术卡
                </button>
              </>
            ) : <b>待关联本轮流程节点</b>}
          </div>
          <div className="archive">
            {cards.map((c) => (
              <button key={c.id} className="archiveCard" data-step onClick={() => open(c.id)}>
                <div>
                  <TechIcon c={c} />
                  <small>{c.code} / r{c.rev} · {c.kind}</small>
                  <ArrowUpRight />
                </div>
                <h2>{c.title}</h2>
                {!c.choice && <small>旧版记录</small>}
                <p>{c.purpose}</p>
                <div>
                  <Status value={decision(c)} />
                  <Status value={caseInfo(c).result} />
                </div>
              </button>
            ))}
          </div>
        </section>
      ))}
      {!visible.length && (
        <p className="empty">{p.cards.length ? '暂无匹配的技术卡' : '每张技术卡记录一次选型，说明采用理由、代价和验证场景。'}</p>
      )}
      {!p.nodes.length ? (
        <button className="outline" onClick={() => pop({ type: 'node' })}>
          <Plus /> 先登记流程节点
        </button>
      ) : !p.cards.length && (
        <button className="outline" onClick={() => pop({ type: 'card' })}>
          <Plus /> 添加技术卡
        </button>
      )}
    </>
  )
}
