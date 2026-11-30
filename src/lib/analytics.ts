import { cloud } from './cloud'

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = cloud.database as unknown as { rpc: (fn: string, args?: any) => any }

export type CardEventType =
  | 'page_view'
  | 'copy_wechat'
  | 'link_click'
  | 'easter_egg'
  | 'poster_download'
  | 'remake_click'

export interface CardStatsSummary {
  pv: number
  uv: number
  copy_wechat: number
  link_click: number
  easter_egg: number
  poster_download: number
  remake_click: number
}

export interface DailyStatPoint {
  date: string
  pv: number
  uv: number
  interactions: number
}

export interface CardStatsResponse {
  summary: CardStatsSummary
  daily: DailyStatPoint[]
  top_targets: { label: string; count: number }[]
  devices: { mobile: number; desktop: number }
}

const VISITOR_SALT_KEY = 'card-visitor-salt-v1'

/** 隐私友好的匿名日活指纹：本地随机盐 + 当日日期做轻量哈希，不采集 IP/个人隐私 */
export function getAnonymousVisitorHash(): string {
  try {
    let salt = localStorage.getItem(VISITOR_SALT_KEY)
    if (!salt) {
      salt =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`
      localStorage.setItem(VISITOR_SALT_KEY, salt)
    }
    const day = new Date().toISOString().slice(0, 10)
    const raw = `${salt}:${day}`
    let h = 2166136261
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return `v_${(h >>> 0).toString(36)}_${day.replace(/-/g, '')}`
  } catch {
    return `v_anon_${new Date().toISOString().slice(0, 10)}`
  }
}

function detectDeviceType(): 'mobile' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop'
  return /Android|iPhone|iPad|iPod|Mobile|MicroMessenger/i.test(navigator.userAgent) ? 'mobile' : 'desktop'
}

function detectReferrer(): string {
  try {
    if (typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent)) {
      return 'wechat'
    }
    if (typeof document === 'undefined' || !document.referrer) return 'direct'
    const host = new URL(document.referrer).hostname
    return host || 'direct'
  } catch {
    return 'direct'
  }
}

/** 公开名片页静默上报访客事件（演示 slug 不写入数据库；任何网络或未迁移异常绝不阻断页面） */
export async function recordCardEvent(
  slug: string,
  eventType: CardEventType,
  target?: string,
): Promise<void> {
  if (!slug || slug.startsWith('demo-')) return
  try {
    await db.rpc('record_card_event', {
      p_slug: slug,
      p_event_type: eventType,
      p_target: target ?? null,
      p_visitor_hash: getAnonymousVisitorHash(),
      p_referrer: detectReferrer(),
      p_device_type: detectDeviceType(),
    })
  } catch {
    // 静默容错：埋点失败不影响用户正常浏览
  }
}

/** 拉取本人单张或全部名片的统计看板数据 */
export async function fetchCardStats(
  cardId: number | null,
  days: 7 | 30 = 7,
): Promise<{ data: CardStatsResponse | null; schemaReady: boolean }> {
  try {
    const { data, error } = await db.rpc('get_card_stats', {
      p_card_id: cardId,
      p_days: days,
    })
    if (error) {
      return { data: null, schemaReady: false }
    }
    const raw = (data ?? {}) as Partial<CardStatsResponse>
    return {
      schemaReady: true,
      data: {
        summary: {
          pv: raw.summary?.pv ?? 0,
          uv: raw.summary?.uv ?? 0,
          copy_wechat: raw.summary?.copy_wechat ?? 0,
          link_click: raw.summary?.link_click ?? 0,
          easter_egg: raw.summary?.easter_egg ?? 0,
          poster_download: raw.summary?.poster_download ?? 0,
          remake_click: raw.summary?.remake_click ?? 0,
        },
        daily: Array.isArray(raw.daily) ? raw.daily : [],
        top_targets: Array.isArray(raw.top_targets) ? raw.top_targets : [],
        devices: {
          mobile: raw.devices?.mobile ?? 0,
          desktop: raw.devices?.desktop ?? 0,
        },
      },
    }
  } catch {
    return { data: null, schemaReady: false }
  }
}

/** 演示模式样本统计数据（仅在用户主动开启演示预览时展示，不代表真实云端数据） */
export function makeDemoCardStats(days: 7 | 30 = 7): CardStatsResponse {
  const now = new Date()
  const daily: DailyStatPoint[] = []
  let pvTotal = 0
  let uvTotal = 0
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000)
    const label = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const pv = Math.round(18 + Math.sin(i * 0.9) * 11 + (days - i) * 1.4)
    const uv = Math.max(4, Math.round(pv * 0.68))
    const interactions = Math.round(pv * 0.34)
    pvTotal += pv
    uvTotal += uv
    daily.push({ date: label, pv, uv, interactions })
  }
  return {
    summary: {
      pv: pvTotal,
      uv: Math.round(uvTotal * 0.82),
      copy_wechat: Math.round(pvTotal * 0.16),
      link_click: Math.round(pvTotal * 0.12),
      easter_egg: Math.round(pvTotal * 0.24),
      poster_download: Math.round(pvTotal * 0.06),
      remake_click: Math.round(pvTotal * 0.09),
    },
    daily,
    top_targets: [
      { label: '微信 · 复制', count: Math.round(pvTotal * 0.16) },
      { label: '作品集官网', count: Math.round(pvTotal * 0.08) },
      { label: '小红书主页', count: Math.round(pvTotal * 0.05) },
      { label: '圣诞树彩蛋', count: Math.round(pvTotal * 0.14) },
    ],
    devices: {
      mobile: Math.round(pvTotal * 0.74),
      desktop: Math.round(pvTotal * 0.26),
    },
  }
}
