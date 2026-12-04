import { api } from './connection.js'
import { clock } from './model.js'

export function uploadQueue(box, make, toast) {
  const tasks = []
  let working = false, hidden = false, latestJobs = []
  function refresh(task) {
    const percent = Math.round((task.offset + task.loaded) / task.file.size * 100)
    const rate = task.started ? (task.offset + task.loaded - task.resumeOffset) / Math.max(0.1, (Date.now() - task.started) / 1000) : 0
    task.bar.value = percent
    const timing = rate > 0 && task.status === 'Uploading' ? ` · ${(rate / 1048576).toFixed(1)} MiB/s · ${clock((task.file.size - task.offset - task.loaded) / rate)} left` : ''
    task.detail.textContent = `${task.status} · ${percent}%${timing}${task.error ? ' · ' + task.error : ''}`
    task.pause.hidden = !['Queued', 'Uploading', 'Paused', 'Failed'].includes(task.status)
    task.pause.textContent = task.status === 'Paused' ? 'Resume' : task.status === 'Failed' ? 'Retry' : 'Pause'
    task.cancel.hidden = task.status.startsWith('Ready') || task.status === 'Cancelled'
  }
  function chunk(task, payload) {
    return new Promise((resolve, reject) => {
      const xhr = task.xhr = new XMLHttpRequest()
      xhr.open('PATCH', '/api/uploads/' + task.id)
      xhr.setRequestHeader('Content-Type', 'application/octet-stream')
      xhr.setRequestHeader('Upload-Offset', String(task.offset))
      xhr.responseType = 'json'
      xhr.timeout = 120000
      xhr.upload.onprogress = event => { task.loaded = event.loaded; refresh(task) }
      xhr.onload = () => xhr.status === 200 ? resolve(xhr.response.offset) : reject(new Error(xhr.response?.error || 'Chunk rejected'))
      xhr.onerror = () => reject(new Error('Connection interrupted. Retry to resume.'))
      xhr.ontimeout = () => reject(new Error('Chunk timed out. Retry to resume.'))
      xhr.onabort = () => reject(new Error('Upload interrupted'))
      xhr.onloadend = () => { task.xhr = null }
      xhr.send(payload)
    })
  }
  async function drain() {
    if (working) return
    working = true
    try {
      for (const task of tasks) {
        if (task.status !== 'Queued') continue
        task.status = 'Uploading'
        refresh(task)
        try {
          const { id, offset } = await api('/uploads', 'POST', { name: task.file.name, size: task.file.size, modified: task.file.lastModified, add: task.add })
          Object.assign(task, { id, offset, resumeOffset: offset, started: Date.now() })
          while (task.offset < task.file.size && task.status === 'Uploading') {
            task.offset = await chunk(task, task.file.slice(task.offset, task.offset + 8 * 1024 ** 2))
            task.loaded = 0
            refresh(task)
          }
          if (task.status === 'Uploading') {
            const result = await api(`/uploads/${task.id}/finish`, 'POST', {})
            task.job = result.job
            task.status = 'Processing'
            jobs(latestJobs)
          }
        } catch (error) {
          if (task.status === 'Uploading') { task.status = 'Failed'; task.error = error.message }
        } finally {
          task.loaded = 0
          refresh(task)
        }
      }
    } finally { working = false }
  }
  const header = make('div', 'dialog-head')
  header.append(make('strong', '', 'Uploads'))
  const hide = make('button', 'flat', 'Minimize')
  hide.onclick = () => {
    hidden = !hidden
    body.hidden = hidden
    hide.textContent = hidden ? 'Expand' : 'Minimize'
  }
  header.append(hide)
  const body = make('div')
  box.append(header, body)
  function add(files, addToPlaylist) {
    box.hidden = false
    hidden = false
    body.hidden = false
    hide.textContent = 'Minimize'
    for (const file of files) {
      const row = make('div', 'media-row')
      const detail = make('small')
      const bar = make('progress')
      bar.max = 100
      const info = make('div')
      info.append(make('strong', '', file.name), detail, bar)
      const pause = make('button', 'secondary', 'Pause')
      const cancel = make('button', 'secondary', 'Cancel')
      const task = { file, add: addToPlaylist, offset: 0, loaded: 0, status: 'Queued', detail, bar, pause, cancel }
      pause.onclick = () => {
        task.status = ['Paused', 'Failed'].includes(task.status) ? 'Queued' : 'Paused'
        task.error = ''
        refresh(task)
        void drain()
      }
      cancel.onclick = async () => {
        if (task.job && task.status === 'Processing') {
          try { await api('/action', 'POST', { action: 'cancel', id: task.job }) } catch (error) { toast(error.message) }
          return
        }
        task.status = 'Paused'
        const xhr = task.xhr
        if (xhr) await new Promise(resolve => xhr.addEventListener('loadend', resolve, { once: true }))
        try {
          if (task.id) await api('/uploads/' + task.id, 'DELETE')
          task.status = 'Cancelled'
        } catch (error) { task.status = 'Failed'; task.error = error.message }
        refresh(task)
      }
      refresh(task)
      tasks.push(task)
      row.append(info, pause, cancel)
      body.append(row)
    }
    void drain()
  }
  function jobs(items) {
    latestJobs = items
    for (const task of tasks) {
      if (!task.job || task.status !== 'Processing') continue
      const job = items.find(item => item.id === task.job)
      if (!job) continue
      if (job.status === 'Done') {
        task.status = 'Ready'
        if (job.result?.duplicate) task.status = 'Ready · Reused media'
      } else if (['Cancelled', 'Failed'].includes(job.status)) {
        task.status = job.status
        task.error = job.error
        task.job = null
      }
      refresh(task)
    }
  }
  return { add, jobs }
}
