import { useEffect, useState } from 'react'
import { AuthProvider } from './lib/auth'
import { buildCardUrl, captureShareCode } from './lib/share'
import { LandingPage } from './pages/Landing'
import { EditorPage } from './pages/Editor'
import { CardViewerPage } from './pages/CardViewer'

/** 路由状态：名片使用 ?card=<slug> 查询参数，编辑器/首页沿用 hash（兼容静态托管） */
function useRouteState(): { hash: string; search: string } {
  const [route, setRoute] = useState(() => ({
    hash: location.hash || '#/',
    search: location.search,
  }))
  useEffect(() => {
    const onChange = () =>
      setRoute({
        hash: location.hash || '#/',
        search: location.search,
      })
    window.addEventListener('hashchange', onChange)
    window.addEventListener('popstate', onChange)
    return () => {
      window.removeEventListener('hashchange', onChange)
      window.removeEventListener('popstate', onChange)
    }
  }, [])
  return route
}

function parseLegacyCardHash(path: string): {
  slug: string
  extraParams: Record<string, string>
} | null {
  if (!path.startsWith('/card/')) return null
  const rest = path.slice('/card/'.length)
  const qIdx = rest.indexOf('?')
  const slug = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).trim().replace(/\/+$/, '')
  if (!slug) return null
  const extraParams: Record<string, string> = {}
  if (qIdx >= 0) {
    for (const [k, v] of new URLSearchParams(rest.slice(qIdx + 1)).entries()) {
      extraParams[k] = v
    }
  }
  return { slug, extraParams }
}

export function App() {
  // 捕获并记住平台分享码，供生成名片链接/二维码时使用
  useEffect(() => captureShareCode(), [])
  const route = useRouteState()
  const path = route.hash.replace(/^#/, '')
  const searchParams = new URLSearchParams(route.search)
  const queryCardSlug = searchParams.get('card')?.trim().replace(/\/+$/, '') || ''
  const legacyCard = parseLegacyCardHash(path)
  const legacySlug = legacyCard?.slug || ''
  const legacyQueryKey = legacyCard ? JSON.stringify(legacyCard.extraParams) : ''

  // 旧版 #/card/<slug> 自动规范化升级为 ?card=<slug>，确保 iOS 二次转发携带名片标识
  useEffect(() => {
    if (!legacySlug) return
    captureShareCode()
    const extraParams = legacyQueryKey ? (JSON.parse(legacyQueryKey) as Record<string, string>) : undefined
    window.location.replace(buildCardUrl(legacySlug, extraParams))
  }, [legacySlug, legacyQueryKey])

  let page: JSX.Element
  if (legacySlug) {
    page = <CardViewerPage slug={legacySlug} />
  } else if (path.startsWith('/editor')) {
    page = <EditorPage />
  } else if (queryCardSlug) {
    page = <CardViewerPage slug={queryCardSlug} />
  } else {
    page = <LandingPage />
  }

  return (
    <AuthProvider>
      {page}
    </AuthProvider>
  )
}
