import React, { useEffect, useRef, useState, useCallback } from 'react'

// ─── CONSTANTS ───────────────────────────────────────────────────────────────
const W_IDEAL    = 390          // design width (iPhone 14 Pro)
const LANES      = 3
const LANE_W     = 100          // px between lane centres
const GROUND_Y   = 0.74         // ground as fraction of canvas height
const HORIZON_Y  = 0.32         // vanishing point
const SKATER_X   = 0.28         // skater fixed x fraction
const GRAVITY    = 0.55         // px/frame² downward
const JUMP_VY    = -13          // initial upward velocity
const RUN_SECS   = 60
const MAX_BAILS  = 3
const BAIL_RECOVER_MS = 1400    // ms before skater gets up
const BASE_SPD   = 3.8          // obstacle scroll px/frame at start
const MAX_SPD    = 7.5
const ACCEL      = 0.004        // speed increase per frame

// Points
const PTS = { ollie: 100, grind: 300, gap: 400, clean: 100 } as const

// Obstacle types
type OType = 'rail' | 'ledge' | 'stairs' | 'lowbar'
const OBS_POOL: OType[] = ['rail', 'ledge', 'stairs', 'lowbar', 'rail', 'ledge']

// ─── TYPES ────────────────────────────────────────────────────────────────────
interface Obstacle {
  id: number
  kind: OType
  lane: number        // 0 | 1 | 2
  x: number           // screen x, scrolls left
  scored: boolean
  hit: boolean
}

interface Popup {
  text: string
  pts: number
  x: number
  y: number
  life: number        // 0-1, counts down
  color: string
}

// Mutable game state — all in a ref, never triggers re-render in RAF
interface GS {
  phase: 'menu' | 'running' | 'dead' | 'done'
  frame: number
  timeLeft: number
  speed: number
  score: number
  combo: number
  bails: number
  deadMs: number       // ms since bail started

  // Skater
  lane: number
  targetLane: number
  laneX: number        // current pixel x of skater (lerped)
  vy: number           // vertical velocity (for jump)
  airY: number         // px above ground (0 = on ground)
  jumping: boolean
  grinding: boolean
  grindObsId: number   // which obstacle we're grinding (-1 = none)
  sliding: boolean
  slideMs: number

  // Obstacles
  obs: Obstacle[]
  nextId: number
  nextSpawn: number    // frame number for next obstacle

  popups: Popup[]
  sparks: Array<{ x: number; y: number; vx: number; vy: number; life: number; color: string }>
}

function makeGS(): GS {
  return {
    phase: 'menu', frame: 0, timeLeft: RUN_SECS, speed: BASE_SPD,
    score: 0, combo: 0, bails: 0, deadMs: 0,
    lane: 1, targetLane: 1, laneX: 0,
    vy: 0, airY: 0, jumping: false, grinding: false, grindObsId: -1,
    sliding: false, slideMs: 0,
    obs: [], nextId: 0, nextSpawn: 60,
    popups: [], sparks: [],
  }
}

// ─── HELPERS ──────────────────────────────────────────────────────────────────
function laneScreenX(lane: number, W: number): number {
  // Centre lane = W*SKATER_X; left/right offset by LANE_W scaled to canvas
  const scale = W / W_IDEAL
  return W * SKATER_X + (lane - 1) * LANE_W * scale
}

function addPopup(g: GS, text: string, pts: number, x: number, y: number, color = '#FFD700') {
  g.popups.push({ text, pts, x, y, life: 1, color })
}

function spawnSparks(g: GS, x: number, y: number) {
  for (let i = 0; i < 8; i++) {
    const angle = Math.random() * Math.PI * 2
    const spd = 1.5 + Math.random() * 3
    g.sparks.push({
      x, y,
      vx: Math.cos(angle) * spd,
      vy: Math.sin(angle) * spd - 2,
      life: 1,
      color: Math.random() > 0.5 ? '#FFD700' : '#ff9500',
    })
  }
}

// ─── DRAW: BACKGROUND (Seattle) ───────────────────────────────────────────────
function drawBg(ctx: CanvasRenderingContext2D, W: number, H: number, frame: number) {
  const GY = H * GROUND_Y
  const HY = H * HORIZON_Y

  // Sky — dark rainy Seattle blue
  const sky = ctx.createLinearGradient(0, 0, 0, GY)
  sky.addColorStop(0, '#0a0e1a')
  sky.addColorStop(0.6, '#1a2540')
  sky.addColorStop(1, '#243050')
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, W, GY)

  // Rain streaks (parallax slow)
  ctx.save()
  ctx.strokeStyle = 'rgba(160,200,255,0.07)'
  ctx.lineWidth = 1
  const rainOffset = (frame * 1.8) % 60
  for (let i = 0; i < 40; i++) {
    const rx = (i * 67 + rainOffset * 1.3) % W
    ctx.beginPath()
    ctx.moveTo(rx, 0)
    ctx.lineTo(rx - 5, GY)
    ctx.stroke()
  }
  ctx.restore()

  // ── MT RAINIER (far background) ──────────────────────────────────────────
  const mOff = (frame * 0.08) % 40
  const mx = W * 0.18 - mOff
  const mpeak = HY + (GY - HY) * 0.05
  ctx.save()
  // Mountain body
  ctx.fillStyle = 'rgba(30,45,75,0.65)'
  ctx.beginPath()
  ctx.moveTo(mx - 90, GY * 0.85)
  ctx.lineTo(mx, mpeak)
  ctx.lineTo(mx + 90, GY * 0.85)
  ctx.closePath()
  ctx.fill()
  // Snow cap
  ctx.fillStyle = 'rgba(210,228,255,0.55)'
  ctx.beginPath()
  ctx.moveTo(mx - 28, mpeak + 30)
  ctx.lineTo(mx, mpeak)
  ctx.lineTo(mx + 28, mpeak + 30)
  ctx.closePath()
  ctx.fill()
  ctx.restore()

  // ── CITY BUILDINGS (parallax mid) ────────────────────────────────────────
  const bldOff = (frame * 0.22) % W
  const blds = [
    [0.05, 0.42, 0.07], [0.14, 0.30, 0.055], [0.22, 0.50, 0.09],
    [0.33, 0.35, 0.065],[0.43, 0.55, 0.10],  [0.54, 0.33, 0.06],
    [0.63, 0.47, 0.085],[0.73, 0.28, 0.055], [0.82, 0.52, 0.095],[0.92, 0.38, 0.07],
  ]
  ctx.save()
  for (let pass = 0; pass < 2; pass++) {
    for (const [fx, fh, fw] of blds) {
      const bx = ((fx * W * 1.4 - bldOff + W * 2) % (W * 1.4)) - W * 0.1 + (pass === 1 ? W * 1.4 - W * 0.1 : 0)
      if (pass === 1 && bx > W) continue
      const bw = fw * W
      const bh = fh * (GY - HY)
      const by = GY - bh
      ctx.fillStyle = 'rgba(15,22,42,0.88)'
      ctx.fillRect(bx, by, bw, bh)
      // Windows
      ctx.fillStyle = 'rgba(180,210,255,0.14)'
      for (let wy = by + 6; wy < GY - 8; wy += 13)
        for (let wx = bx + 4; wx < bx + bw - 6; wx += 10)
          if ((Math.floor(wy / 13) + Math.floor(wx / 10)) % 3 !== 0)
            ctx.fillRect(wx, wy, 5, 6)
    }
  }
  ctx.restore()

  // ── SPACE NEEDLE ─────────────────────────────────────────────────────────
  const nOff = (frame * 0.14) % 35
  const nx = W * 0.76 - nOff
  const nBase = GY * 0.88
  ctx.save()
  ctx.fillStyle = 'rgba(12,22,48,0.94)'
  // Legs
  ctx.beginPath()
  ctx.moveTo(nx - 22, nBase)
  ctx.lineTo(nx - 4, nBase - 100)
  ctx.lineTo(nx + 4, nBase - 100)
  ctx.lineTo(nx + 22, nBase)
  ctx.closePath()
  ctx.fill()
  // Shaft
  ctx.fillRect(nx - 3, nBase - 150, 6, 55)
  // Saucer
  ctx.beginPath(); ctx.ellipse(nx, nBase - 150, 26, 9, 0, 0, Math.PI * 2); ctx.fill()
  ctx.beginPath(); ctx.ellipse(nx, nBase - 158, 15, 5, 0, 0, Math.PI * 2); ctx.fill()
  // Spire
  ctx.fillRect(nx - 2, nBase - 210, 4, 56)
  // Red beacon
  ctx.fillStyle = `rgba(255,60,40,${0.7 + 0.3 * Math.sin(frame * 0.08)})`
  ctx.beginPath(); ctx.arc(nx, nBase - 211, 3.5, 0, Math.PI * 2); ctx.fill()
  ctx.restore()

  // ── GROUND ───────────────────────────────────────────────────────────────
  // Wet pavement
  const grd = ctx.createLinearGradient(0, GY, 0, H)
  grd.addColorStop(0, '#1a1f2e')
  grd.addColorStop(1, '#141820')
  ctx.fillStyle = grd
  ctx.fillRect(0, GY, W, H - GY)
  // Ground line
  ctx.fillStyle = 'rgba(80,120,180,0.25)'
  ctx.fillRect(0, GY, W, 2)
  // Wet reflection shimmer
  const refOff = (frame * 2.5) % 100
  ctx.fillStyle = 'rgba(100,150,220,0.06)'
  for (let i = 0; i < 8; i++) {
    const rx = ((i * 120 - refOff + W) % W)
    ctx.fillRect(rx, GY + 4, 60, 8)
  }
  // Pavement joint lines scrolling
  ctx.strokeStyle = 'rgba(255,255,255,0.05)'
  ctx.lineWidth = 1
  const jOff = (frame * BASE_SPD) % 80
  for (let i = 0; i <= Math.ceil(W / 80) + 1; i++) {
    const jx = i * 80 - jOff
    ctx.beginPath(); ctx.moveTo(jx, GY); ctx.lineTo(jx, H); ctx.stroke()
  }

  // ── 3-LANE ROAD PERSPECTIVE ───────────────────────────────────────────────
  // Draw lane dividers converging to vanishing point
  ctx.strokeStyle = 'rgba(255,255,255,0.10)'
  ctx.lineWidth = 1.5
  ctx.setLineDash([18, 22])
  const dashOff = (frame * BASE_SPD) % 40
  ctx.lineDashOffset = -dashOff
  const scale = W / W_IDEAL
  for (let l = 0; l < 2; l++) {
    const lx = W * SKATER_X + (l === 0 ? -LANE_W * scale * 0.5 : LANE_W * scale * 0.5)
    // Vanish to horizon centre
    const vx = W / 2 + (lx - W / 2) * 0.1
    ctx.beginPath()
    ctx.moveTo(lx, H)
    ctx.lineTo(vx, H * HORIZON_Y)
    ctx.stroke()
  }
  ctx.setLineDash([])
}

// ─── DRAW: OBSTACLES ──────────────────────────────────────────────────────────
function drawObs(ctx: CanvasRenderingContext2D, ob: Obstacle, W: number, H: number, grinding: boolean, grindId: number) {
  const GY = H * GROUND_Y
  const scale = W / W_IDEAL
  const lx = laneScreenX(ob.lane, W)
  // Obstacles are positioned at fixed lane X, scroll via ob.x offset from lane center
  const sx = lx + ob.x  // ob.x starts at W and scrolls left (but we use separate scroll)
  if (sx < -160 || sx > W + 80) return

  const isGrinding = grinding && grindId === ob.id
  if (isGrinding) {
    ctx.shadowColor = '#FFD700'
    ctx.shadowBlur = 14
  }

  ctx.save()
  ctx.translate(sx, GY)

  const fade = Math.min(1, Math.max(0, (sx / W) * 2))
  ctx.globalAlpha = ob.hit ? 0.25 : fade

  if (ob.kind === 'rail') {
    const rw = 80 * scale, rh = 6 * scale, ry = -28 * scale
    // Posts
    ctx.fillStyle = '#445566'
    ctx.fillRect(-rw * 0.4, ry + rh, 4 * scale, 28 * scale)
    ctx.fillRect(rw * 0.36, ry + rh, 4 * scale, 28 * scale)
    // Rail bar
    const rg = ctx.createLinearGradient(0, ry, 0, ry + rh)
    rg.addColorStop(0, '#dddddd'); rg.addColorStop(0.5, '#aaaaaa'); rg.addColorStop(1, '#777777')
    ctx.fillStyle = rg
    ctx.beginPath(); ctx.roundRect(-rw / 2, ry, rw, rh, 3 * scale); ctx.fill()
    ctx.fillStyle = 'rgba(255,255,255,0.6)'
    ctx.fillRect(-rw / 2 + 5 * scale, ry + scale, rw - 10 * scale, 2 * scale)
    // Hint
    ctx.shadowBlur = 0
    ctx.fillStyle = '#FFD700'
    ctx.font = `bold ${9 * scale}px monospace`
    ctx.textAlign = 'center'
    ctx.globalAlpha *= 0.8
    ctx.fillText('↑ GRIND', 0, ry - 8 * scale)

  } else if (ob.kind === 'ledge') {
    const lw = 90 * scale, lh = 16 * scale
    // Shadow
    ctx.fillStyle = 'rgba(0,0,0,0.3)'
    ctx.fillRect(-lw / 2 + 3 * scale, -lh + 3 * scale, lw, lh)
    // Body
    ctx.fillStyle = '#6688aa'
    ctx.fillRect(-lw / 2, -lh, lw, lh)
    // Top waxed surface
    ctx.fillStyle = '#88aacc'
    ctx.fillRect(-lw / 2, -lh, lw, 5 * scale)
    ctx.fillStyle = 'rgba(255,255,255,0.3)'
    ctx.fillRect(-lw / 2 + 3 * scale, -lh + scale, lw - 6 * scale, 2 * scale)
    // Hint
    ctx.shadowBlur = 0
    ctx.fillStyle = '#88ccff'
    ctx.font = `bold ${9 * scale}px monospace`
    ctx.textAlign = 'center'
    ctx.globalAlpha *= 0.8
    ctx.fillText('↑ OLLIE', 0, -lh - 8 * scale)

  } else if (ob.kind === 'stairs') {
    const steps = 4
    const sw = 18 * scale, sh = 10 * scale
    for (let s = 0; s < steps; s++) {
      const sx2 = (s - steps / 2) * sw
      const sy2 = -(s + 1) * sh
      ctx.fillStyle = s % 2 === 0 ? '#556677' : '#667788'
      ctx.fillRect(sx2, sy2, sw, (s + 1) * sh)
      ctx.fillStyle = 'rgba(255,255,255,0.12)'
      ctx.fillRect(sx2, sy2, sw, 2 * scale)
    }
    // Hint
    ctx.shadowBlur = 0
    ctx.fillStyle = '#ff9900'
    ctx.font = `bold ${9 * scale}px monospace`
    ctx.textAlign = 'center'
    ctx.globalAlpha *= 0.8
    ctx.fillText('↑ GAP', 0, -(steps + 1) * sh - 6 * scale)

  } else if (ob.kind === 'lowbar') {
    const bw = 85 * scale, bh = 7 * scale
    const barY = -32 * scale
    // Posts
    ctx.fillStyle = '#884400'
    ctx.fillRect(-bw / 2, barY, 5 * scale, 32 * scale)
    ctx.fillRect(bw / 2 - 5 * scale, barY, 5 * scale, 32 * scale)
    // Bar with hazard stripes
    ctx.fillStyle = '#ff6600'
    ctx.fillRect(-bw / 2, barY, bw, bh)
    ctx.fillStyle = '#ffcc00'
    const sw2 = bw / 6
    for (let i = 0; i < 6; i += 2) ctx.fillRect(-bw / 2 + i * sw2, barY, sw2, bh)
    // Hint
    ctx.shadowBlur = 0
    ctx.fillStyle = '#ff6600'
    ctx.font = `bold ${9 * scale}px monospace`
    ctx.textAlign = 'center'
    ctx.globalAlpha *= 0.8
    ctx.fillText('↓ DUCK', 0, barY - 8 * scale)
  }

  ctx.restore()
  ctx.shadowBlur = 0
}

// ─── DRAW: SKATER ─────────────────────────────────────────────────────────────
function drawSkater(ctx: CanvasRenderingContext2D, W: number, H: number, g: GS) {
  const GY = H * GROUND_Y
  const scale = W / W_IDEAL
  const sx = g.laneX
  const airOffset = g.airY * scale
  const sy = GY - airOffset
  const isAir    = g.airY > 1 || g.jumping
  const isGrind  = g.grinding
  const isSlide  = g.sliding
  const t        = g.frame
  const push     = Math.sin(t * 0.13)
  const isDead   = g.phase === 'dead'

  ctx.save()
  ctx.translate(sx, sy)

  if (isDead) {
    // Ragdoll bail — skater rotated and splayed
    ctx.rotate(0.4)
    ctx.translate(12 * scale, 5 * scale)
  }

  const s = scale

  // ── BOARD ─────────────────────────────────────────────────────────────────
  const DW = 42 * s, DH = 7 * s
  // Board rotation: kickflip during air
  const boardSpin = isAir && !isGrind ? Math.sin((g.airY / 40) * Math.PI * 2) * 25 : 0
  ctx.save()
  ctx.rotate((boardSpin * Math.PI) / 180)
  if (isSlide) ctx.scale(1, 0.5)

  const dg = ctx.createLinearGradient(0, -DH / 2, 0, DH / 2)
  dg.addColorStop(0, '#dd4422'); dg.addColorStop(0.5, '#bb2211'); dg.addColorStop(1, '#881100')
  ctx.fillStyle = dg
  ctx.beginPath(); ctx.roundRect(-DW / 2, -DH / 2, DW, DH, 3 * s); ctx.fill()
  // Grip tape
  ctx.fillStyle = 'rgba(0,0,0,0.55)'
  ctx.fillRect(-DW / 2 + 2 * s, -DH / 2 + s, DW - 4 * s, 2.5 * s)
  // Deck graphic stripe
  ctx.fillStyle = 'rgba(255,255,255,0.16)'
  ctx.fillRect(-8 * s, -DH / 2 + 3.5 * s, 16 * s, 2 * s)
  // Trucks
  ctx.fillStyle = '#bbbbbb'
  ctx.fillRect(-DW / 2 + 4 * s, DH / 2 - 2 * s, 11 * s, 4 * s)
  ctx.fillRect(DW / 2 - 15 * s, DH / 2 - 2 * s, 11 * s, 4 * s)
  // Wheels
  for (const wx of [-DW / 2 + 9 * s, DW / 2 - 9 * s]) {
    ctx.fillStyle = '#e8e8e8'
    ctx.beginPath(); ctx.arc(wx, DH / 2 + 3 * s, 5 * s, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = '#888'
    ctx.beginPath(); ctx.arc(wx, DH / 2 + 3 * s, 2 * s, 0, Math.PI * 2); ctx.fill()
  }
  ctx.restore()

  if (isDead) {
    // Simplified ragdoll
    ctx.fillStyle = '#dda070'
    ctx.beginPath(); ctx.arc(18 * s, -20 * s, 9 * s, 0, Math.PI * 2); ctx.fill()
    ctx.strokeStyle = '#334488'; ctx.lineWidth = 5 * s; ctx.lineCap = 'round'
    ctx.beginPath(); ctx.moveTo(8 * s, -14 * s); ctx.lineTo(-8 * s, -6 * s); ctx.lineTo(-16 * s, 2 * s); ctx.stroke()
    ctx.strokeStyle = '#223'
    ctx.beginPath(); ctx.moveTo(-8 * s, -6 * s); ctx.lineTo(-10 * s, 8 * s); ctx.lineTo(4 * s, 14 * s); ctx.stroke()
    ctx.restore()
    return
  }

  // ── LEGS ──────────────────────────────────────────────────────────────────
  const B = DH / 2
  ctx.lineCap = 'round'; ctx.lineWidth = 5.5 * s

  if (isAir) {
    // Knees tucked for ollie
    ctx.strokeStyle = '#2a3020'
    ctx.beginPath(); ctx.moveTo(-5 * s, -B); ctx.lineTo(-7 * s, -B - 20 * s); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(6 * s, -B); ctx.lineTo(9 * s, -B - 18 * s); ctx.stroke()
    ctx.fillStyle = '#111'
    ctx.beginPath(); ctx.roundRect(-14 * s, -B - 23 * s, 12 * s, 6 * s, 2 * s); ctx.fill()
    ctx.fillStyle = '#222'
    ctx.beginPath(); ctx.roundRect(6 * s, -B - 21 * s, 12 * s, 6 * s, 2 * s); ctx.fill()
  } else if (isGrind) {
    // Crouch over rail
    ctx.strokeStyle = '#2a3020'
    ctx.beginPath(); ctx.moveTo(-5 * s, -B); ctx.lineTo(-8 * s, -B - 12 * s); ctx.stroke()
    ctx.beginPath(); ctx.moveTo(6 * s, -B); ctx.lineTo(9 * s, -B - 10 * s); ctx.stroke()
    ctx.fillStyle = '#111'
    ctx.beginPath(); ctx.roundRect(-13 * s, -B - 14 * s, 10 * s, 5 * s, 2 * s); ctx.fill()
    ctx.fillStyle = '#222'
    ctx.beginPath(); ctx.roundRect(7 * s, -B - 12 * s, 10 * s, 5 * s, 2 * s); ctx.fill()
  } else {
    // Push stride
    const stride = push * 4 * s
    ctx.strokeStyle = '#2a3020'
    ctx.beginPath(); ctx.moveTo(-5 * s, -B); ctx.lineTo(-7 * s + stride, -B - 17 * s); ctx.lineTo(-11 * s + stride * 0.5, -B - 8 * s); ctx.stroke()
    ctx.strokeStyle = '#3a4030'
    ctx.beginPath(); ctx.moveTo(6 * s, -B); ctx.lineTo(8 * s - stride, -B - 19 * s); ctx.lineTo(12 * s - stride * 0.5, -B - 9 * s); ctx.stroke()
    ctx.fillStyle = '#111'
    ctx.beginPath(); ctx.roundRect(-16 * s + stride * 0.5, -B - 10 * s, 12 * s, 6 * s, 2 * s); ctx.fill()
    ctx.fillStyle = '#222'
    ctx.beginPath(); ctx.roundRect(8 * s - stride * 0.5, -B - 11 * s, 11 * s, 6 * s, 2 * s); ctx.fill()
  }

  // ── BODY: HOODIE ──────────────────────────────────────────────────────────
  const legTop  = -B - 22 * s
  const torsoY  = isGrind ? legTop - 13 * s : legTop - 16 * s
  const torsoH  = 18 * s, torsoW = 15 * s

  ctx.fillStyle = '#2d4060'
  ctx.beginPath(); ctx.roundRect(-torsoW / 2, torsoY, torsoW, torsoH, 3 * s); ctx.fill()
  // Hood lip
  ctx.fillStyle = '#3a5278'
  ctx.beginPath(); ctx.roundRect(-torsoW / 2, torsoY, torsoW, 5 * s, [3 * s, 3 * s, 0, 0]); ctx.fill()
  // Kangaroo pocket
  ctx.fillStyle = 'rgba(0,0,0,0.22)'
  ctx.beginPath(); ctx.roundRect(-5 * s, torsoY + 10 * s, 10 * s, 6 * s, 2 * s); ctx.fill()
  // Hoodie strings
  ctx.strokeStyle = 'rgba(255,255,255,0.18)'; ctx.lineWidth = s
  ctx.beginPath(); ctx.moveTo(-2 * s, torsoY + 5 * s); ctx.lineTo(-3 * s, torsoY + 10 * s); ctx.stroke()
  ctx.beginPath(); ctx.moveTo(2 * s, torsoY + 5 * s); ctx.lineTo(3 * s, torsoY + 10 * s); ctx.stroke()

  // ── ARMS ──────────────────────────────────────────────────────────────────
  const armSw = isGrind ? 12 * s : push * 8 * s
  ctx.lineWidth = 4.5 * s; ctx.lineCap = 'round'
  ctx.strokeStyle = '#2d4060'
  ctx.beginPath(); ctx.moveTo(-torsoW / 2, torsoY + 5 * s); ctx.lineTo(-torsoW / 2 - 9 * s, torsoY + 14 * s + armSw); ctx.stroke()
  ctx.strokeStyle = '#3a5278'
  ctx.beginPath(); ctx.moveTo(torsoW / 2, torsoY + 5 * s); ctx.lineTo(torsoW / 2 + 9 * s, torsoY + 12 * s - armSw); ctx.stroke()

  // ── NECK + HEAD ────────────────────────────────────────────────────────────
  ctx.fillStyle = '#ddaa80'
  ctx.fillRect(-3 * s, torsoY - 5 * s, 6 * s, 7 * s)
  ctx.beginPath(); ctx.arc(s, torsoY - 5 * s, 9.5 * s, 0, Math.PI * 2); ctx.fill()

  // ── BEANIE ────────────────────────────────────────────────────────────────
  // Band
  ctx.fillStyle = '#bb1111'
  ctx.beginPath(); ctx.roundRect(-10 * s, torsoY - 13 * s, 20 * s, 5.5 * s, 2 * s); ctx.fill()
  // Dome
  ctx.fillStyle = '#cc2222'
  ctx.beginPath(); ctx.ellipse(s, torsoY - 13 * s, 10.5 * s, 9 * s, 0, Math.PI, 0); ctx.fill()
  // Rib lines
  ctx.strokeStyle = 'rgba(0,0,0,0.2)'; ctx.lineWidth = s
  for (let ri = 0; ri < 3; ri++) {
    ctx.beginPath()
    ctx.ellipse(s, torsoY - 12 * s - ri * 2.2 * s, (10.5 - ri * 0.5) * s, 1.5 * s, 0, 0, Math.PI * 2)
    ctx.stroke()
  }
  // Pom pom
  ctx.fillStyle = '#ff4444'
  ctx.beginPath(); ctx.arc(s, torsoY - 22 * s, 4 * s, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = 'rgba(255,255,255,0.45)'
  ctx.beginPath(); ctx.arc(0, torsoY - 23.5 * s, 1.8 * s, 0, Math.PI * 2); ctx.fill()

  // ── SUNGLASSES ────────────────────────────────────────────────────────────
  ctx.fillStyle = 'rgba(5,5,10,0.88)'
  ctx.beginPath(); ctx.roundRect(-9 * s, torsoY - 9 * s, 7 * s, 4.5 * s, s); ctx.fill()
  ctx.beginPath(); ctx.roundRect(2 * s, torsoY - 9 * s, 7 * s, 4.5 * s, s); ctx.fill()
  ctx.strokeStyle = '#333'; ctx.lineWidth = s
  ctx.beginPath(); ctx.moveTo(-2 * s, torsoY - 7 * s); ctx.lineTo(2 * s, torsoY - 7 * s); ctx.stroke()

  ctx.restore()
}

// ─── DRAW: SPARKS ─────────────────────────────────────────────────────────────
function drawSparks(ctx: CanvasRenderingContext2D, g: GS) {
  for (const sp of g.sparks) {
    ctx.save()
    ctx.globalAlpha = sp.life * 0.9
    ctx.fillStyle = sp.color
    ctx.shadowColor = sp.color; ctx.shadowBlur = 8
    ctx.beginPath(); ctx.arc(sp.x, sp.y, 3 * sp.life, 0, Math.PI * 2); ctx.fill()
    ctx.restore()
  }
}

// ─── DRAW: HUD ────────────────────────────────────────────────────────────────
function drawHUD(ctx: CanvasRenderingContext2D, W: number, H: number, g: GS) {
  const s = W / W_IDEAL
  ctx.save()

  // Score — top left
  ctx.textAlign = 'left'
  ctx.font = `bold ${32 * s}px "Bebas Neue", Impact, sans-serif`
  ctx.fillStyle = '#ffffff'
  ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 6
  ctx.fillText(fmtScore(g.score), 14 * s, 44 * s)

  // Timer — under score
  ctx.font = `${11 * s}px monospace`
  ctx.fillStyle = g.timeLeft <= 10 ? '#ff4444' : 'rgba(255,255,255,0.55)'
  ctx.fillText(`${g.timeLeft}s`, 14 * s, 60 * s)

  // Bail dots
  ctx.shadowBlur = 0
  for (let i = 0; i < MAX_BAILS; i++) {
    ctx.fillStyle = i < g.bails ? '#ff3333' : 'rgba(255,255,255,0.15)'
    ctx.beginPath(); ctx.arc((14 + i * 16) * s, 72 * s, 5 * s, 0, Math.PI * 2); ctx.fill()
  }
  ctx.font = `${8 * s}px monospace`
  ctx.fillStyle = 'rgba(255,255,255,0.28)'
  ctx.fillText('BAILS', (14 + MAX_BAILS * 16 + 5) * s, 76 * s)

  // Rival — top right
  ctx.textAlign = 'right'
  ctx.shadowColor = 'rgba(0,0,0,0.8)'; ctx.shadowBlur = 6
  const RIVAL_SCORE = 12000
  const beating = g.score >= RIVAL_SCORE
  ctx.font = `${9 * s}px monospace`
  ctx.fillStyle = beating ? '#00ff88' : 'rgba(255,255,255,0.38)'
  ctx.fillText('🌧️ Drizzle Dan', (W - 12 * s), 28 * s)
  ctx.font = `bold ${19 * s}px "Bebas Neue", Impact, sans-serif`
  ctx.fillStyle = beating ? '#00ff88' : '#ff6b35'
  ctx.fillText(fmtScore(RIVAL_SCORE), (W - 12 * s), 48 * s)
  if (beating) {
    ctx.font = `${8 * s}px monospace`
    ctx.fillStyle = '#00ff88'
    ctx.fillText('RIVAL BEATEN ✓', (W - 12 * s), 60 * s)
  }

  // Combo — top centre
  ctx.shadowBlur = 0
  if (g.combo >= 2) {
    const mult = Math.min(g.combo, 5)
    ctx.textAlign = 'center'
    ctx.shadowColor = 'rgba(255,200,0,0.7)'; ctx.shadowBlur = 14
    ctx.font = `bold ${mult >= 4 ? 26 * s : 20 * s}px "Bebas Neue", Impact, sans-serif`
    ctx.fillStyle = '#FFD700'
    ctx.fillText(`x${mult} COMBO`, W / 2, 46 * s)
    ctx.shadowBlur = 6
  }

  // Grind hint
  ctx.shadowBlur = 0
  if (g.grinding) {
    ctx.textAlign = 'center'
    ctx.font = `bold ${12 * s}px "Bebas Neue", Impact, sans-serif`
    ctx.fillStyle = '#FFD700'
    ctx.shadowColor = '#FFD700'; ctx.shadowBlur = 12
    ctx.fillText('↑ JUMP OFF', W / 2, H * 0.65)
    ctx.shadowBlur = 0
  }

  // Popups
  for (const p of g.popups) {
    const a = p.life
    ctx.save()
    ctx.globalAlpha = Math.min(1, a * 2)
    ctx.textAlign = 'center'
    ctx.shadowColor = 'rgba(0,0,0,0.9)'; ctx.shadowBlur = 8
    ctx.font = `bold ${22 * s}px "Bebas Neue", Impact, sans-serif`
    ctx.fillStyle = p.color
    ctx.fillText(p.text, p.x, p.y)
    if (p.pts > 0) {
      ctx.font = `bold ${15 * s}px "Bebas Neue", Impact, sans-serif`
      ctx.fillStyle = '#ff6b35'
      ctx.fillText(`+${fmtScore(p.pts)}`, p.x, p.y + 18 * s)
    }
    ctx.restore()
  }

  // Speed bar
  ctx.shadowBlur = 0
  const pct = Math.max(0, Math.min(1, (g.speed - BASE_SPD) / (MAX_SPD - BASE_SPD)))
  ctx.fillStyle = 'rgba(0,0,0,0.45)'
  ctx.fillRect(0, H - 22 * s, W, 22 * s)
  const sg = ctx.createLinearGradient(0, 0, W * pct, 0)
  sg.addColorStop(0, '#ff6b35'); sg.addColorStop(1, '#FFD700')
  ctx.fillStyle = sg
  ctx.fillRect(0, H - 20 * s, W * pct, 3 * s)
  ctx.textAlign = 'center'
  ctx.font = `${8 * s}px monospace`
  ctx.fillStyle = 'rgba(255,255,255,0.28)'
  ctx.fillText('SPEED', W / 2, H - 6 * s)

  ctx.restore()
}

function fmtScore(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return `${n}`
}

// ─── MAIN COMPONENT ───────────────────────────────────────────────────────────
export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const gsRef     = useRef<GS>(makeGS())
  const rafRef    = useRef<number>(0)
  const secRef    = useRef<ReturnType<typeof setInterval> | null>(null)
  const touchRef  = useRef<{ x: number; y: number } | null>(null)
  const doneRef   = useRef(false)

  const [screen, setScreen] = useState<'menu' | 'game' | 'result'>('menu')
  const [finalScore, setFinalScore] = useState(0)
  const [bestScore, setBestScore] = useState(() => {
    try { return parseInt(localStorage.getItem('gnarlite-best') || '0') } catch { return 0 }
  })

  // ── Game logic helpers (stable, no stale closures) ────────────────────────
  const doScore = useCallback((g: GS, base: number, label: string, W: number, H: number) => {
    g.combo++
    const mult = Math.min(g.combo, 5)
    const total = base * mult + (g.combo > 1 ? PTS.clean : 0)
    g.score += total
    const px = g.laneX
    const py = H * GROUND_Y - 60 * (W / W_IDEAL)
    addPopup(g, label, total, px, py)
  }, [])

  const doBail = useCallback((g: GS) => {
    if (g.phase === 'dead') return
    g.bails++
    g.combo = 0
    g.grinding = false
    g.grindObsId = -1
    g.jumping = false
    g.airY = 0
    g.vy = 0
    g.sliding = false
    g.phase = 'dead'
    g.deadMs = 0
    // Spawn bail sparks at skater position
    const cx = g.laneX
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2
      const spd = 1 + Math.random() * 4
      g.sparks.push({ x: cx, y: 0, vx: Math.cos(a) * spd, vy: Math.sin(a) * spd - 2, life: 1, color: '#ff4444' })
    }
  }, [])

  const checkCollisions = useCallback((g: GS, W: number, H: number, dt: number) => {
    const GY   = H * GROUND_Y
    const s    = W / W_IDEAL
    const hx   = g.laneX
    const hitW = 35 * s

    for (const ob of g.obs) {
      if (ob.hit || ob.scored) continue
      // ob.x is the world x position (scrolls from right to left)
      const dist = Math.abs(ob.x - hx)
      if (dist > hitW + 20 * s) continue
      if (ob.lane !== g.lane) continue
      if (dist > hitW) continue

      const hy = GY - g.airY * s  // skater feet Y

      if (ob.kind === 'rail') {
        if (g.grinding && g.grindObsId === ob.id) continue
        if (g.jumping && g.airY > 8) {
          // Mount rail
          ob.scored = true
          g.grinding   = true
          g.grindObsId = ob.id
          g.jumping    = false
          g.airY       = 22   // ride height
          g.vy         = 0
          doScore(g, PTS.grind, 'GRIND!', W, H)
          void hy
        } else if (!g.grinding) {
          ob.hit = true
          doBail(g)
        }

      } else if (ob.kind === 'ledge') {
        if (g.jumping && g.airY > 10) {
          ob.scored = true
          doScore(g, PTS.ollie, 'OLLIE!', W, H)
        } else if (!g.jumping) {
          ob.hit = true
          doBail(g)
        }

      } else if (ob.kind === 'stairs') {
        if (g.jumping && g.airY > 12) {
          ob.scored = true
          doScore(g, PTS.gap, 'GAP!', W, H)
        } else if (!g.jumping) {
          ob.hit = true
          doBail(g)
        }

      } else if (ob.kind === 'lowbar') {
        if (g.sliding) {
          ob.scored = true
          doScore(g, PTS.ollie, 'DUCK!', W, H)
        } else if (!g.jumping) {
          ob.hit = true
          doBail(g)
        }
      }
    }

    // Auto-end grind when rail passes skater
    if (g.grinding && g.grindObsId >= 0) {
      const rail = g.obs.find(o => o.id === g.grindObsId)
      if (!rail || rail.x < hx - 60 * s) {
        g.grinding   = false
        g.grindObsId = -1
        g.airY       = 0
        doScore(g, PTS.ollie, 'GRIND OUT!', W, H)
        void dt
      }
    }
  }, [doScore, doBail])

  // ── Gesture ───────────────────────────────────────────────────────────────
  const onGesture = useCallback((dir: 'up' | 'down' | 'left' | 'right') => {
    const g = gsRef.current
    if (g.phase === 'dead' || g.phase === 'done' || g.phase === 'menu') return

    if (dir === 'left'  && g.lane > 0) { g.targetLane = g.lane - 1; g.grinding = false; g.grindObsId = -1 }
    if (dir === 'right' && g.lane < 2) { g.targetLane = g.lane + 1; g.grinding = false; g.grindObsId = -1 }

    if (dir === 'up') {
      if (g.grinding) {
        // Jump off rail
        g.grinding = false; g.grindObsId = -1
        g.vy = JUMP_VY * 0.85
        g.jumping = true
        // Small kickflip bonus
        g.combo++
        const mult = Math.min(g.combo, 5)
        g.score += 150 * mult
        const canvas = canvasRef.current
        const W = canvas?.offsetWidth ?? W_IDEAL
        const H = canvas?.offsetHeight ?? 812
        addPopup(g, 'KICKFLIP!', 150 * mult, g.laneX, H * GROUND_Y - 60 * (W / W_IDEAL))
      } else if (!g.jumping) {
        g.vy = JUMP_VY
        g.jumping = true
      }
    }

    if (dir === 'down' && !g.sliding && !g.grinding && !g.jumping) {
      g.sliding   = true
      g.slideMs   = 500
    }
  }, [])

  // ── Touch/keyboard handlers ───────────────────────────────────────────────
  const onTouchStart = useCallback((e: React.TouchEvent) => {
    const t = e.touches[0]
    touchRef.current = { x: t.clientX, y: t.clientY }
  }, [])

  const onTouchEnd = useCallback((e: React.TouchEvent) => {
    if (!touchRef.current) return
    const t = e.changedTouches[0]
    const dx = t.clientX - touchRef.current.x
    const dy = t.clientY - touchRef.current.y
    touchRef.current = null
    const dist = Math.hypot(dx, dy)
    if (dist < 20) return
    const dir = Math.abs(dy) > Math.abs(dx)
      ? (dy < 0 ? 'up' : 'down')
      : (dx > 0 ? 'right' : 'left')
    onGesture(dir)
  }, [onGesture])

  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const map: Record<string, 'up' | 'down' | 'left' | 'right'> = {
        ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
        w: 'up', s: 'down', a: 'left', d: 'right',
      }
      if (map[e.key]) { e.preventDefault(); onGesture(map[e.key]) }
    }
    window.addEventListener('keydown', kd)
    return () => window.removeEventListener('keydown', kd)
  }, [onGesture])

  // ── Start / stop ──────────────────────────────────────────────────────────
  const startGame = useCallback(() => {
    const g     = makeGS()
    g.phase     = 'running'
    gsRef.current = g
    doneRef.current = false

    // Timer
    if (secRef.current) clearInterval(secRef.current)
    secRef.current = setInterval(() => {
      const g2 = gsRef.current
      if (g2.phase !== 'running') return
      g2.timeLeft = Math.max(0, g2.timeLeft - 1)
      if (g2.timeLeft === 0) {
        g2.phase = 'done'
        if (!doneRef.current) {
          doneRef.current = true
          clearInterval(secRef.current!)
          const sc = g2.score
          setFinalScore(sc)
          setBestScore(prev => {
            const next = Math.max(prev, sc)
            try { localStorage.setItem('gnarlite-best', String(next)) } catch {}
            return next
          })
          setTimeout(() => setScreen('result'), 1200)
        }
      }
    }, 1000)

    setScreen('game')
  }, [])

  // ── RAF loop ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (screen !== 'game') return
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')!

    let lastTime = performance.now()

    const resize = () => {
      const dpr = window.devicePixelRatio || 1
      canvas.width  = canvas.offsetWidth  * dpr
      canvas.height = canvas.offsetHeight * dpr
      ctx.scale(dpr, dpr)
    }
    resize()
    window.addEventListener('resize', resize)

    const loop = (now: number) => {
      const dt  = Math.min(now - lastTime, 50)   // cap at 50ms to avoid spiral
      lastTime  = now
      const W   = canvas.offsetWidth
      const H   = canvas.offsetHeight
      const g   = gsRef.current
      const s   = W / W_IDEAL

      // ── UPDATE ─────────────────────────────────────────────────────────
      if (g.phase === 'running') {
        g.frame++
        g.speed = Math.min(MAX_SPD, g.speed + ACCEL)

        // Lane lerp
        const targetX = laneScreenX(g.targetLane, W)
        g.laneX += (targetX - g.laneX) * 0.18
        if (Math.abs(g.laneX - targetX) < 0.5) { g.laneX = targetX; g.lane = g.targetLane }

        // Jump physics
        if (g.jumping || g.airY > 0) {
          g.vy     += GRAVITY
          g.airY   -= g.vy
          if (g.airY <= 0) {
            g.airY   = 0
            g.vy     = 0
            g.jumping = false
          }
        }

        // Slide countdown
        if (g.sliding) {
          g.slideMs -= dt
          if (g.slideMs <= 0) g.sliding = false
        }

        // Scroll obstacles
        for (const ob of g.obs) ob.x -= g.speed
        g.obs = g.obs.filter(ob => ob.x > -120 * s)

        // Spawn obstacles — minimum gap of 320px between them
        if (g.frame >= g.nextSpawn) {
          const kind = OBS_POOL[Math.floor(Math.random() * OBS_POOL.length)]
          const lane = Math.floor(Math.random() * LANES)
          g.obs.push({ id: g.nextId++, kind, lane, x: W + 60, scored: false, hit: false })
          g.nextSpawn = g.frame + Math.floor((300 + Math.random() * 200) / g.speed)
        }

        checkCollisions(g, W, H, dt)

        // Grind sparks
        if (g.grinding && g.frame % 3 === 0) {
          spawnSparks(g, g.laneX, H * GROUND_Y - 4)
        }

      } else if (g.phase === 'dead') {
        g.deadMs += dt
        // Still scroll world so it feels alive
        for (const ob of g.obs) ob.x -= g.speed * 0.3
        if (g.deadMs >= BAIL_RECOVER_MS) {
          if (g.bails >= MAX_BAILS) {
            // Run over
            g.phase = 'done'
            if (!doneRef.current) {
              doneRef.current = true
              if (secRef.current) clearInterval(secRef.current)
              const sc = g.score
              setFinalScore(sc)
                  setBestScore(prev => {
                const next = Math.max(prev, sc)
                try { localStorage.setItem('gnarlite-best', String(next)) } catch {}
                return next
              })
              setTimeout(() => setScreen('result'), 1200)
            }
          } else {
            // Recover — clear nearby obstacles so no instant re-death
            g.obs = g.obs.filter(ob => ob.x < g.laneX - 80 * s || ob.x > g.laneX + 80 * s || ob.hit || ob.scored)
            g.phase  = 'running'
            g.jumping = false
            g.airY   = 0
            g.vy     = 0
            g.sliding = false
          }
        }
      }

      // Update particles
      g.sparks = g.sparks
        .map(sp => ({ ...sp, x: sp.x + sp.vx, y: sp.y + sp.vy, vy: sp.vy + 0.15, life: sp.life - 0.04 }))
        .filter(sp => sp.life > 0)

      // Update popups
      g.popups = g.popups
        .map(p => ({ ...p, y: p.y - 0.8 * (dt / 16), life: p.life - 0.025 * (dt / 16) }))
        .filter(p => p.life > 0)

      // ── DRAW ─────────────────────────────────────────────────────────────
      ctx.save()
      if (g.phase === 'dead' && g.deadMs < 200) {
        ctx.translate((Math.random() - 0.5) * 8, (Math.random() - 0.5) * 6)
      }

      drawBg(ctx, W, H, g.frame)

      // Obstacles back to front (higher x = further right = drawn first)
      const sorted = [...g.obs].sort((a, b) => b.x - a.x)
      for (const ob of sorted) drawObs(ctx, ob, W, H, g.grinding, g.grindObsId)

      drawSkater(ctx, W, H, g)
      drawSparks(ctx, g)

      // Death vignette
      if (g.phase === 'dead') {
        const alpha = Math.min(0.5, g.deadMs / 600)
        ctx.fillStyle = `rgba(140,0,0,${alpha})`
        ctx.fillRect(0, 0, W, H)
      }

      drawHUD(ctx, W, H, g)
      ctx.restore()

      rafRef.current = requestAnimationFrame(loop)
    }

    rafRef.current = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(rafRef.current)
      window.removeEventListener('resize', resize)
    }
  }, [screen, checkCollisions])

  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current)
    if (secRef.current) clearInterval(secRef.current)
  }, [])

  // ── SCREENS ───────────────────────────────────────────────────────────────
  const RIVAL = 12000

  if (screen === 'menu') {
    return (
      <div style={{ height: '100dvh', background: '#0a0e1a', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 20, padding: 28, fontFamily: "'Bebas Neue', Impact, sans-serif", color: '#fff', textAlign: 'center' }}>
        <div style={{ fontSize: 11, letterSpacing: 6, color: '#5bc0eb', fontFamily: 'monospace' }}>SEATTLE · ENDLESS RUN</div>
        <div style={{ fontSize: 'clamp(64px,20vw,96px)', lineHeight: 0.88, background: 'linear-gradient(135deg,#ff6b35,#f7c59f,#fff)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', filter: 'drop-shadow(0 0 30px rgba(255,107,53,0.5))' }}>
          THE<br />GNAR<br />LITE
        </div>
        <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.4)', fontFamily: 'monospace', letterSpacing: 1, lineHeight: 1.6 }}>
          Beat Drizzle Dan's score<br />
          <span style={{ color: '#ff6b35', fontSize: 16 }}>{fmtScore(RIVAL)}</span>
        </div>

        {bestScore > 0 && (
          <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', fontFamily: 'monospace', letterSpacing: 2 }}>
            YOUR BEST: {fmtScore(bestScore)}
          </div>
        )}

        <div style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, padding: '12px 18px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 16px', maxWidth: 300, width: '100%' }}>
          {([['← → Swipe', 'Change lane'], ['↑ Swipe', 'Ollie / Jump'], ['↓ Swipe', 'Duck under'], ['↑ on rail', 'Grind it']] as const).map(([k, v]) => (
            <React.Fragment key={k}>
              <span style={{ color: '#ff6b35', fontSize: 10, fontFamily: 'monospace', textAlign: 'right' }}>{k}</span>
              <span style={{ color: 'rgba(255,255,255,0.45)', fontSize: 10, fontFamily: 'monospace', textAlign: 'left' }}>{v}</span>
            </React.Fragment>
          ))}
        </div>

        <button onClick={startGame} style={{ background: 'linear-gradient(135deg,#ff6b35,#f7c59f)', border: 'none', borderRadius: 12, color: '#fff', fontSize: 28, letterSpacing: 4, padding: '18px 52px', fontFamily: "'Bebas Neue', Impact, sans-serif", cursor: 'pointer', boxShadow: '0 4px 28px rgba(255,107,53,0.5)', marginTop: 8 }}>
          DROP IN →
        </button>

        <div style={{ fontSize: 9, color: 'rgba(255,255,255,0.15)', fontFamily: 'monospace', letterSpacing: 2 }}>
          3 BAILS · 60 SECONDS · SEATTLE
        </div>
      </div>
    )
  }

  if (screen === 'result') {
    const won = finalScore >= RIVAL
    return (
      <div style={{ height: '100dvh', background: '#0a0e1a', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, padding: 28, fontFamily: "'Bebas Neue', Impact, sans-serif", color: '#fff', textAlign: 'center' }}>
        <div style={{ fontSize: 11, letterSpacing: 4, color: 'rgba(255,255,255,0.3)', fontFamily: 'monospace' }}>SEATTLE · RUN DONE</div>

        <div style={{ fontSize: 22, color: won ? '#00ff88' : '#ff6b35', letterSpacing: 3 }}>
          {won ? '🌧️ RIVAL BEATEN!' : '🌧️ SO CLOSE'}
        </div>

        <div style={{ fontSize: 'clamp(60px,18vw,88px)', lineHeight: 1, color: won ? '#00ff88' : '#fff', filter: `drop-shadow(0 0 24px ${won ? '#00ff8866' : '#ff6b3566'})` }}>
          {fmtScore(finalScore)}
        </div>

        {finalScore === bestScore && bestScore > 0 && (
          <div style={{ fontSize: 13, color: '#FFD700', letterSpacing: 3 }}>⭐ NEW BEST!</div>
        )}

        <div style={{ color: 'rgba(255,255,255,0.4)', fontSize: 12, fontFamily: 'monospace', lineHeight: 1.7 }}>
          {won ? `"${fmtScore(finalScore)} vs my ${fmtScore(RIVAL)}. Alright. Rain's on your side."` : `"${fmtScore(RIVAL - finalScore)} short. Come back when you can handle wet concrete."`}
        </div>

        <div style={{ display: 'flex', gap: 10, marginTop: 8, flexDirection: 'column', width: '100%', maxWidth: 300 }}>
          <button onClick={startGame} style={{ background: 'linear-gradient(135deg,#ff6b35,#f7c59f)', border: 'none', borderRadius: 10, color: '#fff', fontSize: 24, letterSpacing: 4, padding: '16px', fontFamily: "'Bebas Neue', Impact, sans-serif", cursor: 'pointer', boxShadow: '0 4px 20px rgba(255,107,53,0.4)' }}>
            🔄 ONE MORE RUN
          </button>
          <button onClick={() => setScreen('menu')} style={{ background: 'rgba(255,255,255,0.07)', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, color: '#fff', fontSize: 18, letterSpacing: 3, padding: '13px', fontFamily: "'Bebas Neue', Impact, sans-serif", cursor: 'pointer' }}>
            ← MENU
          </button>
        </div>
      </div>
    )
  }

  // Game screen — canvas + back button
  return (
    <div style={{ position: 'relative', width: '100%', height: '100dvh', overflow: 'hidden', background: '#0a0e1a', touchAction: 'none' }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <canvas ref={canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
      <button onClick={() => { setScreen('menu'); gsRef.current.phase = 'done' }} style={{ position: 'absolute', top: 14, left: 14, zIndex: 20, background: 'rgba(0,0,0,0.55)', border: '1px solid rgba(255,255,255,0.18)', borderRadius: 8, color: '#fff', fontSize: 18, width: 38, height: 38, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>←</button>
    </div>
  )
}
