import { useEffect, useMemo, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { useAuth } from '../lib/auth'
import { useHashNavigate } from '../lib/nav'
import { createCard, getCard, listMyCards, publishCard, saveSceneVersion, updateCardDraft } from '../lib/db'
import type { CardRow, ProfileData } from '../lib/db'
import { generateSceneSpec, PLANNER_VERSION } from '../lib/generate'
import { cloneSpec, templatePresets, type SceneSpec } from '../contracts/scene-spec'
import {
  CUSTOM_BG_SWATCHES,
  CUSTOM_TEXT_SWATCHES,
  getMoodSkin,
  getMoodsForTemplate,
  resolveSceneTheme,
} from '../contracts/moods'
import { ACCESSORY_LIST } from '../contracts/accessories'
import { MBTI_LIST, type MbtiInfo } from '../contracts/mbti'
import { CardScene, hasWebGL, type ViewPreset } from '../scene-engine/CardScene'
import { SceneErrorBoundary } from '../scene-engine/SceneErrorBoundary'
import { errorMessage, withRetry } from '../lib/cloud'
import { buildCardUrl } from '../lib/share'
import { generateSharePoster, type PosterFormat } from '../lib/poster'
import { cropAvatarDataUrl, makeSampleAvatarDataUrl } from '../lib/storage'
import { useSceneSound } from '../lib/sound'
import { SharePosterModal } from '../components/SharePosterModal'
import { checkContentModeration } from '../lib/moderation'
import {
  IconAutoMood,
  IconChevronDown,
  IconCircleFrame,
  IconImage,
  IconMoon,
  IconPolaroid,
  IconShare,
  IconSliders,
  IconSoundOff,
  IconSoundOn,
  IconSparkles,
  IconSun,
  IconSunset,
  IconUpload,
} from '../components/Icons'

const DRAFT_KEY = 'card-draft-v1'

interface LinkItem {
  type: string
  label: string
  url: string
}

const LINK_TYPES = [
  { type: 'wechat', label: '微信' },
  { type: 'website', label: '网站' },
  { type: 'email', label: '邮箱' },
  { type: 'xiaohongshu', label: '小红书' },
  { type: 'github', label: 'GitHub' },
  { type: 'linkedin', label: 'LinkedIn' },
]

const MBTI_GROUPS: { id: 'all' | MbtiInfo['group']; label: string; dot?: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'analyst', label: '分析家', dot: '#8b6fa8' },
  { id: 'diplomat', label: '外交家', dot: '#4c9a6e' },
  { id: 'sentinel', label: '守护者', dot: '#4a8ea6' },
  { id: 'explorer', label: '探险家', dot: '#c99b2e' },
]

const GREETING_PRESETS = [
  '嗨，很高兴认识你！☕',
  '欢迎来我的微缩世界 ✨',
  '交个朋友，聊聊创意吧 🎨',
  '祝你圣诞与新年快乐 🎄',
]

type WizardStep = 0 | 1 | 2 | 3 | 4

const WIZARD_STEPS: {
  id: WizardStep
  short: string
  nextLabel: string
  optional?: boolean
}[] = [
  { id: 0, short: '选世界', nextLabel: '下一步：写上你的名字' },
  { id: 1, short: '留名片', nextLabel: '下一步：挑选 3D 主角' },
  { id: 2, short: '选主角', nextLabel: '下一步：搭件小挂件', optional: true },
  { id: 3, short: '搭挂件', nextLabel: '下一步：定格光影与联系', optional: true },
  { id: 4, short: '定氛围', nextLabel: '发布名片' },
]

/** 链接协议校验（FR-5）：禁止 javascript: / data: 等可执行内容；微信号允许纯文本 */
function validateLink(item: LinkItem): string | null {
  const url = item.url.trim()
  if (!url) return null
  if (/^(javascript|data|vbscript|file):/i.test(url)) return '不允许的链接协议，请使用 http(s)://'
  if (item.type === 'wechat') {
    if (url.length > 60) return '微信号长度不能超过 60 个字符'
    return null
  }
  if (item.type === 'email') {
    if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(url)) return null
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url)) return null
    return '邮箱请填写邮箱地址或 mailto: 链接'
  }
  if (/^(https?:\/\/)/i.test(url)) return null
  return '链接必须以 http:// 或 https:// 开头'
}

function normalizeLink(item: LinkItem): LinkItem {
  const url = item.url.trim()
  if (item.type === 'email' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url)) {
    return { ...item, url: `mailto:${url}` }
  }
  return { ...item, url }
}

interface DraftForm {
  name: string
  title: string
  bio: string
  mbti: string
  avatarUrl: string
  avatarFrame: 'circle' | 'polaroid'
  greeting: string
  accessory: string
  website: string
  links: LinkItem[]
}

function loadDraft(): DraftForm | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    return raw ? (JSON.parse(raw) as DraftForm) : null
  } catch {
    return null
  }
}

/** 从 hash（如 #/editor?tpl=2&mood=snow_aurora）或 search 中读取初始模板与皮肤 */
function readInitParams(): { tplIdx: number; moodId: string | null; autoMood: boolean } {
  const qIdx = location.hash.indexOf('?')
  const hashParams = new URLSearchParams(qIdx >= 0 ? location.hash.slice(qIdx + 1) : '')
  const searchParams = new URLSearchParams(location.search)
  const rawTpl = hashParams.get('tpl') ?? searchParams.get('tpl')
  const n = rawTpl == null ? 0 : Number(rawTpl)
  const tplIdx = Number.isInteger(n) && n >= 0 && n < templatePresets.length ? n : 0
  const moodId = hashParams.get('mood') ?? searchParams.get('mood')
  const autoMood = (hashParams.get('autoMood') ?? searchParams.get('autoMood')) === '1'
  return { tplIdx, moodId, autoMood }
}

function makeInitialSpec(): { tplIdx: number; spec: SceneSpec } {
  const { tplIdx, moodId, autoMood } = readInitParams()
  const base = cloneSpec(templatePresets[tplIdx].make())
  if (autoMood) {
    base.autoMood = true
  } else if (moodId) {
    const skin = getMoodSkin(base.template, moodId)
    base.mood = skin.id
    base.environment.lighting = { ...base.environment.lighting, preset: skin.lightingPreset }
  }
  return { tplIdx, spec: base }
}

/* ---------------- 延迟登录弹窗 ---------------- */

function LoginModal({
  open,
  reason,
  onClose,
  onSuccess,
}: {
  open: boolean
  reason: string
  onClose: () => void
  onSuccess: () => void
}) {
  const { sendEmailCode, verifyEmailCode } = useAuth()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const [countdown, setCountdown] = useState(0)

  useEffect(() => {
    if (countdown <= 0) return
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000)
    return () => clearTimeout(t)
  }, [countdown])

  if (!open) return null

  async function onSend() {
    setBusy(true)
    setMsg('')
    const r = await sendEmailCode(email)
    setBusy(false)
    if (r.ok) {
      setSent(true)
      setCountdown(60)
      setMsg('验证码已发送，请查收邮件')
    } else {
      setMsg(r.message ?? '发送失败')
    }
  }

  async function onVerify() {
    setBusy(true)
    setMsg('')
    const r = await verifyEmailCode(code)
    setBusy(false)
    if (r.ok) {
      onSuccess()
    } else {
      setMsg(r.message ?? '验证失败')
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card login-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>登录后继续</h2>
          <button
            type="button"
            aria-label="关闭登录弹窗"
            style={{ padding: '4px 10px', borderRadius: 8 }}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <p className="desc">{reason || '使用邮箱验证码登录，名片与草稿将保存在你的账号下。'}</p>
        <div className="field">
          <label>邮箱</label>
          <input
            type="email"
            value={email}
            placeholder="you@example.com"
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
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
              disabled={busy}
            />
          </div>
        )}
        {msg && <div className="notice warn">{msg}</div>}
        {!sent ? (
          <button className="primary" onClick={onSend} disabled={busy || !email}>
            {busy ? '发送中…' : '获取验证码'}
          </button>
        ) : (
          <div style={{ display: 'flex', gap: 10 }}>
            <button className="primary" style={{ flex: 1 }} onClick={onVerify} disabled={busy || !code}>
              登录并继续
            </button>
            <button onClick={onSend} disabled={busy || countdown > 0}>
              {countdown > 0 ? `${countdown}s` : '重新发送'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/* ---------------- 发布成果分享弹窗 ---------------- */

function PublishModal({
  open,
  publish,
  cardId,
  posterBusy,
  onClose,
  onDownloadPoster,
  onCopied,
}: {
  open: boolean
  publish: { url: string; qr: string } | null
  cardId: number | null
  posterBusy: boolean
  onClose: () => void
  onDownloadPoster: () => void
  onCopied: (ok: boolean) => void
}) {
  if (!open || !publish) return null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card login-card publish-modal-card" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2>🎉 3D 名片已发布</h2>
          <button
            type="button"
            aria-label="关闭分享弹窗"
            style={{ padding: '4px 10px', borderRadius: 8 }}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="publish-result">
          <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
            <img className="qr" src={publish.qr} alt="名片二维码" style={{ width: 120, height: 120 }} />
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="url">{publish.url}</div>
              <button
                className="primary btn-inline"
                disabled={posterBusy}
                onClick={onDownloadPoster}
              >
                <IconShare size={14} />
                <span>{posterBusy ? '生成中…' : '生成 16:9 微信分享卡'}</span>
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              style={{ flex: 1 }}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(publish.url)
                  onCopied(true)
                } catch {
                  onCopied(false)
                }
              }}
            >
              复制链接
            </button>
            <a href={publish.url} target="_blank" rel="noopener noreferrer" style={{ flex: 1 }}>
              <button style={{ width: '100%' }}>打开名片</button>
            </a>
            <a href={publish.qr} download={`3d-card-qr-${cardId ?? ''}.png`} style={{ flex: 1 }}>
              <button style={{ width: '100%' }}>下载二维码</button>
            </a>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.7 }}>
            分享方式：① 生成 16:9 微信名片卡（好友直接看到 3D 效果并长按扫码） ② 复制链接发给好友 ③
            对方扫码打开 ④ NFC 碰一碰：使用快捷指令（iPhone）或 NFC Tools（安卓）把上方网址写入空白 NFC 标签。
          </div>
        </div>
      </div>
    </div>
  )
}

/* ---------------- 现代滑动开关组件 ---------------- */

function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean
  onChange: (next: boolean) => void
  ariaLabel: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      className={checked ? 'ed-switch on' : 'ed-switch'}
      onClick={() => onChange(!checked)}
    >
      <span className="ed-switch-thumb" />
    </button>
  )
}

/* ---------------- 编辑器主体（5 步类 MBTI 引导向导 + 明暗自适应玻璃） ---------------- */

type PendingAction = 'save' | 'generate' | 'publish' | null

function Editor() {
  const { session, profile: userProfile, isAdmin, isBanned, signOut } = useAuth()
  const go = useHashNavigate()
  const stageHostRef = useRef<HTMLDivElement>(null)
  const sideBodyRef = useRef<HTMLDivElement>(null)
  const pendingActionRef = useRef<PendingAction>(null)
  const stageToastTimerRef = useRef<number | null>(null)

  const [form, setForm] = useState<DraftForm>(() => {
    const saved = loadDraft()
    return saved
      ? {
          ...saved,
          mbti: saved.mbti ?? '',
          avatarUrl: saved.avatarUrl ?? '',
          avatarFrame: saved.avatarFrame === 'polaroid' ? 'polaroid' : 'circle',
          greeting: saved.greeting ?? '',
          accessory: saved.accessory ?? '',
        }
      : {
          name: '',
          title: '',
          bio: '',
          mbti: '',
          avatarUrl: '',
          avatarFrame: 'circle',
          greeting: '',
          accessory: '',
          website: '',
          links: [],
        }
  })

  const [initialSetup] = useState(() => makeInitialSpec())
  const [step, setStep] = useState<WizardStep>(0)
  const [activeTemplate, setActiveTemplate] = useState(initialSetup.tplIdx)
  const [spec, setSpec] = useState<SceneSpec | null>(initialSetup.spec)
  const [view, setView] = useState<ViewPreset>('commercial')
  const [previewHour, setPreviewHour] = useState<number | undefined>(undefined)

  // 向导局部折叠 / 切换状态
  const [bioOpen, setBioOpen] = useState(() => form.bio.trim().length > 0)
  const [avatarMode, setAvatarMode] = useState<'mbti' | 'photo'>(() => (form.avatarUrl ? 'photo' : 'mbti'))
  const [mbtiGroup, setMbtiGroup] = useState<'all' | MbtiInfo['group']>('all')
  const [contactOpen, setContactOpen] = useState(
    () => form.website.trim().length > 0 || form.links.length > 0,
  )
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [stageToast, setStageToast] = useState<string | null>(null)

  const { enabled: soundOn, toggleSound, syncAmbient, stopAmbient } = useSceneSound()
  const [progress, setProgress] = useState<string | null>(null)
  const [posterBusy, setPosterBusy] = useState(false)
  const [posterOpen, setPosterOpen] = useState(false)
  const [posterFormat, setPosterFormat] = useState<PosterFormat>('landscape')
  const [posterDataUrl, setPosterDataUrl] = useState<string | null>(null)
  const [posterUsePublishedQr, setPosterUsePublishedQr] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'warn' | 'error'; text: string } | null>(null)
  const [cardId, setCardId] = useState<number | null>(null)
  const [publish, setPublish] = useState<{ url: string; qr: string } | null>(null)
  const [publishModalOpen, setPublishModalOpen] = useState(false)
  const [savedAt, setSavedAt] = useState<string | null>(null)
  const [ideaText, setIdeaText] = useState('')
  const [loginModal, setLoginModal] = useState<{ open: boolean; reason: string }>({
    open: false,
    reason: '',
  })

  function showStageToast(msg: string) {
    setStageToast(msg)
    if (stageToastTimerRef.current) window.clearTimeout(stageToastTimerRef.current)
    stageToastTimerRef.current = window.setTimeout(() => setStageToast(null), 3200)
  }

  useEffect(() => {
    return () => {
      if (stageToastTimerRef.current) window.clearTimeout(stageToastTimerRef.current)
    }
  }, [])

  // 切换步骤时平滑回到面板顶部
  useEffect(() => {
    if (sideBodyRef.current) sideBodyRef.current.scrollTop = 0
  }, [step])

  // 表单草稿恢复（US-002）
  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(form))
    } catch {
      // ignore storage quota errors on large cropped avatars
    }
  }, [form])

  const resolvedTheme = useMemo(
    () => (spec ? resolveSceneTheme(spec, previewHour) : null),
    [spec, previewHour],
  )
  const isDark = resolvedTheme?.isDark ?? true

  useEffect(() => {
    if (!spec || !resolvedTheme) return
    syncAmbient(spec.template, resolvedTheme.isDark)
  }, [spec, resolvedTheme, soundOn, syncAmbient])

  useEffect(() => () => stopAmbient(), [stopAmbient])

  // 仅在已登录时拉取账号下的名片草稿
  const [recentCards, setRecentCards] = useState<CardRow[]>([])
  const [loadingCards, setLoadingCards] = useState(false)
  useEffect(() => {
    if (!session) {
      setRecentCards([])
      setLoadingCards(false)
      return
    }
    let cancelled = false
    setLoadingCards(true)
    listMyCards()
      .then((rows) => {
        if (!cancelled) setRecentCards(rows.slice(0, 3))
      })
      .catch(() => {
        if (!cancelled) setRecentCards([])
      })
      .finally(() => {
        if (!cancelled) setLoadingCards(false)
      })
    return () => {
      cancelled = true
    }
  }, [session])

  async function loadCard(row: CardRow) {
    setCardId(row.id)
    const p = row.profile_json
    if (p) {
      setForm({
        name: p.name ?? '',
        title: p.title ?? '',
        bio: p.bio ?? '',
        mbti: p.mbti ?? '',
        avatarUrl: p.avatarUrl ?? '',
        avatarFrame: p.avatarFrame === 'polaroid' ? 'polaroid' : 'circle',
        greeting: p.greeting ?? '',
        accessory: p.accessory ?? '',
        website: p.website ?? '',
        links: p.links ?? [],
      })
      setAvatarMode(p.avatarUrl ? 'photo' : 'mbti')
      if (p.bio) setBioOpen(true)
      if (p.website || (p.links && p.links.length > 0)) setContactOpen(true)
    }
    if (row.scene_spec) {
      const idx = templatePresets.findIndex((t) => t.id === row.scene_spec?.template)
      if (idx >= 0) setActiveTemplate(idx)
    }
    setSpec(row.scene_spec ?? null)
    setPublish(null)
    setPublishModalOpen(false)
    showStageToast(`已载入名片「${p?.name || row.slug}」，点击上方步骤即可微调`)
  }

  const linkErrors = useMemo(() => form.links.map(validateLink), [form.links])
  const hasLinkError = linkErrors.some((e) => e !== null)
  const identityFilled = form.name.trim().length > 0 && form.title.trim().length > 0
  const formValid = identityFilled && !hasLinkError

  const filteredMbti = useMemo(
    () => (mbtiGroup === 'all' ? MBTI_LIST : MBTI_LIST.filter((m) => m.group === mbtiGroup)),
    [mbtiGroup],
  )
  const petAccessories = useMemo(() => ACCESSORY_LIST.filter((a) => a.category === 'pet'), [])
  const propAccessories = useMemo(() => ACCESSORY_LIST.filter((a) => a.category === 'prop'), [])

  function buildProfileData(): ProfileData {
    return {
      name: form.name.trim(),
      title: form.title.trim(),
      bio: form.bio.trim(),
      mbti: form.mbti || undefined,
      avatarUrl: form.avatarUrl || undefined,
      avatarFrame: form.avatarUrl ? form.avatarFrame : undefined,
      greeting: form.greeting.trim() || undefined,
      accessory: form.accessory || undefined,
      website: form.website.trim() || undefined,
      links: form.links.filter((l) => l.url.trim()).map(normalizeLink),
      photoCount: form.avatarUrl ? 1 : 0,
    }
  }

  async function ensureCard(): Promise<CardRow> {
    if (cardId != null) {
      const row = await getCard(cardId)
      if (row) return row
    }
    const row = await createCard(session?.user?.name ?? null)
    setCardId(row.id)
    return row
  }

  function requireLogin(action: PendingAction, reason: string): boolean {
    if (session) return true
    pendingActionRef.current = action
    setLoginModal({ open: true, reason })
    return false
  }

  /** AI 灵感生成（可选）：依据想法描述重新规划整个场景 */
  async function onGenerate() {
    if (!identityFilled) {
      setStep(1)
      setNotice({ kind: 'error', text: '请先在第 2 步填写姓名和职位（带 * 为必填）' })
      return
    }
    if (hasLinkError) {
      setStep(4)
      setContactOpen(true)
      setNotice({ kind: 'error', text: '请先修正社交链接格式后再生成' })
      return
    }
    if (!requireLogin('generate', '登录后即可调用 AI 灵感生成场景，并自动保存到你的账号。')) return

    setNotice(null)
    setProgress('AI 规划场景中…（约 10–30 秒，请保持网络畅通）')
    try {
      const card = await withRetry('创建/获取名片项目', () => ensureCard())
      const result = await withRetry('AI 场景规划', () =>
        generateSceneSpec([], { idea: ideaText }, (s) => setProgress(s)),
      )
      setSpec(result.spec)
      setProgress('保存场景版本…')
      await withRetry('保存场景版本', async () => {
        const v = await saveSceneVersion(card.id, result.spec, [], PLANNER_VERSION)
        return v
      })
      const profile = buildProfileData()
      await withRetry('保存资料与场景', () =>
        updateCardDraft(card.id, { profile_json: profile, scene_spec: result.spec, status: 'ready' }),
      )
      setProgress(null)
      setSavedAt(new Date().toLocaleTimeString())
      if (result.usedFallback) {
        setNotice({ kind: 'warn', text: 'AI 输出未通过校验，已使用安全预设。可继续手动微调后发布。' })
      } else {
        showStageToast('✨ AI 灵感场景生成完成！拖动右侧可 360° 预览')
      }
    } catch (err) {
      setProgress(null)
      setNotice({ kind: 'error', text: `生成失败：${errorMessage(err)}。资料已保留，可重试。` })
    }
  }

  async function onSaveDraft() {
    if (!requireLogin('save', '登录后即可将当前草稿同步到云端，多端随时继续编辑。')) return
    try {
      const card = await ensureCard()
      const profile = buildProfileData()
      await updateCardDraft(card.id, {
        profile_json: profile,
        scene_spec: spec ?? undefined,
      })
      setSavedAt(new Date().toLocaleTimeString())
      showStageToast('☁️ 草稿已同步到云端')
    } catch (err) {
      setNotice({ kind: 'error', text: `保存失败：${errorMessage(err)}` })
    }
  }

  // 支持从个人名片中心通过 #/editor?cardId=<id> 直接载入编辑
  useEffect(() => {
    if (!session) return
    const qIdx = location.hash.indexOf('?')
    const hp = new URLSearchParams(qIdx >= 0 ? location.hash.slice(qIdx + 1) : '')
    const sp = new URLSearchParams(location.search)
    const rawId = hp.get('cardId') ?? sp.get('cardId')
    const idNum = rawId ? Number(rawId) : NaN
    if (!Number.isInteger(idNum) || idNum <= 0) return
    let cancelled = false
    getCard(idNum)
      .then((row) => {
        if (!cancelled && row) void loadCard(row)
      })
      .catch(() => {
        // ignore
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session])

  async function onPublish() {
    if (!spec) return
    if (isBanned) {
      setNotice({
        kind: 'error',
        text: `当前账号已被限制发布（${userProfile?.ban_reason || '违反社区规范'}），请联系管理员核实`,
      })
      return
    }
    if (!identityFilled) {
      setStep(1)
      setNotice({ kind: 'error', text: '请先填写「姓名」和「职位」两项必填，即可一键发布名片' })
      return
    }
    if (hasLinkError) {
      setStep(4)
      setContactOpen(true)
      setNotice({ kind: 'error', text: '有社交链接格式不正确，请修正后再发布' })
      return
    }
    if (!requireLogin('publish', '登录后即可发布名片，生成专属公开网址、二维码和海报！')) return
    try {
      setNotice(null)
      setProgress('安全检测中…')
      const profile = buildProfileData()
      const mod = await checkContentModeration(
        [profile.name, profile.title, profile.bio, profile.greeting ?? ''],
        [profile.website ?? '', ...profile.links.map((l) => l.url)],
      )
      if (!mod.passed || mod.action === 'block') {
        setProgress(null)
        setNotice({ kind: 'error', text: mod.reason || '内容触发安全规则，请修改后再发布' })
        return
      }
      setProgress('发布中…')
      const card = await ensureCard()
      await updateCardDraft(card.id, { profile_json: profile, scene_spec: spec, status: 'ready' })
      const latest = await getCard(card.id)
      const published = await publishCard(latest!)
      const url = buildCardUrl(published.slug)
      const qr = await QRCode.toDataURL(url, { width: 220, margin: 1 })
      setPublish({ url, qr })
      setPublishModalOpen(true)
      setProgress(null)
      showStageToast(
        mod.action === 'flag' ? '✅ 已发布（内容已进入人工复核队列）' : '🎉 3D 名片发布成功！',
      )
    } catch (err) {
      setProgress(null)
      setNotice({ kind: 'error', text: `发布失败：${errorMessage(err)}` })
    }
  }

  // 登录成功后自动继续之前未完成的云端动作
  useEffect(() => {
    if (!session || !pendingActionRef.current) return
    const action = pendingActionRef.current
    pendingActionRef.current = null
    if (action === 'save') void onSaveDraft()
    else if (action === 'generate') void onGenerate()
    else if (action === 'publish') void onPublish()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session])

  async function onOpenSharePoster(usePublishedQr: boolean, fmt: PosterFormat = posterFormat) {
    if (!spec) return
    setPosterOpen(true)
    setPosterUsePublishedQr(usePublishedQr)
    setPosterFormat(fmt)
    setPosterBusy(true)
    try {
      const canvas = stageHostRef.current?.querySelector('canvas') ?? null
      const dataUrl = await generateSharePoster({
        sourceCanvas: canvas,
        profile: profileForPreview,
        spec,
        qrDataUrl: usePublishedQr ? publish?.qr : null,
        isPreview: !usePublishedQr || !publish?.qr,
        format: fmt,
        hourOverride: previewHour,
      })
      setPosterDataUrl(dataUrl)
    } catch (err) {
      setNotice({ kind: 'error', text: `海报生成失败：${errorMessage(err)}` })
      setPosterOpen(false)
    } finally {
      setPosterBusy(false)
    }
  }

  function patchEnv(patch: Partial<SceneSpec['environment']>) {
    setSpec((s) => (s ? { ...s, environment: { ...s.environment, ...patch } } : s))
  }

  /** 换模板：深拷贝预设，轮廓锁死（拍同款） */
  function selectTemplate(idx: number) {
    setActiveTemplate(idx)
    setPreviewHour(undefined)
    setSpec(cloneSpec(templatePresets[idx].make()))
    setNotice(null)
    showStageToast(`✨ 已切换到「${templatePresets[idx].label}」，右侧微缩世界已同步更新`)
  }

  const profileForPreview = useMemo(
    () => ({
      name: form.name.trim(),
      title: form.title.trim(),
      bio: form.bio.trim(),
      mbti: form.mbti || undefined,
      avatarUrl: form.avatarUrl || undefined,
      avatarFrame: form.avatarUrl ? form.avatarFrame : undefined,
      greeting: form.greeting.trim() || undefined,
      accessory: form.accessory || undefined,
      links: form.links.filter((l) => l.url.trim()).map(normalizeLink),
    }),
    [form],
  )

  const currentStepMeta = WIZARD_STEPS[step]

  function handleNextStep() {
    if (step === 1 && !identityFilled) {
      setNotice({ kind: 'warn', text: '建议先写上姓名和职位，右侧名片会立刻刻上你的专属文字（也可以先跳过继续逛）' })
    } else {
      setNotice(null)
    }
    if (step < 4) {
      setStep((step + 1) as WizardStep)
    } else {
      void onPublish()
    }
  }

  return (
    <div
      className={`page editor-page ${isDark ? 'editor-dark' : 'editor-light'}`}
      style={{ backgroundColor: resolvedTheme?.bgColor }}
    >
      <header className="topbar editor-topbar">
        <div className="brand" onClick={() => go('/')}>
          <span className="dot" />
          3D 名片
        </div>
        <div className="editor-topbar-actions">
          {savedAt && <span className="saved-pill">已保存 {savedAt}</span>}
          <button type="button" className="ghost-pill" onClick={() => go('/dashboard')}>
            我的名片
          </button>
          {isAdmin && (
            <button type="button" className="ghost-pill" onClick={() => go('/admin')}>
              管理后台
            </button>
          )}
          <button type="button" className="ghost-pill" onClick={onSaveDraft} disabled={!!progress}>
            保存草稿
          </button>
          {publish && (
            <button
              type="button"
              className="ghost-pill"
              onClick={() => setPublishModalOpen(true)}
              title="查看分享链接与二维码"
            >
              分享链接
            </button>
          )}
          {step < 4 && formValid && (
            <button type="button" className="primary top-publish-pill" onClick={onPublish} disabled={!!progress}>
              {session ? '发布名片' : '登录后发布'}
            </button>
          )}
          {session ? (
            <button type="button" className="ghost-pill" onClick={() => signOut()}>
              退出
            </button>
          ) : (
            <button
              type="button"
              className="ghost-pill"
              onClick={() => {
                pendingActionRef.current = null
                setLoginModal({ open: true, reason: '登录账号后即可保存云端草稿、同步历史名片并发布分享。' })
              }}
            >
              登录 / 同步云端
            </button>
          )}
        </div>
      </header>

      <div className="editor">
        <aside className="side wizard-card">
          {/* 顶部：MBTI 风格丝滑进度条 + 可自由直达的 5 步胶囊 */}
          <div className="wizard-head">
            <div className="wizard-meta-row">
              <span className="wizard-step-badge">
                STEP {step + 1} / {WIZARD_STEPS.length} · {currentStepMeta.short}
              </span>
              <span className="wizard-est">
                {identityFilled ? '✓ 必填已就绪' : !session ? '约 30 秒 · 免登录试玩' : '随时可发布'}
              </span>
            </div>
            <div className="wizard-progress-track" aria-hidden="true">
              <div
                className="wizard-progress-fill"
                style={{ width: `${((step + 1) / WIZARD_STEPS.length) * 100}%` }}
              />
            </div>
            <div className="wizard-pills" role="tablist" aria-label="名片创建步骤">
              {WIZARD_STEPS.map((s) => {
                const active = s.id === step
                const done = s.id < step || (s.id === 1 && identityFilled)
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`wizard-pill${active ? ' active' : ''}${done && !active ? ' done' : ''}`}
                    onClick={() => {
                      setNotice(null)
                      setStep(s.id)
                    }}
                  >
                    <span className="wp-num">{done && !active ? '✓' : s.id + 1}</span>
                    <span className="wp-label">{s.short}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 中间：当前步骤轻呼吸问答卡片 */}
          <div className="side-body wizard-body" ref={sideBodyRef}>
            {progress && (
              <div className="progress">
                <span className="spin" />
                {progress}
              </div>
            )}
            {notice && (
              <div className={`notice ${notice.kind} wizard-notice`}>
                <span>{notice.text}</span>
                <button
                  type="button"
                  className="notice-close"
                  aria-label="关闭提示"
                  onClick={() => setNotice(null)}
                >
                  ×
                </button>
              </div>
            )}

            {/* STEP 1: 选世界 */}
            {step === 0 && (
              <div className="wizard-step-panel" key="step-0">
                <div className="wizard-q">
                  <h2>挑一座你的微缩世界</h2>
                  <p>每座场景都自带专属光影、飘落粒子与点击彩蛋，之后随时可换</p>
                </div>

                {loadingCards ? (
                  <div className="notice">正在获取你的历史名片…</div>
                ) : recentCards.length > 0 ? (
                  <div className="wizard-subcard">
                    <div className="wizard-subcard-title">我的历史名片（一键载入继续改）</div>
                    <div className="recent-list">
                      {recentCards.map((row) => (
                        <div key={row.id} className="recent-row">
                          <span className="recent-name">
                            {row.profile_json?.name || row.slug}
                            <span className="recent-tag">
                              {row.status === 'published' ? '已发布' : row.status}
                            </span>
                          </span>
                          <button type="button" className="mini-btn" onClick={() => loadCard(row)}>
                            载入
                          </button>
                          {row.status === 'published' && (
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={() => go(`/card/${row.slug}`)}
                            >
                              查看
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="tpl-grid wizard-tpl-grid">
                  {templatePresets.map((t, i) => {
                    const moodPreview = getMoodsForTemplate(t.id)[0]
                    const selected = activeTemplate === i
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={selected ? 'tpl-card wizard-tpl-card active' : 'tpl-card wizard-tpl-card'}
                        onClick={() => selectTemplate(i)}
                      >
                        <div
                          className="tpl-hero-strip"
                          style={{
                            background: moodPreview
                              ? `linear-gradient(135deg, ${moodPreview.swatch[0]}, ${moodPreview.swatch[1]})`
                              : 'var(--accent)',
                          }}
                        >
                          <span className="tpl-hero-emoji">{moodPreview?.emoji ?? '✨'}</span>
                          {selected && <span className="tpl-selected-tag">已选</span>}
                        </div>
                        <div className="tpl-inner">
                          <span className="tpl-name">{t.label}</span>
                          <span className="tpl-desc">{t.desc}</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {/* STEP 2: 留名片（仅 2 个核心必填 + 简介折叠） */}
            {step === 1 && (
              <div className="wizard-step-panel" key="step-1">
                <div className="wizard-q">
                  <h2>你想让对方怎么称呼你？</h2>
                  <p>只需填这两项，右侧 3D 名片立刻刻上你的专属立体字</p>
                </div>

                <div className="wizard-input-card">
                  <div className="wic-head">
                    <label htmlFor="ed-name">
                      你的名字 / 昵称 <span className="req-dot">*</span>
                    </label>
                    <span className="wic-hint">刻在名片正面 · {form.name.length}/20</span>
                  </div>
                  <input
                    id="ed-name"
                    className="wic-input wic-input-lg"
                    value={form.name}
                    maxLength={20}
                    placeholder="例如：林夕 / Zilin"
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </div>

                <div className="wizard-input-card">
                  <div className="wic-head">
                    <label htmlFor="ed-title">
                      一句话身份 / 职位 <span className="req-dot">*</span>
                    </label>
                    <span className="wic-hint">印在名片背面 · {form.title.length}/30</span>
                  </div>
                  <input
                    id="ed-title"
                    className="wic-input"
                    value={form.title}
                    maxLength={30}
                    placeholder="例如：产品设计师 · 空间主理人"
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                  />
                </div>

                <div className="wizard-drawer">
                  <button
                    type="button"
                    className={bioOpen ? 'wizard-drawer-trig open' : 'wizard-drawer-trig'}
                    onClick={() => setBioOpen((v) => !v)}
                  >
                    <span>＋ 补充一句话简介（选填，用于分享海报与成品页）</span>
                    <IconChevronDown size={15} className="chev" />
                  </button>
                  {bioOpen && (
                    <div className="wizard-drawer-body">
                      <textarea
                        className="wic-textarea"
                        value={form.bio}
                        maxLength={160}
                        rows={3}
                        placeholder="写一句关于你的故事、正在做的项目或兴趣方向…"
                        onChange={(e) => setForm({ ...form, bio: e.target.value })}
                      />
                      <div className="wic-count">{form.bio.length} / 160</div>
                    </div>
                  )}
                </div>

                <div className={`wizard-status-banner ${identityFilled ? 'ok' : ''}`}>
                  {identityFilled
                    ? '✨ 必填信息已填好！接下来是好玩的 3D 装扮，也可以随时点击顶部直接发布'
                    : '💡 提示：填完「名字 + 职位」两行就可以发布，后面的装扮全都是可选加分项'}
                </div>
              </div>
            )}

            {/* STEP 3: 选主角（MBTI 阵营筛选 vs 真人照片立牌，二选一清晰切换） */}
            {step === 2 && (
              <div className="wizard-step-panel" key="step-2">
                <div className="wizard-q">
                  <h2>谁来替你站上这张名片？</h2>
                  <p>二选一：挑一只性格卡通立牌，或上传自己的照片做成 3D 相框</p>
                </div>

                <div className="wizard-seg-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={avatarMode === 'mbti'}
                    className={avatarMode === 'mbti' ? 'wizard-seg-tab active' : 'wizard-seg-tab'}
                    onClick={() => setAvatarMode('mbti')}
                  >
                    <span>✨ MBTI 性格立牌</span>
                    {form.mbti && !form.avatarUrl && <span className="seg-badge">{form.mbti}</span>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={avatarMode === 'photo'}
                    className={avatarMode === 'photo' ? 'wizard-seg-tab active' : 'wizard-seg-tab'}
                    onClick={() => setAvatarMode('photo')}
                  >
                    <span>🖼️ 真人照片立牌</span>
                    {form.avatarUrl && <span className="seg-badge">生效中</span>}
                  </button>
                </div>

                {avatarMode === 'mbti' ? (
                  <div className="wizard-stack">
                    {form.avatarUrl && (
                      <div className="wizard-inline-tip">
                        <span>当前已上传照片立牌，会优先显示照片；如需改用 MBTI，可清除照片</span>
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => {
                            setForm((f) => ({ ...f, avatarUrl: '' }))
                            showStageToast('✨ 已切换回 MBTI 卡通立牌')
                          }}
                        >
                          改用 MBTI
                        </button>
                      </div>
                    )}

                    <div className="mbti-filter-row">
                      <div className="mbti-filter-pills">
                        {MBTI_GROUPS.map((g) => (
                          <button
                            key={g.id}
                            type="button"
                            className={mbtiGroup === g.id ? 'filter-pill active' : 'filter-pill'}
                            onClick={() => setMbtiGroup(g.id)}
                          >
                            {g.dot && <span className="fp-dot" style={{ background: g.dot }} />}
                            <span>{g.label}</span>
                          </button>
                        ))}
                      </div>
                      {form.mbti && (
                        <button
                          type="button"
                          className="mini-btn"
                          onClick={() => {
                            setForm({ ...form, mbti: '' })
                            showStageToast('已取消 MBTI 立牌，保留纯净风景')
                          }}
                        >
                          清除
                        </button>
                      )}
                    </div>

                    <div className="mbti-grid wizard-mbti-grid">
                      {filteredMbti.map((m) => {
                        const selected = form.mbti === m.code
                        return (
                          <button
                            key={m.code}
                            type="button"
                            className={selected ? 'mbti-item active' : 'mbti-item'}
                            style={selected ? { borderColor: m.color, boxShadow: `0 0 0 1px ${m.color}` } : undefined}
                            onClick={() => {
                              const next = selected ? '' : m.code
                              setForm((f) => ({ ...f, mbti: next, avatarUrl: next ? '' : f.avatarUrl }))
                              showStageToast(
                                next ? `🎭 ${next} · ${m.title} 已站上你的 3D 名片` : '已隐藏 MBTI 立牌',
                              )
                            }}
                          >
                            <img src={m.avatar} alt={m.code} loading="lazy" />
                            <span className="mbti-code" style={{ color: selected ? m.color : undefined }}>
                              {m.code}
                            </span>
                            <span className="mbti-title">{m.title}</span>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="wizard-stack">
                    <div className="photo-drop-card">
                      {form.avatarUrl ? (
                        <img
                          className={form.avatarFrame === 'polaroid' ? 'photo-drop-preview polaroid' : 'photo-drop-preview'}
                          src={form.avatarUrl}
                          alt="自定义头像"
                        />
                      ) : (
                        <div className={form.avatarFrame === 'polaroid' ? 'photo-drop-preview polaroid' : 'photo-drop-preview'}>
                          🖼️
                        </div>
                      )}
                      <div className="photo-drop-copy">
                        {form.avatarUrl
                          ? '已生成 3D 照片立牌！点击右侧立牌可触发互动气泡'
                          : '支持 JPG / PNG / WebP，自动居中裁剪为立体相框'}
                      </div>
                      <div className="photo-drop-actions">
                        <label className="primary-chip-btn">
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp"
                            hidden
                            onChange={async (e) => {
                              const file = e.target.files?.[0]
                              e.target.value = ''
                              if (!file) return
                              try {
                                const cropped = await cropAvatarDataUrl(file)
                                setForm((f) => ({ ...f, avatarUrl: cropped }))
                                showStageToast('🖼️ 已生成 3D 照片立牌！可切换相框款式')
                              } catch (err) {
                                setNotice({ kind: 'error', text: err instanceof Error ? err.message : '头像处理失败' })
                              }
                            }}
                          />
                          <IconUpload size={14} />
                          <span>{form.avatarUrl ? '更换照片' : '上传我的照片'}</span>
                        </label>
                        <button
                          type="button"
                          className="soft-chip-btn"
                          onClick={() => {
                            setForm((f) => ({ ...f, avatarUrl: makeSampleAvatarDataUrl() }))
                            showStageToast('✨ 已载入示例照片立牌，快试试切换相框')
                          }}
                        >
                          <IconSparkles size={13} />
                          <span>试示例照片</span>
                        </button>
                        {form.avatarUrl && (
                          <button
                            type="button"
                            className="soft-chip-btn"
                            onClick={() => {
                              setForm((f) => ({ ...f, avatarUrl: '' }))
                              showStageToast('已清除自定义照片')
                            }}
                          >
                            清除
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="frame-card-grid">
                      <button
                        type="button"
                        className={form.avatarFrame === 'circle' ? 'frame-card active' : 'frame-card'}
                        onClick={() => setForm((f) => ({ ...f, avatarFrame: 'circle' }))}
                      >
                        <IconCircleFrame size={16} />
                        <div>
                          <div className="fc-title">金属微距圆框</div>
                          <div className="fc-sub">轻盈极简 · 百搭场景</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        className={form.avatarFrame === 'polaroid' ? 'frame-card active' : 'frame-card'}
                        onClick={() => setForm((f) => ({ ...f, avatarFrame: 'polaroid' }))}
                      >
                        <IconPolaroid size={16} />
                        <div>
                          <div className="fc-title">复古拍立得相框</div>
                          <div className="fc-sub">故事质感 · 文艺出片</div>
                        </div>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* STEP 4: 搭挂件 + 快捷彩蛋语 */}
            {step === 3 && (
              <div className="wizard-step-panel" key="step-3">
                <div className="wizard-q">
                  <h2>加一点趣味小彩蛋</h2>
                  <p>访客点击立牌或微缩挂件时会触发动画和问候气泡，留空画面更极简</p>
                </div>

                <div className="wizard-section-head">
                  <span>萌宠陪伴</span>
                  {form.accessory && (
                    <button
                      type="button"
                      className="mini-btn"
                      onClick={() => {
                        setForm({ ...form, accessory: '' })
                        showStageToast('已移除微缩挂件，保持画面留白')
                      }}
                    >
                      取消挂件
                    </button>
                  )}
                </div>
                <div className="acc-grid wizard-acc-grid">
                  {petAccessories.map((a) => {
                    const selected = form.accessory === a.id
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={selected ? 'acc-card active' : 'acc-card'}
                        style={selected ? { borderColor: a.accent, boxShadow: `0 0 0 1px ${a.accent}` } : undefined}
                        onClick={() => {
                          const next = selected ? '' : a.id
                          setForm({ ...form, accessory: next })
                          showStageToast(next ? `${a.emoji} ${a.label}已放在你的名片上，点它试试！` : '已移除微缩挂件')
                        }}
                      >
                        <span className="acc-card-emoji">{a.emoji}</span>
                        <div className="acc-card-text">
                          <span className="acc-card-name" style={{ color: selected ? a.accent : undefined }}>
                            {a.label}
                          </span>
                          <span className="acc-card-tag">{a.tag}</span>
                        </div>
                      </button>
                    )
                  })}
                </div>

                <div className="wizard-section-head">
                  <span>兴趣装备 & 节日限定</span>
                </div>
                <div className="acc-grid wizard-acc-grid">
                  {propAccessories.map((a) => {
                    const selected = form.accessory === a.id
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={selected ? 'acc-card active' : 'acc-card'}
                        style={selected ? { borderColor: a.accent, boxShadow: `0 0 0 1px ${a.accent}` } : undefined}
                        onClick={() => {
                          const next = selected ? '' : a.id
                          setForm({ ...form, accessory: next })
                          showStageToast(next ? `${a.emoji} ${a.label}已放在你的名片上，点它试试！` : '已移除微缩挂件')
                        }}
                      >
                        <span className="acc-card-emoji">{a.emoji}</span>
                        <div className="acc-card-text">
                          <span className="acc-card-name" style={{ color: selected ? a.accent : undefined }}>
                            {a.label}
                          </span>
                          <span className="acc-card-tag">{a.tag}</span>
                        </div>
                      </button>
                    )
                  })}
                </div>

                <div className="wizard-input-card">
                  <div className="wic-head">
                    <label htmlFor="ed-greeting">彩蛋打招呼语（可选）</label>
                    <span className="wic-hint">{form.greeting.length}/24</span>
                  </div>
                  <div className="greeting-presets">
                    {GREETING_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        className={form.greeting === preset ? 'preset-chip active' : 'preset-chip'}
                        onClick={() => setForm({ ...form, greeting: form.greeting === preset ? '' : preset })}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <input
                    id="ed-greeting"
                    className="wic-input"
                    value={form.greeting}
                    maxLength={24}
                    placeholder="或自定义一句 24 字以内的互动问候…"
                    onChange={(e) => setForm({ ...form, greeting: e.target.value })}
                  />
                </div>
              </div>
            )}

            {/* STEP 5: 定氛围 + 联络方式抽屉 + 高级微调 */}
            {step === 4 && spec && (
              <div className="wizard-step-panel" key="step-4">
                <div className="wizard-q">
                  <h2>最后定格光影与联络方式</h2>
                  <p>左侧界面会自动呼应右侧场景明暗，挑一套最合心意的氛围吧</p>
                </div>

                {/* 现代 Toggle 自动昼夜卡片 */}
                <div className={spec.autoMood ? 'auto-mood-card wizard-toggle-card active' : 'auto-mood-card wizard-toggle-card'}>
                  <div className="auto-mood-head">
                    <div className="amh-title">
                      <IconAutoMood size={15} />
                      <span>跟随现实时间自动昼夜</span>
                    </div>
                    <ToggleSwitch
                      checked={!!spec.autoMood}
                      ariaLabel="跟随现实时间自动昼夜切换"
                      onChange={(checked) => {
                        if (!checked) setPreviewHour(undefined)
                        setSpec((s) => (s ? { ...s, autoMood: checked } : s))
                        showStageToast(
                          checked ? '🌗 已开启自动昼夜，名片将随访客当地时间变幻光影' : '🎨 已切换为手动固定氛围皮肤',
                        )
                      }}
                    />
                  </div>
                  <div className="auto-mood-sub">
                    {spec.autoMood && resolvedTheme
                      ? `当前（${resolvedTheme.timeBandLabel}）自动匹配：${resolvedTheme.mood.emoji} ${resolvedTheme.mood.label}`
                      : '开启后将根据访客打开时间，自动匹配白天 / 黄昏 / 夜晚皮肤'}
                  </div>
                  <div className="auto-mood-sim">
                    <button
                      type="button"
                      className={spec.autoMood && previewHour === 10 ? 'btn-inline active' : 'btn-inline'}
                      onClick={() => {
                        setSpec((s) => (s ? { ...s, autoMood: true } : s))
                        setPreviewHour(10)
                      }}
                    >
                      <IconSun size={13} />
                      <span>白天</span>
                    </button>
                    <button
                      type="button"
                      className={spec.autoMood && previewHour === 18 ? 'btn-inline active' : 'btn-inline'}
                      onClick={() => {
                        setSpec((s) => (s ? { ...s, autoMood: true } : s))
                        setPreviewHour(18)
                      }}
                    >
                      <IconSunset size={13} />
                      <span>黄昏</span>
                    </button>
                    <button
                      type="button"
                      className={spec.autoMood && previewHour === 22 ? 'btn-inline active' : 'btn-inline'}
                      onClick={() => {
                        setSpec((s) => (s ? { ...s, autoMood: true } : s))
                        setPreviewHour(22)
                      }}
                    >
                      <IconMoon size={13} />
                      <span>夜晚</span>
                    </button>
                    {spec.autoMood && previewHour !== undefined && (
                      <button type="button" onClick={() => setPreviewHour(undefined)}>
                        回到真实时间
                      </button>
                    )}
                  </div>
                </div>

                {/* 氛围皮肤 3 选 1 */}
                <div className="wizard-section-head">
                  <span>氛围皮肤（手动固定一套）</span>
                </div>
                <div className="mood-grid">
                  {getMoodsForTemplate(spec.template).map((m) => {
                    const active = !spec.autoMood && resolveSceneTheme(spec).mood.id === m.id
                    return (
                      <button
                        key={m.id}
                        type="button"
                        className={active ? 'mood-card active' : 'mood-card'}
                        onClick={() => {
                          setPreviewHour(undefined)
                          setSpec((s) =>
                            s
                              ? {
                                  ...s,
                                  autoMood: false,
                                  mood: m.id,
                                  customBg: undefined,
                                  environment: {
                                    ...s.environment,
                                    lighting: { ...s.environment.lighting, preset: m.lightingPreset },
                                  },
                                }
                              : s,
                          )
                          showStageToast(`${m.emoji} 已切换氛围皮肤「${m.label}」`)
                        }}
                      >
                        <span
                          className="mood-swatch"
                          style={{ background: `linear-gradient(90deg, ${m.swatch[0]}, ${m.swatch[1]})` }}
                        />
                        <span className="mood-title">
                          {m.emoji} {m.label}
                        </span>
                        <span className="mood-desc">{m.desc}</span>
                      </button>
                    )
                  })}
                </div>

                {/* 自定义配色 */}
                <div className="wizard-subcard">
                  <div className="wizard-subcard-title">自定义配色（可选）</div>
                  <div className="field">
                    <label>影棚背景色</label>
                    <div className="swatch-row">
                      {CUSTOM_BG_SWATCHES.map((sw) => (
                        <button
                          key={sw.color}
                          type="button"
                          title={sw.label}
                          className={spec.customBg === sw.color ? 'swatch-btn active' : 'swatch-btn'}
                          style={{ backgroundColor: sw.color }}
                          onClick={() => setSpec((s) => (s ? { ...s, customBg: sw.color } : s))}
                        />
                      ))}
                      <input
                        type="color"
                        className="swatch-picker"
                        aria-label="自定义影棚背景色"
                        value={spec.customBg || resolveSceneTheme(spec).bgColor}
                        onChange={(e) => setSpec((s) => (s ? { ...s, customBg: e.target.value } : s))}
                      />
                      {spec.customBg && (
                        <button
                          type="button"
                          className="swatch-reset"
                          onClick={() => setSpec((s) => (s ? { ...s, customBg: undefined } : s))}
                        >
                          默认
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="field">
                    <label>正面名字主色</label>
                    <div className="swatch-row">
                      {CUSTOM_TEXT_SWATCHES.map((sw) => (
                        <button
                          key={sw.color}
                          type="button"
                          title={sw.label}
                          className={spec.customTextColor === sw.color ? 'swatch-btn active' : 'swatch-btn'}
                          style={{ backgroundColor: sw.color }}
                          onClick={() => setSpec((s) => (s ? { ...s, customTextColor: sw.color } : s))}
                        />
                      ))}
                      <input
                        type="color"
                        className="swatch-picker"
                        aria-label="自定义正面名字主色"
                        value={spec.customTextColor || resolveSceneTheme(spec).accent}
                        onChange={(e) => setSpec((s) => (s ? { ...s, customTextColor: e.target.value } : s))}
                      />
                      {spec.customTextColor && (
                        <button
                          type="button"
                          className="swatch-reset"
                          onClick={() => setSpec((s) => (s ? { ...s, customTextColor: undefined } : s))}
                        >
                          默认
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* 折叠抽屉 1：联系方式（微信 / 个人网站 / 社交链接） */}
                <div className="wizard-drawer">
                  <button
                    type="button"
                    className={contactOpen ? 'wizard-drawer-trig open' : 'wizard-drawer-trig'}
                    onClick={() => setContactOpen((v) => !v)}
                  >
                    <span className="trig-left">
                      <span>🔗 添加微信 / 个人网站 / 社交链接（选填）</span>
                    </span>
                    <IconChevronDown size={15} className="chev" />
                  </button>
                  {contactOpen && (
                    <div className="wizard-drawer-body contact-body">
                      <div className="field">
                        <label>个人网站</label>
                        <input
                          value={form.website}
                          placeholder="https://…"
                          onChange={(e) => setForm({ ...form, website: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>社交链接（最多 4 条，微信支持一键复制）</label>
                        {form.links.map((l, i) => (
                          <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            <div className="link-row">
                              <select
                                value={l.type}
                                onChange={(e) => {
                                  const links = [...form.links]
                                  const t = LINK_TYPES.find((x) => x.type === e.target.value)!
                                  links[i] = { ...links[i], type: t.type, label: t.label }
                                  setForm({ ...form, links })
                                }}
                              >
                                {LINK_TYPES.map((t) => (
                                  <option key={t.type} value={t.type}>
                                    {t.label}
                                  </option>
                                ))}
                              </select>
                              <input
                                value={l.url}
                                placeholder={
                                  l.type === 'wechat'
                                    ? '请输入微信号'
                                    : l.type === 'email'
                                      ? 'name@example.com'
                                      : 'https://…'
                                }
                                onChange={(e) => {
                                  const links = [...form.links]
                                  links[i] = { ...links[i], url: e.target.value }
                                  setForm({ ...form, links })
                                }}
                              />
                              <button
                                type="button"
                                style={{ flex: 'none', width: 34, padding: 0 }}
                                onClick={() => setForm({ ...form, links: form.links.filter((_, j) => j !== i) })}
                                aria-label="删除链接"
                              >
                                ×
                              </button>
                            </div>
                            {linkErrors[i] && <span className="err">{linkErrors[i]}</span>}
                          </div>
                        ))}
                        {form.links.length < 4 && (
                          <button
                            type="button"
                            className="soft-chip-btn"
                            style={{ alignSelf: 'flex-start' }}
                            onClick={() => {
                              const t = LINK_TYPES[form.links.length % LINK_TYPES.length]
                              setForm({ ...form, links: [...form.links, { type: t.type, label: t.label, url: '' }] })
                            }}
                          >
                            + 添加微信 / 社交链接
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* 折叠抽屉 2：高级场景微调 & AI 定制 */}
                <div className="wizard-drawer">
                  <button
                    type="button"
                    className={advancedOpen ? 'wizard-drawer-trig open' : 'wizard-drawer-trig'}
                    onClick={() => setAdvancedOpen((v) => !v)}
                  >
                    <span className="trig-left">
                      <IconSliders size={14} />
                      <span>高级场景微调 & AI 灵感定制</span>
                    </span>
                    <IconChevronDown size={15} className="chev" />
                  </button>
                  {advancedOpen && (
                    <div className="wizard-drawer-body advanced-body-inner">
                      <div className="field">
                        <label>光照氛围</label>
                        {spec.autoMood ? (
                          <div className="auto-mood-sub">
                            已由「自动昼夜切换」动态接管当前光照；如需手动指定，请先关闭上方自动昼夜开关。
                          </div>
                        ) : (
                          <div className="seg-group">
                            {(
                              [
                                ['morning', '清晨'],
                                ['noon', '正午'],
                                ['golden_hour', '黄金时刻'],
                                ['dusk', '黄昏'],
                                ['overcast', '阴天'],
                                ['night', '夜晚'],
                              ] as const
                            ).map(([presetVal, presetLabel]) => (
                              <button
                                key={presetVal}
                                type="button"
                                className={
                                  spec.environment.lighting.preset === presetVal ? 'seg-btn active' : 'seg-btn'
                                }
                                onClick={() =>
                                  patchEnv({
                                    lighting: { ...spec.environment.lighting, preset: presetVal },
                                  })
                                }
                              >
                                {presetLabel}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="field">
                        <label>雾气浓度：{spec.environment.lighting.fog.toFixed(2)}</label>
                        <input
                          type="range"
                          min={0}
                          max={0.6}
                          step={0.02}
                          value={spec.environment.lighting.fog}
                          onChange={(e) =>
                            patchEnv({
                              lighting: { ...spec.environment.lighting, fog: Number(e.target.value) },
                            })
                          }
                        />
                      </div>

                      <div className="field">
                        <label>
                          {spec.template === 'city'
                            ? '模块密度'
                            : spec.template === 'coast'
                              ? '椰林密度'
                              : spec.template === 'sakura_garden'
                                ? '樱花密度'
                                : spec.template === 'snow_cabin'
                                  ? '雪松密度'
                                  : spec.template === 'christmas_village'
                                    ? '冷杉密度'
                                    : '植被密度'}
                        </label>
                        <div className="seg-group">
                          {(
                            [
                              ['low', '稀疏'],
                              ['medium', '适中'],
                              ['high', '茂密'],
                            ] as const
                          ).map(([denVal, denLabel]) => (
                            <button
                              key={denVal}
                              type="button"
                              className={
                                spec.environment.foliage.density === denVal ? 'seg-btn active' : 'seg-btn'
                              }
                              onClick={() =>
                                patchEnv({
                                  foliage: { ...spec.environment.foliage, density: denVal },
                                })
                              }
                            >
                              {denLabel}
                            </button>
                          ))}
                        </div>
                      </div>

                      {spec.template !== 'city' && spec.template !== 'christmas_village' && (
                        <div className="inline-toggle-row">
                          <span>
                            {spec.template === 'coast'
                              ? '显示大海'
                              : spec.template === 'sakura_garden'
                                ? '显示锦鲤池'
                                : spec.template === 'snow_cabin'
                                  ? '显示冰湖'
                                  : '显示水面'}
                          </span>
                          <ToggleSwitch
                            checked={spec.environment.water.enabled}
                            ariaLabel="显示水面开关"
                            onChange={(checked) =>
                              patchEnv({ water: { ...spec.environment.water, enabled: checked } })
                            }
                          />
                        </div>
                      )}

                      <div className="field">
                        <label>AI 灵感定制（描述想法重新规划地形与氛围）</label>
                        <textarea
                          value={ideaText}
                          maxLength={200}
                          rows={2}
                          placeholder='如："左边要一座小山，中间凹一片洼地，黄昏的感觉"'
                          onChange={(e) => setIdeaText(e.target.value)}
                        />
                      </div>
                      <button type="button" className="btn-inline" onClick={onGenerate} disabled={!!progress}>
                        <IconSparkles size={14} />
                        <span>{progress ? 'AI 生成中…' : 'AI 灵感生成场景'}</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 底部：顺滑推进导航条 */}
          <div className="side-footer wizard-footer">
            {step > 0 ? (
              <button
                type="button"
                className="wizard-prev-btn"
                onClick={() => {
                  setNotice(null)
                  setStep((step - 1) as WizardStep)
                }}
              >
                ← 上一步
              </button>
            ) : (
              <span className="wizard-footer-hint">支持 360° 拖动预览</span>
            )}

            <div className="wizard-footer-right">
              {currentStepMeta.optional && (
                <button
                  type="button"
                  className="wizard-skip-btn"
                  onClick={() => {
                    setNotice(null)
                    setStep((step + 1) as WizardStep)
                  }}
                >
                  先跳过
                </button>
              )}
              <button
                type="button"
                className="primary wizard-next-btn"
                onClick={handleNextStep}
                disabled={!!progress || !spec}
              >
                {step < 4
                  ? `${currentStepMeta.nextLabel} →`
                  : session
                    ? '✨ 发布我的 3D 名片'
                    : '✨ 登录后发布名片'}
              </button>
            </div>
          </div>
        </aside>

        <main className={`stage ${isDark ? 'stage-dark' : 'stage-light'}`}>
          {spec ? (
            <>
              <div className="view-tabs" aria-label="视角切换">
                <button className={view === 'front' ? 'active' : ''} onClick={() => setView('front')}>
                  正面
                </button>
                <button className={view === 'back' ? 'active' : ''} onClick={() => setView('back')}>
                  背面
                </button>
                <button className={view === 'commercial' ? 'active' : ''} onClick={() => setView('commercial')}>
                  自由视角
                </button>
              </div>
              <div className="stage-actions">
                <button
                  type="button"
                  className={soundOn ? 'active' : ''}
                  title="开启/关闭当前微缩世界的环境氛围音与彩蛋音效"
                  onClick={() => resolvedTheme && toggleSound(spec.template, resolvedTheme.isDark)}
                >
                  {soundOn ? <IconSoundOn size={14} /> : <IconSoundOff size={14} />}
                  <span>氛围音</span>
                </button>
                <button
                  type="button"
                  disabled={posterBusy}
                  title="生成 16:9 微信分享名片卡（可复制粘贴发微信或保存图片）"
                  onClick={() => void onOpenSharePoster(!!publish, posterFormat)}
                >
                  <IconImage size={14} />
                  <span>{posterBusy ? '生成中…' : '分享海报'}</span>
                </button>
              </div>
              {stageToast && <div className="stage-live-toast">{stageToast}</div>}
              <div className="canvas-host" ref={stageHostRef}>
                {hasWebGL() ? (
                  <SceneErrorBoundary
                    fallback={
                      <div className="static-card">
                        <div className="inner">
                          <strong>{form.name || '姓名'}</strong>
                          <span className="muted">{form.title}</span>
                          <span className="hint">当前浏览器不支持 WebGL，已切换为静态预览。</span>
                        </div>
                      </div>
                    }
                  >
                    <CardScene
                      spec={spec}
                      profile={profileForPreview}
                      view={view}
                      hourOverride={previewHour}
                      showGuide={view !== 'back'}
                      qrText={publish?.url || 'https://3d.card'}
                    />
                  </SceneErrorBoundary>
                ) : (
                  <div className="static-card">
                    <div className="inner">
                      <strong>{form.name || '姓名'}</strong>
                      <span className="muted">{form.title}</span>
                      <span className="hint">当前浏览器不支持 WebGL，已切换为静态预览。</span>
                    </div>
                  </div>
                )}
              </div>
              <div className="stage-tip">拖动旋转 · 点击角色/动物/主景触发互动彩蛋 · 翻看背面二维码</div>
            </>
          ) : (
            <div className="loading-screen">选一个模板，换上你的信息，微调后发布</div>
          )}
        </main>
      </div>

      <LoginModal
        open={loginModal.open}
        reason={loginModal.reason}
        onClose={() => {
          pendingActionRef.current = null
          setLoginModal({ open: false, reason: '' })
        }}
        onSuccess={() => {
          setLoginModal({ open: false, reason: '' })
          showStageToast('✓ 登录成功！')
        }}
      />

      <PublishModal
        open={publishModalOpen}
        publish={publish}
        cardId={cardId}
        posterBusy={posterBusy}
        onClose={() => setPublishModalOpen(false)}
        onDownloadPoster={() => {
          setPublishModalOpen(false)
          void onOpenSharePoster(true, 'landscape')
        }}
        onCopied={(ok) =>
          ok
            ? showStageToast('🔗 链接已复制，可直接粘贴发给好友')
            : setNotice({ kind: 'warn', text: '复制失败，请手动长按链接复制' })
        }
      />

      <SharePosterModal
        open={posterOpen}
        format={posterFormat}
        dataUrl={posterDataUrl}
        busy={posterBusy}
        isPreview={!posterUsePublishedQr || !publish?.qr}
        shareUrl={publish?.url}
        filenameBase={form.name || 'my-3d-card'}
        onFormatChange={(fmt) => void onOpenSharePoster(posterUsePublishedQr, fmt)}
        onClose={() => setPosterOpen(false)}
        onRequestPublish={
          !publish?.qr
            ? () => {
                setPosterOpen(false)
                void onPublish()
              }
            : undefined
        }
        onFeedback={(msg) => showStageToast(msg)}
      />
    </div>
  )
}

export function EditorPage() {
  return <Editor />
}
