// The tab owns these snapshots. No writes to disk or the offline media store.
export function archive() {
  const clips = new Map()
  function prune() {
    for (const [id, clip] of clips)
      if (Date.now() - clip.at >= 86400000 || clips.size > 6) {
        new Uint8Array(clip.data).fill(0)
        clips.delete(id)
      }
  }
  return {
    update(entry) {
      if (entry === null) {
        for (const clip of clips.values()) new Uint8Array(clip.data).fill(0)
        clips.clear()
      }
      if (entry) clips.set(entry.id, entry)
      prune()
    },
    get list() {
      prune()
      return [...clips.values()]
        .reverse()
        .map(({ id, at, seconds }) => ({ id, at, seconds }))
    },
    read(id) {
      prune()
      return clips.get(id)
    },
  }
}
