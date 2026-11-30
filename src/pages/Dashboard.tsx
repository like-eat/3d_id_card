import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../lib/auth'
import { useHashNavigate } from '../lib/nav'
import { deleteCard, listMyCards, unpublishCard, type CardRow } from '../lib/db'
import {
  fetchCardStats,
  makeDemoCardStats,
  type CardStatsResponse,
  type DailyStatPoint,
} from '../lib/analytics'
import { buildCardUrl } from '../lib/share'
import { errorMessage } from '../lib/cloud'
import { templatePresets } from '../contracts/scene-spec'
import { getMoodsForTemplate } from '../contracts/moods'

function getTemplateMeta(tplId?: string) {
  const preset = templatePresets.find((t) => t.id === tplId) ?? templatePresets[0]
  const mood = getMoodsForTemplate(preset.id)[0]
  return {
    label: preset.label,
    emoji: mood?.emoji ?? '✨',
    grad: mood ? `linear-gradient(135deg, ${mood.swatch[0]}, ${mood.swatch[1]})` : 'linear-gradient(135deg, #2b8a67, #52c99d)',
  }
}

function makeDemoUserCards(): CardRow[] {
  const now = new Date()
  const iso = (h: number) => new Date(now.getTime() - h * 3600000).toISOString()
  return [
    {
      id: 901,
      owner_id: 'demo-user',
      owner_name: '林夕',
      slug: 'demo-christmas',
      profile_json: {
        name: '林夕',
        title: '独立产品设计师 · 空间主理人',
        bio: '用 3D 微缩世界讲述个人故事。',
        mbti: 'ENFP',
        links: [{ type: 'wechat', label: '微信', url: 'linxi_3d' }],
        photoCount: 0,
      },
      scene_spec: { template: 'christmas_village' } as CardRow['scene_spec'],
      published_profile: {
        name: '林夕',
        title: '独立产品设计师 · 空间主理人',
        bio: '用 3D 微缩世界讲述个人故事。',
        mbti: 'ENFP',
        links: [{ type: 'wechat', label: '微信', url: 'linxi_3d' }],
        photoCount: 0,
      },
      published_spec: { template: 'christmas_village' } as CardRow['published_spec'],
      status: 'published',
      published_at: iso(12),
      created_at: iso(48),
      updated_at: iso(2),
      moderation_status: 'clean',
      report_count: 0,
      view_count: 268,
    },
    {
      id: 902,
      owner_id: 'demo-user',
      owner_name: '林夕',
      slug: 'demo-snow',
      profile_json: {
        name: '林夕 · 建筑版',
        title: '空间视觉顾问',
        bio: '雪山木屋微缩场景。',
        mbti: 'INFJ',
        links: [],
        photoCount: 0,
      },
      scene_spec: { template: 'snow_cabin' } as CardRow['scene_spec'],
      published_profile: null,
      published_spec: null,
      status: 'draft',
      published_at: null,
      created_at: iso(96),
      updated_at: iso(20),
      moderation_status: 'clean',
      report_count: 0,
      view_count: 0,
    },
  ]
}

/** 轻量化 SVG 双系列访问趋势图（PV 柱状 + UV 折线） */
function TrendChart({ data }: { data: DailyStatPoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  if (!data.length) {
    return <div className="dash-empty-chart">暂无访问记录，分享名片后这里将实时展示访客趋势</div>
  }
  const maxVal = Math.max(4, ...data.map((d) => d.pv))
  const w = 640
  const h = 210
  const padL = 34
  const padR = 16
  const padT = 18
  const padB = 30
  const innerW = w - padL - padR
  const innerH = h - padT - padB
  const stepX = innerW / data.length
  const barW = Math.max(8, Math.min(28, stepX * 0.48))

  const uvPoints = data
    .map((d, i) => {
      const cx = padL + i * stepX + stepX / 2
      const cy = padT + innerH - (d.uv / maxVal) * innerH
      return `${cx.toFixed(1)},${cy.toFixed(1)}`
    })
    .join(' ')

  const active = hoverIdx != null ? data[hoverIdx] : null

  return (
    <div className="svg-chart-wrap">
      {active && (
        <div className="chart-hover-bar">
          <span>📅 {active.date}</span>
          <span>浏览 PV：<strong>{active.pv}</strong></span>
          <span>独立访客 UV：<strong>{active.uv}</strong></span>
          <span>互动点击：<strong>{active.interactions}</strong></span>
        </div>
      )}
      <svg viewBox={`0 0 ${w} ${h}`} className="dash-svg-chart" role="img" aria-label="访客访问趋势图">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + innerH * (1 - t)
          const label = Math.round(maxVal * t)
          return (
            <g key={t}>
              <line x1={padL} x2={w - padR} y1={y} y2={y} className="chart-grid-line" />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="chart-axis-text">
                {label}
              </text>
            </g>
          )
        })}

        {data.map((d, i) => {
          const cx = padL + i * stepX + stepX / 2
          const bh = (d.pv / maxVal) * innerH
          const y = padT + innerH - bh
          const showLabel = data.length <= 10 || i % Math.ceil(data.length / 8) === 0 || i === data.length - 1
          return (
            <g
              key={d.date}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              style={{ cursor: 'pointer' }}
            >
              <rect
                x={cx - barW / 2}
                y={y}
                width={barW}
                height={Math.max(2, bh)}
                rx={5}
                className={hoverIdx === i ? 'chart-bar active' : 'chart-bar'}
              />
              {showLabel && (
                <text x={cx} y={h - 8} textAnchor="middle" className="chart-axis-text">
                  {d.date}
                </text>
              )}
            </g>
          )
        })}

        <polyline fill="none" points={uvPoints} className="chart-uv-line" />
        {data.map((d, i) => {
          const cx = padL + i * stepX + stepX / 2
          const cy = padT + innerH - (d.uv / maxVal) * innerH
          return <circle key={d.date} cx={cx} cy={cy} r={hoverIdx === i ? 4.5 : 3} className="chart-uv-dot" />
        })}
      </svg>
      <div className="chart-legend">
        <span><i className="leg-dot pv" /> 浏览量 (PV)</span>
        <span><i className="leg-dot uv" /> 独立访客 (UV)</span>
      </div>
    </div>
  )
}

const ALLOW_LOCAL_DEMO =
  typeof location !== 'undefined' &&
  (location.hostname === 'localhost' || location.hostname === '127.0.0.1')

function readDemoQuery(): boolean {
  if (!ALLOW_LOCAL_DEMO) return false
  const qIdx = location.hash.indexOf('?')
  const hp = new URLSearchParams(qIdx >= 0 ? location.hash.slice(qIdx + 1) : '')
  const sp = new URLSearchParams(location.search)
  return (hp.get('demo') ?? sp.get('demo')) === '1'
}

export function DashboardPage() {
  const go = useHashNavigate()
  const { session, profile, isAdmin, isBanned, loading, sendEmailCode, verifyEmailCode, signOut } = useAuth()
  const [demoMode, setDemoMode] = useState(() => readDemoQuery())
  const [cards, setCards] = useState<CardRow[]>([])
  const [loadingCards, setLoadingCards] = useState(false)
  const [selectedCardId, setSelectedCardId] = useState<number | null>(null)
  const [days, setDays] = useState<7 | 30>(7)
  const [stats, setStats] = useState<CardStatsResponse | null>(null)
  const [schemaReady, setSchemaReady] = useState(true)
  const [toast, setToast] = useState<string | null>(null)

  // 登录表单态
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [authMsg, setAuthMsg] = useState('')
  const [authBusy, setAuthBusy] = useState(false)

  function flash(msg: string) {
    setToast(msg)
    window.setTimeout(() => setToast(null), 2600)
  }

  const refreshAll = useCallback(async () => {
    if (demoMode) {
      setCards(makeDemoUserCards())
      setStats(makeDemoCardStats(days))
      setSchemaReady(true)
      return
    }
    if (!session) return
    setLoadingCards(true)
    try {
      const [rows, statRes] = await Promise.all([listMyCards(), fetchCardStats(selectedCardId, days)])
      setCards(rows)
      setSchemaReady(statRes.schemaReady)
      setStats(statRes.data)
    } catch (err) {
      flash(`加载失败：${errorMessage(err)}`)
    } finally {
      setLoadingCards(false)
    }
  }, [demoMode, session, selectedCardId, days])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  async function onSendOtp() {
    setAuthBusy(true)
    setAuthMsg('')
    const r = await sendEmailCode(email)
    setAuthBusy(false)
    if (r.ok) {
      setSent(true)
      setAuthMsg('验证码已发送，请查收邮箱')
    } else {
      setAuthMsg(r.message ?? '发送失败')
    }
  }

  async function onVerifyOtp() {
    setAuthBusy(true)
    setAuthMsg('')
    const r = await verifyEmailCode(code)
    setAuthBusy(false)
    if (!r.ok) setAuthMsg(r.message ?? '验证失败')
  }

  async function handleCopyLink(slug: string) {
    const url = buildCardUrl(slug)
    try {
      await navigator.clipboard.writeText(url)
      flash('名片公开链接已复制')
    } catch {
      flash(`链接：${url}`)
    }
  }

  async function handleUnpublish(card: CardRow) {
    if (demoMode) {
      setCards((list) => list.map((c) => (c.id === card.id ? { ...c, status: 'ready' } : c)))
      flash('演示模式：已撤回发布')
      return
    }
    try {
      await unpublishCard(card.id)
      flash('已撤回公开访问，可随时重新发布')
      void refreshAll()
    } catch (err) {
      flash(`操作失败：${errorMessage(err)}`)
    }
  }

  async function handleDelete(card: CardRow) {
    if (!window.confirm(`确定删除名片「${card.profile_json?.name || card.slug}」吗？删除后无法恢复。`)) return
    if (demoMode) {
      setCards((list) => list.filter((c) => c.id !== card.id))
      flash('演示模式：已删除名片')
      return
    }
    try {
      await deleteCard(card.id)
      if (selectedCardId === card.id) setSelectedCardId(null)
      flash('名片已删除')
      void refreshAll()
    } catch (err) {
      flash(`删除失败：${errorMessage(err)}`)
    }
  }

  const publishedCount = useMemo(
    () => cards.filter((c) => c.status === 'published' && c.moderation_status !== 'taken_down').length,
    [cards],
  )
  const totalInteractions = useMemo(() => {
    if (!stats) return 0
    return stats.summary.copy_wechat + stats.summary.link_click + stats.summary.easter_egg + stats.summary.poster_download
  }, [stats])

  if (loading && !demoMode) {
    return (
      <div className="page console-page">
        <div className="loading-screen">正在加载个人名片中心…</div>
      </div>
    )
  }

  if (!session && !demoMode) {
    return (
      <div className="page console-page">
        <header className="topbar">
          <div className="brand" onClick={() => go('/')}>
            <span className="dot" />
            3D 名片 · 个人中心
          </div>
          <div className="topbar-actions">
            <button type="button" onClick={() => go('/editor')}>
              去制作名片
            </button>
          </div>
        </header>
        <div className="login-wrap">
          <div className="login-card">
            <h2>登录查看我的 3D 名片</h2>
            <p className="desc">管理名下全部 3D 名片，实时查看访客浏览量、微信复制与互动数据。</p>
            <div className="field">
              <label>邮箱</label>
              <input
                type="email"
                value={email}
                placeholder="you@example.com"
                onChange={(e) => setEmail(e.target.value)}
                disabled={authBusy}
              />
            </div>
            {sent && (
              <div className="field">
                <label>验证码</label>
                <input
                  inputMode="numeric"
                  value={code}
                  placeholder="6 位验证码"
                  onChange={(e) => setCode(e.target.value)}
                  disabled={authBusy}
                />
              </div>
            )}
            {authMsg && <div className="notice warn">{authMsg}</div>}
            {!sent ? (
              <button type="button" className="primary" onClick={onSendOtp} disabled={authBusy || !email}>
                {authBusy ? '发送中…' : '获取登录验证码'}
              </button>
            ) : (
              <button type="button" className="primary" onClick={onVerifyOtp} disabled={authBusy || !code}>
                登录进入个人中心
              </button>
            )}
            {ALLOW_LOCAL_DEMO && (
              <button type="button" onClick={() => setDemoMode(true)}>
                先体验演示数据看板（仅本地可用）→
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  const totalDevice = (stats?.devices.mobile ?? 0) + (stats?.devices.desktop ?? 0)
  const mobilePct = totalDevice > 0 ? Math.round(((stats?.devices.mobile ?? 0) / totalDevice) * 100) : 0

  return (
    <div className="page console-page">
      {toast && <div className="toast">{toast}</div>}
      <header className="topbar">
        <div className="brand" onClick={() => go('/')}>
          <span className="dot" />
          3D 名片 · 个人名片中心
        </div>
        <div className="topbar-actions">
          {demoMode && <span className="console-badge warn">演示预览数据</span>}
          <button type="button" onClick={() => go('/')}>
            首页
          </button>
          <button type="button" className="primary" onClick={() => go('/editor')}>
            + 新建 3D 名片
          </button>
          {(isAdmin || demoMode) && (
            <button type="button" onClick={() => go(demoMode ? '/admin?demo=1' : '/admin')}>
              管理后台
            </button>
          )}
          {demoMode ? (
            <button type="button" onClick={() => setDemoMode(false)}>
              退出演示
            </button>
          ) : (
            <button type="button" onClick={() => signOut()}>
              退出
            </button>
          )}
        </div>
      </header>

      <main className="console-container">
        {isBanned && !demoMode && (
          <div className="notice error" style={{ marginBottom: 16 }}>
            你的账号当前处于限制状态（原因：{profile?.ban_reason || '违反社区规范'}），公开名片与发布功能已暂停，请联系管理员申诉。
          </div>
        )}

        {!schemaReady && !demoMode && (
          <div className="notice warn dash-setup-banner">
            <div>
              <strong>访客统计数据表尚未初始化</strong>：请在云端 PostgreSQL 控制台执行项目中的{' '}
              <code>sql/001_admin_analytics_moderation.sql</code> 脚本，即可开启真实 PV/UV 与点击转化统计。
            </div>
            {ALLOW_LOCAL_DEMO && (
              <button type="button" onClick={() => setDemoMode(true)}>
                预览演示看板
              </button>
            )}
          </div>
        )}

        {/* 顶部 4 张 KPI 概览卡 */}
        <section className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-label">我的名片</div>
            <div className="kpi-value">{cards.length}</div>
            <div className="kpi-sub">已公开 {publishedCount} 张 · 草稿 {Math.max(0, cards.length - publishedCount)} 张</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">近 {days} 日总浏览 (PV)</div>
            <div className="kpi-value">{stats?.summary.pv ?? 0}</div>
            <div className="kpi-sub">{selectedCardId ? '当前筛选单张名片' : '名下全部公开名片汇总'}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">独立访客 (UV)</div>
            <div className="kpi-value">{stats?.summary.uv ?? 0}</div>
            <div className="kpi-sub">匿名隐私去重统计</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">累计互动转化</div>
            <div className="kpi-value">{totalInteractions}</div>
            <div className="kpi-sub">
              复制微信 {stats?.summary.copy_wechat ?? 0} · 外链 {stats?.summary.link_click ?? 0} · 彩蛋{' '}
              {stats?.summary.easter_egg ?? 0}
            </div>
          </div>
        </section>

        {/* 中部：访客趋势图 + 转化/设备明细 */}
        <section className="dash-analytics-grid">
          <div className="console-panel">
            <div className="panel-head">
              <div>
                <h3>访客趋势看板</h3>
                <p className="panel-sub">实时追踪名片曝光与独立访客变化</p>
              </div>
              <div className="panel-controls">
                <select
                  className="console-select"
                  value={selectedCardId ?? ''}
                  onChange={(e) => setSelectedCardId(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">全部名片汇总</option>
                  {cards.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.profile_json?.name || c.slug}
                    </option>
                  ))}
                </select>
                <div className="seg-group">
                  <button
                    type="button"
                    className={days === 7 ? 'seg-btn active' : 'seg-btn'}
                    onClick={() => setDays(7)}
                  >
                    近 7 天
                  </button>
                  <button
                    type="button"
                    className={days === 30 ? 'seg-btn active' : 'seg-btn'}
                    onClick={() => setDays(30)}
                  >
                    近 30 天
                  </button>
                </div>
              </div>
            </div>
            <TrendChart data={stats?.daily ?? []} />
          </div>

          <div className="console-panel">
            <div className="panel-head">
              <div>
                <h3>互动转化与设备分布</h3>
                <p className="panel-sub">了解访客最感兴趣的联系方式</p>
              </div>
            </div>

            <div className="stat-mini-list">
              <div className="stat-mini-row">
                <span>📱 微信一键复制</span>
                <strong>{stats?.summary.copy_wechat ?? 0}</strong>
              </div>
              <div className="stat-mini-row">
                <span>🔗 社交/官网点击</span>
                <strong>{stats?.summary.link_click ?? 0}</strong>
              </div>
              <div className="stat-mini-row">
                <span>✨ 3D 场景彩蛋触发</span>
                <strong>{stats?.summary.easter_egg ?? 0}</strong>
              </div>
              <div className="stat-mini-row">
                <span>🖼️ 分享海报生成</span>
                <strong>{stats?.summary.poster_download ?? 0}</strong>
              </div>
              <div className="stat-mini-row">
                <span>🚀 点击「做一张同款」</span>
                <strong>{stats?.summary.remake_click ?? 0}</strong>
              </div>
            </div>

            <div className="device-bar-box">
              <div className="device-bar-head">
                <span>访问设备占比</span>
                <span>移动端 {mobilePct}% / 桌面端 {totalDevice > 0 ? 100 - mobilePct : 0}%</span>
              </div>
              <div className="device-bar-track">
                <div className="device-bar-fill" style={{ width: `${mobilePct}%` }} />
              </div>
            </div>

            {(stats?.top_targets.length ?? 0) > 0 && (
              <div className="top-targets-box">
                <div className="tt-title">热门点击排行</div>
                {stats!.top_targets.map((t) => (
                  <div key={t.label} className="tt-row">
                    <span>{t.label}</span>
                    <strong>{t.count} 次</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* 底部：我的全部名片卡片管理 */}
        <section className="console-panel">
          <div className="panel-head">
            <div>
              <h3>我的名片列表</h3>
              <p className="panel-sub">支持随时回到编辑器修改、撤回公开访问或聚焦查看单卡数据</p>
            </div>
            <button type="button" className="primary" onClick={() => go('/editor')}>
              + 创建新名片
            </button>
          </div>

          {loadingCards ? (
            <div className="dash-empty-chart">正在拉取名片列表…</div>
          ) : cards.length === 0 ? (
            <div className="dash-empty-chart">
              还没有保存过名片，点击右上角「+ 新建 3D 名片」开启你的第一座微缩世界吧！
            </div>
          ) : (
            <div className="my-cards-grid">
              {cards.map((card) => {
                const tpl = getTemplateMeta(card.scene_spec?.template)
                const isTakenDown = card.moderation_status === 'taken_down'
                const isFlagged = card.moderation_status === 'flagged'
                const isPublished = card.status === 'published' && !isTakenDown
                return (
                  <div
                    key={card.id}
                    className={selectedCardId === card.id ? 'my-card-item selected' : 'my-card-item'}
                  >
                    <div className="mc-banner" style={{ background: tpl.grad }}>
                      <span className="mc-tpl-pill">
                        {tpl.emoji} {tpl.label}
                      </span>
                      <span
                        className={`console-badge ${
                          isTakenDown ? 'danger' : isFlagged ? 'warn' : isPublished ? 'ok' : 'neutral'
                        }`}
                      >
                        {isTakenDown
                          ? '已下架'
                          : isFlagged
                            ? '审核复核中'
                            : isPublished
                              ? '已发布'
                              : '草稿'}
                      </span>
                    </div>
                    <div className="mc-body">
                      <div className="mc-name">{card.profile_json?.name || '未命名名片'}</div>
                      <div className="mc-title">{card.profile_json?.title || '尚未填写职位'}</div>
                      {isTakenDown && card.moderation_reason && (
                        <div className="mc-mod-warn">下架原因：{card.moderation_reason}</div>
                      )}
                      <div className="mc-meta">
                        <span>👀 {card.view_count ?? 0} 浏览</span>
                        <span>更新于 {new Date(card.updated_at).toLocaleDateString()}</span>
                      </div>
                      <div className="mc-actions">
                        <button type="button" onClick={() => go(`/editor?cardId=${card.id}`)}>
                          继续编辑
                        </button>
                        {isPublished && (
                          <>
                            <button type="button" onClick={() => go(`/card/${card.slug}`)}>
                              打开名片
                            </button>
                            <button type="button" onClick={() => void handleCopyLink(card.slug)}>
                              复制链接
                            </button>
                            <button type="button" onClick={() => void handleUnpublish(card)}>
                              撤回
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => setSelectedCardId(selectedCardId === card.id ? null : card.id)}
                        >
                          {selectedCardId === card.id ? '看汇总' : '看数据'}
                        </button>
                        <button type="button" className="danger-btn" onClick={() => void handleDelete(card)}>
                          删除
                        </button>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
