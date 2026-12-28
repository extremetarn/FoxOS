import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useMemo,
  createContext,
  useContext,
} from 'react'
import {
  SquaresFour,
  TreeStructure,
  Stack,
  Lightbulb,
  Archive,
  CaretDown,
  CaretRight,
  Plus,
  SidebarSimple,
  MagnifyingGlass,
  Keyboard,
  Laptop,
  Cube,
  List,
  X,
  CheckCircle,
  CircleDashed,
  CircleHalf,
  SlidersHorizontal,
  ArrowUpRight,
  FileText,
  Code,
  Database,
  Graph,
  Broadcast,
  WarningCircle,
  LockSimple,
  Flask,
  Books,
} from '@phosphor-icons/react'
import { two, title, kind, find, status, decision } from './model.mjs'
import { createRoot } from 'react-dom/client'
import { getState, api, getProject } from './client.mjs'
import { desktop, getFrame, watchFrame, windowAction } from './desktop.mjs'
import { Content } from './Content.jsx'
import './console.css'
import './workbench.css'
import storage from './storage.png'
import { Events } from './Pages.jsx'
import { Overlay } from './Overlay.jsx'
import { Laboratory, openLab } from './Laboratory.jsx'
import { Pool, openPool } from './Pool.jsx'
export const Context = createContext()
export const useApp = () => useContext(Context)
export const tabs = [
  ['home', '项目总览', SquaresFour],
  ['flow', '项目流程', TreeStructure],
  ['cards', '技术档案', Stack],
  ['ideas', '想法记录', Lightbulb],
]
const pages = [...tabs.map((x) => x[0]), 'reports']
const pos = new Map()
function decode() {
  const [key, page, id, r, mode, round] = location.hash
    .slice(1)
    .split('/')
    .map((s) => {
      try {
        return decodeURIComponent(s)
      } catch {
        return ''
      }
    })
  if (key === 'lab') return { lab: true, subject: page, experiment: id, version: r }
  if (key === 'pool') return { pool: true, cardId: page, version: id, section: r, extra: mode }
  return { key, page: pages.includes(page) ? page : 'home', id, rev: Number(r) || 0, mode, round }
}
export function WindowControls() {
  const frame = useSyncExternalStore(watchFrame, getFrame)
  if (!frame) return null
  const zoomed = frame === 'maximized'
  const toggle = zoomed ? '还原窗口' : '最大化窗口'
  return (
    <div className="windowControls" role="group" aria-label="窗口操作">
      <button title="最小化窗口" aria-label="最小化窗口" onClick={() => windowAction('minimize')}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 8.5h12" />
        </svg>
      </button>
      <button title={toggle} aria-label={toggle} onClick={() => windowAction('toggle')}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          {zoomed ? (
            <path d="M2.5 5.5h8v8h-8zM5.5 5.5v-3h8v8h-3" />
          ) : (
            <rect x="2.5" y="2.5" width="11" height="11" rx="1" />
          )}
        </svg>
      </button>
      <button title="关闭窗口" aria-label="关闭窗口" onClick={() => windowAction('close')}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 2.5l11 11m0-11-11 11" />
        </svg>
      </button>
    </div>
  )
}
function FoxNavigation({ expanded }) {
  const { p, show, pop } = useApp()
  const root = useRef(null)
  const trigger = useRef(null)
  const panel = useRef(null)
  const startAtEnd = useRef(false)
  useLayoutEffect(() => {
    if (expanded) {
      const links = panel.current.querySelectorAll('button')
      links[startAtEnd.current ? links.length - 1 : 0].focus()
      startAtEnd.current = false
    }
  }, [expanded])
  useEffect(() => {
    if (!expanded) return
    function outside(e) {
      if (!root.current?.contains(e.target)) show('')
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [expanded, show])
  function close() {
    show('')
    trigger.current.focus()
  }
  function navigate(e) {
    if (e.key === 'Escape' && expanded) {
      e.preventDefault()
      close()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    if (!expanded && (e.key === 'Home' || e.key === 'End')) return
    e.preventDefault()
    if (!expanded) {
      startAtEnd.current = e.key === 'ArrowUp'
      show('navigation')
      return
    }
    const buttons = Array.from(panel.current.querySelectorAll('button'))
    const index = buttons.indexOf(e.target)
    const last = buttons.length - 1
    const next = {
      Home: 0,
      End: last,
      ArrowDown: index === last ? 0 : index + 1,
      ArrowUp: index <= 0 ? last : index - 1,
    }
    buttons[next[e.key]].focus()
  }
  return (
    <div
      className="foxNavigation"
      ref={root}
      onKeyDown={navigate}
      onBlur={(e) => {
        if (expanded && !e.currentTarget.contains(e.relatedTarget)) show('')
      }}
    >
      <button
        className="brand"
        ref={trigger}
        aria-label="FoxOS 导航"
        title="FoxOS 导航"
        aria-expanded={expanded}
        aria-controls="fox-links"
        onClick={() => show(expanded ? '' : 'navigation')}
      >
        <span>
          <svg viewBox="0 0 40 38" aria-hidden="true">
            <path fill="currentColor" d="M1 1 15 10h10L39 1l-3 15-9 4-3 9 4 1-8 7-8-7 4-1-3-9-9-4Z" />
            <path fill="currentColor" d="m5 19 7 3 1 3-7-3Zm30 0-7 3-1 3 7-3Z" />
          </svg>
        </span>
        FoxOS
        <CaretDown weight="bold" />
      </button>
      <div
        id="fox-links"
        ref={panel}
        role="navigation"
        aria-label="快捷导航"
        hidden={!expanded}
        onClick={(e) => {
          if (e.target.closest('button')) close()
        }}
      >
        <button onClick={() => openLab()}>
          <Flask weight="duotone" /> 思维实验室 <ArrowUpRight />
        </button>
        <button onClick={() => openPool()}>
          <Books weight="duotone" /> 技术储备池 <ArrowUpRight />
        </button>
        <hr />
        <button onClick={() => pop({ type: 'settings' })}>
          <SlidersHorizontal /> {p.key ? '项目设置' : '管理宿主'} <CaretRight />
        </button>
      </div>
    </div>
  )
}
function App() {
  const [data, setData] = useState(null),
    [error, fail] = useState(''),
    [route, setRoute] = useState(decode),
    [modal, pop] = useState(null),
    [drawer, show] = useState(''),
    [msg, notify] = useState(''),
    [logOpen, toggleLog] = useState(true)
  const main = useRef(),
    count = useRef(0)
  async function refresh(key = route.key) {
    const seq = ++count.current
    try {
      const next = await getState(key)
      if (seq === count.current) {
        setData(next)
        fail('')
      }
      return next
    } catch (e) {
      if (seq === count.current) fail(e.message)
      throw e
    }
  }
  useEffect(() => {
    if (route.lab || route.pool) return
    const load = () => {
      if (!document.hidden) refresh().catch(() => {})
    }
    refresh().catch(() => {})
    window.addEventListener('focus', load)
    const timer = setInterval(async () => {
      if (document.hidden || modal) return
      try {
        const v = await api('version')
        if (v !== data?.version || error) load()
      } catch (e) {
        fail(e.message)
      }
    }, 4000)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', load)
    }
  }, [route.key, route.lab, route.pool, data?.version, !!modal, !!error])
  const p = useMemo(() => getProject(data, route), [data, route])
  const { page } = route,
    sel = find(p, route.id) || (page === 'flow' ? p.nodes[0] : null)
  const rev = sel?.versions?.some((v) => v.rev === route.rev) ? route.rev : sel?.rev
  function go(page = 'home', id = '', r = '', mode = '', key = p.key, round = p.roundId) {
    pop(null)
    show('')
    const path = [key, page, id, r, mode, round]
      .map((x) => encodeURIComponent(x ?? ''))
      .join('/')
      .replace(/\/+$/, '')
    if (location.hash === '#' + path) main.current?.scrollTo(0, 0)
    else location.hash = path
  }
  const open = (id, r = '', mode = '') => {
    const x = find(p, id)
    if (x) go(kind(x), id, r, mode, p.key, x.roundId || p.roundId)
    else notify('记录不存在或不可见')
  }
  function ask(x = sel, txt = '') {
    if (x?.type === 'idea') return pop({ type: 'answer', record: x })
    if (x?.type === 'result')
      return pop({
        type: 'idea',
        link: find(p, x.raw.cardId),
        revision: x.raw.cardRev,
        txt: x.raw.caseKey + ' · ',
      })
    pop({ type: 'idea', link: x, revision: x === sel ? rev : x?.rev, txt })
  }
  function compare() {
    if (sel?.rev > 1) open(sel.id, rev, route.mode === 'diff' ? '' : 'diff')
    else notify('请选择有多个版本的记录')
  }
  useEffect(() => {
    const onHash = () => {
      setRoute(decode())
      show('')
      pop(null)
    }
    addEventListener('hashchange', onHash)
    return () => removeEventListener('hashchange', onHash)
  }, [])
  useLayoutEffect(() => {
    const place = main.current,
      key = JSON.stringify(route)
    if (place) place.scrollTop = pos.get(key) || 0
    return () => {
      if (place) pos.set(key, place.scrollTop)
    }
  }, [route])
  useEffect(() => {
    if (msg) {
      const t = setTimeout(() => notify(''), 3000)
      return () => clearTimeout(t)
    }
  }, [msg])
  useEffect(() => {
    function keydown(e) {
      if (
        route.lab ||
        route.pool ||
        !p.key ||
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        modal ||
        /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)
      )
        return
      const key = e.key.toLowerCase()
      if (key === 'escape') {
        show('')
        return
      }
      if (drawer) return
      if (['j', 'k', 'arrowdown', 'arrowup'].includes(key)) {
        const rows = Array.from(main.current.querySelectorAll('[data-step]'))
        const i = rows.indexOf(document.activeElement),
          d = ['j', 'arrowdown'].includes(key) ? 1 : -1
        if (rows.length)
          rows[i === -1 ? (d > 0 ? 0 : rows.length - 1) : (i + d + rows.length) % rows.length].focus()
      } else if (key === '/') pop({ type: 'search' })
      else if (key === '?') pop({ type: 'keys' })
      else if (key === 'n') ask()
      else if (key === 'v') compare()
      else return
      e.preventDefault()
    }
    addEventListener('keydown', keydown)
    return () => removeEventListener('keydown', keydown)
  })
  const ctx = {
    data,
    p,
    sel,
    page,
    route,
    rev,
    go,
    open,
    ask,
    pop,
    show,
    modal,
    notify,
    compare,
    logOpen,
    toggleLog,
    refresh,
  }
  if (route.lab) return <Laboratory route={route} />
  if (route.pool) return <Pool route={route} />
  if (!data || (route.key && route.key !== data.key && data.projects.some((x) => x.id === route.key)))
    return (
      <div className="waiting">
        {desktop && (
          <header>
            <WindowControls />
          </header>
        )}
        <div>
          <h1>FoxOS</h1>
          <p>{error || '正在读取本机档案…'}</p>
          {error && (
            <button className="outline" onClick={() => location.reload()}>
              重试
            </button>
          )}
        </div>
      </div>
    )
  if (!p.key)
    return (
      <Context.Provider value={ctx}>
        <div className="welcome">
          <header>
            <FoxNavigation expanded={drawer === 'navigation'} />
            <button className="local" onClick={() => pop({ type: 'settings' })}>
              <SlidersHorizontal />
              管理宿主
            </button>
            <WindowControls />
          </header>
          <section>
            <div>
              <div className="eyebrow">
                <span className="indicator" /> {desktop ? '桌面工作台' : '本机工作台'}
              </div>
              <h1>建立第一个项目</h1>
              <p>从一个项目开始，记录每轮开发的技术选择和你想追问的细节。档案保存在这台电脑上。</p>
              <div className="startActions">
                <button className="primary" onClick={() => pop({ type: 'project' })}>
                  <Plus />
                  新建项目
                </button>
                <button className="outline" onClick={() => pop({ type: 'first' })}>
                  查看 FoxOS 规划示例 <ArrowUpRight />
                </button>
              </div>
              <div className="welcomeLinks">
                <button className="morelink" onClick={() => openLab()}>
                  <Flask /> 思维实验室
                </button>
                <button className="morelink" onClick={() => openPool()}>
                  <Books /> 技术储备池
                </button>
                <button className="morelink" onClick={() => pop({ type: 'settings' })}>
                  接入本机 MCP <ArrowUpRight />
                </button>
              </div>
            </div>
            <img alt="" src={storage} />
          </section>
          {error && <p role="alert">{error}</p>}
        </div>
        {modal && <Overlay key={modal.type} />}
      </Context.Provider>
    )
  return (
    <Context.Provider value={ctx}>
      <div className={'shell ' + (drawer ? 'show-' + drawer : '')}>
        <header>
          <FoxNavigation expanded={drawer === 'navigation'} />
          <button className="mobile icon" aria-label="项目目录" onClick={() => show('left')}>
            <List />
          </button>
          <button className="project" onClick={() => pop({ type: 'projects' })}>
            <Cube />
            <b>{p.name}</b>
            {p.restricted && <LockSimple />}
            <CaretDown size={14} />
          </button>
          <button className="search" aria-label="全局搜索" onClick={() => pop({ type: 'search' })}>
            <MagnifyingGlass />
            <span>搜索节点、技术卡、想法</span>
            <kbd>/</kbd>
          </button>
          <button
            className="primary archiveButton"
            aria-label="项目档案"
            title="项目档案"
            onClick={() => pop({ type: 'archive' })}
          >
            <Archive weight="bold" />
            项目档案
          </button>
          <WindowControls />
        </header>
        {(drawer === 'left' || drawer === 'right') && (
          <button aria-label="关闭侧栏" className="shade" onClick={() => show('')} />
        )}
        <aside className="left">
          <Tree key={p.key} />
        </aside>
        <section className="center">
          <nav>
            {tabs.map(([key, label, Icon]) => (
              <button key={key} className={key === page ? 'active' : ''} onClick={() => go(key)}>
                <Icon weight={key === page ? 'fill' : 'regular'} />
                {label}
              </button>
            ))}
            <button
              className="icon more"
              title="查看详情"
              aria-label="查看详情"
              onClick={() => show('right')}
            >
              <SidebarSimple />
            </button>
          </nav>
          <main ref={main} id="work">
            <div className={'work view-' + page} key={p.key + page + (page === 'flow' ? '' : sel?.id || '')}>
              {error && (
                <p className="problem" role="alert">
                  {error}
                </p>
              )}
              <Content />
            </div>
          </main>
          <Events key={'log-' + p.key} />
        </section>
        <aside key={p.key + page + route.id} className="right">
          <Inspector key={p.key + page + route.id} />
        </aside>
        <footer>
          <button onClick={() => pop({ type: 'keys' })}>
            <Keyboard />
            快捷键
          </button>
          <span>
            <kbd>J</kbd>
            <kbd>K</kbd> 移动
          </span>
          <span>
            <kbd>Enter</kbd> 打开
          </span>
          <span>
            <kbd>V</kbd> 对比
          </span>
          <span>
            <kbd>N</kbd> 记想法
          </span>
          <span>
            <kbd>/</kbd> 搜索
          </span>
          <small>{error ? '本机连接中断' : desktop ? '桌面版 · 本机存储' : '本机工作台 · SQLite'}</small>
        </footer>
        {modal && <Overlay key={modal.type} />}
        {msg && (
          <div className="toast" role="status">
            {msg}
          </div>
        )}
      </div>
    </Context.Provider>
  )
}
export function Status({ value }) {
  const ok = ['已采用', '验证通过', '通过', '已完成', '已采纳', '已落实'].includes(value)
  const wait = ['待验证', '证据不足', '待答', '进行中', '试验中'].includes(value)
  const Icon = ok
    ? CheckCircle
    : wait
      ? CircleHalf
      : value === '失败' || value === '未通过'
        ? WarningCircle
        : CircleDashed
  return (
    <span className={'status ' + (ok ? 'ok' : wait ? 'wait' : Icon === WarningCircle ? 'bad' : '')}>
      <Icon weight={ok || wait ? 'fill' : 'bold'} />
      {value}
    </span>
  )
}
export function TechIcon({ c }) {
  const Icon =
    {
      UI: Code,
      ALG: Graph,
      FLOW: Graph,
      DB: Database,
      NET: Broadcast,
      MCP: Broadcast,
      WIN: Laptop,
      IMG: Database,
    }[c.code.split('-')[0]] || FileText
  return (
    <span className="tech">
      <Icon />
    </span>
  )
}
export function Tree() {
  const { p, go, open, sel, page, pop, show } = useApp()
  const [hidden, fold] = useState([])
  return (
    <>
      <div className="scrollTree">
        <div className="sideTitle">
          项目目录
          <button aria-label="收起目录" className="icon mobile" onClick={() => show('')}>
            <X />
          </button>
        </div>
        <select
          className="round"
          aria-label="切换轮次"
          value={p.roundId || ''}
          onChange={(e) =>
            e.target.value === '+' ? pop({ type: 'round' }) : go('home', '', '', '', p.key, e.target.value)
          }
        >
          {!p.roundId && <option value="">请选择轮次</option>}
          {p.rounds.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
          <option value="+">＋ 新建轮次</option>
        </select>
        <button className={'overview ' + (page === 'home' ? 'here' : '')} onClick={() => go()}>
          <SquaresFour weight={page === 'home' ? 'fill' : 'regular'} />
          项目总览
        </button>
        {[...tabs.slice(1), ['reports', '阶段报告', FileText]].map(([key, label, Icon], i) => {
          const rows = [p.nodes, p.cards, p.ideas, p.reports][i],
            hide = hidden.includes(key)
          return (
            <div className="branch" key={key}>
              <button
                aria-expanded={!hide}
                className="folder"
                onClick={() => fold(hide ? hidden.filter((x) => x !== key) : [...hidden, key])}
              >
                <Icon />
                {label}
                <small>{two(rows.length)}</small>
                {hide ? <CaretRight /> : <CaretDown />}
              </button>
              {!hide &&
                rows.map((x) => (
                  <button
                    title={title(x)}
                    key={x.id}
                    className={'leaf ' + (sel === x ? 'here' : '')}
                    onClick={() => open(x.id)}
                  >
                    {i === 0 ? (
                      <NodeIcon n={x} />
                    ) : i === 1 ? (
                      <TechIcon c={x} />
                    ) : (
                      <Lightbulb className={x.st === '待答' ? 'accent' : ''} />
                    )}
                    <span>{title(x)}</span>
                    <small>{i === 1 ? 'r' + x.rev : x.code}</small>
                  </button>
                ))}
              {!hide && !rows.length && (
                <button onClick={() => go(key)} className="leaf">
                  暂无记录
                </button>
              )}
            </div>
          )
        })}
      </div>
      <button
        className="addRecord"
        title="登记项目、轮次、节点、技术卡、想法或报告"
        onClick={() => pop({ type: 'create' })}
      >
        <Plus />
        新增记录
      </button>
    </>
  )
}
export function NodeIcon({ n }) {
  return n.st === 'done' ? (
    <CheckCircle weight="fill" />
  ) : n.st === 'doing' ? (
    <CircleHalf className="accent" weight="fill" />
  ) : (
    <CircleDashed className="muted" />
  )
}
export function LinkRow({ id, r, label }) {
  const { p, open, go } = useApp(),
    project = p.key === id,
    x = project ? { code: p.key, title: p.name } : find(p, id)
  if (!x) return null
  return (
    <button className="linkRow" onClick={() => (project ? go('home') : open(id, r))}>
      <small>
        {x.code}
        {r ? ' r' + r : ''}
      </small>
      <span>{label || title(x.versions?.find((v) => v.rev === r) || x)}</span>
      <CaretRight />
    </button>
  )
}
function Inspector() {
  const { p, sel, rev, open, ask, pop, go, show } = useApp()
  const done = p.nodes.filter((n) => n.st === 'done').length,
    now = p.nodes.find((n) => n.st === 'doing')
  const x = sel || null
  const viewed = x?.versions?.find((v) => v.rev === rev) ?? x
  return (
    <>
      <div className="sideTitle">
        <span>{x ? '关联详情' : '项目信息'}</span>
        <button className="icon dismiss" aria-label="关闭详情" onClick={() => show('')}>
          <X />
        </button>
        <button
          className="icon configure"
          title="项目设置"
          aria-label="管理项目"
          onClick={() => pop({ type: 'settings' })}
        >
          <SlidersHorizontal />
        </button>
      </div>
      {!x ? (
        <>
          <img className="server" src={storage} alt="FoxOS 本地档案" />
          <div className="project-name">{p.name}</div>
          <div className="subline">
            <span className="indicator" />
            {p.round || '待建轮次'} <i /> 本机
          </div>
          <div className="progress">
            <b>流程进度</b>
            <strong>
              {two(done)} <small>/ {two(p.nodes.length)}</small>
            </strong>
          </div>
          <div className="steps">
            {p.nodes.map((n) => (
              <button
                key={n.id}
                title={n.t + ' · ' + status[n.st]}
                aria-label={n.t}
                className={n.st}
                onClick={() => open(n.id)}
              />
            ))}
          </div>
          <div className="meta">
            <span>当前节点</span>
            <button onClick={() => (now ? open(now.id) : go('flow'))}>
              {now?.t || '查看流程'}
              <ArrowUpRight />
            </button>
            <span>记录人</span>
            <b>{[...new Set(p.nodes.map((n) => n.by).filter(Boolean))].join('、') || '暂无'}</b>
          </div>
          <button className="outline stretch" onClick={() => go('reports')}>
            <FileText />
            本轮报告
            <ArrowUpRight />
          </button>
          <h3>
            最近记录 <small>{two(p.local.length)}</small>
          </h3>
          {p.local
            .slice(-6)
            .reverse()
            .map((x) => (
              <LinkRow key={x.id} id={x.id} />
            ))}
          <button className="morelink" onClick={() => pop({ type: 'archive' })}>
            查看全部档案 <ArrowUpRight />
          </button>
        </>
      ) : (
        <>
          <div className="bigID">{two(p.local.filter((y) => y.type === x.type).indexOf(x) + 1)}</div>
          <b className="code">
            {x.code} {rev ? ' / r' + rev : ''}
          </b>
          <h2>{title(viewed)}</h2>
          <p>{viewed.purpose || viewed.goal || viewed.text}</p>
          <div className="meta">
            <span>记录人</span>
            <b>{viewed.by}</b>
            <span>接收时间</span>
            <b>{viewed.at}</b>
          </div>
          {!!x.versions?.length && (
            <>
              <h3>修订记录</h3>
              {[...x.versions].reverse().map((v) => (
                <button
                  className={'history ' + (rev === v.rev ? 'accent' : '')}
                  key={v.rev}
                  onClick={() => open(x.id, v.rev)}
                >
                  <b>r{v.rev}</b>
                  <span>
                    {v.reason || '首次登记'}
                    <small>
                      {v.by} · {v.at}
                    </small>
                  </span>
                </button>
              ))}
            </>
          )}
          <h3>关联记录</h3>
          {p.local
            .filter((y) =>
              y.refs?.some((r) => r.id === viewed.id && (!r.rev || r.rev === viewed.rev)) ||
              viewed.refs?.some((r) => r.id === y.id),
            )
            .map((y) => (
              <LinkRow key={y.id} id={y.id} r={viewed.refs?.find((r) => r.id === y.id)?.rev} />
            ))}
          <button className="morelink" onClick={() => ask()}>
            <Plus />
            记个想法
          </button>
        </>
      )}
    </>
  )
}
createRoot(document.getElementById('root')).render(<App />)
