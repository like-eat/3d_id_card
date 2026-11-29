import { buildCardUrl } from './share'

export function useHashNavigate() {
  return (to: string) => {
    const raw = to.startsWith('#') ? to.slice(1) : to
    if (raw.startsWith('/card/')) {
      const rest = raw.slice('/card/'.length)
      const qIdx = rest.indexOf('?')
      const slug = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).replace(/\/+$/, '')
      const extraParams: Record<string, string> = {}
      if (qIdx >= 0) {
        for (const [k, v] of new URLSearchParams(rest.slice(qIdx + 1)).entries()) {
          extraParams[k] = v
        }
      }
      window.location.assign(buildCardUrl(slug, extraParams))
      return
    }

    const nextHash = to.startsWith('#') ? to : `#${to}`
    if (new URLSearchParams(location.search).has('card')) {
      const url = new URL(location.href)
      for (const key of ['card', 'mood', 'autoMood', 'hour']) {
        url.searchParams.delete(key)
      }
      url.hash = nextHash
      window.location.assign(url.toString())
      return
    }

    location.hash = nextHash
    window.scrollTo(0, 0)
  }
}
