import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth, type UserProfile } from '../lib/auth'
import { useHashNavigate } from '../lib/nav'
import type { CardRow } from '../lib/db'
import {
  addBlockedKeyword,
  adminHandleReport,
  adminModerateCard,
  adminSetUserStatus,
  deleteBlockedKeyword,
  fetchAdminOverview,
  listAdminCards,
  listAdminReports,
  listAdminUsers,
  listAuditLogs,
  listBlockedKeywords,
  makeDemoAdminBundle,
  toggleBlockedKeyword,
  type AdminOverviewData,
  type AdminReportRow,
  type AuditLogRow,
  type BlockedKeywordRow,
} from '../lib/admin'
import { REPORT_REASONS } from '../lib/moderation'
import { errorMessage } from '../lib/cloud'
import { templatePresets } from '../contracts/scene-spec'

type AdminNav = 'overview' | 'cards' | 'reports' | 'users' | 'risk'

const ALLOW_LOCAL_DEMO =
  typeof location !== 'undefined' &&
  (location.hostname === 'localhost' || location.hostname === '127.0.0.1')

function readAdminDemoQuery(): boolean {
  if (!ALLOW_LOCAL_DEMO) return false
  const qIdx = location.hash.indexOf('?')
  const hp = new URLSearchParams(qIdx >= 0 ? location.hash.slice(qIdx + 1) : '')
  const sp = new URLSearchParams(location.search)
  return (hp.get('demo') ?? sp.get('demo')) === '1'
}

function formatTime(iso?: string | null) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return iso
  }
}

function templateLabel(id?: string) {
  return templatePresets.find((t) => t.id === id)?.label ?? id ?? '未知'
}

function reasonLabel(code: string) {
  return REPORT_REASONS.find((r) => r.id === code)?.label ?? code
}

function actionLabel(action: string) {
  const map: Record<string, string> = {
    takedown_card: '下架名片',
    restore_card: '恢复名片',
    approve_card: '审核通过',
    flag_card: '标记待审',
    ban_user: '封禁账号',
    unban_user: '解封账号',
    handle_report: '处置举报',
    update_keyword: '更新词库',
  }
  return map[action] ?? action
}

/** 管理员全站流量趋势图 */
function AdminTrendSvg({ data }: { data: { date: string; pv: number; uv: number; new_cards: number }[] }) {
  if (!data.length) return <div className="dash-empty-chart">暂无全站流量数据</div>
  const maxVal = Math.max(5, ...data.map((d) => d.pv))
  const w = 660
  const h = 210
  const padL = 36
  const padR = 16
  const padT = 18
  const padB = 28
  const innerW = w - padL - padR
  const innerH = h - padT - padB
  const stepX = innerW / data.length
  const barW = Math.max(8, Math.min(24, stepX * 0.5))

  const uvLine = data
    .map((d, i) => {
      const cx = padL + i * stepX + stepX / 2
      const cy = padT + innerH - (d.uv / maxVal) * innerH
      return `${cx.toFixed(1)},${cy.toFixed(1)}`
    })
    .join(' ')

  return (
    <div className="svg-chart-wrap">
      <svg viewBox={`0 0 ${w} ${h}`} className="dash-svg-chart" role="img" aria-label="全站访问趋势">
        {[0, 0.5, 1].map((t) => {
          const y = padT + innerH * (1 - t)
          return (
            <g key={t}>
              <line x1={padL} x2={w - padR} y1={y} y2={y} className="chart-grid-line" />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="chart-axis-text">
                {Math.round(maxVal * t)}
              </text>
            </g>
          )
        })}
        {data.map((d, i) => {
          const cx = padL + i * stepX + stepX / 2
          const bh = (d.pv / maxVal) * innerH
          const y = padT + innerH - bh
          const showLabel = i % 2 === 0 || i === data.length - 1
          return (
            <g key={d.date}>
              <rect x={cx - barW / 2} y={y} width={barW} height={Math.max(2, bh)} rx={4} className="chart-bar" />
              {showLabel && (
                <text x={cx} y={h - 6} textAnchor="middle" className="chart-axis-text">
                  {d.date}
                </text>
              )}
            </g>
          )
        })}
        <polyline fill="none" points={uvLine} className="chart-uv-line" />
      </svg>
      <div className="chart-legend">
        <span><i className="leg-dot pv" /> 全站 PV</span>
        <span><i className="leg-dot uv" /> 全站 UV</span>
      </div>
    </div>
  )
}

export function AdminPage() {
  const go = useHashNavigate()
  const { session, profile, isAdmin, profileSchemaReady, loading, sendEmailCode, verifyEmailCode, signOut } = useAuth()
  const [demoMode, setDemoMode] = useState(() => readAdminDemoQuery())
  const [nav, setNav] = useState<AdminNav>('overview')
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [loadErr, setLoadErr] = useState<string | null>(null)

  const [overview, setOverview] = useState<AdminOverviewData | null>(null)
  const [cards, setCards] = useState<CardRow[]>([])
  const [users, setUsers] = useState<UserProfile[]>([])
  const [reports, setReports] = useState<AdminReportRow[]>([])
  const [keywords, setKeywords] = useState<BlockedKeywordRow[]>([])
  const [logs, setLogs] = useState<AuditLogRow[]>([])

  // 筛选与表单状态
  const [cardFilter, setCardFilter] = useState<'all' | 'flagged' | 'published' | 'taken_down'>('all')
  const [cardQuery, setCardQuery] = useState('')
  const [reportFilter, setReportFilter] = useState<'pending' | 'all'>('pending')
  const [userQuery, setUserQuery] = useState('')
  const [newKw, setNewKw] = useState('')
  const [newKwCat, setNewKwCat] = useState<'word' | 'domain'>('word')
  const [newKwSev, setNewKwSev] = useState<'block' | 'flag'>('block')

  // 管理员登录表单
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [authMsg, setAuthMsg] = useState('')
  const [authBusy, setAuthBusy] = useState(false)

  function flash(msg: string) {
    setToast(msg)
    window.setTimeout(() => setToast(null), 2800)
  }

  const loadData = useCallback(async () => {
    if (demoMode) {
      const b = makeDemoAdminBundle()
      setOverview(b.overview)
      setCards(b.cards)
      setUsers(b.users)
      setReports(b.reports)
      setKeywords(b.keywords)
      setLogs(b.logs)
      setLoadErr(null)
      return
    }
    if (!session || !isAdmin) return
    setBusy(true)
    setLoadErr(null)
    try {
      const [ov, cs, us, rs, kws, lgs] = await Promise.all([
        fetchAdminOverview(14),
        listAdminCards(),
        listAdminUsers(),
        listAdminReports(),
        listBlockedKeywords(),
        listAuditLogs(),
      ])
      setOverview(ov)
      setCards(cs)
      setUsers(us)
      setReports(rs)
      setKeywords(kws)
      setLogs(lgs)
    } catch (err) {
      setLoadErr(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }, [demoMode, session, isAdmin])

  useEffect(() => {
    void loadData()
  }, [loadData])

  // 本地演示沙盒审计日志辅助
  function pushDemoAudit(action: string, targetType: string, targetId: string, reason: string) {
    setLogs((prev) => [
      {
        id: Date.now(),
        admin_id: 'u-demo-admin',
        admin_email: 'admin@3dcard.studio',
        action,
        target_type: targetType,
        target_id: targetId,
        reason,
        metadata: null,
        created_at: new Date().toISOString(),
      },
      ...prev,
    ])
  }

  async function onModerateCard(card: CardRow, action: 'takedown' | 'restore' | 'approve') {
    let reason = ''
    if (action === 'takedown') {
      const input = window.prompt('请填写下架原因（将展示给名片作者并记入审计日志）：', '违反社区内容规范')
      if (input === null) return
      reason = input.trim() || '违反社区内容规范'
    }
    if (demoMode) {
      const nextMod = action === 'takedown' ? 'taken_down' : 'clean'
      setCards((list) =>
        list.map((c) =>
          c.id === card.id ? { ...c, moderation_status: nextMod, moderation_reason: reason || null } : c,
        ),
      )
      pushDemoAudit(`${action}_card`, 'card', String(card.id), reason || '审核操作')
      flash(action === 'takedown' ? `演示模式：已下架名片 #${card.id}` : `演示模式：已恢复/通过名片 #${card.id}`)
      return
    }
    try {
      await adminModerateCard(card.id, action, reason)
      flash(action === 'takedown' ? '已一键下架该名片并写入审计日志' : '已更新名片审核状态')
      void loadData()
    } catch (err) {
      flash(`操作失败：${errorMessage(err)}`)
    }
  }

  async function onHandleReport(report: AdminReportRow, decision: 'resolved_takedown' | 'dismissed') {
    const defaultNote = decision === 'resolved_takedown' ? '核实违规，已一键下架名片' : '经核实未违规，驳回举报'
    const note = window.prompt('处理备注（可选，记入审计日志）：', defaultNote)
    if (note === null) return

    if (demoMode) {
      setReports((list) =>
        list.map((r) =>
          r.id === report.id
            ? { ...r, status: decision, handle_note: note || defaultNote, handled_at: new Date().toISOString() }
            : r,
        ),
      )
      if (decision === 'resolved_takedown') {
        setCards((list) =>
          list.map((c) =>
            c.id === report.card_id
              ? { ...c, moderation_status: 'taken_down', moderation_reason: note || defaultNote }
              : c,
          ),
        )
      }
      pushDemoAudit('handle_report', 'report', String(report.id), note || defaultNote)
      flash(decision === 'resolved_takedown' ? '演示模式：已确认违规并下架名片' : '演示模式：已驳回举报')
      return
    }
    try {
      await adminHandleReport(report.id, decision, note || defaultNote, decision === 'resolved_takedown')
      flash(decision === 'resolved_takedown' ? '已核实违规并联动下架名片' : '已驳回该条举报')
      void loadData()
    } catch (err) {
      flash(`处置失败：${errorMessage(err)}`)
    }
  }

  async function onToggleBanUser(u: UserProfile) {
    const nextStatus = u.status === 'banned' ? 'active' : 'banned'
    let reason = ''
    if (nextStatus === 'banned') {
      const input = window.prompt(`确认封禁账号「${u.email || u.user_id}」？请填写封禁原因：`, '多次发布违规内容')
      if (input === null) return
      reason = input.trim() || '违反社区规范'
    }
    if (demoMode) {
      setUsers((list) =>
        list.map((row) =>
          row.user_id === u.user_id
            ? { ...row, status: nextStatus, ban_reason: nextStatus === 'banned' ? reason : null }
            : row,
        ),
      )
      pushDemoAudit(nextStatus === 'banned' ? 'ban_user' : 'unban_user', 'user', u.user_id, reason || '解封恢复')
      flash(nextStatus === 'banned' ? '演示模式：已封禁该账号' : '演示模式：已解封该账号')
      return
    }
    try {
      await adminSetUserStatus(u.user_id, nextStatus, reason)
      flash(nextStatus === 'banned' ? '已封禁该账号并联动隐藏其公开名片' : '已解封该账号')
      void loadData()
    } catch (err) {
      flash(`操作失败：${errorMessage(err)}`)
    }
  }

  async function onAddKeyword() {
    const kw = newKw.trim()
    if (!kw) return
    if (demoMode) {
      setKeywords((prev) => [
        { id: Date.now(), keyword: kw, category: newKwCat, severity: newKwSev, enabled: true, created_at: new Date().toISOString() },
        ...prev,
      ])
      pushDemoAudit('update_keyword', 'keyword', kw, `新增${newKwCat === 'domain' ? '黑名单域名' : '敏感词'}（${newKwSev}）`)
      setNewKw('')
      flash(`演示模式：已添加规则「${kw}」`)
      return
    }
    try {
      await addBlockedKeyword({ keyword: kw, category: newKwCat, severity: newKwSev })
      setNewKw('')
      flash(`已新增风控规则「${kw}」，即刻生效`)
      void loadData()
    } catch (err) {
      flash(`添加失败：${errorMessage(err)}`)
    }
  }

  async function onToggleKeyword(row: BlockedKeywordRow) {
    if (demoMode) {
      setKeywords((prev) => prev.map((k) => (k.id === row.id ? { ...k, enabled: !k.enabled } : k)))
      return
    }
    try {
      await toggleBlockedKeyword(row.id, !row.enabled)
      void loadData()
    } catch (err) {
      flash(`更新失败：${errorMessage(err)}`)
    }
  }

  async function onDeleteKeyword(row: BlockedKeywordRow) {
    if (demoMode) {
      setKeywords((prev) => prev.filter((k) => k.id !== row.id))
      flash(`演示模式：已删除「${row.keyword}」`)
      return
    }
    try {
      await deleteBlockedKeyword(row.id)
      flash(`已删除规则「${row.keyword}」`)
      void loadData()
    } catch (err) {
      flash(`删除失败：${errorMessage(err)}`)
    }
  }

  const filteredCards = useMemo(() => {
    const q = cardQuery.trim().toLowerCase()
    return cards.filter((c) => {
      if (cardFilter === 'flagged' && c.moderation_status !== 'flagged') return false
      if (cardFilter === 'taken_down' && c.moderation_status !== 'taken_down') return false
      if (cardFilter === 'published' && (c.status !== 'published' || c.moderation_status === 'taken_down')) return false
      if (!q) return true
      const hay = `${c.profile_json?.name ?? ''} ${c.profile_json?.title ?? ''} ${c.slug} ${c.owner_name ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [cards, cardFilter, cardQuery])

  const filteredReports = useMemo(
    () => (reportFilter === 'pending' ? reports.filter((r) => r.status === 'pending') : reports),
    [reports, reportFilter],
  )

  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase()
    if (!q) return users
    return users.filter((u) => `${u.email ?? ''} ${u.display_name ?? ''} ${u.user_id}`.toLowerCase().includes(q))
  }, [users, userQuery])

  const pendingReportCount = useMemo(() => reports.filter((r) => r.status === 'pending').length, [reports])
  const flaggedCardCount = useMemo(() => cards.filter((c) => c.moderation_status === 'flagged').length, [cards])

  // 1. 加载态
  if (loading && !demoMode) {
    return (
      <div className="page console-page">
        <div className="loading-screen">正在校验管理员权限…</div>
      </div>
    )
  }

  // 2. 未登录态：管理员登录守卫
  if (!session && !demoMode) {
    return (
      <div className="page console-page">
        <header className="topbar">
          <div className="brand" onClick={() => go('/')}>
            <span className="dot" />
            3D 名片 · 管理员后台
          </div>
          <button type="button" onClick={() => go('/')}>
            返回首页
          </button>
        </header>
        <div className="login-wrap">
          <div className="login-card">
            <h2>管理员登录</h2>
            <p className="desc">后台接口受数据库 RLS `is_admin()` 强保护，仅已授权的管理员账号可访问真实数据。</p>
            <div className="field">
              <label>管理员邮箱</label>
              <input
                type="email"
                value={email}
                placeholder="admin@example.com"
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
              <button
                type="button"
                className="primary"
                disabled={authBusy || !email}
                onClick={async () => {
                  setAuthBusy(true)
                  setAuthMsg('')
                  const r = await sendEmailCode(email)
                  setAuthBusy(false)
                  if (r.ok) {
                    setSent(true)
                    setAuthMsg('验证码已发送，请查收邮件')
                  } else {
                    setAuthMsg(r.message ?? '发送失败')
                  }
                }}
              >
                {authBusy ? '发送中…' : '获取验证码'}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={authBusy || !code}
                onClick={async () => {
                  setAuthBusy(true)
                  setAuthMsg('')
                  const r = await verifyEmailCode(code)
                  setAuthBusy(false)
                  if (!r.ok) setAuthMsg(r.message ?? '验证失败')
                }}
              >
                验证并进入后台
              </button>
            )}
            {ALLOW_LOCAL_DEMO && (
              <button type="button" onClick={() => setDemoMode(true)}>
                预览后台演示沙盒（仅本地可用）→
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  // 3. 已登录但非管理员（或尚未执行 SQL 迁移）
  if (!isAdmin && !demoMode) {
    const curEmail =
      profile?.email || (session as unknown as { user?: { email?: string } })?.user?.email || 'your-email@example.com'
    const grantSql = `UPDATE user_profiles SET role = 'admin' WHERE email = '${curEmail}';`
    return (
      <div className="page console-page">
        <header className="topbar">
          <div className="brand" onClick={() => go('/')}>
            <span className="dot" />
            3D 名片 · 管理员后台
          </div>
          <div className="topbar-actions">
            <button type="button" onClick={() => go('/dashboard')}>
              个人名片中心
            </button>
            <button type="button" onClick={() => go('/')}>
              返回首页
            </button>
          </div>
        </header>
        <div className="login-wrap">
          <div className="login-card" style={{ maxWidth: 520 }}>
            <h2>{profileSchemaReady ? '当前账号无管理员权限' : '云端数据库尚未完成 001 迁移'}</h2>
            <p className="desc">
              {profileSchemaReady
                ? `当前登录账号（${curEmail}）角色为普通用户。如需授权首位管理员，请在云端 PostgreSQL 控制台执行下方 SQL：`
                : '请先在云端 PostgreSQL 控制台执行项目根目录的 sql/001_admin_analytics_moderation.sql 脚本，再执行下方授权语句：'}
            </p>
            <pre className="sql-snippet">{grantSql}</pre>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="primary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(grantSql)
                    flash('授权 SQL 已复制')
                  } catch {
                    flash('请手动复制上方 SQL')
                  }
                }}
              >
                复制授权 SQL
              </button>
              {ALLOW_LOCAL_DEMO && (
                <button type="button" onClick={() => setDemoMode(true)}>
                  先预览后台演示沙盒
                </button>
              )}
              <button type="button" onClick={() => go('/dashboard')}>
                去个人中心
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const totalTplCards = Math.max(1, (overview?.templates ?? []).reduce((s, t) => s + t.count, 0))

  return (
    <div className="page console-page admin-page">
      {toast && <div className="toast">{toast}</div>}
      <header className="topbar">
        <div className="brand" onClick={() => go('/')}>
          <span className="dot" />
          3D 名片 · 管理与风控后台
        </div>
        <div className="topbar-actions">
          {demoMode && <span className="console-badge warn">演示沙盒模式（操作仅本地生效）</span>}
          <button type="button" onClick={() => void loadData()} disabled={busy}>
            {busy ? '刷新中…' : '刷新数据'}
          </button>
          <button type="button" onClick={() => go(demoMode ? '/dashboard?demo=1' : '/dashboard')}>
            个人中心
          </button>
          <button type="button" onClick={() => go('/')}>
            返回前台
          </button>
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

      <div className="admin-layout">
        <aside className="admin-sidebar">
          <div className="admin-nav-label">运营与安全管理</div>
          <button
            type="button"
            className={nav === 'overview' ? 'admin-nav-btn active' : 'admin-nav-btn'}
            onClick={() => setNav('overview')}
          >
            <span>📊 运营大盘</span>
          </button>
          <button
            type="button"
            className={nav === 'cards' ? 'admin-nav-btn active' : 'admin-nav-btn'}
            onClick={() => setNav('cards')}
          >
            <span>🃏 名片审核管理</span>
            {flaggedCardCount > 0 && <em className="nav-badge warn">{flaggedCardCount}</em>}
          </button>
          <button
            type="button"
            className={nav === 'reports' ? 'admin-nav-btn active' : 'admin-nav-btn'}
            onClick={() => setNav('reports')}
          >
            <span>🚨 举报工单池</span>
            {pendingReportCount > 0 && <em className="nav-badge danger">{pendingReportCount}</em>}
          </button>
          <button
            type="button"
            className={nav === 'users' ? 'admin-nav-btn active' : 'admin-nav-btn'}
            onClick={() => setNav('users')}
          >
            <span>👥 用户与封禁</span>
          </button>
          <button
            type="button"
            className={nav === 'risk' ? 'admin-nav-btn active' : 'admin-nav-btn'}
            onClick={() => setNav('risk')}
          >
            <span>🛡️ 敏感词库 & 审计</span>
          </button>
        </aside>

        <main className="admin-main">
          {loadErr && <div className="notice error" style={{ marginBottom: 14 }}>加载失败：{loadErr}</div>}

          {/* 1. 运营大盘 */}
          {nav === 'overview' && overview && (
            <div className="admin-section-stack">
              <div className="kpi-grid admin-kpi-grid">
                <div className="kpi-card">
                  <div className="kpi-label">总注册用户</div>
                  <div className="kpi-value">{overview.kpi.total_users}</div>
                  <div className="kpi-sub">已封禁 {overview.kpi.banned_users} 人</div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">公开运行名片</div>
                  <div className="kpi-value">{overview.kpi.published_cards}</div>
                  <div className="kpi-sub">全库共 {overview.kpi.total_cards} 张（已下架 {overview.kpi.taken_down_cards}）</div>
                </div>
                <div className="kpi-card highlight-warn">
                  <div className="kpi-label">待复核 / 举报工单</div>
                  <div className="kpi-value">{overview.kpi.flagged_cards + overview.kpi.pending_reports}</div>
                  <div className="kpi-sub">
                    标红名片 {overview.kpi.flagged_cards} · 待办举报 {overview.kpi.pending_reports}
                  </div>
                </div>
                <div className="kpi-card">
                  <div className="kpi-label">近 14 日全站流量</div>
                  <div className="kpi-value">{overview.kpi.period_pv}</div>
                  <div className="kpi-sub">独立访客 UV：{overview.kpi.period_uv}</div>
                </div>
              </div>

              <div className="dash-analytics-grid">
                <div className="console-panel">
                  <div className="panel-head">
                    <div>
                      <h3>近 14 日全站访问趋势</h3>
                      <p className="panel-sub">汇总所有公开 3D 名片的每日 PV 与 UV</p>
                    </div>
                  </div>
                  <AdminTrendSvg data={overview.daily} />
                </div>

                <div className="console-panel">
                  <div className="panel-head">
                    <div>
                      <h3>3D 模板热门度分布</h3>
                      <p className="panel-sub">按创建名片数排序</p>
                    </div>
                  </div>
                  <div className="tpl-rank-list">
                    {overview.templates.map((t) => {
                      const pct = Math.round((t.count / totalTplCards) * 100)
                      return (
                        <div key={t.template} className="tpl-rank-row">
                          <div className="tr-head">
                            <span>{templateLabel(t.template)}</span>
                            <span>{t.count} 张（{pct}%）</span>
                          </div>
                          <div className="device-bar-track">
                            <div className="device-bar-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 2. 名片审核与一键下架 */}
          {nav === 'cards' && (
            <div className="console-panel">
              <div className="panel-head">
                <div>
                  <h3>名片内容审核与管理</h3>
                  <p className="panel-sub">支持检索任意名片快照、一键下架违规内容或恢复上线</p>
                </div>
                <div className="panel-controls">
                  <input
                    className="console-search"
                    value={cardQuery}
                    placeholder="搜索姓名 / 职位 / slug…"
                    onChange={(e) => setCardQuery(e.target.value)}
                  />
                  <div className="seg-group">
                    {(
                      [
                        ['all', '全部'],
                        ['flagged', '待复核'],
                        ['published', '在线中'],
                        ['taken_down', '已下架'],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        className={cardFilter === k ? 'seg-btn active' : 'seg-btn'}
                        onClick={() => setCardFilter(k)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>名片信息</th>
                      <th>模板</th>
                      <th>数据</th>
                      <th>审核状态</th>
                      <th>更新时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCards.map((c) => {
                      const mod = c.moderation_status ?? 'clean'
                      return (
                        <tr key={c.id}>
                          <td>
                            <div className="tbl-main">{c.profile_json?.name || '未命名'}</div>
                            <div className="tbl-sub">
                              {c.profile_json?.title || '—'} · <code>{c.slug}</code>
                            </div>
                            {c.moderation_reason && <div className="tbl-warn">原因：{c.moderation_reason}</div>}
                          </td>
                          <td>{templateLabel(c.scene_spec?.template)}</td>
                          <td>
                            <div>👀 {c.view_count ?? 0}</div>
                            {(c.report_count ?? 0) > 0 && <div className="tbl-warn">🚨 {c.report_count} 举报</div>}
                          </td>
                          <td>
                            <span
                              className={`console-badge ${
                                mod === 'taken_down' ? 'danger' : mod === 'flagged' ? 'warn' : 'ok'
                              }`}
                            >
                              {mod === 'taken_down' ? '已下架' : mod === 'flagged' ? '待复核' : '正常'}
                            </span>
                          </td>
                          <td className="tbl-time">{formatTime(c.updated_at)}</td>
                          <td>
                            <div className="tbl-actions">
                              {c.status === 'published' && mod !== 'taken_down' && (
                                <button type="button" onClick={() => go(`/card/${c.slug}`)}>
                                  预览
                                </button>
                              )}
                              {mod !== 'taken_down' ? (
                                <button
                                  type="button"
                                  className="danger-btn"
                                  onClick={() => void onModerateCard(c, 'takedown')}
                                >
                                  一键下架
                                </button>
                              ) : (
                                <button type="button" onClick={() => void onModerateCard(c, 'restore')}>
                                  恢复上线
                                </button>
                              )}
                              {mod === 'flagged' && (
                                <button type="button" onClick={() => void onModerateCard(c, 'approve')}>
                                  标为正常
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                    {filteredCards.length === 0 && (
                      <tr>
                        <td colSpan={6} className="tbl-empty">
                          暂无符合条件的名片记录
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 3. 举报工单池 */}
          {nav === 'reports' && (
            <div className="console-panel">
              <div className="panel-head">
                <div>
                  <h3>公开页违规举报工单池</h3>
                  <p className="panel-sub">单卡累计 3 条待处理举报将自动标红，支持核实后一键联动下架</p>
                </div>
                <div className="seg-group">
                  <button
                    type="button"
                    className={reportFilter === 'pending' ? 'seg-btn active' : 'seg-btn'}
                    onClick={() => setReportFilter('pending')}
                  >
                    待处理 ({pendingReportCount})
                  </button>
                  <button
                    type="button"
                    className={reportFilter === 'all' ? 'seg-btn active' : 'seg-btn'}
                    onClick={() => setReportFilter('all')}
                  >
                    全部记录
                  </button>
                </div>
              </div>

              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>举报理由与详情</th>
                      <th>关联名片</th>
                      <th>状态</th>
                      <th>提交时间</th>
                      <th>处置操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredReports.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <div className="tbl-main">{reasonLabel(r.reason)}</div>
                          <div className="tbl-sub">{r.detail || '（举报人未填写补充说明）'}</div>
                          {r.handle_note && <div className="tbl-sub">处理备注：{r.handle_note}</div>}
                        </td>
                        <td>
                          <code>{r.slug}</code>
                          <div className="tbl-sub">Card #{r.card_id}</div>
                        </td>
                        <td>
                          <span
                            className={`console-badge ${
                              r.status === 'pending'
                                ? 'warn'
                                : r.status === 'resolved_takedown'
                                  ? 'danger'
                                  : 'neutral'
                            }`}
                          >
                            {r.status === 'pending'
                              ? '待处理'
                              : r.status === 'resolved_takedown'
                                ? '已核实下架'
                                : '已驳回'}
                          </span>
                        </td>
                        <td className="tbl-time">{formatTime(r.created_at)}</td>
                        <td>
                          {r.status === 'pending' ? (
                            <div className="tbl-actions">
                              <button
                                type="button"
                                className="danger-btn"
                                onClick={() => void onHandleReport(r, 'resolved_takedown')}
                              >
                                核实并下架
                              </button>
                              <button type="button" onClick={() => void onHandleReport(r, 'dismissed')}>
                                驳回
                              </button>
                            </div>
                          ) : (
                            <span className="tbl-sub">已归档</span>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filteredReports.length === 0 && (
                      <tr>
                        <td colSpan={5} className="tbl-empty">
                          🎉 当前没有待处理的违规举报
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 4. 用户管理与封禁 */}
          {nav === 'users' && (
            <div className="console-panel">
              <div className="panel-head">
                <div>
                  <h3>注册用户管理与封禁控制</h3>
                  <p className="panel-sub">封禁账号后将同步限制其发布权限，并自动隐藏该账号下所有公开名片</p>
                </div>
                <input
                  className="console-search"
                  value={userQuery}
                  placeholder="搜索邮箱 / 昵称…"
                  onChange={(e) => setUserQuery(e.target.value)}
                />
              </div>

              <div className="table-scroll">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>用户账号</th>
                      <th>角色</th>
                      <th>状态</th>
                      <th>最近活跃</th>
                      <th>管理操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((u) => (
                      <tr key={u.user_id}>
                        <td>
                          <div className="tbl-main">{u.display_name || '未设置昵称'}</div>
                          <div className="tbl-sub">{u.email || u.user_id}</div>
                          {u.ban_reason && <div className="tbl-warn">封禁原因：{u.ban_reason}</div>}
                        </td>
                        <td>
                          <span className={`console-badge ${u.role === 'admin' ? 'ok' : 'neutral'}`}>
                            {u.role === 'admin' ? '管理员' : '普通用户'}
                          </span>
                        </td>
                        <td>
                          <span className={`console-badge ${u.status === 'banned' ? 'danger' : 'ok'}`}>
                            {u.status === 'banned' ? '已封禁' : '正常'}
                          </span>
                        </td>
                        <td className="tbl-time">{formatTime(u.last_seen_at)}</td>
                        <td>
                          {u.role === 'admin' ? (
                            <span className="tbl-sub">管理员保护</span>
                          ) : (
                            <button
                              type="button"
                              className={u.status === 'banned' ? '' : 'danger-btn'}
                              onClick={() => void onToggleBanUser(u)}
                            >
                              {u.status === 'banned' ? '解封恢复' : '封禁账号'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filteredUsers.length === 0 && (
                      <tr>
                        <td colSpan={5} className="tbl-empty">
                          暂无匹配用户
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 5. 敏感词热配置 + 审计日志 */}
          {nav === 'risk' && (
            <div className="admin-section-stack">
              <div className="console-panel">
                <div className="panel-head">
                  <div>
                    <h3>敏感词 & 违规域名热配置</h3>
                    <p className="panel-sub">规则实时入库生效，用户发布名片时在服务端自动扫描拦截</p>
                  </div>
                </div>

                <div className="kw-add-row">
                  <input
                    value={newKw}
                    placeholder="输入违禁关键词或黑名单域名（如 spam.xyz）"
                    onChange={(e) => setNewKw(e.target.value)}
                  />
                  <select
                    className="console-select"
                    value={newKwCat}
                    onChange={(e) => setNewKwCat(e.target.value as 'word' | 'domain')}
                  >
                    <option value="word">文本敏感词</option>
                    <option value="domain">违规域名</option>
                  </select>
                  <select
                    className="console-select"
                    value={newKwSev}
                    onChange={(e) => setNewKwSev(e.target.value as 'block' | 'flag')}
                  >
                    <option value="block">直接拦截发布</option>
                    <option value="flag">放行并标红复核</option>
                  </select>
                  <button type="button" className="primary" onClick={() => void onAddKeyword()}>
                    + 新增规则
                  </button>
                </div>

                <div className="kw-chip-grid">
                  {keywords.map((k) => (
                    <div key={k.id} className={k.enabled ? 'kw-row' : 'kw-row muted'}>
                      <div className="kw-left">
                        <strong>{k.keyword}</strong>
                        <span className="console-badge neutral">{k.category === 'domain' ? '域名' : '词汇'}</span>
                        <span className={`console-badge ${k.severity === 'block' ? 'danger' : 'warn'}`}>
                          {k.severity === 'block' ? '直接拦截' : '标红复核'}
                        </span>
                      </div>
                      <div className="tbl-actions">
                        <button type="button" onClick={() => void onToggleKeyword(k)}>
                          {k.enabled ? '停用' : '启用'}
                        </button>
                        <button type="button" className="danger-btn" onClick={() => void onDeleteKeyword(k)}>
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="console-panel">
                <div className="panel-head">
                  <div>
                    <h3>不可篡改管理员审计日志</h3>
                    <p className="panel-sub">记录每一次下架、封禁、举报处置与词库变更操作</p>
                  </div>
                </div>
                <div className="table-scroll">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>管理员</th>
                        <th>动作</th>
                        <th>目标</th>
                        <th>原因 / 备注</th>
                      </tr>
                    </thead>
                    <tbody>
                      {logs.map((l) => (
                        <tr key={l.id}>
                          <td className="tbl-time">{formatTime(l.created_at)}</td>
                          <td>{l.admin_email || l.admin_id}</td>
                          <td>
                            <span className="console-badge neutral">{actionLabel(l.action)}</span>
                          </td>
                          <td>
                            <code>
                              {l.target_type}:{l.target_id}
                            </code>
                          </td>
                          <td className="tbl-sub">{l.reason || '—'}</td>
                        </tr>
                      ))}
                      {logs.length === 0 && (
                        <tr>
                          <td colSpan={5} className="tbl-empty">
                            暂无审计日志
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
