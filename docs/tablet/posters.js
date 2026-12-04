function eventOn(element, names, stop) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Media preview timed out')), 5000)
    const complete = () => finish()
    const error = () => finish(new Error('Preview unavailable'))
    const canceled = () => finish(new Error('Preview canceled'))
    function finish(problem) {
      clearTimeout(timer)
      for (const name of names) element.removeEventListener(name, complete)
      element.removeEventListener('error', error)
      stop.removeEventListener('abort', canceled)
      if (problem) reject(problem)
      else resolve()
    }
    for (const name of names) element.addEventListener(name, complete, { once: true })
    element.addEventListener('error', error, { once: true })
    stop.addEventListener('abort', canceled, { once: true })
    if (stop.aborted) canceled()
  })
}

export function createPosters() {
  const urls = new Map()
  const work = new Map()
  let queue = Promise.resolve()

  function get(clip) {
    if (urls.has(clip.id)) return Promise.resolve(urls.get(clip.id))
    if (work.has(clip.id)) return work.get(clip.id).result
    const cancel = new AbortController()
    const url = URL.createObjectURL(clip.file)
    if (clip.kind === 'image') {
      urls.set(clip.id, url)
      return Promise.resolve(url)
    }
    const result = queue.then(async () => {
      if (cancel.signal.aborted) return ''
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.preload = 'metadata'
      try {
        const metadata = eventOn(video, ['loadedmetadata'], cancel.signal)
        video.src = url
        await metadata
        if (Number.isFinite(video.duration)) clip.mediaDuration = video.duration
        const ready = eventOn(video, [video.duration > .18 ? 'seeked' : 'loadeddata'], cancel.signal)
        if (video.duration > .18) video.currentTime = Math.min(1.1, video.duration * .16)
        await ready
        const width = Math.min(640, video.videoWidth)
        if (!width || !video.videoHeight) return ''
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = Math.max(1, Math.round(width * video.videoHeight / video.videoWidth))
        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height)
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', .77))
        if (!blob || cancel.signal.aborted) return ''
        const thumbnail = URL.createObjectURL(blob)
        urls.set(clip.id, thumbnail)
        return thumbnail
      } catch { return '' }
      finally {
        video.removeAttribute('src')
        video.load()
      }
    }).finally(() => {
      URL.revokeObjectURL(url)
      work.delete(clip.id)
    })
    work.set(clip.id, { cancel, result })
    queue = result.catch(() => {})
    return result
  }

  function remove(id) {
    work.get(id)?.cancel.abort()
    if (urls.has(id)) URL.revokeObjectURL(urls.get(id))
    urls.delete(id)
  }

  return { get, remove }
}
