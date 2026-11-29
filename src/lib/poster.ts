import type { SceneSpec } from '../contracts/scene-spec'
import { resolveSceneTheme } from '../contracts/moods'
import { getAccessoryInfo } from '../contracts/accessories'
import { getMbtiInfo } from '../contracts/mbti'
import type { CardProfile } from '../scene-engine/cardTexture'

export type PosterFormat = 'landscape' | 'portrait'

export interface PosterOptions {
  sourceCanvas: HTMLCanvasElement | null
  profile: CardProfile
  spec: SceneSpec
  qrDataUrl?: string | null
  isPreview?: boolean
  format?: PosterFormat
  hourOverride?: number
}

interface PosterTheme {
  bg: string
  bgSubtle: string
  cardBg: string
  cardBorder: string
  titleColor: string
  subColor: string
  accent: string
  tag: string
  qrBoxBg: string
  qrText: string
  frameBg: string
  isDark: boolean
}

function shiftHex(hex: string, delta: number): string {
  const c = hex.replace('#', '')
  const n = parseInt(c, 16)
  if (c.length !== 6 || Number.isNaN(n)) return hex
  const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v)))
  const r = clamp(((n >> 16) & 255) + delta)
  const g = clamp(((n >> 8) & 255) + delta)
  const b = clamp((n & 255) + delta)
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

function themeForScene(spec: SceneSpec, hourOverride?: number): PosterTheme {
  const { mood, bgColor, isDark, accent } = resolveSceneTheme(spec, hourOverride)
  if (isDark) {
    return {
      bg: bgColor,
      bgSubtle: shiftHex(bgColor, 14),
      cardBg: '#0f172a',
      cardBorder: `${accent}48`,
      titleColor: '#f1f7ff',
      subColor: '#98aec6',
      accent,
      tag: mood.posterTag,
      qrBoxBg: '#162238',
      qrText: '#d4e9fc',
      frameBg: shiftHex(bgColor, 8),
      isDark: true,
    }
  }
  return {
    bg: bgColor,
    bgSubtle: shiftHex(bgColor, -14),
    cardBg: '#ffffff',
    cardBorder: 'rgba(28, 42, 50, 0.12)',
    titleColor: '#1e2f38',
    subColor: '#5a6d77',
    accent,
    tag: mood.posterTag,
    qrBoxBg: '#f6f9fb',
    qrText: '#2c4654',
    frameBg: shiftHex(bgColor, -8),
    isDark: false,
  }
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

function medianChannel(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

/** 扫描并围绕 3D 名片主体紧凑包围盒居中放大绘制，消除过大纯色留白 */
function drawFittedSceneCanvas(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement | null,
  frameX: number,
  frameY: number,
  frameW: number,
  frameH: number,
  fallbackBg: string,
  fillW = 0.82,
  fillH = 0.78,
) {
  ctx.fillStyle = fallbackBg
  ctx.fillRect(frameX, frameY, frameW, frameH)
  if (!sourceCanvas || sourceCanvas.width <= 0 || sourceCanvas.height <= 0) return

  const sw = sourceCanvas.width
  const sh = sourceCanvas.height
  let srcCx = sw / 2
  let srcCy = sh / 2
  let srcW = sw * 0.65
  let srcH = sh * 0.65

  try {
    const ratio = Math.min(1, 320 / Math.max(sw, sh))
    const aw = Math.max(24, Math.round(sw * ratio))
    const ah = Math.max(24, Math.round(sh * ratio))
    const probe = document.createElement('canvas')
    probe.width = aw
    probe.height = ah
    const pctx = probe.getContext('2d')
    if (pctx) {
      pctx.drawImage(sourceCanvas, 0, 0, aw, ah)
      const data = pctx.getImageData(0, 0, aw, ah).data
      const samplePts: [number, number][] = [
        [2, 2],
        [aw - 3, 2],
        [2, ah - 3],
        [aw - 3, ah - 3],
        [Math.floor(aw / 2), 2],
        [Math.floor(aw / 2), ah - 3],
        [2, Math.floor(ah / 2)],
        [aw - 3, Math.floor(ah / 2)],
      ]
      const rs: number[] = []
      const gs: number[] = []
      const bs: number[] = []
      for (const [sx, sy] of samplePts) {
        const idx = (sy * aw + sx) * 4
        rs.push(data[idx])
        gs.push(data[idx + 1])
        bs.push(data[idx + 2])
      }
      const bgR = medianChannel(rs)
      const bgG = medianChannel(gs)
      const bgB = medianChannel(bs)

      // 用画布真实背景色填充展示窗，避免 toneMapping 色差产生拼接边缘
      ctx.fillStyle = `rgb(${bgR}, ${bgG}, ${bgB})`
      ctx.fillRect(frameX, frameY, frameW, frameH)

      const rowCounts = new Uint16Array(ah)
      const colCounts = new Uint16Array(aw)
      let weightedX = 0
      let weightedY = 0
      let totalHits = 0

      for (let y = 0; y < ah; y++) {
        for (let x = 0; x < aw; x++) {
          const i = (y * aw + x) * 4
          if (data[i + 3] < 20) continue
          const diff = Math.abs(data[i] - bgR) + Math.abs(data[i + 1] - bgG) + Math.abs(data[i + 2] - bgB)
          if (diff > 22) {
            rowCounts[y]++
            colCounts[x]++
            weightedX += x
            weightedY += y
            totalHits++
          }
        }
      }

      if (totalHits > 40) {
        const minRowPx = Math.max(3, Math.round(aw * 0.012))
        const minColPx = Math.max(3, Math.round(ah * 0.012))
        const gapY = Math.round(ah * 0.055)
        const gapX = Math.round(aw * 0.055)

        const cy = Math.min(ah - 1, Math.max(0, Math.round(weightedY / totalHits)))
        const cx = Math.min(aw - 1, Math.max(0, Math.round(weightedX / totalHits)))

        let minY = cy
        for (let y = cy, gap = 0; y >= 0; y--) {
          if (rowCounts[y] >= minRowPx) {
            minY = y
            gap = 0
          } else if (++gap > gapY) break
        }
        let maxY = cy
        for (let y = cy, gap = 0; y < ah; y++) {
          if (rowCounts[y] >= minRowPx) {
            maxY = y
            gap = 0
          } else if (++gap > gapY) break
        }
        let minX = cx
        for (let x = cx, gap = 0; x >= 0; x--) {
          if (colCounts[x] >= minColPx) {
            minX = x
            gap = 0
          } else if (++gap > gapX) break
        }
        let maxX = cx
        for (let x = cx, gap = 0; x < aw; x++) {
          if (colCounts[x] >= minColPx) {
            maxX = x
            gap = 0
          } else if (++gap > gapX) break
        }

        const bw = (maxX - minX + 1) / ratio
        const bh = (maxY - minY + 1) / ratio
        if (bw >= sw * 0.14 && bh >= sh * 0.14) {
          srcCx = ((minX + maxX) / 2) / ratio
          srcCy = ((minY + maxY) / 2) / ratio
          srcW = bw
          srcH = bh
        }
      }
    }
  } catch {
    // 若读取像素失败则退回默认居中缩放
  }

  const scale = Math.min((frameW * fillW) / srcW, (frameH * fillH) / srcH, 2.8)
  const dw = sw * scale
  const dh = sh * scale
  const dx = frameX + frameW / 2 - srcCx * scale
  const dy = frameY + frameH / 2 - srcCy * scale
  ctx.drawImage(sourceCanvas, dx, dy, dw, dh)
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = []
  let line = ''
  for (const ch of text) {
    if (ch === '\n') {
      lines.push(line)
      line = ''
      if (lines.length >= maxLines) return lines
      continue
    }
    if (ctx.measureText(line + ch).width > maxWidth) {
      // 避头点规则：标点符号不单独置于行首
      if (/^[。，！？；：、,.!?;:）」』》】]$/.test(ch) && line.length > 1) {
        const tail = line.slice(-1)
        lines.push(line.slice(0, -1))
        line = tail + ch
      } else {
        lines.push(line)
        line = ch
      }
      if (lines.length >= maxLines) {
        lines[lines.length - 1] = lines[lines.length - 1].slice(0, -1) + '…'
        return lines
      }
    } else {
      line += ch
    }
  }
  if (line && lines.length < maxLines) lines.push(line)
  return lines
}

/** 生成 1920×1080（16:9）微信聊天/转发专用横版 3D 实景名片卡 */
export async function generateWeChatCardPoster(opts: PosterOptions): Promise<string> {
  const W = 1920
  const H = 1080
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const theme = themeForScene(opts.spec, opts.hourOverride)

  // 1. 全图渐变背景 + 左区微弱环境光晕
  const bgGrad = ctx.createLinearGradient(0, 0, W, H)
  bgGrad.addColorStop(0, theme.bg)
  bgGrad.addColorStop(1, theme.bgSubtle)
  ctx.fillStyle = bgGrad
  ctx.fillRect(0, 0, W, H)

  const glow = ctx.createRadialGradient(600, 520, 40, 600, 520, 660)
  glow.addColorStop(0, `${theme.accent}22`)
  glow.addColorStop(1, `${theme.accent}00`)
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, W, H)

  // 2. 左侧 3D 实景展示窗 (1120 × 976)
  const frameX = 52
  const frameY = 52
  const frameW = 1120
  const frameH = 976

  ctx.save()
  ctx.shadowColor = theme.isDark ? 'rgba(0, 0, 0, 0.62)' : 'rgba(24, 34, 48, 0.16)'
  ctx.shadowBlur = 44
  ctx.shadowOffsetY = 16
  ctx.fillStyle = theme.bg
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 36)
  ctx.fill()
  ctx.restore()

  ctx.save()
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 36)
  ctx.clip()
  drawFittedSceneCanvas(ctx, opts.sourceCanvas, frameX, frameY, frameW, frameH, theme.bg, 0.82, 0.78)

  // 左上角主题标签胶囊
  const pillGlass = theme.isDark ? 'rgba(15, 21, 34, 0.72)' : 'rgba(255, 255, 255, 0.84)'
  const pillBorder = theme.isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(20, 30, 42, 0.1)'
  ctx.font = '700 20px "Segoe UI", "PingFang SC", sans-serif'
  const tagW = Math.min(460, ctx.measureText(theme.tag).width + 58)
  ctx.fillStyle = pillGlass
  drawRoundedRect(ctx, frameX + 28, frameY + 28, tagW, 46, 23)
  ctx.fill()
  ctx.strokeStyle = pillBorder
  ctx.lineWidth = 1.5
  drawRoundedRect(ctx, frameX + 28, frameY + 28, tagW, 46, 23)
  ctx.stroke()

  ctx.fillStyle = theme.accent
  ctx.beginPath()
  ctx.arc(frameX + 52, frameY + 51, 6, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = theme.titleColor
  ctx.textBaseline = 'middle'
  ctx.fillText(theme.tag, frameX + 68, frameY + 52)

  // 左下角 3D 交互钩子提示胶囊
  const hookLabel = '3D 微缩实景 · 支持 360° 旋转与点击彩蛋'
  ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif'
  const hookW = ctx.measureText(hookLabel).width + 44
  ctx.fillStyle = pillGlass
  drawRoundedRect(ctx, frameX + 28, frameY + frameH - 72, hookW, 44, 22)
  ctx.fill()
  ctx.strokeStyle = pillBorder
  drawRoundedRect(ctx, frameX + 28, frameY + frameH - 72, hookW, 44, 22)
  ctx.stroke()
  ctx.fillStyle = theme.titleColor
  ctx.fillText(hookLabel, frameX + 50, frameY + frameH - 49)
  ctx.textBaseline = 'alphabetic'
  ctx.restore()

  ctx.strokeStyle = theme.cardBorder
  ctx.lineWidth = 3
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 36)
  ctx.stroke()

  // 3. 右侧名片信息与微信长按扫码卡片 (660 × 976)
  const cardX = 1208
  const cardY = 52
  const cardW = 660
  const cardH = 976

  ctx.save()
  ctx.shadowColor = theme.isDark ? 'rgba(0, 0, 0, 0.56)' : 'rgba(24, 34, 48, 0.1)'
  ctx.shadowBlur = 36
  ctx.shadowOffsetY = 14
  ctx.fillStyle = theme.cardBg
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36)
  ctx.fill()
  ctx.restore()

  ctx.strokeStyle = theme.cardBorder
  ctx.lineWidth = 2
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36)
  ctx.stroke()

  const infoX = cardX + 48
  const infoMaxW = cardW - 96
  let curY = cardY + 96

  const avatarImg = opts.profile.avatarUrl ? await loadImage(opts.profile.avatarUrl) : null
  const textStartX = avatarImg ? infoX + 108 : infoX
  const textMaxW = avatarImg ? infoMaxW - 108 : infoMaxW

  if (avatarImg) {
    const ax = infoX + 44
    const ay = cardY + 94
    const ar = 44
    ctx.save()
    ctx.beginPath()
    ctx.arc(ax, ay, ar, 0, Math.PI * 2)
    ctx.closePath()
    ctx.clip()
    ctx.drawImage(avatarImg, ax - ar, ay - ar, ar * 2, ar * 2)
    ctx.restore()

    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 3.5
    ctx.beginPath()
    ctx.arc(ax, ay, ar + 2, 0, Math.PI * 2)
    ctx.stroke()
  }

  const name = (opts.profile.name || '我的 3D 名片').slice(0, 18)
  const nameSize = name.length > 8 ? 42 : 52
  ctx.fillStyle = theme.titleColor
  ctx.font = `800 ${nameSize}px "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif`
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(name, textStartX, curY, textMaxW)
  curY += 46

  const title = (opts.profile.title || '3D 数字名片创作者').slice(0, 28)
  ctx.fillStyle = theme.accent
  ctx.font = '600 26px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(title, textStartX, curY, textMaxW)
  curY = Math.max(curY + 38, cardY + 162)

  // MBTI + 微缩挂件徽章
  const mbtiInfo = getMbtiInfo(opts.profile.mbti)
  const accInfo = getAccessoryInfo(opts.profile.accessory)
  if (mbtiInfo || accInfo) {
    const pillH = 48
    const pillY = curY
    let nextX = infoX

    if (mbtiInfo) {
      const mbtiImg = await loadImage(mbtiInfo.avatar)
      const pillLabel = `${mbtiInfo.code} · ${mbtiInfo.title}`
      ctx.font = '700 21px "PingFang SC", "Microsoft YaHei", sans-serif'
      const pillW = Math.min(infoMaxW, (mbtiImg ? 64 : 24) + ctx.measureText(pillLabel).width + 22)

      ctx.fillStyle = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.045)'
      drawRoundedRect(ctx, nextX, pillY, pillW, pillH, 24)
      ctx.fill()
      ctx.strokeStyle = mbtiInfo.color
      ctx.lineWidth = 2
      drawRoundedRect(ctx, nextX, pillY, pillW, pillH, 24)
      ctx.stroke()

      if (mbtiImg) ctx.drawImage(mbtiImg, nextX + 9, pillY + 5, 38, 38)
      ctx.fillStyle = theme.titleColor
      ctx.textBaseline = 'middle'
      ctx.fillText(pillLabel, nextX + (mbtiImg ? 56 : 18), pillY + pillH / 2 + 1)
      ctx.textBaseline = 'alphabetic'
      nextX += pillW + 10
    }

    if (accInfo) {
      const accLabel = `${accInfo.emoji} ${accInfo.label}`
      ctx.font = '600 20px "PingFang SC", "Microsoft YaHei", "Segoe UI Emoji", sans-serif'
      const accW = Math.min(infoMaxW, ctx.measureText(accLabel).width + 32)
      const fitsSameRow = !mbtiInfo || nextX + accW <= infoX + infoMaxW
      const accX = fitsSameRow ? nextX : infoX
      const accY = fitsSameRow ? pillY : pillY + pillH + 10

      ctx.fillStyle = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.045)'
      drawRoundedRect(ctx, accX, accY, accW, pillH, 24)
      ctx.fill()
      ctx.strokeStyle = accInfo.accent
      ctx.lineWidth = 2
      drawRoundedRect(ctx, accX, accY, accW, pillH, 24)
      ctx.stroke()

      ctx.fillStyle = theme.titleColor
      ctx.textBaseline = 'middle'
      ctx.fillText(accLabel, accX + 16, accY + pillH / 2 + 1)
      ctx.textBaseline = 'alphabetic'
      curY = accY + pillH + 40
    } else {
      curY += pillH + 40
    }
  } else {
    curY += 16
  }

  // 分割细线
  ctx.strokeStyle = theme.cardBorder
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(infoX, curY - 14)
  ctx.lineTo(infoX + infoMaxW, curY - 14)
  ctx.stroke()
  curY += 20

  // 个人简介（最多 3 行）
  const bio = (opts.profile.bio || '用微缩世界讲述个人故事，长按识别下方二维码体验 3D 交互名片。').trim()
  ctx.fillStyle = theme.subColor
  ctx.font = '400 24px "PingFang SC", "Microsoft YaHei", sans-serif'
  const bioLines = wrapLines(ctx, bio, infoMaxW, 3)
  for (const l of bioLines) {
    ctx.fillText(l, infoX, curY)
    curY += 38
  }

  // 链接 / 打招呼摘要
  const links = (opts.profile.links ?? []).filter((l) => l.url.trim()).slice(0, 3)
  if (links.length > 0) {
    const linkSummary = links.map((l) => l.label).join('  ·  ')
    ctx.fillStyle = theme.accent
    ctx.font = '600 21px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText(linkSummary, infoX, Math.min(curY + 12, 636), infoMaxW)
  } else if (opts.profile.greeting?.trim()) {
    ctx.fillStyle = theme.accent
    ctx.font = '600 21px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText(`“${opts.profile.greeting.trim()}”`, infoX, Math.min(curY + 12, 636), infoMaxW)
  }

  // 4. 微信专用“长按识别二维码”高对比度底部 Dock (564 × 304)
  const qrDockX = infoX
  const qrDockW = infoMaxW
  const qrDockH = 304
  const qrDockY = cardY + cardH - 46 - qrDockH

  ctx.fillStyle = theme.qrBoxBg
  drawRoundedRect(ctx, qrDockX, qrDockY, qrDockW, qrDockH, 26)
  ctx.fill()
  ctx.strokeStyle = `${theme.accent}38`
  ctx.lineWidth = 2
  drawRoundedRect(ctx, qrDockX, qrDockY, qrDockW, qrDockH, 26)
  ctx.stroke()

  const qrSizeOuter = 252
  const qrX = qrDockX + 26
  const qrY = qrDockY + Math.round((qrDockH - qrSizeOuter) / 2)
  const qrImg = opts.qrDataUrl ? await loadImage(opts.qrDataUrl) : null

  if (qrImg) {
    // 微信长按识别极度依赖纯白静区和锐利黑白边界
    ctx.fillStyle = '#ffffff'
    drawRoundedRect(ctx, qrX, qrY, qrSizeOuter, qrSizeOuter, 18)
    ctx.fill()
    ctx.save()
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(qrImg, qrX + 12, qrY + 12, qrSizeOuter - 24, qrSizeOuter - 24)
    ctx.restore()
  } else {
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 2
    ctx.setLineDash([8, 8])
    drawRoundedRect(ctx, qrX + 8, qrY + 8, qrSizeOuter - 16, qrSizeOuter - 16, 18)
    ctx.stroke()
    ctx.setLineDash([])

    ctx.fillStyle = theme.accent
    ctx.font = '700 23px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(opts.isPreview ? '预览模式' : '专属名片码', qrX + qrSizeOuter / 2, qrY + 116)
    ctx.fillStyle = theme.subColor
    ctx.font = '400 19px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText('发布后生成二维码', qrX + qrSizeOuter / 2, qrY + 154)
    ctx.textAlign = 'left'
  }

  const guideX = qrX + qrSizeOuter + 28
  const guideW = qrDockX + qrDockW - guideX - 20

  // 「微信扫码直达」微徽章
  ctx.fillStyle = `${theme.accent}22`
  drawRoundedRect(ctx, guideX, qrY + 24, 152, 34, 17)
  ctx.fill()
  ctx.fillStyle = theme.accent
  ctx.font = '700 18px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillText('微信扫码直达', guideX + 20, qrY + 42)
  ctx.textBaseline = 'alphabetic'

  ctx.fillStyle = theme.titleColor
  ctx.font = '800 30px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText('长按识别二维码', guideX, qrY + 104, guideW)

  ctx.fillStyle = theme.accent
  ctx.font = '700 24px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText('进入我的 3D 名片', guideX, qrY + 148, guideW)

  ctx.fillStyle = theme.subColor
  ctx.font = '400 18px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText('360° 转动 · 点击有彩蛋', guideX, qrY + 196, guideW)
  ctx.fillText('3D 微缩数字名片', guideX, qrY + 234, guideW)

  return canvas.toDataURL('image/png')
}

/** 生成 1080×1620 竖版高清「炫耀海报」并返回 PNG DataURL */
async function generatePortraitPoster(opts: PosterOptions): Promise<string> {
  const W = 1080
  const H = 1620
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')!
  const theme = themeForScene(opts.spec, opts.hourOverride)

  // 1. 背景渐变
  const bgGrad = ctx.createLinearGradient(0, 0, 0, H)
  bgGrad.addColorStop(0, theme.bg)
  bgGrad.addColorStop(1, theme.bgSubtle)
  ctx.fillStyle = bgGrad
  ctx.fillRect(0, 0, W, H)

  // 2. 顶部主题标签与品牌字样
  ctx.fillStyle = theme.accent
  ctx.font = '700 24px "Segoe UI", "PingFang SC", sans-serif'
  ctx.textBaseline = 'middle'
  ctx.fillText(theme.tag, 64, 72)

  ctx.fillStyle = theme.subColor
  ctx.font = '500 24px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'right'
  ctx.fillText('3D 微缩数字名片', W - 64, 72)
  ctx.textAlign = 'left'

  // 3. 中部圆角展示窗 (960 × 760)
  const frameX = 60
  const frameY = 124
  const frameW = 960
  const frameH = 760

  ctx.save()
  ctx.shadowColor = theme.isDark ? 'rgba(0, 0, 0, 0.65)' : 'rgba(30, 30, 35, 0.16)'
  ctx.shadowBlur = 42
  ctx.shadowOffsetY = 16
  ctx.fillStyle = theme.bg
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 36)
  ctx.fill()
  ctx.restore()

  ctx.save()
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 36)
  ctx.clip()
  drawFittedSceneCanvas(ctx, opts.sourceCanvas, frameX, frameY, frameW, frameH, theme.bg, 0.84, 0.82)
  ctx.restore()

  // 展示窗细边框
  ctx.strokeStyle = theme.cardBorder
  ctx.lineWidth = 3
  drawRoundedRect(ctx, frameX, frameY, frameW, frameH, 36)
  ctx.stroke()

  // 4. 下半部分信息卡片
  const cardX = 60
  const cardY = 924
  const cardW = 960
  const cardH = 580

  ctx.save()
  ctx.shadowColor = theme.isDark ? 'rgba(0, 0, 0, 0.5)' : 'rgba(30, 30, 35, 0.1)'
  ctx.shadowBlur = 32
  ctx.shadowOffsetY = 12
  ctx.fillStyle = theme.cardBg
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36)
  ctx.fill()
  ctx.restore()

  ctx.strokeStyle = theme.cardBorder
  ctx.lineWidth = 2
  drawRoundedRect(ctx, cardX, cardY, cardW, cardH, 36)
  ctx.stroke()

  // 左侧文字区域（若有自定义头像则前置圆形头像框）
  const infoX = cardX + 56
  const infoMaxW = 520
  let curY = cardY + 86

  const avatarImg = opts.profile.avatarUrl ? await loadImage(opts.profile.avatarUrl) : null
  const textStartX = avatarImg ? infoX + 106 : infoX
  const textMaxW = avatarImg ? infoMaxW - 106 : infoMaxW

  if (avatarImg) {
    const ax = infoX + 44
    const ay = cardY + 76
    const ar = 44
    ctx.save()
    ctx.beginPath()
    ctx.arc(ax, ay, ar, 0, Math.PI * 2)
    ctx.closePath()
    ctx.clip()
    ctx.drawImage(avatarImg, ax - ar, ay - ar, ar * 2, ar * 2)
    ctx.restore()

    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 3.5
    ctx.beginPath()
    ctx.arc(ax, ay, ar + 2, 0, Math.PI * 2)
    ctx.stroke()
  }

  const name = (opts.profile.name || '我的 3D 名片').slice(0, 18)
  const nameSize = name.length > 8 ? 50 : 62
  ctx.fillStyle = theme.titleColor
  ctx.font = `800 ${nameSize}px "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif`
  ctx.textBaseline = 'alphabetic'
  ctx.fillText(name, textStartX, curY, textMaxW)
  curY += 54

  const title = (opts.profile.title || '3D 数字名片创作者').slice(0, 28)
  ctx.fillStyle = theme.accent
  ctx.font = '600 32px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.fillText(title, textStartX, curY, textMaxW)
  curY += 42

  // MBTI + 微缩挂件胶囊徽章
  const mbtiInfo = getMbtiInfo(opts.profile.mbti)
  const accInfo = getAccessoryInfo(opts.profile.accessory)
  if (mbtiInfo || accInfo) {
    const pillH = 56
    const pillY = curY
    let nextX = infoX

    if (mbtiInfo) {
      const mbtiImg = await loadImage(mbtiInfo.avatar)
      const pillLabel = `${mbtiInfo.code} · ${mbtiInfo.title}`
      ctx.font = '700 24px "PingFang SC", "Microsoft YaHei", sans-serif'
      const textW = ctx.measureText(pillLabel).width
      const pillW = Math.min(infoMaxW, (mbtiImg ? 72 : 26) + textW + 24)

      ctx.fillStyle = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.045)'
      drawRoundedRect(ctx, nextX, pillY, pillW, pillH, 28)
      ctx.fill()

      ctx.strokeStyle = mbtiInfo.color
      ctx.lineWidth = 2.5
      drawRoundedRect(ctx, nextX, pillY, pillW, pillH, 28)
      ctx.stroke()

      if (mbtiImg) {
        ctx.drawImage(mbtiImg, nextX + 10, pillY + 6, 44, 44)
      }

      ctx.fillStyle = theme.titleColor
      ctx.textBaseline = 'middle'
      ctx.fillText(pillLabel, nextX + (mbtiImg ? 64 : 20), pillY + pillH / 2 + 1)
      ctx.textBaseline = 'alphabetic'
      nextX += pillW + 12
    }

    if (accInfo) {
      const accLabel = `${accInfo.emoji} ${accInfo.label}`
      ctx.font = '600 23px "PingFang SC", "Microsoft YaHei", "Segoe UI Emoji", sans-serif'
      const accW = Math.min(infoMaxW, ctx.measureText(accLabel).width + 36)
      const fitsSameRow = !mbtiInfo || nextX + accW <= infoX + infoMaxW
      const accX = fitsSameRow ? nextX : infoX
      const accY = fitsSameRow ? pillY : pillY + pillH + 10

      ctx.fillStyle = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.045)'
      drawRoundedRect(ctx, accX, accY, accW, pillH, 28)
      ctx.fill()

      ctx.strokeStyle = accInfo.accent
      ctx.lineWidth = 2
      drawRoundedRect(ctx, accX, accY, accW, pillH, 28)
      ctx.stroke()

      ctx.fillStyle = theme.titleColor
      ctx.textBaseline = 'middle'
      ctx.fillText(accLabel, accX + 18, accY + pillH / 2 + 1)
      ctx.textBaseline = 'alphabetic'
      curY = accY + pillH + 30
    } else {
      curY += pillH + 32
    }
  } else {
    curY += 20
  }

  // 一句话简介
  const bio = (opts.profile.bio || '翻转名片，探索属于我的 3D 微缩世界。').trim()
  ctx.fillStyle = theme.subColor
  ctx.font = '400 28px "PingFang SC", "Microsoft YaHei", sans-serif'
  const bioLines = wrapLines(ctx, bio, infoMaxW, 4)
  for (const l of bioLines) {
    ctx.fillText(l, infoX, curY)
    curY += 44
  }

  // 底部链接摘要
  const links = (opts.profile.links ?? []).filter((l) => l.url.trim()).slice(0, 3)
  if (links.length > 0) {
    const linkLabels = links.map((l) => l.label).join('  ·  ')
    ctx.fillStyle = theme.accent
    ctx.font = '600 24px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText(linkLabels, infoX, cardY + cardH - 52, infoMaxW)
  }

  // 右侧二维码区域
  const qrBoxW = 280
  const qrBoxH = 340
  const qrBoxX = cardX + cardW - 56 - qrBoxW
  const qrBoxY = cardY + Math.round((cardH - qrBoxH) / 2)

  ctx.fillStyle = theme.qrBoxBg
  drawRoundedRect(ctx, qrBoxX, qrBoxY, qrBoxW, qrBoxH, 26)
  ctx.fill()

  const qrImg = opts.qrDataUrl ? await loadImage(opts.qrDataUrl) : null
  if (qrImg) {
    const innerPad = 24
    const qrSize = qrBoxW - innerPad * 2
    ctx.fillStyle = '#ffffff'
    drawRoundedRect(ctx, qrBoxX + innerPad, qrBoxY + innerPad, qrSize, qrSize, 18)
    ctx.fill()
    ctx.drawImage(qrImg, qrBoxX + innerPad + 10, qrBoxY + innerPad + 10, qrSize - 20, qrSize - 20)

    ctx.fillStyle = theme.qrText
    ctx.font = '600 22px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('扫码旋转我的 3D 名片', qrBoxX + qrBoxW / 2, qrBoxY + qrBoxH - 28)
    ctx.textAlign = 'left'
  } else {
    // 未发布预览占位框
    ctx.strokeStyle = theme.accent
    ctx.lineWidth = 2
    ctx.setLineDash([8, 8])
    drawRoundedRect(ctx, qrBoxX + 34, qrBoxY + 34, qrBoxW - 68, qrBoxW - 68, 20)
    ctx.stroke()
    ctx.setLineDash([])

    ctx.fillStyle = theme.accent
    ctx.font = '700 26px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(opts.isPreview ? '预览模式' : '专属二维码', qrBoxX + qrBoxW / 2, qrBoxY + 132)

    ctx.fillStyle = theme.subColor
    ctx.font = '400 22px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText('发布后生成', qrBoxX + qrBoxW / 2, qrBoxY + 178)
    ctx.fillText('可扫描名片码', qrBoxX + qrBoxW / 2, qrBoxY + 212)

    ctx.fillStyle = theme.qrText
    ctx.font = '600 22px "PingFang SC", "Microsoft YaHei", sans-serif'
    ctx.fillText('点击发布生成专属二维码', qrBoxX + qrBoxW / 2, qrBoxY + qrBoxH - 28)
    ctx.textAlign = 'left'
  }

  // 5. 底部轻量引流文案
  ctx.fillStyle = theme.subColor
  ctx.font = '500 24px "PingFang SC", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  ctx.fillText('扫一扫 / NFC 碰一碰 · 体验可旋转的 3D 名片', W / 2, H - 56)
  ctx.textAlign = 'left'

  return canvas.toDataURL('image/png')
}

/** 统一对外海报合成入口：默认导出 16:9 微信名片卡，可选 portrait 竖版海报 */
export async function generateSharePoster(opts: PosterOptions): Promise<string> {
  if (opts.format === 'portrait') {
    return generatePortraitPoster(opts)
  }
  return generateWeChatCardPoster(opts)
}

/** 将 PNG DataURL 写入系统剪贴板（方便在微信/飞书聊天框直接 Ctrl+V 粘贴发送） */
export async function copyDataUrlToClipboard(dataUrl: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      return false
    }
    const res = await fetch(dataUrl)
    const blob = await res.blob()
    await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
    return true
  } catch {
    return false
  }
}

export function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
}
