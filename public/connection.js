export async function api(path, method = 'GET', body, options = {}) {
  const response = await fetch('/api' + path, {
    method, cache: 'no-store', ...options,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...options.headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error || 'Host request failed'), { status: response.status, data })
  return data
}
export async function identity() {
  const user = await api('/me')
  return !user.role && user.local ? api('/pair', 'POST', {}) : user
}
export function connection(role, receive, change) {
  let ws, delay = 500, timer, stopped = false, request = 0, watchdog, lastMessage = 0
  function open() {
    clearTimeout(timer)
    clearTimeout(watchdog)
    if (stopped || ws && ws.readyState <= 1) return
    change(delay === 500 ? 'Connecting' : 'Reconnecting')
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = ws = new WebSocket(protocol + '//' + location.host + '/ws')
    watchdog = setTimeout(() => { if (socket.readyState === 0) socket.close() }, 8000)
    socket.onopen = () => {
      lastMessage = Date.now()
      clearTimeout(watchdog)
      socket.send(JSON.stringify({ type: 'hello', version: 1, role, label: role === 'display' ? 'Projector output' : /iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1 ? 'iPad' : 'Controller' }))
    }
    socket.onmessage = ({ data }) => {
      lastMessage = Date.now()
      const message = JSON.parse(data)
      if (message.type === 'state') {
        if (delay !== 500 || !socket.ready) change('Connected')
        socket.ready = true
        delay = 500
      }
      receive(message)
    }
    socket.onclose = async event => {
      if (stopped) return
      clearTimeout(watchdog)
      if (event.code === 4009) { stopped = true; change('Replaced'); return }
      change('Reconnecting')
      if (event.code === 4003 || !socket.ready) {
        const user = await identity().catch(() => null)
        if (user && !user.role) { stopped = true; change('Pair again'); return }
      }
      clearTimeout(timer)
      timer = setTimeout(open, delay)
      delay = Math.min(delay * 2, 8000)
    }
  }
  const wake = () => {
    if (document.hidden || stopped) return
    if (ws?.readyState === 1 && Date.now() - lastMessage > 35000) ws.close()
    else if (ws?.readyState !== 2) open()
  }
  const check = setInterval(wake, 5000)
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)
  open()
  return {
    send(message) {
      if (ws?.readyState !== 1 || !ws.ready) return false
      ws.send(JSON.stringify({ ...message, request: ++request, version: 1 }))
      return true
    },
    close() {
      stopped = true
      clearInterval(check)
      clearTimeout(timer)
      clearTimeout(watchdog)
      ws?.close()
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', wake)
    }
  }
}
