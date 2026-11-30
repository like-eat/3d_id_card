import { cloud } from './cloud'
import { getAnonymousVisitorHash } from './analytics'

/* eslint-disable @typescript-eslint/no-explicit-any */
const db = cloud.database as unknown as { rpc: (fn: string, args?: any) => any }

export type ReportReason = 'spam' | 'adult' | 'fraud' | 'harassment' | 'illegal' | 'other'

export const REPORT_REASONS: { id: ReportReason; label: string; desc: string }[] = [
  { id: 'spam', label: '垃圾广告 / 刷屏引流', desc: '推广违规兼职、刷单或诱导加群' },
  { id: 'fraud', label: '欺诈 / 钓鱼外链', desc: '包含仿冒链接、诈骗联系方式' },
  { id: 'adult', label: '色情低俗内容', desc: '文字或上传照片存在低俗不良内容' },
  { id: 'illegal', label: '违法违规信息', desc: '涉赌、涉假证或其他违法内容' },
  { id: 'harassment', label: '侵权 / 冒充他人', desc: '盗用他人照片、姓名或恶意骚扰' },
  { id: 'other', label: '其他社区违规', desc: '请在补充说明中简述具体问题' },
]

export interface ModerationCheckResult {
  passed: boolean
  action: 'clean' | 'flag' | 'block'
  reason: string | null
  fromFallback?: boolean
}

/** 本地兜底基础敏感词（仅在云端 001 SQL 尚未执行时生效；迁移后以云端热配置词库为准） */
const LOCAL_FALLBACK_BLOCK_WORDS = ['兼职刷单', '网络赌博', '办假证', '裸聊', '色情网站']

export async function checkContentModeration(
  texts: string[],
  urls: string[],
): Promise<ModerationCheckResult> {
  const cleanTexts = texts.map((t) => t.trim()).filter(Boolean)
  const cleanUrls = urls.map((u) => u.trim()).filter(Boolean)

  try {
    const { data, error } = await db.rpc('check_content_moderation', {
      p_texts: cleanTexts,
      p_urls: cleanUrls,
    })
    if (!error && data) {
      const r = data as ModerationCheckResult
      return {
        passed: Boolean(r.passed),
        action: r.action ?? 'clean',
        reason: r.reason ?? null,
      }
    }
  } catch {
    // fallback to local check when RPC is not deployed yet
  }

  const joined = cleanTexts.join(' ').toLowerCase()
  const hit = LOCAL_FALLBACK_BLOCK_WORDS.find((w) => joined.includes(w.toLowerCase()))
  if (hit) {
    return {
      passed: false,
      action: 'block',
      reason: '内容包含违规敏感词，请修改后再发布',
      fromFallback: true,
    }
  }
  return { passed: true, action: 'clean', reason: null, fromFallback: true }
}

const LOCAL_REPORT_DEDUP_PREFIX = 'card-reported-'

export async function submitCardReport(
  slug: string,
  reason: ReportReason,
  detail: string,
): Promise<{ ok: boolean; message: string }> {
  if (!slug || slug.startsWith('demo-')) {
    return { ok: true, message: '演示名片无需真实入库，正式公开名片提交后将进入 /admin 举报工单池' }
  }
  try {
    const dedupKey = `${LOCAL_REPORT_DEDUP_PREFIX}${slug}`
    const prevTs = Number(localStorage.getItem(dedupKey) || 0)
    if (prevTs && Date.now() - prevTs < 24 * 3600 * 1000) {
      return { ok: false, message: '你今天已经举报过该名片，管理员正在核实中' }
    }
    const { data, error } = await db.rpc('submit_card_report', {
      p_slug: slug,
      p_reason: reason,
      p_detail: detail.trim().slice(0, 300) || null,
      p_reporter_hash: getAnonymousVisitorHash(),
    })
    if (error) {
      return { ok: false, message: '举报服务尚未完成数据库迁移，请联系管理员执行 001 SQL 脚本' }
    }
    const res = (data ?? {}) as { ok?: boolean; message?: string }
    if (res.ok) {
      try {
        localStorage.setItem(dedupKey, String(Date.now()))
      } catch {
        // ignore
      }
    }
    return {
      ok: Boolean(res.ok),
      message: res.message || (res.ok ? '举报已收到，感谢共建安全社区' : '提交失败，请稍后重试'),
    }
  } catch {
    return { ok: false, message: '网络异常，举报提交失败，请稍后再试' }
  }
}
