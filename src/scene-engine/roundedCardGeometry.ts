import * as THREE from 'three'

/** 统一高级圆角名片圆角半径（按 3.2 × 2.018 名片尺寸，对应实体圆角金属/PVC 名片弧度） */
export const CARD_CORNER_RADIUS = 0.24

/** 构建带微倒角的圆角矩形超薄名片底芯（Z 轴居中，直接替代 boxGeometry） */
export function makeRoundedCardCoreGeometry(
  w: number,
  h: number,
  thickness: number,
  radius = CARD_CORNER_RADIUS,
): THREE.ExtrudeGeometry {
  const hw = w / 2
  const hh = h / 2
  const r = Math.min(radius, hw * 0.45, hh * 0.45)

  const shape = new THREE.Shape()
  shape.moveTo(-hw + r, -hh)
  shape.lineTo(hw - r, -hh)
  shape.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false)
  shape.lineTo(hw, hh - r)
  shape.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false)
  shape.lineTo(-hw + r, hh)
  shape.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false)
  shape.lineTo(-hw, -hh + r)
  shape.absarc(-hw + r, -hh + r, r, Math.PI, Math.PI * 1.5, false)
  shape.closePath()

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.004,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 18,
  })
  geo.translate(0, 0, -thickness / 2)
  geo.computeVertexNormals()
  return geo
}

/**
 * 构建细分圆角矩形地形平面（通过椭圆网格映射把四角平滑投影到精确圆弧，
 * 零退化三角形、零贴图拉伸，完全兼容原 PlaneGeometry 的高度场雕塑与顶点色）。
 */
export function makeRoundedCardPlaneGeometry(
  w: number,
  h: number,
  segX: number,
  segY: number,
  radius = CARD_CORNER_RADIUS,
): THREE.PlaneGeometry {
  const geo = new THREE.PlaneGeometry(w, h, segX, segY)
  const hw = w / 2
  const hh = h / 2
  const r = Math.min(radius, hw * 0.45, hh * 0.45)
  const ix = hw - r
  const iy = hh - r

  const pos = geo.attributes.position as THREE.BufferAttribute
  const uv = geo.attributes.uv as THREE.BufferAttribute

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const ax = Math.abs(x)
    const ay = Math.abs(y)

    if (ax > ix && ay > iy) {
      const u = (ax - ix) / r
      const v = (ay - iy) / r
      const dx = u * Math.sqrt(Math.max(0, 1 - 0.5 * v * v))
      const dy = v * Math.sqrt(Math.max(0, 1 - 0.5 * u * u))
      const nx = Math.sign(x) * (ix + dx * r)
      const ny = Math.sign(y) * (iy + dy * r)
      pos.setXY(i, nx, ny)
      uv.setXY(i, nx / w + 0.5, ny / h + 0.5)
    }
  }

  pos.needsUpdate = true
  uv.needsUpdate = true
  geo.computeVertexNormals()
  return geo
}

/** 计算点到圆角矩形边界的内向距离（>0 在卡内，0 在边界，<0 在卡外） */
export function roundedCardEdgeDist(
  x: number,
  y: number,
  w: number,
  h: number,
  radius = CARD_CORNER_RADIUS,
): number {
  const hw = w / 2
  const hh = h / 2
  const r = Math.min(radius, hw * 0.45, hh * 0.45)
  const qx = Math.abs(x) - (hw - r)
  const qy = Math.abs(y) - (hh - r)
  const signedDist = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
  return -signedDist
}
