import { api, identity, connection } from './connection.js'
import { clock } from './model.js'

const $ = selector => document.querySelector(selector)
const make = (tag, content = '') => { const node = document.createElement(tag); node.textContent = content; return node }
const row = text => { const node = make('div', text); node.className = 'media-row'; return node }
const btn = (label, callback) => {
  const node = make('button', label)
  node.className = 'secondary'
  node.onclick = callback
  return node
}
let state, client, host, network = 'Connecting'
const storage = bytes => bytes > 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GiB' : Math.round(bytes / 1024 ** 2) + ' MiB'
const status = message => { $('#status').textContent = message }
const action = async (type, args = {}) => {
  try { return await api('/action', 'POST', { action: type, ...args }) } catch (error) { status(error.message); return null }
}
function command(type) {
  if (!state?.display || !client?.send({ type: 'command', action: type })) status('Open and initialize Display Mode first.')
}
async function hostDetails() {
  try {
    host = await api('/host')
    $('#pin').textContent = host.pairing
    if (!$('#urls').childElementCount || $('#urls').dataset.urls !== host.urls.join(' ')) {
      $('#urls').dataset.urls = host.urls.join(' ')
      $('#urls').replaceChildren(...host.urls.map(url => {
        const link = make('a', url); link.href = url; return link
      }))
      $('#qr').src = '/api/qr'
    }
    $('#network-hint').textContent = host.urls.length ? host.tls ? 'Connect the iPad to the same event network and trust the host certificate.' : 'LAN HTTP supports live control. Use trusted HTTPS for the offline Home Screen app shell.' : 'Connect the host to the local network or enable its hotspot.'
    $('#logs').replaceChildren(...host.logs.map(record => make('p', `${new Date(record.at).toLocaleTimeString()} · ${record.message}`)))
    diagnostics()
  } catch (error) { status(error.message) }
}
function diagnostics() {
  const report = state?.report || {}
  const stats = [
    ['Connection', network], ['Display', state?.display ? report.initialized ? 'Initialized' : 'Awaiting initialization' : 'Offline'],
    ['Output viewport', report.width ? `${report.width} × ${report.height}` : 'Unavailable'],
    ['Playback', report.buffering ? 'Buffering' : report.playing ? 'Playing' : 'Standing by'],
    ['Frames / dropped', report.frames === undefined ? 'Unavailable' : `${report.frames} / ${report.dropped}`],
    ['Playback direction', report.direction || 'Unavailable'], ['Loop cycle', report.id ? report.cycle : 'Unavailable'],
    ['Wake lock', report.wakeLock ? 'Active' : 'Inactive or unavailable'],
    ['Controllers', state?.controllerCount ?? 0]
  ]
  const liveMedia = state?.media[report.mediaId]
  if (liveMedia) stats.push(['Source resolution / frame rate', `${liveMedia.width} × ${liveMedia.height} / ${liveMedia.fps ? liveMedia.fps.toFixed(2) : 'Unavailable'}`])
  if (host) {
    stats.push(['Host free disk', storage(host.disk)], ['Host free RAM', storage(host.ram.free)], ['Server RAM', storage(host.ram.server)], ['Logical CPUs', host.cpu],
      ['Load average', host.load ?? 'Unavailable'], ['Host uptime', clock(host.uptime)], ['FFmpeg / FFprobe', host.toolsReady ? 'Available' : 'Missing'],
      ['Active uploads', host.uploads], ['Reported errors', host.errors])
    for (const device of host.clients) stats.push([device.label, device.latency === null ? 'Latency pending' : `${device.latency} ms`])
  }
  $('#diagnostics').replaceChildren(...stats.flatMap(([label, value]) => [make('dt', label), make('dd', value)]))
}
function render() {
  $('#restore').disabled = !state.restore || !state.display
  $('#prepare').disabled = state.live
  $('#jobs').replaceChildren(...state.jobs.toReversed().map(job => {
    const node = row(`${job.type} · ${job.label} · ${job.status}${job.error ? ' · ' + job.error : ''}`)
    if (['Queued', 'Running'].includes(job.status)) node.append(btn('Cancel', () => action('cancel', { id: job.id })))
    return node
  }))
  if (!state.jobs.length) $('#jobs').append(make('p', 'No processing jobs.'))
  $('#media').replaceChildren(...Object.values(state.media).map(media => {
    const node = row(`${media.name} · ${storage(media.size)}`)
    if (media.kind === 'video' && !media.compatible) node.append(btn('Convert', () => action('convert', { mediaId: media.id })))
    if (!state.live) node.append(btn('Delete', async () => {
      if (confirm(`Permanently delete “${media.name}” from this host?`)) await action('deleteMedia', { mediaId: media.id })
    }))
    return node
  }))
  if (!Object.keys(state.media).length) $('#media').append(make('p', 'Upload media from Controller Mode.'))
  diagnostics()
}
try {
  if ((await identity()).role !== 'host') throw new Error('Open Host Management on the computer running NEON LIVE, using localhost.')
  localStorage.setItem('neon-mode', '/host')
  $('#host-content').hidden = false
  client = connection('controller', message => {
    if (message.type === 'state') { state = message; render() }
    else if (message.type === 'report' && state) {
      state.report = message.report
      state.warning = message.warning
      diagnostics()
    } else if (message.type === 'error') status(message.error)
  }, next => { network = next; diagnostics() })
  void hostDetails()
  setInterval(hostDetails, 10000)
} catch (error) { status(error.message) }
$('#check').onclick = async () => {
  try {
    const report = await api('/readiness')
    $('#readiness').replaceChildren(make('h3', report.warnings.length ? 'Items to review' : 'Automated checks passed'))
    for (const item of [...report.warnings, ...report.manual]) $('#readiness').append(make('p', item))
  } catch (error) { status(error.message) }
}
$('#prepare').onclick = async () => { if (await action('prepareAll')) status('Required conversion and reverse jobs queued') }
$('#restore').onclick = () => command('restore')
$('#revoke').onclick = async () => {
  if (!confirm('Disconnect all paired devices and generate a new pairing code?')) return
  try { await api('/revoke', 'POST', {}); await hostDetails() } catch (error) { status(error.message) }
}
$('#restore-config').onclick = () => $('#config').click()
$('#config').onchange = async event => {
  const file = event.target.files[0]
  try { if (file && await action('import', { content: JSON.parse(await file.text()) })) status('Configuration imported') } catch (error) { status(error.message) }
  event.target.value = ''
}
