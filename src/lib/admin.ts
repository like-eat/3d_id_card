import { cloud } from './cloud'
import type { CardRow } from './db'
import type { UserProfile } from './auth'
import type { ReportReason } from './moderation'

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = cloud.database as unknown as { from: (table: string) => any; rpc: (fn: string, args?: any) => any }

export interface AdminOverviewData {
  kpi: {
    total_users: number
    banned_users: number
    total_cards: number
    published_cards: number
    flagged_cards: number
    taken_down_cards: number
    pending_reports: number
    period_pv: number
    period_uv: number
  }
  daily: { date: string; pv: number; uv: number; new_cards: number }[]
  templates: { template: string; count: number }[]
}

export interface AdminReportRow {
  id: number
  card_id: number
  slug: string
  reason: ReportReason
  detail: string | null
  reporter_hash: string
  status: 'pending' | 'resolved_takedown' | 'dismissed'
  handled_by: string | null
  handle_note: string | null
  created_at: string
  handled_at: string | null
}

export interface BlockedKeywordRow {
  id: number
  keyword: string
  category: 'word' | 'domain'
  severity: 'block' | 'flag'
  enabled: boolean
  created_at: string
}

export interface AuditLogRow {
  id: number
  admin_id: string
  admin_email: string | null
  action: string
  target_type: string
  target_id: string
  reason: string | null
  metadata: Record<string, unknown> | null
  created_at: string
}

export async function fetchAdminOverview(days = 14): Promise<AdminOverviewData> {
  const { data, error } = await db.rpc('get_admin_overview', { p_days: days })
  if (error) throw error
  return data as AdminOverviewData
}

export async function listAdminCards(): Promise<CardRow[]> {
  const { data, error } = await db.from('cards')
    .select('*')
    .order('updated_at', { ascending: false })
    .limit(120)
  if (error) throw error
  return (data ?? []) as CardRow[]
}

export async function adminModerateCard(
  cardId: number,
  action: 'takedown' | 'restore' | 'approve' | 'flag',
  reason?: string,
): Promise<void> {
  const { error } = await db.rpc('admin_moderate_card', {
    p_card_id: cardId,
    p_action: action,
    p_reason: reason ?? null,
  })
  if (error) throw error
}

export async function listAdminUsers(): Promise<UserProfile[]> {
  const { data, error } = await db.from('user_profiles')
    .select('*')
    .order('last_seen_at', { ascending: false })
    .limit(150)
  if (error) throw error
  return (data ?? []) as UserProfile[]
}

export async function adminSetUserStatus(
  userId: string,
  status: 'active' | 'banned',
  reason?: string,
): Promise<void> {
  const { error } = await db.rpc('admin_set_user_status', {
    p_user_id: userId,
    p_status: status,
    p_reason: reason ?? null,
  })
  if (error) throw error
}

export async function listAdminReports(): Promise<AdminReportRow[]> {
  const { data, error } = await db.from('card_reports')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(120)
  if (error) throw error
  return (data ?? []) as AdminReportRow[]
}

export async function adminHandleReport(
  reportId: number,
  decision: 'resolved_takedown' | 'dismissed',
  note?: string,
  takedownCard = false,
): Promise<void> {
  const { error } = await db.rpc('admin_handle_report', {
    p_report_id: reportId,
    p_decision: decision,
    p_note: note ?? null,
    p_takedown_card: takedownCard,
  })
  if (error) throw error
}

export async function listBlockedKeywords(): Promise<BlockedKeywordRow[]> {
  const { data, error } = await db.from('blocked_keywords')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) throw error
  return (data ?? []) as BlockedKeywordRow[]
}

export async function addBlockedKeyword(payload: {
  keyword: string
  category: 'word' | 'domain'
  severity: 'block' | 'flag'
}): Promise<BlockedKeywordRow> {
  const { data, error } = await db.from('blocked_keywords')
    .insert({
      keyword: payload.keyword.trim(),
      category: payload.category,
      severity: payload.severity,
      enabled: true,
    })
    .select()
  if (error) throw error
  return (data as BlockedKeywordRow[])[0]
}

export async function toggleBlockedKeyword(id: number, enabled: boolean): Promise<void> {
  const { error } = await db.from('blocked_keywords').update({ enabled }).eq('id', id)
  if (error) throw error
}

export async function deleteBlockedKeyword(id: number): Promise<void> {
  const { error } = await db.from('blocked_keywords').delete().eq('id', id)
  if (error) throw error
}

export async function listAuditLogs(): Promise<AuditLogRow[]> {
  const { data, error } = await db.from('admin_audit_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw error
  return (data ?? []) as AuditLogRow[]
}

/* ---------------- 仅用于「演示沙盒预览」的本地样本数据（绝不写入真实数据库） ---------------- */

export function makeDemoAdminBundle(): {
  overview: AdminOverviewData
  cards: CardRow[]
  users: UserProfile[]
  reports: AdminReportRow[]
  keywords: BlockedKeywordRow[]
  logs: AuditLogRow[]
} {
  const now = new Date()
  const daily = Array.from({ length: 14 }, (_, idx) => {
    const d = new Date(now.getTime() - (13 - idx) * 86400000)
    const label = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const pv = Math.round(95 + idx * 18 + Math.sin(idx) * 24)
    return { date: label, pv, uv: Math.round(pv * 0.64), new_cards: Math.round(4 + (idx % 5) * 2) }
  })
  const periodPv = daily.reduce((s, d) => s + d.pv, 0)
  const periodUv = Math.round(daily.reduce((s, d) => s + d.uv, 0) * 0.78)
  const iso = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3600000).toISOString()

  const cards: CardRow[] = [
    {
      id: 101,
      owner_id: 'u-demo-1',
      owner_name: '林夕',
      slug: 'demo-christmas',
      profile_json: { name: '林夕', title: '独立产品设计师', bio: '圣诞奇境微缩名片主理人', mbti: 'ENFP', links: [{ type: 'wechat', label: '微信', url: 'linxi_design' }], photoCount: 0 },
      scene_spec: { template: 'christmas_village' } as CardRow['scene_spec'],
      published_profile: { name: '林夕', title: '独立产品设计师', bio: '圣诞奇境微缩名片主理人', mbti: 'ENFP', links: [{ type: 'wechat', label: '微信', url: 'linxi_design' }], photoCount: 0 },
      published_spec: { template: 'christmas_village' } as CardRow['published_spec'],
      status: 'published',
      published_at: iso(3),
      created_at: iso(18),
      updated_at: iso(2),
      moderation_status: 'clean',
      moderation_reason: null,
      report_count: 0,
      view_count: 428,
    },
    {
      id: 102,
      owner_id: 'u-demo-2',
      owner_name: '日结兼职推广',
      slug: 'spam-test-882',
      profile_json: { name: '高薪日结兼职', title: '扫码进群领福利', bio: '日入过千，私聊微信领任务', links: [{ type: 'website', label: '入口', url: 'https://bit.ly/spam-demo' }], photoCount: 0 },
      scene_spec: { template: 'city' } as CardRow['scene_spec'],
      published_profile: { name: '高薪日结兼职', title: '扫码进群领福利', bio: '日入过千，私聊微信领任务', links: [{ type: 'website', label: '入口', url: 'https://bit.ly/spam-demo' }], photoCount: 0 },
      published_spec: { template: 'city' } as CardRow['published_spec'],
      status: 'published',
      published_at: iso(5),
      created_at: iso(6),
      updated_at: iso(5),
      moderation_status: 'flagged',
      moderation_reason: '累计收到 3 条访客举报，自动进入待审队列',
      report_count: 3,
      view_count: 54,
    },
    {
      id: 103,
      owner_id: 'u-demo-3',
      owner_name: '陈默',
      slug: 'demo-snow',
      profile_json: { name: '陈默', title: '建筑空间主理人', bio: '雪山木屋微缩名片', mbti: 'INFJ', links: [], photoCount: 0 },
      scene_spec: { template: 'snow_cabin' } as CardRow['scene_spec'],
      published_profile: { name: '陈默', title: '建筑空间主理人', bio: '雪山木屋微缩名片', mbti: 'INFJ', links: [], photoCount: 0 },
      published_spec: { template: 'snow_cabin' } as CardRow['published_spec'],
      status: 'published',
      published_at: iso(28),
      created_at: iso(40),
      updated_at: iso(26),
      moderation_status: 'clean',
      moderation_reason: null,
      report_count: 0,
      view_count: 312,
    },
    {
      id: 104,
      owner_id: 'u-demo-4',
      owner_name: '违规外链测试',
      slug: 'banned-card-01',
      profile_json: { name: '特惠通道', title: '点击直达', bio: '外链引流示例', links: [], photoCount: 0 },
      scene_spec: { template: 'coast' } as CardRow['scene_spec'],
      published_profile: null,
      published_spec: null,
      status: 'published',
      published_at: iso(52),
      created_at: iso(54),
      updated_at: iso(48),
      moderation_status: 'taken_down',
      moderation_reason: '包含疑似灰产引流链接，经核实下架',
      report_count: 5,
      view_count: 19,
    },
  ]

  const users: UserProfile[] = [
    { user_id: 'u-demo-admin', email: 'admin@3dcard.studio', display_name: '系统管理员', role: 'admin', status: 'active', ban_reason: null, banned_at: null, last_seen_at: iso(0.1), created_at: iso(720) },
    { user_id: 'u-demo-1', email: 'linxi@example.com', display_name: '林夕', role: 'user', status: 'active', ban_reason: null, banned_at: null, last_seen_at: iso(1.5), created_at: iso(120) },
    { user_id: 'u-demo-3', email: 'chenmo@atelier.cn', display_name: '陈默', role: 'user', status: 'active', ban_reason: null, banned_at: null, last_seen_at: iso(8), created_at: iso(240) },
    { user_id: 'u-demo-2', email: 'spammer882@temp.mail', display_name: '日结兼职推广', role: 'user', status: 'active', ban_reason: null, banned_at: null, last_seen_at: iso(5), created_at: iso(7) },
    { user_id: 'u-demo-4', email: 'badlink@example.org', display_name: '违规外链测试', role: 'user', status: 'banned', ban_reason: '多次发布违规引流外链', banned_at: iso(48), last_seen_at: iso(49), created_at: iso(60) },
  ]

  const reports: AdminReportRow[] = [
    { id: 301, card_id: 102, slug: 'spam-test-882', reason: 'spam', detail: '卡片内容引导扫码进兼职刷单群', reporter_hash: 'v_r9a2', status: 'pending', handled_by: null, handle_note: null, created_at: iso(1.2), handled_at: null },
    { id: 302, card_id: 102, slug: 'spam-test-882', reason: 'fraud', detail: '附带不明短链，疑似诈骗引流', reporter_hash: 'v_k1m7', status: 'pending', handled_by: null, handle_note: null, created_at: iso(2.4), handled_at: null },
    { id: 303, card_id: 104, slug: 'banned-card-01', reason: 'illegal', detail: '违规导流页面', reporter_hash: 'v_q8p3', status: 'resolved_takedown', handled_by: 'u-demo-admin', handle_note: '核实违规，已一键下架并封禁账号', created_at: iso(50), handled_at: iso(48) },
  ]

  const keywords: BlockedKeywordRow[] = [
    { id: 1, keyword: '兼职刷单', category: 'word', severity: 'block', enabled: true, created_at: iso(200) },
    { id: 2, keyword: '网络赌博', category: 'word', severity: 'block', enabled: true, created_at: iso(200) },
    { id: 3, keyword: '高利贷', category: 'word', severity: 'flag', enabled: true, created_at: iso(180) },
    { id: 4, keyword: '代开发票', category: 'word', severity: 'flag', enabled: true, created_at: iso(120) },
    { id: 5, keyword: 'bit.ly/spam-demo', category: 'domain', severity: 'block', enabled: true, created_at: iso(90) },
  ]

  const logs: AuditLogRow[] = [
    { id: 501, admin_id: 'u-demo-admin', admin_email: 'admin@3dcard.studio', action: 'takedown_card', target_type: 'card', target_id: '104', reason: '包含疑似灰产引流链接，经核实下架', metadata: null, created_at: iso(48) },
    { id: 502, admin_id: 'u-demo-admin', admin_email: 'admin@3dcard.studio', action: 'ban_user', target_type: 'user', target_id: 'u-demo-4', reason: '多次发布违规引流外链', metadata: null, created_at: iso(48) },
  ]

  return {
    overview: {
      kpi: {
        total_users: 128,
        banned_users: 2,
        total_cards: 196,
        published_cards: 142,
        flagged_cards: 1,
        taken_down_cards: 3,
        pending_reports: 2,
        period_pv: periodPv,
        period_uv: periodUv,
      },
      daily,
      templates: [
        { template: 'christmas_village', count: 58 },
        { template: 'snow_cabin', count: 42 },
        { template: 'sakura_garden', count: 36 },
        { template: 'coast', count: 24 },
        { template: 'mountain_forest', count: 21 },
        { template: 'city', count: 15 },
      ],
    },
    cards,
    users,
    reports,
    keywords,
    logs,
  }
}
