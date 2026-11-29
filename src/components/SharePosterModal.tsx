import { useState } from 'react'
import { copyDataUrlToClipboard, downloadDataUrl, type PosterFormat } from '../lib/poster'
import { IconCopy, IconDownload, IconImage, IconSparkles } from './Icons'

export function SharePosterModal({
  open,
  format,
  dataUrl,
  busy,
  isPreview,
  shareUrl,
  filenameBase,
  onFormatChange,
  onClose,
  onRequestPublish,
  onFeedback,
}: {
  open: boolean
  format: PosterFormat
  dataUrl: string | null
  busy: boolean
  isPreview?: boolean
  shareUrl?: string | null
  filenameBase: string
  onFormatChange: (fmt: PosterFormat) => void
  onClose: () => void
  onRequestPublish?: () => void
  onFeedback?: (msg: string) => void
}) {
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')

  if (!open) return null

  const safeBase = (filenameBase.trim() || 'my-3d-card').replace(/[\\/:*?"<>|]/g, '_')
  const fileSuffix = format === 'landscape' ? 'wechat-16x9' : 'poster-vertical'

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card login-card poster-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="poster-modal-head">
          <div className="poster-modal-title">
            <IconImage size={16} />
            <h2>分享 3D 实景海报</h2>
          </div>
          <button
            type="button"
            aria-label="关闭分享海报弹窗"
            style={{ padding: '4px 10px', borderRadius: 8 }}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="poster-mode-tabs" role="tablist" aria-label="选择海报版式">
          <button
            type="button"
            className={format === 'landscape' ? 'active' : ''}
            onClick={() => onFormatChange('landscape')}
          >
            微信 16:9 横版卡（推荐）
          </button>
          <button
            type="button"
            className={format === 'portrait' ? 'active' : ''}
            onClick={() => onFormatChange('portrait')}
          >
            小红书 / 朋友圈竖版海报
          </button>
        </div>

        <div className="poster-preview-wrap">
          {busy || !dataUrl ? (
            <div className="poster-loading">
              <span className="spin" />
              <span>正在合成高清 3D 海报…</span>
            </div>
          ) : (
            <img
              className={format === 'portrait' ? 'poster-preview-img portrait' : 'poster-preview-img'}
              src={dataUrl}
              alt="3D 名片分享海报预览"
            />
          )}
        </div>

        <div className="poster-hint">
          {format === 'landscape'
            ? '专为微信聊天/转发优化：好友不用点链接即可看到 3D 实景，长按识别图中二维码直达名片。'
            : '适合发小红书与朋友圈：完整竖版展示 3D 世界、简介徽章与扫码名片。'}
        </div>

        {isPreview && onRequestPublish && (
          <div className="notice warn poster-preview-warn">
            <span>当前为预览版（未发布占位码）；发布名片后可嵌入你的专属可识别二维码。</span>
            <button type="button" className="primary btn-inline" onClick={onRequestPublish}>
              <IconSparkles size={13} />
              <span>立即发布生成正式码</span>
            </button>
          </div>
        )}

        <div className="poster-actions-row">
          <button
            type="button"
            className="primary btn-inline"
            style={{ flex: 1 }}
            disabled={busy || !dataUrl}
            onClick={async () => {
              if (!dataUrl) return
              const ok = await copyDataUrlToClipboard(dataUrl)
              setCopyState(ok ? 'ok' : 'fail')
              window.setTimeout(() => setCopyState('idle'), 2400)
              onFeedback?.(
                ok
                  ? '海报已复制到剪贴板！在微信聊天框直接粘贴即可发送'
                  : '当前环境不支持剪贴板写入图片，请点击「保存高清图」后发送',
              )
            }}
          >
            <IconCopy size={14} />
            <span>
              {copyState === 'ok'
                ? '已复制，去微信粘贴'
                : copyState === 'fail'
                  ? '请直接保存图片'
                  : '复制图片（粘贴发微信）'}
            </span>
          </button>
          <button
            type="button"
            className="btn-inline"
            disabled={busy || !dataUrl}
            onClick={() => {
              if (!dataUrl) return
              downloadDataUrl(dataUrl, `3d-card-${safeBase}-${fileSuffix}.png`)
              onFeedback?.('高清海报已保存到本地！发微信给好友可长按扫码')
            }}
          >
            <IconDownload size={14} />
            <span>保存高清 PNG</span>
          </button>
          {shareUrl && (
            <button
              type="button"
              className="btn-inline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(shareUrl)
                  onFeedback?.('名片公开链接已复制')
                } catch {
                  onFeedback?.('请长按或手动复制名片链接')
                }
              }}
            >
              <IconCopy size={14} />
              <span>复制链接</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
