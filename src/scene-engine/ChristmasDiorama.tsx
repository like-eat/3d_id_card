import { useFrame } from '@react-three/fiber'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import QRCode from 'qrcode'
import type { SceneSpec } from '../contracts/scene-spec'
import { makeHexVariants, resolveSceneTheme } from '../contracts/moods'
import type { CardProfile } from './cardTexture'
import { MbtiStandee } from './MbtiStandee'
import { MicroAccessory } from './MicroAccessory'
import { playEasterEggSfx } from '../lib/sound'
import { InteractiveHotspot, isTapEvent, setPointerCursor, SpeechBubble3D, useEasterEggGuide } from './SpeechBubble3D'
import {
  fbm,
  makeCabinWallTexture,
  makeChristmasPineBranchTexture,
  makeChristmasSnowTextures,
  makeFlowerSpriteTexture,
  makeSoftGlowSpriteTexture,
  mulberry32,
  smoothstep,
} from './proceduralTextures'
import {
  makeRoundedCardCoreGeometry,
  makeRoundedCardPlaneGeometry,
  roundedCardEdgeDist,
} from './roundedCardGeometry'

export const XMAS_CARD_W = 3.2
export const XMAS_CARD_H = XMAS_CARD_W / 1.586
const THIN_T = 0.022

type Quality = 'low' | 'medium' | 'high'
const DENSITY_FACTOR = { low: 0.65, medium: 1, high: 1.3 } as const

/* ---------------- 地形高度场：左后小丘 + 右后圣诞树广场 ---------------- */

const COTTAGE_X = -0.84
const COTTAGE_Y = 0.42
const TREE_X = 0.66
const TREE_Y = 0.24

export function christmasSurfaceZ(lx: number, ly: number, spec: SceneSpec, side: 1 | -1): number {
  const edgeD = Math.max(0, roundedCardEdgeDist(lx, ly, XMAS_CARD_W, XMAS_CARD_H))
  const edgeFade = smoothstep(edgeD / 0.2)

  const seed = side === 1 ? 1225 : 1226
  const amp = spec.environment.terrain.amplitude * 0.56
  const n = fbm(lx * 0.95 + 3.7, ly * 0.95 + 1.9, seed, 4)
  let z = n * amp * 0.52

  // 风吹雪脊与自然积雪丘（增强冷暖明暗对比，无接缝起伏）
  const ridgeLeft = Math.exp(-(((lx + 0.92) / 0.68) ** 2 + ((ly - 0.44) / 0.52) ** 2))
  const ridgeTree = Math.exp(-(((lx - 0.66) / 0.72) ** 2 + ((ly - 0.26) / 0.54) ** 2))
  const ridgeMid = Math.exp(-(((lx - 0.08) / 0.55) ** 2 + ((ly - 0.58) / 0.34) ** 2))
  const driftSlopeL = Math.exp(-(((lx + 1.15) / 0.42) ** 2 + ((ly + 0.12) / 0.46) ** 2))
  const moundFront = Math.exp(-(((lx + 0.55) / 0.74) ** 2 + ((ly + 0.58) / 0.48) ** 2))
  const windWave = (Math.sin(lx * 3.1 + ly * 2.2) * 0.5 + 0.5) * 0.048
  z += (ridgeLeft * 0.28 + ridgeTree * 0.16 + ridgeMid * 0.2 + driftSlopeL * 0.14 + moundFront * 0.1 + windWave) * edgeFade

  for (const b of spec.environment.terrain.bumps ?? []) {
    const bx = b.x * (XMAS_CARD_W / 2)
    const by = b.y * (XMAS_CARD_H / 2)
    const g = Math.exp(-(((lx - bx) / b.radius) ** 2 + ((ly - by) / b.radius) ** 2))
    z += b.height * g * 0.5
  }

  z *= 0.16 + 0.84 * edgeFade

  if (side === 1) {
    // 左后圣诞小屋地基微整平（适配放大后的小屋，顺势坐落在雪丘上方避免陷坑）
    const cabinPad = 1 - smoothstep((Math.hypot((lx - COTTAGE_X) / 0.34, (ly - COTTAGE_Y) / 0.3) - 0.6) / 0.4)
    z = THREE.MathUtils.lerp(z, 0.25, cabinPad * 0.8)

    // 右后圣诞树与礼盒广场微整平
    const treePad = 1 - smoothstep((Math.hypot((lx - TREE_X) / 0.42, (ly - TREE_Y) / 0.38) - 0.65) / 0.45)
    z = THREE.MathUtils.lerp(z, 0.11, treePad * 0.88)
  } else {
    const qrFlat = 1 - smoothstep((Math.hypot((lx + 1.04) / 0.58, (ly + 0.46) / 0.54) - 0.65) / 0.45)
    z = THREE.MathUtils.lerp(z, 0.015, qrFlat)
  }

  return Math.max(0.004, z)
}

/* ---------------- 1. 写实雪地微地形底板 ---------------- */

function ChristmasTerrain({
  side,
  spec,
  quality,
  onSculpt,
}: {
  side: 1 | -1
  spec: SceneSpec
  quality: Quality
  onSculpt?: (x: number, y: number) => void
}) {
  const snowTex = useMemo(() => makeChristmasSnowTextures(), [])
  useEffect(() => {
    return () => {
      snowTex.map.dispose()
      snowTex.normalMap.dispose()
      snowTex.roughnessMap.dispose()
    }
  }, [snowTex])

  const theme = resolveSceneTheme(spec)
  const isDark = theme.isDark
  const moodId = theme.mood.id

  const geo = useMemo(() => {
    const segX = quality === 'low' ? 48 : 84
    const segY = quality === 'low' ? 32 : 56
    const g = makeRoundedCardPlaneGeometry(XMAS_CARD_W, XMAS_CARD_H, segX, segY)
    const pos = g.attributes.position as THREE.BufferAttribute
    const colors = new Float32Array(pos.count * 3)
    const tmp = new THREE.Color()

    const shadowSnow = new THREE.Color(
      moodId === 'xmas_dusk' ? '#7094ba' : isDark ? '#7da6cc' : '#c6daed',
    )
    const pureSnow = new THREE.Color(
      moodId === 'xmas_dusk' ? '#e3effa' : isDark ? '#f2f8ff' : '#ffffff',
    )

    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i)
      const ly = pos.getY(i)
      const z = christmasSurfaceZ(lx, ly, spec, side)
      pos.setZ(i, z)

      const ht = smoothstep(z / 0.32)
      const drift = fbm(lx * 1.9 + 1.3, ly * 1.9 + 3.9, side === 1 ? 311 : 419, 3)
      tmp.copy(shadowSnow).lerp(pureSnow, 0.34 + ht * 0.5 + drift * 0.16)
      colors[i * 3] = tmp.r
      colors[i * 3 + 1] = tmp.g
      colors[i * 3 + 2] = tmp.b
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    g.computeVertexNormals()
    return g
  }, [side, spec, quality, isDark, moodId])

  useEffect(() => () => geo.dispose(), [geo])

  return (
    <mesh
      geometry={geo}
      position={[0, 0, THIN_T / 2]}
      receiveShadow
      onClick={
        side === 1 && onSculpt
          ? (e) => {
              e.stopPropagation()
              const nx = THREE.MathUtils.clamp(e.point.x / (XMAS_CARD_W / 2), -1, 1)
              const ny = THREE.MathUtils.clamp(-e.point.z / (XMAS_CARD_H / 2), -1, 1)
              onSculpt(nx, ny)
            }
          : undefined
      }
    >
      <meshStandardMaterial
        map={snowTex.map}
        normalMap={snowTex.normalMap}
        normalScale={new THREE.Vector2(0.95, 0.95)}
        roughnessMap={snowTex.roughnessMap}
        emissive={isDark ? '#1e3a57' : '#e2eef8'}
        emissiveIntensity={isDark ? 0.34 : 0.16}
        roughness={0.82}
        metalness={0.04}
        vertexColors
        side={THREE.DoubleSide}
      />
    </mesh>
  )
}

/* ---------------- 2. 主视觉 C 位：正宗深松绿 + 红金写实大圣诞树 ---------------- */

function HeroChristmasTree({
  side,
  spec,
  quality,
}: {
  side: 1 | -1
  spec: SceneSpec
  quality: Quality
}) {
  const cx = side === 1 ? TREE_X : 0.78
  const cy = side === 1 ? TREE_Y : 0.36
  const scaleFactor = side === 1 ? 1.0 : 0.66
  const cz = THIN_T / 2 + christmasSurfaceZ(cx, cy, spec, side) - 0.008

  const isDark = resolveSceneTheme(spec).isDark
  const { markDiscovered } = useEasterEggGuide()

  const branchRef = useRef<THREE.InstancedMesh>(null)
  const ornamentRef = useRef<THREE.InstancedMesh>(null)
  const starRef = useRef<THREE.Group>(null)
  const haloRef = useRef<THREE.Mesh>(null)
  const lightRef = useRef<THREE.PointLight>(null)
  const lightMatRef = useRef<THREE.ShaderMaterial>(null)
  const burstRef = useRef<THREE.Group>(null)

  const [burstId, setBurstId] = useState(0)
  const tapTimeRef = useRef(-99)
  useEffect(() => () => setPointerCursor(false), [])

  const pineTex = useMemo(() => makeChristmasPineBranchTexture(), [])
  const glowTex = useMemo(() => makeSoftGlowSpriteTexture(), [])

  const treeH = 1.06
  const baseRadius = 0.42
  const tierCount = quality === 'low' ? 14 : 18

  const trunkGeo = useMemo(() => {
    const g = new THREE.CylinderGeometry(0.016, 0.048, 0.88, 9)
    g.rotateX(Math.PI / 2)
    g.translate(0, 0, 0.44)
    return g
  }, [])

  const tierGeo = useMemo(() => {
    const g = new THREE.ConeGeometry(0.5, 0.24, 14, 1, true)
    g.rotateX(Math.PI / 2)
    const pos = g.attributes.position as THREE.BufferAttribute
    const uv = g.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) + 0.5)
    }
    uv.needsUpdate = true
    return g
  }, [])

  // 螺旋红丝带几何（紧贴松枝层叠的精致细丝带）
  const ribbonGeo = useMemo(() => {
    const pts: THREE.Vector3[] = []
    const steps = 84
    const turns = 3.5
    for (let i = 0; i <= steps; i++) {
      const p = i / steps
      const z = 0.15 + p * (treeH - 0.24)
      const r = baseRadius * (1 - p * 0.84) * 0.87
      const a = p * Math.PI * 2 * turns
      pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, z))
    }
    const curve = new THREE.CatmullRomCurve3(pts)
    return new THREE.TubeGeometry(curve, 80, 0.0085, 6, false)
  }, [])

  // 顶部立体拉丝金五角星
  const starGeo = useMemo(() => {
    const s = new THREE.Shape()
    const spikes = 5
    const outerR = 0.088
    const innerR = 0.038
    for (let i = 0; i < spikes * 2; i++) {
      const r = i % 2 === 0 ? outerR : innerR
      const ang = (i * Math.PI) / spikes + Math.PI / 2
      const x = Math.cos(ang) * r
      const y = Math.sin(ang) * r
      if (i === 0) s.moveTo(x, y)
      else s.lineTo(x, y)
    }
    s.closePath()
    const g = new THREE.ExtrudeGeometry(s, {
      depth: 0.022,
      bevelEnabled: true,
      bevelThickness: 0.006,
      bevelSize: 0.005,
      bevelSegments: 2,
    })
    g.center()
    g.rotateX(Math.PI / 2)
    return g
  }, [])

  const ballGeo = useMemo(() => new THREE.SphereGeometry(0.032, 12, 12), [])

  // 螺旋暖金与红宝石微粒灯串点云
  const { lightsGeo, lightUniforms } = useMemo(() => {
    const count = side === 1 ? (quality === 'low' ? 60 : 88) : 44
    const positions = new Float32Array(count * 3)
    const colors = new Float32Array(count * 3)
    const phases = new Float32Array(count)
    const sizes = new Float32Array(count)
    const rnd = mulberry32(side === 1 ? 122588 : 122599)

    const cWarm = new THREE.Color('#ffd97a')
    const cAmber = new THREE.Color('#ffaa38')
    const cRuby = new THREE.Color('#ff3b4e')

    for (let i = 0; i < count; i++) {
      const p = (i + 0.4) / count
      const z = 0.13 + p * (treeH - 0.18)
      const r = baseRadius * (1 - p * 0.85) * 0.98 + (rnd() - 0.5) * 0.02
      const ang = p * Math.PI * 2 * 5.2 + rnd() * 0.3
      positions[i * 3] = Math.cos(ang) * r
      positions[i * 3 + 1] = Math.sin(ang) * r
      positions[i * 3 + 2] = z

      const pick = rnd()
      const col = pick < 0.62 ? cWarm : pick < 0.86 ? cAmber : cRuby
      colors[i * 3] = col.r
      colors[i * 3 + 1] = col.g
      colors[i * 3 + 2] = col.b

      phases[i] = rnd() * Math.PI * 2
      sizes[i] = (side === 1 ? 1 : 0.72) * (14 + rnd() * 10)
    }

    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    g.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1))
    g.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))

    return {
      lightsGeo: g,
      lightUniforms: {
        uTime: { value: 0 },
        uBurst: { value: 0 },
        uMap: { value: glowTex },
      },
    }
  }, [side, quality, glowTex])

  useEffect(() => {
    return () => {
      pineTex.dispose()
      glowTex.dispose()
      trunkGeo.dispose()
      tierGeo.dispose()
      ribbonGeo.dispose()
      starGeo.dispose()
      ballGeo.dispose()
      lightsGeo.dispose()
    }
  }, [pineTex, glowTex, trunkGeo, tierGeo, ribbonGeo, starGeo, ballGeo, lightsGeo])

  // 排列冷杉针叶层（85%+ 浓郁圣诞深松绿）
  useLayoutEffect(() => {
    const bm = branchRef.current
    if (!bm) return
    const dummy = new THREE.Object3D()
    const col = new THREE.Color()
    const rnd = mulberry32(side === 1 ? 2412 : 2512)
    const cDeep = new THREE.Color('#c8dcd0')
    const cLush = new THREE.Color('#ffffff')

    for (let k = 0; k < tierCount; k++) {
      const t = k / (tierCount - 1)
      const z = 0.1 + t * (treeH - 0.18)
      const s = baseRadius * 2.05 * (1 - t * 0.78) * (0.94 + rnd() * 0.12)
      dummy.position.set(0, 0, z)
      dummy.rotation.set((rnd() - 0.5) * 0.1, (rnd() - 0.5) * 0.1, k * 0.92 + rnd() * 0.4)
      dummy.scale.set(s, s, 0.95 + (1 - t) * 0.22)
      dummy.updateMatrix()
      bm.setMatrixAt(k, dummy.matrix)

      col.copy(cDeep).lerp(cLush, 0.25 + t * 0.65)
      bm.setColorAt(k, col)
    }
    bm.instanceMatrix.needsUpdate = true
    if (bm.instanceColor) bm.instanceColor.needsUpdate = true
  }, [tierCount, side])

  // 排列写实圣诞红球 & 拉丝香槟金球
  const ornamentCount = side === 1 ? 48 : 22
  useLayoutEffect(() => {
    const om = ornamentRef.current
    if (!om) return
    const dummy = new THREE.Object3D()
    const rnd = mulberry32(side === 1 ? 9251 : 9252)
    const palette = [
      new THREE.Color('#d61f29'),
      new THREE.Color('#b91c1c'),
      new THREE.Color('#ef233c'),
      new THREE.Color('#f2c14e'),
      new THREE.Color('#d49e35'),
    ]

    for (let i = 0; i < ornamentCount; i++) {
      const p = (i + 0.35) / ornamentCount
      const z = 0.16 + p * (treeH - 0.28)
      const r = baseRadius * (1 - p * 0.84) * 0.92
      const ang = i * 2.39996 + rnd() * 0.24
      dummy.position.set(Math.cos(ang) * r, Math.sin(ang) * r, z)
      dummy.rotation.set(0, 0, 0)
      const bs = (0.78 + rnd() * 0.46) * (1 - p * 0.25)
      dummy.scale.setScalar(bs)
      dummy.updateMatrix()
      om.setMatrixAt(i, dummy.matrix)

      // 约 65% 圣诞红 + 35% 拉丝金
      const idx = rnd() < 0.65 ? Math.floor(rnd() * 3) : 3 + Math.floor(rnd() * 2)
      om.setColorAt(i, palette[idx])
    }
    om.instanceMatrix.needsUpdate = true
    if (om.instanceColor) om.instanceColor.needsUpdate = true
  }, [ornamentCount, side])

  const burstItems = useMemo(() => Array.from({ length: 16 }, (_, i) => i), [])
  const giftBoxes = useMemo(
    () => [
      { x: -0.36, y: -0.25, s: [0.15, 0.13, 0.11] as const, rot: 0.28, box: '#b91c1c', ribbon: '#f5c249' },
      { x: -0.14, y: -0.37, s: [0.13, 0.13, 0.13] as const, rot: -0.25, box: '#155e36', ribbon: '#e63946' },
      { x: 0.12, y: -0.38, s: [0.16, 0.11, 0.095] as const, rot: 0.14, box: '#d9a441', ribbon: '#b91c1c' },
      { x: 0.35, y: -0.24, s: [0.12, 0.12, 0.105] as const, rot: -0.45, box: '#f3ede4', ribbon: '#c81d25' },
      { x: -0.44, y: -0.02, s: [0.125, 0.11, 0.09] as const, rot: 0.58, box: '#991b1b', ribbon: '#fde68a' },
    ],
    [],
  )

  useFrame(({ clock }) => {
    const t = clock.elapsedTime
    let boost = 0
    if (side === 1 && burstId > 0) {
      if (tapTimeRef.current < 0) tapTimeRef.current = t
      const age = t - tapTimeRef.current
      if (age < 2.8) {
        boost = Math.sin((age / 2.8) * Math.PI)
      }
      const bGrp = burstRef.current
      if (bGrp) {
        if (age < 2.8) {
          bGrp.visible = true
          bGrp.children.forEach((child, idx) => {
            const p = age / 2.8
            const ang = idx * ((Math.PI * 2) / 16) + t * 2.2
            const rad = 0.16 + p * 0.42
            child.position.set(
              Math.cos(ang) * rad,
              Math.sin(ang) * rad,
              0.25 + p * 0.95 + Math.sin(idx) * 0.1,
            )
            child.scale.setScalar((1 - p * 0.4) * 1.15)
            const mat = (child as THREE.Mesh).material as THREE.MeshBasicMaterial
            mat.opacity = Math.sin(p * Math.PI) * 0.92
          })
        } else {
          bGrp.visible = false
        }
      }
    } else if (burstRef.current) {
      burstRef.current.visible = false
    }

    if (lightMatRef.current) {
      lightMatRef.current.uniforms.uTime.value = t
      lightMatRef.current.uniforms.uBurst.value = boost
    }
    if (starRef.current) {
      starRef.current.rotation.z = t * (0.45 + boost * 3.2)
    }
    if (haloRef.current) {
      const s = 1 + Math.sin(t * 2.8) * 0.09 + boost * 0.45
      haloRef.current.scale.setScalar(s)
    }
    if (lightRef.current) {
      lightRef.current.intensity = (isDark ? 1.35 : 0.45) + boost * 1.65
    }
  })

  return (
    <group
      position={[cx, cy, cz]}
      scale={scaleFactor}
      onClick={
        side === 1
          ? (e) => {
              if (!isTapEvent(e)) return
              tapTimeRef.current = -1
              setBurstId((n) => n + 1)
              markDiscovered('landmark')
              playEasterEggSfx('christmas')
            }
          : undefined
      }
      onPointerOver={
        side === 1
          ? (e) => {
              e.stopPropagation()
              setPointerCursor(true)
            }
          : undefined
      }
      onPointerOut={
        side === 1
          ? (e) => {
              e.stopPropagation()
              setPointerCursor(false)
            }
          : undefined
      }
    >
      {/* 写实树干 */}
      <mesh geometry={trunkGeo} castShadow>
        <meshStandardMaterial color="#3c2618" roughness={0.94} />
      </mesh>

      {/* 浓郁深松绿冷杉冠 + 梢头轻雪 */}
      <instancedMesh ref={branchRef} args={[tierGeo, undefined, tierCount]} castShadow receiveShadow>
        <meshStandardMaterial
          map={pineTex}
          color="#ffffff"
          emissive="#4a685b"
          emissiveMap={pineTex}
          emissiveIntensity={isDark ? 0.26 : 0.08}
          alphaTest={0.26}
          roughness={0.78}
          side={THREE.DoubleSide}
        />
      </instancedMesh>

      {/* 圣诞红螺旋丝带 */}
      <mesh geometry={ribbonGeo} castShadow>
        <meshStandardMaterial
          color="#c81d25"
          emissive="#5c0a0e"
          emissiveIntensity={isDark ? 0.32 : 0.12}
          roughness={0.32}
          metalness={0.24}
        />
      </mesh>

      {/* 写实圣诞红 & 拉丝金挂球 */}
      <instancedMesh ref={ornamentRef} args={[ballGeo, undefined, ornamentCount]} castShadow>
        <meshStandardMaterial
          color="#ffffff"
          emissive="#3a1608"
          emissiveIntensity={isDark ? 0.2 : 0.08}
          roughness={0.22}
          metalness={0.48}
        />
      </instancedMesh>

      {/* 螺旋暖金微粒灯串 */}
      <points geometry={lightsGeo}>
        <shaderMaterial
          ref={lightMatRef}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          uniforms={lightUniforms}
          vertexShader={`
            attribute float aPhase;
            attribute float aSize;
            attribute vec3 color;
            uniform float uTime;
            uniform float uBurst;
            varying vec3 vColor;
            varying float vAlpha;
            void main() {
              vColor = color;
              float tw = 0.55 + 0.45 * sin(uTime * (2.6 + uBurst * 6.5) + aPhase);
              vAlpha = mix(0.45, 1.0, tw) * (1.0 + uBurst * 0.75);
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              gl_PointSize = aSize * (1.0 + uBurst * 0.45) * (4.2 / max(1.0, -mv.z));
              gl_Position = projectionMatrix * mv;
            }
          `}
          fragmentShader={`
            uniform sampler2D uMap;
            varying vec3 vColor;
            varying float vAlpha;
            void main() {
              vec4 tex = texture2D(uMap, gl_PointCoord);
              if (tex.a < 0.02) discard;
              gl_FragColor = vec4(vColor * (1.2 + tex.a * 0.4), tex.a * vAlpha);
            }
          `}
        />
      </points>

      {/* 顶部拉丝金双十字立体五角星 + 星芒辉光（360°俯视皆完整可见） */}
      <group ref={starRef} position={[0, 0, treeH + 0.048]}>
        <mesh geometry={starGeo} castShadow>
          <meshStandardMaterial
            color="#ffd76a"
            emissive="#ffbe3b"
            emissiveIntensity={isDark ? 1.65 : 0.95}
            metalness={0.76}
            roughness={0.2}
          />
        </mesh>
        <mesh geometry={starGeo} rotation={[0, 0, Math.PI / 2]} castShadow>
          <meshStandardMaterial
            color="#ffd76a"
            emissive="#ffbe3b"
            emissiveIntensity={isDark ? 1.65 : 0.95}
            metalness={0.76}
            roughness={0.2}
          />
        </mesh>
      </group>
      <mesh ref={haloRef} position={[0, 0, treeH + 0.045]} rotation={[Math.PI / 2, 0, 0]}>
        <planeGeometry args={[0.38, 0.38]} />
        <meshBasicMaterial
          map={glowTex}
          color="#ffe38a"
          transparent
          opacity={isDark ? 0.8 : 0.42}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          side={THREE.DoubleSide}
        />
      </mesh>

      {side === 1 && (
        <pointLight
          ref={lightRef}
          position={[0, -0.08, treeH * 0.62]}
          distance={1.25}
          intensity={isDark ? 1.35 : 0.45}
          color="#ffc566"
        />
      )}

      {/* 树下外圈丝带礼盒堆（带立体蝴蝶结） */}
      {side === 1 &&
        giftBoxes.map((gb, idx) => (
          <group key={idx} position={[gb.x, gb.y, gb.s[2] / 2 + 0.005]} rotation={[0, 0, gb.rot]}>
            <mesh castShadow receiveShadow>
              <boxGeometry args={[gb.s[0], gb.s[1], gb.s[2]]} />
              <meshStandardMaterial color={gb.box} roughness={0.44} metalness={0.12} />
            </mesh>
            <mesh>
              <boxGeometry args={[gb.s[0] + 0.006, 0.02, gb.s[2] + 0.006]} />
              <meshStandardMaterial color={gb.ribbon} roughness={0.26} metalness={0.55} />
            </mesh>
            <mesh>
              <boxGeometry args={[0.02, gb.s[1] + 0.006, gb.s[2] + 0.006]} />
              <meshStandardMaterial color={gb.ribbon} roughness={0.26} metalness={0.55} />
            </mesh>
            <mesh position={[-0.015, 0, gb.s[2] / 2 + 0.012]} rotation={[0.45, 0, 0.3]}>
              <torusGeometry args={[0.014, 0.0045, 6, 12]} />
              <meshStandardMaterial color={gb.ribbon} roughness={0.25} metalness={0.58} />
            </mesh>
            <mesh position={[0.015, 0, gb.s[2] / 2 + 0.012]} rotation={[0.45, 0, -0.3]}>
              <torusGeometry args={[0.014, 0.0045, 6, 12]} />
              <meshStandardMaterial color={gb.ribbon} roughness={0.25} metalness={0.58} />
            </mesh>
          </group>
        ))}

      {/* 点击圣诞树触发喷涌金色星尘与祝福气泡 */}
      {side === 1 && (
        <group ref={burstRef} visible={false}>
          {burstItems.map((idx) => (
            <mesh key={idx}>
              <sphereGeometry args={[0.016, 8, 8]} />
              <meshBasicMaterial color="#ffe082" transparent opacity={0} depthWrite={false} />
            </mesh>
          ))}
        </group>
      )}
      {side === 1 && (
        <InteractiveHotspot
          guideKey="landmark"
          accent="#ffd166"
          position={[0, -0.05, treeH + 0.2]}
        />
      )}
      {side === 1 && (
        <SpeechBubble3D
          text="🎄 Merry Christmas! 愿你好运常伴"
          accent="#c81d25"
          triggerId={burstId}
          position={[0, 0, treeH + 0.4]}
          scale={1.12}
        />
      )}
    </group>
  )
}

/* ---------------- 3. 小巧精致的左后欧式石木圣诞小屋 ---------------- */

function MiniChristmasCottage({ side, spec }: { side: 1 | -1; spec: SceneSpec }) {
  const cx = side === 1 ? COTTAGE_X : -0.92
  const cy = side === 1 ? COTTAGE_Y : 0.44
  const cz = THIN_T / 2 + christmasSurfaceZ(cx, cy, spec, side) - 0.004

  const wallTex = useMemo(() => makeCabinWallTexture(), [])
  const gableGeo = useMemo(() => {
    const s = new THREE.Shape()
    s.moveTo(-0.21, 0)
    s.lineTo(0.21, 0)
    s.lineTo(0, 0.138)
    s.closePath()
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.32, bevelEnabled: false })
    g.rotateX(Math.PI / 2)
    g.translate(0, 0.16, 0.236)
    return g
  }, [])

  useEffect(() => {
    return () => {
      wallTex.map.dispose()
      wallTex.emissiveMap.dispose()
      gableGeo.dispose()
    }
  }, [wallTex, gableGeo])

  const smokeGroupRef = useRef<THREE.Group>(null)
  const smokeItems = useMemo(() => Array.from({ length: 5 }, (_, i) => i / 5), [])
  const isDark = resolveSceneTheme(spec).isDark
  const winEmissive = isDark ? 1.85 : 1.05

  useFrame(({ clock }) => {
    const grp = smokeGroupRef.current
    if (!grp) return
    const t = clock.elapsedTime
    grp.children.forEach((child, idx) => {
      const p = (smokeItems[idx] + t * 0.22) % 1
      child.position.set(Math.sin(t * 1.4 + idx) * 0.02 + p * 0.04, p * 0.02, p * 0.28)
      child.scale.setScalar(0.6 + p * 1.25)
      const mat = (child as THREE.Mesh).material as THREE.MeshBasicMaterial
      mat.opacity = Math.sin(p * Math.PI) * 0.42
    })
  })

  // 适度放大至 0.86 比例，让左上角圣诞小屋更饱满醒目且不喧宾夺主
  return (
    <group position={[cx, cy, cz]} rotation={[0, 0, 0.36]} scale={side === 1 ? 0.86 : 0.6}>
      {/* 石砌厚实底座 */}
      <mesh position={[0, 0, 0.026]} castShadow receiveShadow>
        <boxGeometry args={[0.48, 0.38, 0.072]} />
        <meshStandardMaterial color="#5d6673" roughness={0.94} />
      </mesh>

      {/* 深原木墙体 + 山墙 + 四面暖光木窗 */}
      <mesh position={[0, 0, 0.145]} castShadow receiveShadow>
        <boxGeometry args={[0.42, 0.32, 0.19]} />
        <meshStandardMaterial color="#5a331a" roughness={0.85} />
      </mesh>
      <mesh geometry={gableGeo} castShadow receiveShadow>
        <meshStandardMaterial color="#522e17" roughness={0.86} />
      </mesh>
      <mesh position={[0, -0.161, 0.145]} rotation={[Math.PI / 2, 0, 0]}>
        <planeGeometry args={[0.42, 0.19]} />
        <meshStandardMaterial
          map={wallTex.map}
          emissive="#ffaa44"
          emissiveMap={wallTex.emissiveMap}
          emissiveIntensity={winEmissive}
          roughness={0.78}
        />
      </mesh>
      <mesh position={[0, 0.161, 0.145]} rotation={[Math.PI / 2, Math.PI, 0]}>
        <planeGeometry args={[0.42, 0.19]} />
        <meshStandardMaterial
          map={wallTex.map}
          emissive="#ffaa44"
          emissiveMap={wallTex.emissiveMap}
          emissiveIntensity={winEmissive}
          roughness={0.78}
        />
      </mesh>
      <mesh position={[0.211, 0, 0.145]} rotation={[Math.PI / 2, Math.PI / 2, 0]}>
        <planeGeometry args={[0.32, 0.19]} />
        <meshStandardMaterial
          map={wallTex.map}
          emissive="#ffaa44"
          emissiveMap={wallTex.emissiveMap}
          emissiveIntensity={winEmissive * 0.9}
          roughness={0.78}
        />
      </mesh>
      <mesh position={[-0.211, 0, 0.145]} rotation={[Math.PI / 2, -Math.PI / 2, 0]}>
        <planeGeometry args={[0.32, 0.19]} />
        <meshStandardMaterial
          map={wallTex.map}
          emissive="#ffaa44"
          emissiveMap={wallTex.emissiveMap}
          emissiveIntensity={winEmissive * 0.9}
          roughness={0.78}
        />
      </mesh>

      {/* 深棕木门 + 正门松枝红果圣诞花环 + 门前暖灯 */}
      <mesh position={[0, -0.163, 0.115]}>
        <boxGeometry args={[0.09, 0.012, 0.128]} />
        <meshStandardMaterial color="#3c2010" roughness={0.74} />
      </mesh>
      <mesh position={[0, -0.172, 0.132]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.028, 0.009, 8, 16]} />
        <meshStandardMaterial color="#186034" roughness={0.72} />
      </mesh>
      {[
        [0, 0.024],
        [-0.016, -0.016],
        [0.016, -0.016],
      ].map(([bx, bz], i) => (
        <mesh key={i} position={[bx, -0.179, 0.132 + bz]}>
          <sphereGeometry args={[0.0075, 8, 8]} />
          <meshStandardMaterial color="#e11d48" emissive="#881337" emissiveIntensity={0.35} roughness={0.35} />
        </mesh>
      ))}
      <mesh position={[0, -0.174, 0.196]}>
        <sphereGeometry args={[0.016, 10, 10]} />
        <meshBasicMaterial color="#ffe49e" />
      </mesh>
      {side === 1 && (
        <pointLight
          position={[0, -0.22, 0.14]}
          distance={0.82}
          intensity={isDark ? 1.2 : 0.45}
          color="#ffb863"
        />
      )}

      {/* 暖红棕斜屋顶 + 柔和覆雪 + 屋檐圣诞彩灯串 */}
      <mesh position={[-0.125, 0, 0.285]} rotation={[0, -0.58, 0]} castShadow>
        <boxGeometry args={[0.295, 0.38, 0.026]} />
        <meshStandardMaterial color="#592822" roughness={0.82} />
      </mesh>
      <mesh position={[0.125, 0, 0.285]} rotation={[0, 0.58, 0]} castShadow>
        <boxGeometry args={[0.295, 0.38, 0.026]} />
        <meshStandardMaterial color="#592822" roughness={0.82} />
      </mesh>
      <mesh position={[-0.122, 0, 0.303]} rotation={[0, -0.58, 0]} receiveShadow castShadow>
        <boxGeometry args={[0.275, 0.37, 0.028]} />
        <meshStandardMaterial color="#eef5fc" roughness={0.62} />
      </mesh>
      <mesh position={[0.122, 0, 0.303]} rotation={[0, 0.58, 0]} receiveShadow castShadow>
        <boxGeometry args={[0.275, 0.37, 0.028]} />
        <meshStandardMaterial color="#eef5fc" roughness={0.62} />
      </mesh>
      <mesh position={[0, 0, 0.374]}>
        <cylinderGeometry args={[0.022, 0.022, 0.38, 10]} />
        <meshStandardMaterial color="#f5f9ff" roughness={0.6} />
      </mesh>

      {/* 屋檐垂挂圣诞彩灯（前人字屋檐 + 两侧檐线） */}
      {side === 1 &&
        [
          [-0.21, -0.195, 0.228, '#ffd76a'],
          [-0.14, -0.195, 0.278, '#ff384c'],
          [-0.07, -0.195, 0.328, '#34d399'],
          [0, -0.195, 0.372, '#ffd76a'],
          [0.07, -0.195, 0.328, '#ff384c'],
          [0.14, -0.195, 0.278, '#ffd76a'],
          [0.21, -0.195, 0.228, '#34d399'],
          [0.225, -0.11, 0.225, '#ffd76a'],
          [0.225, -0.02, 0.225, '#ff384c'],
          [0.225, 0.07, 0.225, '#ffd76a'],
          [0.225, 0.16, 0.225, '#34d399'],
          [-0.225, -0.11, 0.225, '#ff384c'],
          [-0.225, 0.0, 0.225, '#ffd76a'],
          [-0.225, 0.11, 0.225, '#34d399'],
        ].map(([bx, by, bz, col], idx) => (
          <mesh key={idx} position={[bx as number, by as number, bz as number]}>
            <sphereGeometry args={[0.011, 8, 8]} />
            <meshStandardMaterial
              color={col as string}
              emissive={col as string}
              emissiveIntensity={isDark ? 2.2 : 1.05}
              roughness={0.2}
            />
          </mesh>
        ))}

      {/* 石砌烟囱与轻烟 */}
      <mesh position={[0.115, 0.08, 0.36]} castShadow>
        <boxGeometry args={[0.062, 0.062, 0.13]} />
        <meshStandardMaterial color="#626b78" roughness={0.92} />
      </mesh>
      <group ref={smokeGroupRef} position={[0.115, 0.08, 0.43]}>
        {smokeItems.map((_, idx) => (
          <mesh key={idx}>
            <sphereGeometry args={[0.026, 8, 8]} />
            <meshBasicMaterial color="#b9cbe0" transparent opacity={0.48} depthWrite={false} />
          </mesh>
        ))}
      </group>
    </group>
  )
}

/* ---------------- 4. 背景写实深松绿冷杉树丛 ---------------- */

function ChristmasBackdropPines({ side, spec, quality }: { side: 1 | -1; spec: SceneSpec; quality: Quality }) {
  const trunkRef = useRef<THREE.InstancedMesh>(null)
  const branchRef = useRef<THREE.InstancedMesh>(null)
  const pineTex = useMemo(() => makeChristmasPineBranchTexture(), [])
  const glowTex = useMemo(() => makeSoftGlowSpriteTexture(), [])
  useEffect(() => {
    return () => {
      pineTex.dispose()
      glowTex.dispose()
    }
  }, [pineTex, glowTex])

  const isDark = resolveSceneTheme(spec).isDark

  const trees = useMemo(() => {
    const rnd = mulberry32(side === 1 ? 122701 : 122802)
    const count = Math.round(
      (quality === 'low' ? 6 : quality === 'medium' ? 9 : 12) * DENSITY_FACTOR[spec.environment.foliage.density],
    )
    const out: { x: number; y: number; z: number; h: number; w: number; rot: number }[] = []
    let tries = count * 10
    while (out.length < count && tries-- > 0) {
      const x = -1.42 + rnd() * 2.55
      const y = 0.25 + rnd() * 0.62
      if (side === 1) {
        if (Math.hypot(x - COTTAGE_X, y - COTTAGE_Y) < 0.42) continue
        if (Math.hypot(x - TREE_X, y - TREE_Y) < 0.54) continue
        if (Math.hypot(x + 0.18, y - 0.04) < 0.38) continue
      } else {
        if (Math.hypot(x + 0.92, y - 0.44) < 0.28) continue
        if (Math.hypot(x - 0.78, y - 0.36) < 0.4) continue
      }
      if (out.some((o) => Math.hypot(o.x - x, o.y - y) < 0.22)) continue

      const z = christmasSurfaceZ(x, y, spec, side)
      const h = 0.28 + rnd() * 0.26
      out.push({ x, y, z, h, w: 0.18 + h * 0.22, rot: rnd() * Math.PI * 2 })
    }
    return out
  }, [side, spec, quality])

  const tiersPerTree = quality === 'low' ? 9 : 12
  const trunkGeo = useMemo(() => {
    const g = new THREE.CylinderGeometry(0.008, 0.02, 1, 7)
    g.rotateX(Math.PI / 2)
    g.translate(0, 0, 0.5)
    return g
  }, [])
  const tierGeo = useMemo(() => {
    const g = new THREE.ConeGeometry(0.5, 0.26, 12, 1, true)
    g.rotateX(Math.PI / 2)
    const pos = g.attributes.position as THREE.BufferAttribute
    const uv = g.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) + 0.5)
    }
    uv.needsUpdate = true
    return g
  }, [])
  useEffect(() => {
    return () => {
      trunkGeo.dispose()
      tierGeo.dispose()
    }
  }, [trunkGeo, tierGeo])

  useLayoutEffect(() => {
    const tm = trunkRef.current
    const bm = branchRef.current
    if (!tm || !bm || trees.length === 0) return

    const dummy = new THREE.Object3D()
    const col = new THREE.Color()
    const rnd = mulberry32(side === 1 ? 3311 : 4411)
    const cLow = new THREE.Color('#bfd6c9')
    const cHigh = new THREE.Color('#f5faf7')

    let bi = 0
    trees.forEach((tr, ti) => {
      dummy.position.set(tr.x, tr.y, THIN_T / 2 + tr.z - 0.01)
      dummy.rotation.set((rnd() - 0.5) * 0.05, (rnd() - 0.5) * 0.05, tr.rot)
      dummy.scale.set(1, 1, tr.h * 0.85)
      dummy.updateMatrix()
      tm.setMatrixAt(ti, dummy.matrix)

      for (let k = 0; k < tiersPerTree; k++) {
        const t = k / (tiersPerTree - 1)
        const tz = THIN_T / 2 + tr.z + tr.h * (0.2 + t * 0.8)
        const s = tr.w * (1 - t * 0.72) * (0.9 + rnd() * 0.18)
        dummy.position.set(tr.x, tr.y, tz)
        dummy.rotation.set((rnd() - 0.5) * 0.16, (rnd() - 0.5) * 0.16, tr.rot + k * 0.92)
        dummy.scale.setScalar(s)
        dummy.updateMatrix()
        bm.setMatrixAt(bi, dummy.matrix)
        col.copy(cLow).lerp(cHigh, 0.3 + t * 0.65)
        bm.setColorAt(bi, col)
        bi++
      }
    })
    tm.instanceMatrix.needsUpdate = true
    bm.instanceMatrix.needsUpdate = true
    if (bm.instanceColor) bm.instanceColor.needsUpdate = true
  }, [trees, tiersPerTree, side])

  const treeLightsGeo = useMemo(() => {
    if (side !== 1 || trees.length === 0) return null
    const rnd = mulberry32(122577)
    const pts: number[] = []
    const cols: number[] = []
    const cWarm = new THREE.Color('#ffd97a')
    const cRed = new THREE.Color('#ff455b')
    trees.forEach((tr) => {
      const nLights = 4
      for (let i = 0; i < nLights; i++) {
        const p = 0.25 + (i / nLights) * 0.62
        const r = tr.w * (1 - p * 0.7) * 0.56
        const ang = rnd() * Math.PI * 2
        pts.push(tr.x + Math.cos(ang) * r, tr.y + Math.sin(ang) * r, THIN_T / 2 + tr.z + tr.h * (0.2 + p * 0.72))
        const c = rnd() < 0.72 ? cWarm : cRed
        cols.push(c.r, c.g, c.b)
      }
    })
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3))
    return g
  }, [trees, side])
  useEffect(() => () => treeLightsGeo?.dispose(), [treeLightsGeo])

  if (trees.length === 0) return null
  return (
    <group>
      <instancedMesh ref={trunkRef} args={[trunkGeo, undefined, trees.length]} castShadow>
        <meshStandardMaterial color="#382518" roughness={0.95} />
      </instancedMesh>
      <instancedMesh ref={branchRef} args={[tierGeo, undefined, trees.length * tiersPerTree]} castShadow receiveShadow>
        <meshStandardMaterial
          map={pineTex}
          color="#ffffff"
          emissive="#425e52"
          emissiveMap={pineTex}
          emissiveIntensity={isDark ? 0.24 : 0.08}
          alphaTest={0.28}
          roughness={0.8}
          side={THREE.DoubleSide}
        />
      </instancedMesh>
      {treeLightsGeo && (
        <points geometry={treeLightsGeo}>
          <pointsMaterial
            map={glowTex}
            vertexColors
            size={isDark ? 0.068 : 0.045}
            transparent
            opacity={isDark ? 0.92 : 0.75}
            blending={THREE.AdditiveBlending}
            depthWrite={false}
            sizeAttenuation
          />
        </points>
      )}
    </group>
  )
}

/* ---------------- 5. 前景写实黑铁艺街灯 ---------------- */

function FestiveStreetLamp({ spec }: { spec: SceneSpec }) {
  const isDark = resolveSceneTheme(spec).isDark
  const lx = 1.18
  const ly = -0.18
  const lz = THIN_T / 2 + christmasSurfaceZ(lx, ly, spec, 1) - 0.004

  return (
    <group>
      {/* 复古黑铁艺街灯 */}
      <group position={[lx, ly, lz]}>
        {/* 灯座与细长灯柱 */}
        <mesh position={[0, 0, 0.025]} rotation={[Math.PI / 2, 0, 0]} castShadow>
          <cylinderGeometry args={[0.024, 0.036, 0.05, 10]} />
          <meshStandardMaterial color="#1f242b" roughness={0.48} metalness={0.72} />
        </mesh>
        <mesh position={[0, 0, 0.22]} rotation={[Math.PI / 2, 0, 0]} castShadow>
          <cylinderGeometry args={[0.011, 0.015, 0.36, 8]} />
          <meshStandardMaterial color="#1f242b" roughness={0.45} metalness={0.75} />
        </mesh>
        {/* 灯杆小绿花环红结 */}
        <mesh position={[0, -0.014, 0.29]} rotation={[Math.PI / 2, 0, 0]}>
          <torusGeometry args={[0.024, 0.008, 7, 14]} />
          <meshStandardMaterial color="#195c34" roughness={0.72} />
        </mesh>
        <mesh position={[0, -0.022, 0.27]}>
          <sphereGeometry args={[0.008, 8, 8]} />
          <meshStandardMaterial color="#dc2626" roughness={0.35} />
        </mesh>
        {/* 六角暖光灯笼 */}
        <mesh position={[0, 0, 0.425]}>
          <cylinderGeometry args={[0.044, 0.032, 0.072, 6]} />
          <meshStandardMaterial
            color="#ffe9a6"
            emissive="#ffbe4f"
            emissiveIntensity={isDark ? 2.1 : 1.05}
            roughness={0.2}
          />
        </mesh>
        <mesh position={[0, 0, 0.478]} rotation={[Math.PI / 2, 0, 0]} castShadow>
          <coneGeometry args={[0.042, 0.036, 6]} />
          <meshStandardMaterial color="#1f242b" roughness={0.42} metalness={0.75} />
        </mesh>
        <pointLight
          position={[0, -0.04, 0.4]}
          distance={0.85}
          intensity={isDark ? 1.25 : 0.45}
          color="#ffc56b"
        />
      </group>
    </group>
  )
}

/* ---------------- 5b. 圣诞花环串灯木栅栏 & 红白条纹拐杖糖 ---------------- */

function makeCandyCaneTexture(): THREE.CanvasTexture {
  const s = 64
  const c = document.createElement('canvas')
  c.width = c.height = s
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#fafcff'
  ctx.fillRect(0, 0, s, s)
  ctx.fillStyle = '#d91e28'
  for (let i = -s; i < s * 2; i += 16) {
    ctx.beginPath()
    ctx.moveTo(i, 0)
    ctx.lineTo(i + 8, 0)
    ctx.lineTo(i + 8 + s, s)
    ctx.lineTo(i + s, s)
    ctx.closePath()
    ctx.fill()
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(4, 1)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function FestiveGarlandFence({ spec }: { spec: SceneSpec }) {
  const isDark = resolveSceneTheme(spec).isDark
  const posts = useMemo(
    () => [
      { x: -0.5, y: 0.3 },
      { x: -0.26, y: 0.34 },
      { x: -0.02, y: 0.33 },
      { x: 0.22, y: 0.27 },
    ].map((p) => ({ ...p, z: THIN_T / 2 + christmasSurfaceZ(p.x, p.y, spec, 1) - 0.008 })),
    [spec],
  )

  const { garlandGeo, railGeo, bulbs } = useMemo(() => {
    const gPts: THREE.Vector3[] = []
    const rPts: THREE.Vector3[] = []
    const bulbList: { x: number; y: number; z: number; col: string }[] = []
    const colors = ['#ffd76a', '#ff384c', '#34d399']

    for (let i = 0; i < posts.length - 1; i++) {
      const a = posts[i]
      const b = posts[i + 1]
      rPts.push(new THREE.Vector3(a.x, a.y, a.z + 0.115))
      const segs = 5
      for (let s = 0; s < segs; s++) {
        const t = s / segs
        const sag = Math.sin(t * Math.PI) * 0.042
        const px = THREE.MathUtils.lerp(a.x, b.x, t)
        const py = THREE.MathUtils.lerp(a.y, b.y, t) - 0.008
        const pz = THREE.MathUtils.lerp(a.z, b.z, t) + 0.118 - sag
        gPts.push(new THREE.Vector3(px, py, pz))
        bulbList.push({
          x: px,
          y: py - 0.012,
          z: pz - 0.008,
          col: colors[(i * segs + s) % colors.length],
        })
      }
    }
    const last = posts[posts.length - 1]
    gPts.push(new THREE.Vector3(last.x, last.y - 0.008, last.z + 0.118))
    rPts.push(new THREE.Vector3(last.x, last.y, last.z + 0.115))

    return {
      garlandGeo: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(gPts), 36, 0.016, 7, false),
      railGeo: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rPts), 24, 0.007, 6, false),
      bulbs: bulbList,
    }
  }, [posts])

  useEffect(() => {
    return () => {
      garlandGeo.dispose()
      railGeo.dispose()
    }
  }, [garlandGeo, railGeo])

  return (
    <group>
      {/* 深胡桃木栅栏立柱 + 顶红蝴蝶结 */}
      {posts.map((p, idx) => (
        <group key={idx} position={[p.x, p.y, p.z]}>
          <mesh position={[0, 0, 0.072]} rotation={[Math.PI / 2, 0, 0]} castShadow>
            <cylinderGeometry args={[0.012, 0.014, 0.145, 7]} />
            <meshStandardMaterial color="#4a2c18" roughness={0.85} />
          </mesh>
          <mesh position={[0, 0, 0.148]}>
            <sphereGeometry args={[0.015, 8, 8]} />
            <meshStandardMaterial color="#f5c249" metalness={0.7} roughness={0.28} />
          </mesh>
          <mesh position={[0, -0.014, 0.122]}>
            <sphereGeometry args={[0.012, 8, 8]} />
            <meshStandardMaterial color="#d91e28" roughness={0.35} />
          </mesh>
        </group>
      ))}
      {/* 横梁与垂挂松枝花环 */}
      <mesh geometry={railGeo} castShadow>
        <meshStandardMaterial color="#5c361e" roughness={0.85} />
      </mesh>
      <mesh geometry={garlandGeo} castShadow>
        <meshStandardMaterial color="#155930" roughness={0.8} />
      </mesh>
      {/* 串灯微粒灯泡 */}
      {bulbs.map((b, idx) => (
        <mesh key={idx} position={[b.x, b.y, b.z]}>
          <sphereGeometry args={[0.0095, 7, 7]} />
          <meshStandardMaterial
            color={b.col}
            emissive={b.col}
            emissiveIntensity={isDark ? 2.2 : 1.0}
            roughness={0.2}
          />
        </mesh>
      ))}
      <pointLight
        position={[-0.14, 0.25, 0.26]}
        distance={0.72}
        intensity={isDark ? 0.65 : 0.22}
        color="#ffcb70"
      />
    </group>
  )
}

function CandyCanes({ spec }: { spec: SceneSpec }) {
  const candyTex = useMemo(() => makeCandyCaneTexture(), [])
  const caneGeo = useMemo(() => {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, 0.125),
      new THREE.Vector3(0.012, 0, 0.165),
      new THREE.Vector3(0.042, 0, 0.175),
      new THREE.Vector3(0.064, 0, 0.155),
      new THREE.Vector3(0.064, 0, 0.132),
    ])
    return new THREE.TubeGeometry(curve, 24, 0.011, 8, false)
  }, [])
  useEffect(() => {
    return () => {
      candyTex.dispose()
      caneGeo.dispose()
    }
  }, [candyTex, caneGeo])

  const spots = useMemo(
    () => [
      { x: -1.04, y: 0.12, rz: 0.35, lean: 0.08 },
      { x: -0.62, y: 0.1, rz: -0.25, lean: -0.06 },
      { x: -1.16, y: -0.38, rz: 0.55, lean: 0.06 },
      { x: 1.24, y: -0.06, rz: -0.75, lean: -0.06 },
    ],
    [],
  )

  return (
    <group>
      {spots.map((s, idx) => {
        const z = THIN_T / 2 + christmasSurfaceZ(s.x, s.y, spec, 1) - 0.005
        return (
          <mesh
            key={idx}
            geometry={caneGeo}
            position={[s.x, s.y, z]}
            rotation={[s.lean, 0, s.rz]}
            castShadow
          >
            <meshStandardMaterial map={candyTex} roughness={0.28} metalness={0.05} />
          </mesh>
        )
      })}
    </group>
  )
}

/* ---------------- 6. 柔和白色粒子飘雪 + 上升鎏金星尘 ---------------- */

function ChristmasParticles({ quality, spec }: { quality: Quality; spec: SceneSpec }) {
  const snowGeoRef = useRef<THREE.BufferGeometry>(null)
  const bokehGeoRef = useRef<THREE.BufferGeometry>(null)
  const starGeoRef = useRef<THREE.BufferGeometry>(null)
  const snowMatRef = useRef<THREE.ShaderMaterial>(null)

  const glowTex = useMemo(() => makeSoftGlowSpriteTexture(), [])
  useEffect(() => () => glowTex.dispose(), [glowTex])

  const isDark = resolveSceneTheme(spec).isDark
  const snowCount = quality === 'low' ? 90 : quality === 'medium' ? 140 : 190
  const bokehCount = quality === 'low' ? 24 : quality === 'medium' ? 38 : 50
  const stardustCount = quality === 'low' ? 35 : quality === 'medium' ? 55 : 80

  const snowData = useMemo(() => {
    const rnd = mulberry32(12257)
    return Array.from({ length: snowCount }, () => ({
      x: (rnd() - 0.5) * (XMAS_CARD_W * 1.18),
      y: (rnd() - 0.5) * (XMAS_CARD_H * 1.24),
      phase: rnd(),
      speed: 0.085 + rnd() * 0.11,
      swayX: 0.05 + rnd() * 0.07,
      swayY: 0.04 + rnd() * 0.05,
      size: 10 + Math.pow(rnd(), 1.6) * 16,
    }))
  }, [snowCount])

  const bokehData = useMemo(() => {
    const rnd = mulberry32(44129)
    return Array.from({ length: bokehCount }, () => ({
      x: (rnd() - 0.5) * (XMAS_CARD_W * 1.22),
      y: (rnd() - 0.5) * (XMAS_CARD_H * 1.26),
      phase: rnd(),
      speed: 0.06 + rnd() * 0.08,
      sway: 0.07 + rnd() * 0.07,
    }))
  }, [bokehCount])

  const stardust = useMemo(() => {
    const rnd = mulberry32(99887)
    return Array.from({ length: stardustCount }, () => ({
      x: (rnd() - 0.5) * (XMAS_CARD_W - 0.25),
      y: (rnd() - 0.5) * (XMAS_CARD_H - 0.25),
      phase: rnd(),
      speed: 0.09 + rnd() * 0.12,
      sway: 0.06 + rnd() * 0.06,
    }))
  }, [stardustCount])

  const snowPositions = useMemo(() => new Float32Array(snowCount * 3), [snowCount])
  const snowSizes = useMemo(() => Float32Array.from(snowData, (d) => d.size), [snowData])
  const snowPhases = useMemo(() => Float32Array.from(snowData, (d) => d.phase), [snowData])
  const bokehPositions = useMemo(() => new Float32Array(bokehCount * 3), [bokehCount])
  const starPositions = useMemo(() => new Float32Array(stardustCount * 3), [stardustCount])

  const snowUniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uMap: { value: glowTex },
      uColor: { value: new THREE.Color(isDark ? '#edf6ff' : '#cfe3f5') },
      uCore: { value: new THREE.Color('#ffffff') },
      uOpacity: { value: isDark ? 0.9 : 0.78 },
    }),
    [glowTex, isDark],
  )

  useEffect(() => {
    if (snowMatRef.current) {
      snowMatRef.current.uniforms.uColor.value.set(isDark ? '#edf6ff' : '#cfe3f5')
      snowMatRef.current.uniforms.uOpacity.value = isDark ? 0.9 : 0.78
    }
  }, [isDark])

  useFrame(({ clock }) => {
    const t = clock.elapsedTime
    if (snowMatRef.current) snowMatRef.current.uniforms.uTime.value = t

    const fGeo = snowGeoRef.current
    if (fGeo) {
      for (let i = 0; i < snowData.length; i++) {
        const p = snowData[i]
        const prog = (p.phase + t * p.speed) % 1
        const z = 1.42 - prog * 1.34
        snowPositions[i * 3] = p.x + Math.sin(t * 1.15 + p.phase * 10) * p.swayX + Math.sin(t * 0.45) * 0.05
        snowPositions[i * 3 + 1] = p.y + Math.cos(t * 0.95 + p.phase * 8) * p.swayY
        snowPositions[i * 3 + 2] = z
      }
      ;(fGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true
    }

    const bGeo = bokehGeoRef.current
    if (bGeo) {
      for (let i = 0; i < bokehData.length; i++) {
        const b = bokehData[i]
        const prog = (b.phase + t * b.speed) % 1
        const z = 1.55 - prog * 1.15
        bokehPositions[i * 3] = b.x + Math.sin(t * 0.9 + b.phase * 9) * b.sway
        bokehPositions[i * 3 + 1] = b.y + Math.cos(t * 0.8 + b.phase * 7) * b.sway
        bokehPositions[i * 3 + 2] = z
      }
      ;(bGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true
    }

    const sg = starGeoRef.current
    if (sg) {
      for (let i = 0; i < stardust.length; i++) {
        const s = stardust[i]
        const prog = (s.phase + t * s.speed) % 1
        const z = 0.12 + prog * 1.18
        starPositions[i * 3] = s.x + Math.sin(t * 1.3 + s.phase * 12) * s.sway
        starPositions[i * 3 + 1] = s.y + Math.cos(t * 1.0 + s.phase * 9) * s.sway
        starPositions[i * 3 + 2] = z
      }
      ;(sg.attributes.position as THREE.BufferAttribute).needsUpdate = true
    }
  })

  return (
    <group>
      {/* 1. 柔和白色飘雪光粒 */}
      <points>
        <bufferGeometry ref={snowGeoRef}>
          <bufferAttribute attach="attributes-position" array={snowPositions} count={snowCount} itemSize={3} />
          <bufferAttribute attach="attributes-aSize" array={snowSizes} count={snowCount} itemSize={1} />
          <bufferAttribute attach="attributes-aPhase" array={snowPhases} count={snowCount} itemSize={1} />
        </bufferGeometry>
        <shaderMaterial
          ref={snowMatRef}
          transparent
          depthWrite={false}
          blending={THREE.NormalBlending}
          uniforms={snowUniforms}
          vertexShader={`
            attribute float aSize;
            attribute float aPhase;
            uniform float uTime;
            varying float vFade;
            void main() {
              float prog = fract(aPhase + uTime * 0.11);
              vFade = smoothstep(0.0, 0.12, prog) * smoothstep(1.0, 0.86, prog);
              vec4 mv = modelViewMatrix * vec4(position, 1.0);
              gl_PointSize = aSize * (4.2 / max(1.0, -mv.z));
              gl_Position = projectionMatrix * mv;
            }
          `}
          fragmentShader={`
            uniform sampler2D uMap;
            uniform vec3 uColor;
            uniform vec3 uCore;
            uniform float uOpacity;
            varying float vFade;
            void main() {
              vec4 tex = texture2D(uMap, gl_PointCoord);
              if (tex.a < 0.03) discard;
              float dist = length(gl_PointCoord - 0.5);
              vec3 col = mix(uCore, uColor, smoothstep(0.08, 0.45, dist));
              gl_FragColor = vec4(col, tex.a * uOpacity * (0.45 + 0.55 * vFade));
            }
          `}
        />
      </points>

      {/* 2. 前景柔和浅景深白雪晕光斑 */}
      <points>
        <bufferGeometry ref={bokehGeoRef}>
          <bufferAttribute attach="attributes-position" array={bokehPositions} count={bokehCount} itemSize={3} />
        </bufferGeometry>
        <pointsMaterial
          map={glowTex}
          color={isDark ? '#ffffff' : '#dcecf8'}
          size={0.095}
          transparent
          opacity={isDark ? 0.34 : 0.28}
          blending={isDark ? THREE.AdditiveBlending : THREE.NormalBlending}
          depthWrite={false}
          sizeAttenuation
        />
      </points>

      {/* 3. 上升鎏金星尘粒子 */}
      <points>
        <bufferGeometry ref={starGeoRef}>
          <bufferAttribute
            attach="attributes-position"
            array={starPositions}
            count={stardustCount}
            itemSize={3}
          />
        </bufferGeometry>
        <pointsMaterial
          map={glowTex}
          color="#ffd770"
          size={isDark ? 0.058 : 0.045}
          transparent
          opacity={isDark ? 0.88 : 0.58}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          sizeAttenuation
        />
      </points>
    </group>
  )
}

/* ---------------- 7. 红金星尘雪地拼字 & 背面松绿金点阵二维码 ---------------- */

function sampleChristmasText(text: string, maxPoints: number, seed: number): [number, number][] {
  const canvas = document.createElement('canvas')
  canvas.width = 768
  canvas.height = 240
  const ctx = canvas.getContext('2d')!
  ctx.clearRect(0, 0, 768, 240)
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const label = (text || 'Zilin').slice(0, 20)
  let size = 162
  const family = '"Segoe Script", "Brush Script MT", "Georgia", "PingFang SC", cursive'
  ctx.font = `700 ${size}px ${family}`
  while (ctx.measureText(label).width > 690 && size > 44) {
    size -= 6
    ctx.font = `700 ${size}px ${family}`
  }
  ctx.fillText(label, 384, 126)
  const img = ctx.getImageData(0, 0, 768, 240).data
  const pts: [number, number][] = []
  const rnd = mulberry32(seed)
  let tries = 0
  while (pts.length < maxPoints && tries < maxPoints * 45) {
    tries++
    const x = Math.floor(rnd() * 768)
    const y = Math.floor(rnd() * 240)
    if (img[(y * 768 + x) * 4 + 3] > 130) {
      pts.push([x / 768, 1 - y / 240])
    }
  }
  return pts
}

function ChristmasFieldName({
  side,
  text,
  spec,
  quality,
  box,
  seed,
  rotZ = 0,
}: {
  side: 1 | -1
  text: string
  spec: SceneSpec
  quality: Quality
  box: { cx: number; cy: number; w: number; h: number }
  seed: number
  rotZ?: number
}) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const dotTex = useMemo(() => makeFlowerSpriteTexture(), [])
  useEffect(() => () => dotTex.dispose(), [dotTex])

  const maxPts = quality === 'low' ? 680 : quality === 'medium' ? 1150 : 1650
  const pts = useMemo(() => sampleChristmasText(text, maxPts, seed), [text, maxPts, seed])

  const theme = resolveSceneTheme(spec)
  const useCustom = side === 1 && !!theme.customTextColor
  const useBright = useCustom ? theme.isDark : theme.isDark

  useLayoutEffect(() => {
    const mesh = ref.current
    if (!mesh) return
    const dummy = new THREE.Object3D()
    const rnd = mulberry32(seed + 53)
    let paletteHex: [string, string, string, string] = theme.isDark
      ? ['#ef233c', '#f5c249', '#d90429', '#ffe082']
      : ['#b91c1c', '#d49420', '#991b1b', '#e6b445']
    if (useCustom && theme.customTextColor) {
      paletteHex = makeHexVariants(theme.customTextColor)
    }
    const colors = paletteHex.map((h) => new THREE.Color(h))
    const cosR = Math.cos(rotZ)
    const sinR = Math.sin(rotZ)

    pts.forEach((pt, i) => {
      const lx0 = (pt[0] - 0.5) * box.w
      const ly0 = (pt[1] - 0.5) * box.h
      const x = box.cx + lx0 * cosR - ly0 * sinR
      const y = box.cy + lx0 * sinR + ly0 * cosR
      const z = christmasSurfaceZ(x, y, spec, side)
      dummy.position.set(x, y, THIN_T / 2 + z + 0.025 + rnd() * 0.008)
      dummy.rotation.set(0, 0, rnd() * Math.PI * 2)
      dummy.scale.setScalar(0.68 + rnd() * 0.52)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      const pick = rnd() < 0.62 ? (rnd() < 0.55 ? 0 : 2) : rnd() < 0.75 ? 1 : 3
      mesh.setColorAt(i, colors[pick])
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [pts, seed, spec, side, box, rotZ, useCustom, theme.customTextColor, theme.isDark])

  if (pts.length === 0) return null
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, pts.length]}>
      <planeGeometry args={[0.03, 0.03]} />
      <meshStandardMaterial
        map={dotTex}
        emissive={useBright ? theme.customTextColor || '#e86a42' : '#000000'}
        emissiveMap={dotTex}
        emissiveIntensity={useBright ? 0.42 : 0}
        alphaTest={0.28}
        roughness={0.72}
        side={THREE.DoubleSide}
      />
    </instancedMesh>
  )
}

function ChristmasQrMatrix({ text, spec }: { text: string; spec: SceneSpec }) {
  const ref = useRef<THREE.InstancedMesh>(null)
  const dotTex = useMemo(() => makeFlowerSpriteTexture(), [])
  useEffect(() => () => dotTex.dispose(), [dotTex])
  const isDark = resolveSceneTheme(spec).isDark

  const { pts, modSize } = useMemo(() => {
    try {
      const qr = QRCode.create(text || 'https://3d.card', { errorCorrectionLevel: 'M' })
      const size = qr.modules.size
      const out: [number, number][] = []
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (qr.modules.data[r * size + c]) out.push([(c + 0.5) / size, 1 - (r + 0.5) / size])
        }
      }
      return { pts: out, modSize: 0.82 / size }
    } catch {
      return { pts: [] as [number, number][], modSize: 0.03 }
    }
  }, [text])

  useLayoutEffect(() => {
    const mesh = ref.current
    if (!mesh || pts.length === 0) return
    const dummy = new THREE.Object3D()
    const rnd = mulberry32(12259)
    const cPine = new THREE.Color(isDark ? '#34d399' : '#14532d')
    const cGold = new THREE.Color(isDark ? '#fcd34d' : '#b45309')

    pts.forEach((p, i) => {
      const x = -1.04 + (p[0] - 0.5) * 0.82
      const y = -0.46 + (p[1] - 0.5) * 0.82
      const z = christmasSurfaceZ(x, y, spec, -1)
      dummy.position.set(x, y, THIN_T / 2 + z + 0.02)
      dummy.rotation.set(0, 0, rnd() * Math.PI * 2)
      dummy.scale.setScalar(modSize * 1.38)
      dummy.updateMatrix()
      mesh.setMatrixAt(i, dummy.matrix)
      mesh.setColorAt(i, rnd() < 0.74 ? cPine : cGold)
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  }, [pts, modSize, spec, isDark])

  if (pts.length === 0) return null
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, pts.length]}>
      <planeGeometry args={[1, 1]} />
      <meshStandardMaterial
        map={dotTex}
        emissive={isDark ? '#34d399' : '#000000'}
        emissiveMap={dotTex}
        emissiveIntensity={isDark ? 0.35 : 0}
        alphaTest={0.28}
        roughness={0.76}
        side={THREE.DoubleSide}
      />
    </instancedMesh>
  )
}

/* ---------------- 8. 局部破框溢出细节（圆角边松枝冬青 + 微溢积雪檐） ---------------- */

function ChristmasEdgeOverflow({ spec }: { spec: SceneSpec }) {
  const isDark = resolveSceneTheme(spec).isDark
  const pineTex = useMemo(() => makeChristmasPineBranchTexture(), [])
  const tierGeo = useMemo(() => {
    const g = new THREE.ConeGeometry(0.5, 0.25, 12, 1, true)
    g.rotateX(Math.PI / 2)
    const pos = g.attributes.position as THREE.BufferAttribute
    const uv = g.attributes.uv as THREE.BufferAttribute
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, pos.getX(i) + 0.5, pos.getY(i) + 0.5)
    }
    uv.needsUpdate = true
    return g
  }, [])
  useEffect(() => {
    return () => {
      pineTex.dispose()
      tierGeo.dispose()
    }
  }, [pineTex, tierGeo])

  // 两棵贴着圆角肩部的破框小冷杉（枝梢轻盈探出名片边界）
  const edgePines = useMemo(
    () => [
      { x: 1.44, y: 0.42, h: 0.44, w: 0.34, rot: 0.4 },
      { x: -1.46, y: 0.54, h: 0.48, w: 0.36, rot: 1.7 },
    ],
    [],
  )

  return (
    <group>
      {/* 1. 探出圆角边界的边缘冷杉枝梢 */}
      {edgePines.map((ep, idx) => {
        const z = THIN_T / 2 + christmasSurfaceZ(ep.x, ep.y, spec, 1) - 0.01
        return (
          <group key={idx} position={[ep.x, ep.y, z]}>
            <mesh position={[0, 0, ep.h * 0.4]} rotation={[Math.PI / 2, 0, 0]} castShadow>
              <cylinderGeometry args={[0.008, 0.018, ep.h * 0.8, 7]} />
              <meshStandardMaterial color="#382518" roughness={0.95} />
            </mesh>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
              const t = k / 7
              const s = ep.w * (1 - t * 0.72)
              return (
                <mesh
                  key={k}
                  geometry={tierGeo}
                  position={[0, 0, ep.h * (0.18 + t * 0.78)]}
                  rotation={[0, 0, ep.rot + k * 0.9]}
                  scale={[s, s, 1]}
                  castShadow
                >
                  <meshStandardMaterial
                    map={pineTex}
                    color="#f2f8f5"
                    emissive="#425e52"
                    emissiveMap={pineTex}
                    emissiveIntensity={isDark ? 0.24 : 0.08}
                    alphaTest={0.28}
                    roughness={0.8}
                    side={THREE.DoubleSide}
                  />
                </mesh>
              )
            })}
          </group>
        )
      })}

      {/* 2. 左前圆角冬青松枝与红果轻微探出金边 */}
      <group
        position={[-1.4, -0.82, THIN_T / 2 + christmasSurfaceZ(-1.4, -0.82, spec, 1) + 0.014]}
        rotation={[0, 0, -2.35]}
      >
        {[
          [-0.04, 0.02, 0.35],
          [0.05, 0.03, -0.32],
          [0.0, 0.08, 0.04],
        ].map(([lx, ly, rz], i) => (
          <mesh key={i} position={[lx, ly, 0]} rotation={[0.12, 0, rz]} scale={[1.45, 0.55, 0.28]} castShadow>
            <sphereGeometry args={[0.068, 10, 8]} />
            <meshStandardMaterial
              color="#196236"
              emissive="#0f3d21"
              emissiveIntensity={isDark ? 0.28 : 0.08}
              roughness={0.68}
            />
          </mesh>
        ))}
        {[
          [-0.015, 0.015, 0.024],
          [0.02, 0.01, 0.024],
          [0.002, 0.04, 0.026],
        ].map(([bx, by, bz], i) => (
          <mesh key={i} position={[bx, by, bz]}>
            <sphereGeometry args={[0.017, 10, 10]} />
            <meshStandardMaterial
              color="#dc2626"
              emissive="#7f1d1d"
              emissiveIntensity={isDark ? 0.38 : 0.12}
              roughness={0.26}
              metalness={0.18}
            />
          </mesh>
        ))}
      </group>

      {/* 3. 右侧边缘松枝冬青与红果轻探出金边 */}
      <group
        position={[1.48, -0.32, THIN_T / 2 + christmasSurfaceZ(1.48, -0.32, spec, 1) + 0.012]}
        rotation={[0, 0, 0.42]}
        scale={0.86}
      >
        {[
          [-0.04, 0.02, 0.35],
          [0.05, 0.03, -0.32],
          [0.0, 0.08, 0.04],
        ].map(([lx, ly, rz], i) => (
          <mesh key={i} position={[lx, ly, 0]} rotation={[0.12, 0, rz]} scale={[1.45, 0.55, 0.28]} castShadow>
            <sphereGeometry args={[0.068, 10, 8]} />
            <meshStandardMaterial
              color="#196236"
              emissive="#0f3d21"
              emissiveIntensity={isDark ? 0.28 : 0.08}
              roughness={0.68}
            />
          </mesh>
        ))}
        {[
          [-0.015, 0.015, 0.024],
          [0.02, 0.01, 0.024],
          [0.002, 0.04, 0.026],
        ].map(([bx, by, bz], i) => (
          <mesh key={i} position={[bx, by, bz]}>
            <sphereGeometry args={[0.017, 10, 10]} />
            <meshStandardMaterial
              color="#dc2626"
              emissive="#7f1d1d"
              emissiveIntensity={isDark ? 0.38 : 0.12}
              roughness={0.26}
              metalness={0.18}
            />
          </mesh>
        ))}
      </group>
    </group>
  )
}

/* ---------------- 圣诞奇境双面总装 ---------------- */

export function ChristmasDioramaCard({
  spec,
  profile,
  quality,
  qrText,
  onSculpt,
}: {
  spec: SceneSpec
  profile: CardProfile
  quality: Quality
  qrText: string
  onSculpt?: (x: number, y: number) => void
}) {
  const coreGeo = useMemo(() => makeRoundedCardCoreGeometry(XMAS_CARD_W, XMAS_CARD_H, THIN_T), [])
  useEffect(() => () => coreGeo.dispose(), [coreGeo])

  return (
    <group>
      {/* 极薄拉丝香槟金圆角节日包边底芯 */}
      <mesh geometry={coreGeo}>
        <meshStandardMaterial color="#c29242" roughness={0.3} metalness={0.66} />
      </mesh>

      {/* 正面（+Z）：红绿金写实大圣诞树 + 串灯木栅栏 + 彩灯木屋 + 拐杖糖 + 街灯 + 局部破框溢出 + 飘雪星尘 */}
      <group>
        <ChristmasTerrain side={1} spec={spec} quality={quality} onSculpt={onSculpt} />
        <ChristmasEdgeOverflow spec={spec} />
        <HeroChristmasTree side={1} spec={spec} quality={quality} />
        <MiniChristmasCottage side={1} spec={spec} />
        <ChristmasBackdropPines side={1} spec={spec} quality={quality} />
        <FestiveGarlandFence spec={spec} />
        <CandyCanes spec={spec} />
        <FestiveStreetLamp spec={spec} />
        <ChristmasParticles quality={quality} spec={spec} />
        <ChristmasFieldName
          side={1}
          text={profile.name || 'Zilin'}
          spec={spec}
          quality={quality}
          box={{ cx: -0.62, cy: -0.58, w: 1.44, h: 0.42 }}
          seed={1225}
        />
        <MbtiStandee
          mbti={profile.mbti}
          avatarUrl={profile.avatarUrl}
          avatarFrame={profile.avatarFrame}
          name={profile.name}
          greeting={profile.greeting}
          position={[-0.18, 0.04, THIN_T / 2 + christmasSurfaceZ(-0.18, 0.04, spec, 1) + 0.04]}
          scale={1.04}
          rotZ={0.28}
        />
        <MicroAccessory
          accessory={profile.accessory}
          greeting={profile.greeting}
          position={[0.34, -0.56, THIN_T / 2 + christmasSurfaceZ(0.34, -0.56, spec, 1) + 0.025]}
          scale={0.98}
          rotZ={-0.25}
        />
      </group>

      {/* 背面（绕 X 轴翻转 180°）：精简对称圣诞小镇 + 松绿金点阵二维码 + 斜排职位字 */}
      <group rotation={[Math.PI, 0, 0]}>
        <ChristmasTerrain side={-1} spec={spec} quality={quality} />
        <HeroChristmasTree side={-1} spec={spec} quality={quality} />
        <MiniChristmasCottage side={-1} spec={spec} />
        <ChristmasBackdropPines side={-1} spec={spec} quality={quality} />
        <ChristmasQrMatrix text={qrText} spec={spec} />
        <ChristmasFieldName
          side={-1}
          text={profile.title || profile.name || 'Zilin'}
          spec={spec}
          quality={quality}
          box={{ cx: 0.36, cy: -0.26, w: 1.48, h: 0.36 }}
          seed={1226}
          rotZ={0.26}
        />
      </group>
    </group>
  )
}
