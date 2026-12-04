export function loadProjects(saved, createId = () => crypto.randomUUID()) {
  if (Array.isArray(saved?.projects)) return saved.projects
  if (!Array.isArray(saved?.clips) || !saved.clips.length) return []
  return [{ id: createId(), name: 'Playlist', clips: saved.clips }]
}

export function nextProject(projects, current) {
  const from = projects.indexOf(current)
  return from < 0 ? null : projects.slice(from + 1).find(project => project.clips.length) ?? null
}

export function nextCue(projects, current, cue, { autoClip, autoProject }) {
  const index = current?.clips.indexOf(cue) ?? -1
  if (index < 0) return null
  const following = current.clips[index + 1]
  if (following) return autoClip ? { project: current, clip: following } : null
  const project = autoProject ? nextProject(projects, current) : null
  return project ? { project, clip: project.clips[0] } : null
}
