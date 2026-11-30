import { useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { getPublicCard } from '../lib/db'
import type { CardRow, ProfileData } from '../lib/db'
import {
  christmasVillageSpec,
  morningForestSpec,
  neonCitySpec,
  parseSceneSpec,
  sakuraGardenSpec,
  snowCabinSpec,
  sunsetCoastSpec,
  templatePresets,
} from '../contracts/scene-spec'
import { getMoodSkin, resolveSceneTheme } from '../contracts/moods'
import { getAccessoryInfo } from '../contracts/accessories'
import { getMbtiInfo } from '../contracts/mbti'
import { CardScene, hasWebGL, type ViewPreset } from '../scene-engine/CardScene'
import { SceneErrorBoundary } from '../scene-engine/SceneErrorBoundary'
import { makeFrontTexture, type CardProfile } from '../scene-engine/cardTexture'
import { errorMessage } from '../lib/cloud'
import { buildCardUrl } from '../lib/share'
import { useSceneSound } from '../lib/sound'
import { useHashNavigate } from '../lib/nav'
import { downloadVCard } from '../lib/vcard'
import { generateSharePoster, type PosterFormat } from '../lib/poster'
import { SharePosterModal } from '../components/SharePosterModal'
import { recordCardEvent } from '../lib/analytics'
import { REPORT_REASONS, submitCardReport, type ReportReason } from '../lib/moderation'
import {
  IconAutoMood,
  IconContact,
  IconCopy,
  IconExternalLink,
  IconFlip,
  IconShare,
  IconSoundOff,
  IconSoundOn,
  IconSparkles,
} from '../components/Icons'

function makeDemoCard(
  id: number,
  slug: string,
  profile: ProfileData,
  spec: ReturnType<typeof morningForestSpec>,
): CardRow {
  const now = '2026-11-24T12:00:00Z'
  return {
    id,
    owner_id: 'demo',
    owner_name: profile.name,
    slug,
    profile_json: profile,
    scene_spec: spec,
    published_profile: profile,
    published_spec: spec,
    status: 'published',
    published_at: now,
    created_at: now,
    updated_at: now,
  }
}

const DEMO_CARDS: Record<string, CardRow> = {
  'demo-forest': makeDemoCard(
    -1,
    'demo-forest',
    {
      name: '林深见鹿',
      title: '独立设计师 · 创意总监',
      bio: '用微缩森林讲述个人故事，欢迎拖动旋转并翻看背面。',
      mbti: 'ENFP',
      accessory: 'dog',
      website: 'https://studio.example.com',
      links: [
        { type: 'wechat', label: '微信', url: 'lin_studio_3d' },
        { type: 'website', label: '作品集', url: 'https://studio.example.com' },
        { type: 'github', label: 'GitHub', url: 'https://github.com/example' },
        { type: 'email', label: '邮箱', url: 'mailto:hello@example.com' },
      ],
      photoCount: 0,
    },
    morningForestSpec(),
  ),
  'demo-coast': makeDemoCard(
    -2,
    'demo-coast',
    {
      name: '海风予你',
      title: '旅行摄影师 · 视觉策展',
      bio: '把一片带海浪与遮阳伞的夏日光影放进名片。',
      mbti: 'ISFP',
      accessory: 'camera',
      website: 'https://coast.example.com',
      links: [
        { type: 'wechat', label: '微信', url: 'coast_photo_2026' },
        { type: 'xiaohongshu', label: '小红书', url: 'https://www.xiaohongshu.com' },
        { type: 'website', label: '作品集', url: 'https://coast.example.com' },
      ],
      photoCount: 0,
    },
    sunsetCoastSpec(),
  ),
  'demo-tech': makeDemoCard(
    -3,
    'demo-tech',
    {
      name: 'Alex Chen',
      title: 'AI 架构师 · 独立开发者',
      bio: 'Building spatial web & next-gen AI products.',
      mbti: 'INTJ',
      accessory: 'laptop',
      links: [
        { type: 'wechat', label: '微信', url: 'alex_quantum_dev' },
        { type: 'github', label: 'GitHub', url: 'https://github.com/example' },
        { type: 'email', label: '邮箱', url: 'mailto:alex@example.com' },
      ],
      photoCount: 0,
    },
    neonCitySpec(),
  ),
  'demo-sakura': makeDemoCard(
    -4,
    'demo-sakura',
    {
      name: '林浅樱',
      title: '独立插画师 · 绘本作者',
      bio: '把春天的樱花庭院、锦鲤青池与橘猫放进随身名片里。',
      mbti: 'INFP',
      accessory: 'cat',
      website: 'https://sakura.example.com',
      links: [
        { type: 'wechat', label: '微信', url: 'sakura_art_studio' },
        { type: 'xiaohongshu', label: '小红书', url: 'https://www.xiaohongshu.com' },
        { type: 'website', label: '插画集', url: 'https://sakura.example.com' },
      ],
      photoCount: 0,
    },
    sakuraGardenSpec(),
  ),
  'demo-snow': makeDemoCard(
    -5,
    'demo-snow',
    {
      name: '陈北木',
      title: '建筑设计师 · 空间主理人',
      bio: '冬雪初霁，木屋炉火正暖。欢迎旋转名片探索双面微缩雪境。',
      mbti: 'INFJ',
      accessory: 'coffee',
      website: 'https://snow.example.com',
      links: [
        { type: 'wechat', label: '微信', url: 'chen_atelier_3d' },
        { type: 'website', label: '建筑作品', url: 'https://snow.example.com' },
        { type: 'email', label: '邮箱', url: 'mailto:hello@snow.example.com' },
      ],
      photoCount: 0,
    },
    snowCabinSpec(),
  ),
  'demo-christmas': makeDemoCard(
    -6,
    'demo-christmas',
    {
      name: '顾星晚',
      title: '空间美学策展 · 节日主理人',
      bio: '红绿冷杉灯火正暖，星尘轻扬。祝你圣诞快乐，欢迎点击圣诞树触发祝福彩蛋！',
      mbti: 'ENFJ',
      accessory: '',
      website: 'https://xmas.example.com',
      links: [
        { type: 'wechat', label: '微信', url: 'xmas_wonderland_3d' },
        { type: 'website', label: '圣诞特展', url: 'https://xmas.example.com' },
        { type: 'email', label: '邮箱', url: 'mailto:merry@xmas.example.com' },
      ],
      photoCount: 0,
    },
    christmasVillageSpec(),
  ),
}

function isWechatLink(link: { type: string; url: string }): boolean {
  const val = link.url.trim()
  return link.type === 'wechat' && val.length > 0 && !/^(javascript|data|vbscript|file):/i.test(val)
}

function isSafeUrlLink(link: { type: string; url: string }): boolean {
  return link.type !== 'wechat' && /^(https?:\/\/|mailto:)/i.test(link.url.trim())
}

/** WebGL 不可用或渲染崩溃时的静态降级（US-006 / FR-22） */
function StaticFallback({
  profile,
  spec,
  onCopyWechat,
}: {
  profile: CardProfile
  spec: ReturnType<typeof parseSceneSpec>['spec']
  onCopyWechat?: (wechatId: string) => void
}) {
  const dataUrl = useMemo(() => {
    try {
      const tex = makeFrontTexture(profile, spec)
      const canvas = tex.image as HTMLCanvasElement
      const url = canvas.toDataURL('image/png')
      tex.dispose()
      return url
    } catch {
      return null
    }
  }, [profile, spec])

  const allLinks = profile.links ?? []
  const urlLinks = allLinks.filter(isSafeUrlLink)
  const wechats = allLinks.filter(isWechatLink)

  return (
    <div className="static-card">
      <div className="inner">
        {dataUrl && <img src={dataUrl} alt="名片正面" />}
        <strong>{profile.name}</strong>
        <span className="muted">{profile.title}</span>
        {profile.bio && <span className="muted bio">{profile.bio}</span>}
        <div className="static-links">
          {wechats.map((w, i) => (
            <button
              key={`wx-${i}`}
              type="button"
              onClick={() => onCopyWechat?.(w.url.trim())}
            >
              微信 · {w.url.trim()}
            </button>
          ))}
          {urlLinks.map((l, i) => (
            <a key={i} href={l.url} target="_blank" rel="noopener noreferrer">
              {l.label}
            </a>
          ))}
        </div>
        <span className="hint">当前浏览器不支持 3D 展示，已为你显示名片信息。可尝试使用系统浏览器（如 Chrome）获得完整 3D 效果。</span>
      </div>
    </div>
  )
}

export function CardViewerPage({ slug }: { slug: string }) {
  const go = useHashNavigate()
  const [card, setCard] = useState<CardRow | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState<ViewPreset>('commercial')
  const [hintShown, setHintShown] = useState(true)
  const [toast, setToast] = useState<string | null>(null)
  const [, setClockTick] = useState(0)
  const [posterOpen, setPosterOpen] = useState(false)
  const [posterFormat, setPosterFormat] = useState<PosterFormat>('landscape')
  const [posterDataUrl, setPosterDataUrl] = useState<string | null>(null)
  const [posterBusy, setPosterBusy] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportReason, setReportReason] = useState<ReportReason>('spam')
  const [reportDetail, setReportDetail] = useState('')
  const [reportBusy, setReportBusy] = useState(false)
  const canvasHostRef = useRef<HTMLDivElement>(null)
  const toastTimerRef = useRef<number | null>(null)
  const pvLoggedRef = useRef<string | null>(null)
  const { enabled: soundOn, toggleSound, syncAmbient, stopAmbient } = useSceneSound()

  function showToast(msg: string) {
    setToast(msg)
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2500)
  }

  useEffect(() => {
    const interval = window.setInterval(() => setClockTick((n) => n + 1), 60000)
    return () => {
      window.clearInterval(interval)
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
      stopAmbient()
    }
  }, [stopAmbient])

  useEffect(() => {
    const demo = DEMO_CARDS[slug]
    if (demo) {
      const qIdx = location.hash.indexOf('?')
      const hashParams = qIdx >= 0 ? new URLSearchParams(location.hash.slice(qIdx + 1)) : null
      const searchParams = new URLSearchParams(location.search)
      const moodQuery = searchParams.get('mood') ?? hashParams?.get('mood') ?? null
      const autoMoodQuery = (searchParams.get('autoMood') ?? hashParams?.get('autoMood')) === '1'
      if ((moodQuery || autoMoodQuery) && demo.published_spec) {
        const nextSpec = JSON.parse(JSON.stringify(demo.published_spec)) as typeof demo.published_spec
        if (autoMoodQuery) {
          nextSpec.autoMood = true
        } else if (moodQuery) {
          const skin = getMoodSkin(nextSpec.template, moodQuery)
          nextSpec.mood = skin.id
          nextSpec.environment.lighting.preset = skin.lightingPreset
        }
        setCard({ ...demo, scene_spec: nextSpec, published_spec: nextSpec })
      } else {
        setCard(demo)
      }
      setError(null)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    getPublicCard(slug)
      .then((row) => {
        if (cancelled) return
        setCard(row)
        setError(row ? null : '没有找到这张名片，或该名片已撤回 / 因社区规范暂不可访问。')
        if (row && pvLoggedRef.current !== slug) {
          pvLoggedRef.current = slug
          void recordCardEvent(slug, 'page_view')
        }
      })
      .catch((err) => {
        if (cancelled) return
        setError(`加载失败：${errorMessage(err)}`)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [slug])

  async function copyWechat(wechatId: string) {
    void recordCardEvent(slug, 'copy_wechat', '微信 · 复制')
    try {
      await navigator.clipboard.writeText(wechatId)
      showToast(`微信号「${wechatId}」已复制，去微信搜索添加`)
    } catch {
      showToast(`请长按复制微信号：${wechatId}`)
    }
  }

  async function onSubmitReport() {
    setReportBusy(true)
    const res = await submitCardReport(slug, reportReason, reportDetail)
    setReportBusy(false)
    showToast(res.message)
    if (res.ok) {
      setReportOpen(false)
      setReportDetail('')
    }
  }

  const parsedSpec = card?.published_spec ? parseSceneSpec(card.published_spec).spec : null
  const activeTpl = parsedSpec?.template ?? 'mountain_forest'
  const activeDark = parsedSpec ? resolveSceneTheme(parsedSpec).isDark : false

  useEffect(() => {
    if (!card || !parsedSpec) return
    syncAmbient(activeTpl, activeDark)
  }, [card, parsedSpec, activeTpl, activeDark, soundOn, syncAmbient])

  const cardDisplayName = (card?.published_profile as ProfileData | null | undefined)?.name?.trim()
  useEffect(() => {
    if (!cardDisplayName) return
    const prevTitle = document.title
    document.title = `${cardDisplayName} 的 3D 名片`
    return () => {
      document.title = prevTitle
    }
  }, [cardDisplayName])

  if (loading) {
    return <div className="viewer"><div className="loading-screen">正在加载名片…</div></div>
  }

  if (error || !card) {
    return (
      <div className="viewer">
        <div className="static-card">
          <div className="inner">
            <strong>3D 名片暂不可访问</strong>
            <span className="muted">{error}</span>
            <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
              <button type="button" className="primary" onClick={() => go('/editor')}>
                创建我的 3D 名片
              </button>
              <button type="button" onClick={() => go('/')}>
                返回首页
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const profile = (card.published_profile ?? { name: '未命名', title: '', bio: '', links: [] }) as ProfileData
  const parsed = parseSceneSpec(card.published_spec)
  const cardProfile: CardProfile = {
    name: profile.name,
    title: profile.title,
    bio: profile.bio,
    mbti: profile.mbti,
    avatarUrl: profile.avatarUrl,
    avatarFrame: profile.avatarFrame,
    greeting: profile.greeting,
    accessory: profile.accessory,
    links: profile.links ?? [],
  }
  const mbtiInfo = getMbtiInfo(profile.mbti)
  const accInfo = getAccessoryInfo(profile.accessory)
  const sceneTheme = resolveSceneTheme(parsed.spec)
  const isDark = sceneTheme.isDark
  const tplIdx = Math.max(0, templatePresets.findIndex((t) => t.id === parsed.spec.template))
  const publicUrl = buildCardUrl(slug)

  // 公开链接只放行安全协议（FR-5 / FR-28），微信单独做复制交互
  const allLinks = cardProfile.links ?? []
  const wechatLinks = allLinks.filter(isWechatLink)
  const safeLinks = allLinks.filter(isSafeUrlLink)
  const hasWebgl = hasWebGL()

  async function renderPosterModal(fmt: PosterFormat) {
    setPosterOpen(true)
    setPosterFormat(fmt)
    setPosterBusy(true)
    try {
      const sourceCanvas = canvasHostRef.current?.querySelector('canvas') ?? null
      const qrDataUrl = await QRCode.toDataURL(publicUrl, {
        width: 320,
        margin: 1,
        errorCorrectionLevel: 'M',
      })
      const dataUrl = await generateSharePoster({
        sourceCanvas,
        profile: cardProfile,
        spec: parsed.spec,
        qrDataUrl,
        isPreview: false,
        format: fmt,
      })
      setPosterDataUrl(dataUrl)
    } catch (err) {
      showToast(`海报生成失败：${errorMessage(err)}`)
      setPosterOpen(false)
    } finally {
      setPosterBusy(false)
    }
  }

  return (
    <div className={isDark ? 'viewer viewer-dark' : 'viewer'}>
      {toast && <div className="toast">{toast}</div>}

      <div className="intro">
        <div className="intro-head">
          {profile.avatarUrl && (
            <img className="viewer-avatar" src={profile.avatarUrl} alt={profile.name} />
          )}
          <div>
            <h1>{profile.name}</h1>
            <p>{profile.title}</p>
          </div>
        </div>
        {(mbtiInfo || accInfo || sceneTheme.isAutoMood) && (
          <div className="viewer-badges">
            {mbtiInfo && (
              <div className="mbti-pill" style={{ borderColor: mbtiInfo.color }}>
                <img src={mbtiInfo.avatar} alt={mbtiInfo.code} />
                <span>{mbtiInfo.code} · {mbtiInfo.title}</span>
              </div>
            )}
            {accInfo && (
              <div className="acc-pill" style={{ borderColor: accInfo.accent }}>
                <span>{accInfo.emoji}</span>
                <span>{accInfo.label}</span>
              </div>
            )}
            {sceneTheme.isAutoMood && (
              <div className="acc-pill auto-mood-badge" style={{ borderColor: sceneTheme.accent }}>
                <IconAutoMood size={13} />
                <span>实时昼夜 · {sceneTheme.timeBandLabel}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 裂变入口：做一张同款 */}
      <button
        type="button"
        className="viewer-remake"
        onClick={() => {
          void recordCardEvent(slug, 'remake_click', parsed.spec.template)
          go(
            `/editor?tpl=${tplIdx}${
              parsed.spec.autoMood
                ? '&autoMood=1'
                : parsed.spec.mood
                  ? `&mood=${encodeURIComponent(parsed.spec.mood)}`
                  : ''
            }`,
          )
        }}
      >
        <IconSparkles size={14} />
        <span>做一张同款</span>
      </button>

      {/* 右上角快捷交互：氛围音、翻面、分享海报、存通讯录 & 举报 */}
      <div className="viewer-actions">
        <button
          type="button"
          className={soundOn ? 'action-pill active' : 'action-pill'}
          onClick={() => toggleSound(parsed.spec.template, isDark)}
        >
          {soundOn ? <IconSoundOn size={14} /> : <IconSoundOff size={14} />}
          <span>氛围音</span>
        </button>
        {hasWebgl && (
          <button
            type="button"
            className="action-pill"
            onClick={() => {
              setView((v) => (v === 'back' ? 'commercial' : 'back'))
              setHintShown(false)
            }}
          >
            <IconFlip size={14} />
            <span>{view === 'back' ? '翻回正面' : '翻看背面'}</span>
          </button>
        )}
        <button
          type="button"
          className="action-pill"
          onClick={() => {
            void recordCardEvent(slug, 'poster_download', posterFormat)
            void renderPosterModal(posterFormat)
          }}
        >
          <IconShare size={14} />
          <span>分享海报</span>
        </button>
        <button
          type="button"
          className="action-pill"
          onClick={() => {
            void recordCardEvent(slug, 'link_click', '存通讯录')
            downloadVCard(profile, publicUrl)
            showToast('已生成通讯录名片 (.vcf)，可导入手机联系人')
          }}
        >
          <IconContact size={14} />
          <span>存通讯录</span>
        </button>
        <button
          type="button"
          className="action-pill report-trigger-pill"
          title="举报违规或不良内容"
          onClick={() => setReportOpen(true)}
        >
          <span>举报</span>
        </button>
      </div>

      <div className="canvas-host" ref={canvasHostRef}>
        {hasWebgl && parsed.spec ? (
          <SceneErrorBoundary
            fallback={<StaticFallback profile={cardProfile} spec={parsed.spec} onCopyWechat={copyWechat} />}
          >
            <CardScene
              spec={parsed.spec}
              profile={cardProfile}
              view={view}
              qrText={publicUrl}
              showGuide={view !== 'back'}
              onCardClick={(side) => {
                setView(side === 'back' ? 'back' : 'front')
                setHintShown(false)
              }}
            />
          </SceneErrorBoundary>
        ) : (
          <StaticFallback profile={cardProfile} spec={parsed.spec} onCopyWechat={copyWechat} />
        )}
      </div>
      {hintShown && hasWebgl && (
        <div className="stage-tip">拖动查看世界 · 点击角色/动物/主景触发互动彩蛋 · 点右上「翻看背面」</div>
      )}
      <div className="links">
        {wechatLinks.map((l, i) => (
          <button
            key={`wx-${i}`}
            type="button"
            className="link-chip"
            onClick={() => copyWechat(l.url.trim())}
          >
            <IconCopy size={13} />
            <span>微信 · 复制</span>
          </button>
        ))}
        {safeLinks.map((l, i) => (
          <a
            key={i}
            href={l.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => void recordCardEvent(slug, 'link_click', l.label || l.type)}
          >
            <span>{l.label}</span>
            <IconExternalLink size={12} />
          </a>
        ))}
        {safeLinks.length === 0 && profile.website && /^(https?:\/\/)/i.test(profile.website) && (
          <a
            href={profile.website}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => void recordCardEvent(slug, 'link_click', '个人网站')}
          >
            个人网站
          </a>
        )}
      </div>

      {reportOpen && (
        <div className="modal-backdrop" onClick={() => !reportBusy && setReportOpen(false)}>
          <div className="modal-card login-card report-modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>举报违规名片</h2>
              <button
                type="button"
                aria-label="关闭举报弹窗"
                style={{ padding: '4px 10px', borderRadius: 8 }}
                onClick={() => setReportOpen(false)}
              >
                ×
              </button>
            </div>
            <p className="desc">如果你发现该名片存在广告引流、欺诈链接或低俗侵权内容，请告知我们，管理员将尽快核实处理。</p>
            <div className="report-reason-list">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={reportReason === r.id ? 'report-reason-item active' : 'report-reason-item'}
                  onClick={() => setReportReason(r.id)}
                >
                  <span className="rr-title">{r.label}</span>
                  <span className="rr-desc">{r.desc}</span>
                </button>
              ))}
            </div>
            <div className="field">
              <label>补充说明（可选，≤300 字）</label>
              <textarea
                rows={2}
                maxLength={300}
                value={reportDetail}
                placeholder="可简要描述具体违规位置或链接…"
                onChange={(e) => setReportDetail(e.target.value)}
              />
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button type="button" onClick={() => setReportOpen(false)} disabled={reportBusy}>
                取消
              </button>
              <button
                type="button"
                className="primary"
                style={{ flex: 1 }}
                disabled={reportBusy}
                onClick={() => void onSubmitReport()}
              >
                {reportBusy ? '提交中…' : '提交举报'}
              </button>
            </div>
          </div>
        </div>
      )}

      <SharePosterModal
        open={posterOpen}
        format={posterFormat}
        dataUrl={posterDataUrl}
        busy={posterBusy}
        isPreview={false}
        shareUrl={publicUrl}
        filenameBase={profile.name || slug}
        onFormatChange={(fmt) => void renderPosterModal(fmt)}
        onClose={() => setPosterOpen(false)}
        onFeedback={showToast}
      />
    </div>
  )
}
