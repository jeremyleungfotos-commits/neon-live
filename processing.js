import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { state, mediaDir, tempDir, id } from './storage.js'
import { bounds } from './public/model.js'

export const ffmpeg = process.env.NEON_FFMPEG || 'ffmpeg'
export const ffprobe = process.env.NEON_FFPROBE || 'ffprobe'
export const toolsReady = [ffmpeg, ffprobe].every(bin => spawnSync(bin, ['-version'], { stdio: 'ignore', timeout: 5000 }).status === 0)
export const jobs = new Map()
let working = false
export const sizeFree = async () => {
  const stat = await fs.statfs(mediaDir)
  return stat.bavail * stat.bsize
}
function run(bin, args, signal, timeout = 30 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { signal, timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out = (out + chunk).slice(-262144) })
    child.stderr.on('data', chunk => { err = (err + chunk).slice(-4096) })
    child.on('error', reject)
    child.on('close', code => code === 0 ? resolve(out) : reject(new Error(err.trim().slice(-900) || `Processing exited with code ${code}`)))
  })
}
const input = ['-nostdin', '-v', 'error', '-threads', '2', '-filter_threads', '2', '-protocol_whitelist', 'file']
export const pass = (args, signal) => run(ffmpeg, [...input, ...args], signal)
const safeFormats = 'mov,matroska,webm,avi,image2,jpeg_pipe,png_pipe,webp_pipe,gif,avif,av1'
export async function probe(file, signal) {
  const data = JSON.parse(await run(ffprobe, ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', safeFormats, '-show_streams', '-show_format', '-of', 'json', file], signal, 20000))
  const video = data.streams?.find(stream => stream.codec_type === 'video' && stream.disposition?.attached_pic !== 1)
  if (!video || video.width < 1 || video.height < 1 || video.width * video.height > 40_000_000) throw new Error('No supported visual stream or dimensions exceed 40 megapixels')
  const audio = data.streams.find(stream => stream.codec_type === 'audio')
  const [n, d] = (video.avg_frame_rate || '').split('/').map(Number)
  return { video, format: data.format.format_name, duration: Number(video.duration || data.format.duration) || 0, fps: n / d || 0, audio: audio?.codec_name || '' }
}
export const formats = {
  '.mp4': ['mov', 'video/mp4'], '.m4v': ['mov', 'video/mp4'], '.mov': ['mov', 'video/quicktime'], '.webm': ['webm', 'video/webm'],
  '.mkv': ['matroska', 'video/x-matroska'], '.avi': ['avi', 'video/x-msvideo'],
  '.png': ['png', 'image/png'], '.jpg': ['jpeg', 'image/jpeg'], '.jpeg': ['jpeg', 'image/jpeg'],
  '.webp': ['webp', 'image/webp'], '.gif': ['gif', 'image/gif'], '.avif': ['avif', 'image/avif']
}
export async function register(file, upload, digest, signal) {
  const [format, mime] = formats[upload.ext]
  const image = mime.startsWith('image/')
  const info = await probe(file, signal)
  const avif = upload.ext === '.avif' && info.video.codec_name === 'av1'
  if (!avif && !info.format.includes(format) && !(info.format === 'image2' && info.video.codec_name === (format === 'jpeg' ? 'mjpeg' : format))) throw new Error('File contents do not match the extension')
  if (image && !['png', 'mjpeg', 'webp', 'gif', 'av1'].includes(info.video.codec_name)) throw new Error('Unsupported image stream')
  if (!image && !(info.duration > 0)) throw new Error('Video has no playable duration')
  if (image && upload.size > 64 * 1024 ** 2) throw new Error('Image exceeds 64 MiB')
  const existing = Object.values(state.media).find(media => media.hash === digest)
  if (existing) return { media: existing, duplicate: true }
  const mediaId = id()
  const original = mediaId + upload.ext
  const thumb = mediaId + '-thumb.jpg'
  const tmpThumb = path.join(tempDir, thumb)
  const compat = image || ((format === 'mov' && info.video.codec_name === 'h264' && ['yuv420p', 'yuvj420p'].includes(info.video.pix_fmt) && ['', 'aac', 'mp3'].includes(info.audio)) || (upload.ext === '.webm' && ['vp8', 'vp9', 'av1'].includes(info.video.codec_name) && ['', 'opus', 'vorbis'].includes(info.audio)))
  try {
    await pass([...(image ? [] : ['-ss', String(Math.min(info.duration * 0.15, 30))]), '-format_whitelist', safeFormats, '-i', file, '-map', '0:v:0', '-vf', 'scale=720:405:force_original_aspect_ratio=decrease', '-frames:v', '1', '-threads', '2', '-y', tmpThumb], signal)
    await fs.rename(tmpThumb, path.join(mediaDir, thumb))
    await fs.rename(file, path.join(mediaDir, original))
  } catch (error) {
    await Promise.allSettled([fs.unlink(tmpThumb), fs.unlink(path.join(mediaDir, thumb))])
    throw error
  }
  const media = {
    id: mediaId, name: upload.name, hash: digest, original, thumb, mime, kind: image ? 'image' : 'video', size: upload.size,
    duration: image ? 0 : info.duration, width: info.video.width, height: info.video.height, fps: info.fps,
    codec: info.video.codec_name, audio: info.audio, compatible: compat, favorite: false, tags: '', added: new Date().toISOString()
  }
  state.media[mediaId] = media
  return { media, duplicate: false }
}
export function reverseKey(entry, media) {
  return createHash('sha256').update(JSON.stringify([media.hash, bounds(entry, media), 'reverse-avc-720p-30-v1'])).digest('hex')
}
export async function reverse(entry, media, signal) {
  const key = reverseKey(entry, media)
  const existing = state.assets[key]
  const [start, end] = bounds(entry, media)
  const length = end - start
  const needsCombined = entry.loop.combined && length >= .2 && length <= 20
  const present = file => fs.access(path.join(mediaDir, file)).then(() => true, () => false)
  if (existing && await present(existing.file) && (!needsCombined || existing.combined && await present(existing.combined))) return existing
  if (length > 180) throw new Error('Select a loop range of at most 180 seconds for reverse preparation')
  if (await sizeFree() < 256 * 1024 ** 2) throw new Error('Insufficient disk space')
  const folder = await fs.mkdtemp(path.join(tempDir, 'reverse-'))
  const file = key + '.mp4'
  const parts = []
  try {
    for (let finish = end; finish > start + 0.00001;) {
      const from = Math.max(start, finish - 4)
      const part = `part-${parts.length}.mp4`
      await pass(['-ss', String(from), '-t', String(finish - from), '-format_whitelist', safeFormats, '-i', path.join(mediaDir, media.original),
        '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', 'scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30,reverse,setpts=PTS-STARTPTS',
        '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '18', '-y', path.join(folder, part)], signal)
      parts.push(part)
      finish = from
    }
    await fs.writeFile(path.join(folder, 'parts.txt'), parts.map(part => `file '${part}'`).join('\n'))
    const output = path.join(folder, file)
    await pass(['-f', 'concat', '-safe', '1', '-i', path.join(folder, 'parts.txt'), '-c', 'copy', '-movflags', '+faststart', '-y', output], signal)
    const info = await probe(output, signal)
    if (Math.abs(info.duration - length) > Math.max(0.15, parts.length / 30)) throw new Error('Prepared reverse duration differs from the selected range')
    const asset = { file, key, duration: info.duration, fps: info.fps, mediaId: media.id, start, end }
    if (needsCombined) {
      const combined = key + '-cycle.mp4'
      const cycle = path.join(folder, combined)
      const graph = '[0:v:0]scale=640:360:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,fps=30,setpts=PTS-STARTPTS,split[forward][reverse];[reverse]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[back];[forward][back]concat=n=2:v=1:a=0[cycle]'
      await pass(['-ss', String(start), '-t', String(length), '-format_whitelist', safeFormats, '-i', path.join(mediaDir, media.original),
        '-filter_complex_threads', '2', '-filter_complex', graph, '-map', '[cycle]', '-an', '-c:v', 'libx264', '-threads', '2',
        '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', '-y', cycle], signal)
      const cycleInfo = await probe(cycle, signal)
      if (Math.abs(cycleInfo.duration - length * 2) > 0.15) throw new Error('Combined clip duration differs from the selected range')
      asset.combined = combined
      asset.forward = (cycleInfo.duration + 1 / 30) / 2
      await fs.rename(cycle, path.join(mediaDir, combined))
    }
    await fs.rename(output, path.join(mediaDir, file))
    return state.assets[key] = asset
  } finally {
    await fs.rm(folder, { recursive: true, force: true })
  }
}
export async function convert(media, signal) {
  const file = media.id + '-avc.mp4'
  const output = path.join(tempDir, file)
  if (await sizeFree() < Math.max(256 * 1024 ** 2, media.size)) throw new Error('Insufficient disk space for conversion')
  try {
    await pass(['-format_whitelist', safeFormats, '-i', path.join(mediaDir, media.original), '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-fs', String(await sizeFree() - 128 * 1024 ** 2), '-y', output], signal)
    const info = await probe(output, signal)
    if (Math.abs(info.duration - media.duration) > 0.5) throw new Error('Conversion did not produce the full duration')
    await fs.rename(output, path.join(mediaDir, file))
    media.optimized = file
    media.compatible = true
  } finally { await fs.rm(output, { force: true }) }
}
export function queue(type, label, action, notify) {
  if (!toolsReady) throw new Error('FFmpeg and FFprobe must be available')
  if (jobs.size >= 200) {
    const expired = [...jobs.values()].find(item => !['Queued', 'Running'].includes(item.status))
    if (expired) jobs.delete(expired.id)
    else throw new Error('Processing queue is full')
  }
  const job = { id: id(), type, label, status: 'Queued', controller: new AbortController(), action }
  jobs.set(job.id, job)
  notify()
  void drain(notify)
  return job.id
}
export async function drain(notify) {
  if (working) return
  working = true
  try {
    for (const job of jobs.values()) {
      if (state.live) break
      if (job.status !== 'Queued') continue
      job.status = 'Running'
      job.started = Date.now()
      notify()
      try {
        job.result = await job.action(job.controller.signal)
        job.status = 'Done'
      } catch (error) {
        job.status = job.controller.signal.aborted ? 'Cancelled' : 'Failed'
        job.error = job.controller.signal.aborted ? 'Cancelled' : error.message
      }
      notify()
    }
  } finally { working = false }
}
export function publicJobs() {
  return [...jobs.values()].map(({ controller, action, onCancel, ...job }) => job)
}
