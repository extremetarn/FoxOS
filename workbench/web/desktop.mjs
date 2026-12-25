const bridge = location.origin === 'https://foxos.invalid' ? window.chrome?.webview : null
export const desktop = !!bridge
const pending = new Map()
let frame = null
const listeners = new Set()
export const getFrame = () => frame
export function watchFrame(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function windowAction(action) {
  if (frame) bridge.postMessage('window:' + action)
}

// The WebView is a child HWND. A drag region reported by CSS does not guarantee
// that the first mouse message will reach the top-level, captionless window.
function installTitleBar() {
  let press = null
  const isBlank = (target) => target.matches('header:has(.windowControls)')
  function release() {
    if (press?.dragging) windowAction('release')
    press = null
  }
  document.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary || event.button !== 0) return
    release()
    if (!frame || !isBlank(event.target)) return
    event.target.setPointerCapture(event.pointerId)
    press = {
      id: event.pointerId,
      x: event.screenX,
      y: event.screenY,
      across: Math.round((event.clientX / innerWidth) * 10000),
      dragging: false,
    }
  })
  document.addEventListener('pointermove', (event) => {
    if (press?.id !== event.pointerId) return
    if (!(event.buttons & 1)) return release()
    // Client coordinates change as the window moves. Always measure from the
    // screen position of the original press so movement cannot accumulate.
    const dx = Math.round(event.screenX - press.x)
    const dy = Math.round(event.screenY - press.y)
    if (!press.dragging) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 4) return
      press.dragging = true
      // Keep enough header visible even when zoom or a responsive layout changes the buttons.
      const controls = document.querySelector('header .windowControls')
      if (!controls) return release()
      const buttons = Math.ceil(controls.getBoundingClientRect().width * devicePixelRatio)
      windowAction('grab:' + press.across + ':' + buttons)
    }
    windowAction('move:' + dx + ':' + dy)
  })
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    document.addEventListener(type, (event) => {
      if (press?.id === event.pointerId) release()
    })
  }
  window.addEventListener('blur', release)
  document.addEventListener('dblclick', (event) => {
    if (event.button === 0 && isBlank(event.target)) windowAction('toggle')
  })
}

if (desktop) {
  installTitleBar()
  bridge.addEventListener('message', ({ data }) => {
    if (data?.windowState === 'normal' || data?.windowState === 'maximized') {
      if (frame !== data.windowState) {
        frame = data.windowState
        listeners.forEach((listener) => listener())
      }
      return
    }
    const job = pending.get(data?.id)
    if (!job) return
    clearTimeout(job.timer)
    pending.delete(data.id)
    job.resolve(data)
  })
  // Keep only record identifiers, never form values or credentials.
  const safeRoute = /^#(?:[A-Z0-9]+\/[a-z]+[a-zA-Z0-9/-]*|lab(?:\/S-\d+(?:\/\d+){0,2})?|pool(?:\/T-[\da-f]{8}\/\d+(?:\/(?:overview|principle|metrics|records|feedback|source)(?:\/[\da-f]{16})?)?)?)$/
  const key = 'foxos.lastView'
  const last = localStorage.getItem(key)
  if (!location.hash && last && safeRoute.test(last)) {
    history.replaceState(null, '', last)
  }
  addEventListener('hashchange', () => {
    if (safeRoute.test(location.hash)) localStorage.setItem(key, location.hash)
    else localStorage.removeItem(key)
  })
}

export function requestDesktop(route, body) {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID()
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(Error('本机操作超时，请查回执'))
    }, 30000)
    pending.set(id, { resolve, timer })
    try {
      bridge.postMessage(JSON.stringify({ id, route, body }))
    } catch (err) {
      clearTimeout(timer)
      pending.delete(id)
      reject(err)
    }
  })
}
