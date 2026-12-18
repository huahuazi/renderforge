import { useCallback, useEffect, useRef, useState } from 'react'

interface Props {
  disabled?: boolean
  value: string
  onChange: (hex: string) => void
}

interface Hsv {
  h: number // 0-360
  s: number // 0-1
  v: number // 0-1
}

function hexToHsv(hex: string): Hsv {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim())
  if (!m) return { h: 0, s: 0, v: 0.75 }
  const n = parseInt(m[1], 16)
  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  const v = max
  const s = max === 0 ? 0 : d / max

  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h, s, v }
}

function hsvToHex(h: number, s: number, v: number): string {
  const c = v * s
  const hp = (h % 360) / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r = 0
  let g = 0
  let b = 0
  if (hp < 1) [r, g, b] = [c, x, 0]
  else if (hp < 2) [r, g, b] = [x, c, 0]
  else if (hp < 3) [r, g, b] = [0, c, x]
  else if (hp < 4) [r, g, b] = [0, x, c]
  else if (hp < 5) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]

  const m = v - c
  const to = (n: number) =>
    Math.round(Math.min(1, Math.max(0, n + m)) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${to(r)}${to(g)}${to(b)}`
}

export default function ColorWheel({ value, onChange, disabled }: Props) {
  const diskRef = useRef<HTMLDivElement>(null)
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value))
  const dragging = useRef(false)

  // 外部改色（点预设、切部件）时同步指针位置
  useEffect(() => {
    setHsv(hexToHsv(value))
  }, [value])

  const pick = useCallback(
    (clientX: number, clientY: number, v: number) => {
      const el = diskRef.current
      if (!el) return
      const r = el.getBoundingClientRect()
      const cx = r.width / 2
      const cy = r.height / 2
      const dx = clientX - (r.left + cx)
      const dy = clientY - (r.top + cy)
      const radius = r.width / 2
      const dist = Math.min(1, Math.hypot(dx, dy) / radius)

      let angle = (Math.atan2(dy, dx) * 180) / Math.PI + 90
      if (angle < 0) angle += 360

      const next: Hsv = { h: angle, s: dist, v }
      setHsv(next)
      onChange(hsvToHex(next.h, next.s, next.v))
    },
    [onChange],
  )

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragging.current = true
    pick(e.clientX, e.clientY, hsv.v)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || !dragging.current) return
    pick(e.clientX, e.clientY, hsv.v)
  }

  const handlePointerUp = () => {
    dragging.current = false
  }

  const handleValue = (v: number) => {
    const next = { ...hsv, v }
    setHsv(next)
    onChange(hsvToHex(next.h, next.s, next.v))
  }

  // 指针位置：色相角从 12 点方向顺时针
  const rad = ((hsv.h - 90) * Math.PI) / 180
  const dotX = 50 + Math.cos(rad) * hsv.s * 50
  const dotY = 50 + Math.sin(rad) * hsv.s * 50

  return (
    <div className="cwheel" aria-disabled={disabled}>
      <div
        className="cwheel-disk"
        ref={diskRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div className="cwheel-value-shade" style={{ opacity: 1 - hsv.v }} />
        <span
          className="cwheel-dot"
          style={{
            left: `${dotX}%`,
            top: `${dotY}%`,
            background: value,
          }}
        />
      </div>

      <div className="cwheel-side">
        <div className="cwheel-vwrap">
          <input
            type="range"
            className="cwheel-v"
            disabled={disabled}
            min={0}
            max={100}
            value={Math.round(hsv.v * 100)}
            onChange={(e) => handleValue(parseInt(e.target.value, 10) / 100)}
            title="明度"
          />
        </div>
        <label className="cwheel-hex" title="精确选色"><input type="color" aria-label="精确颜色" disabled={disabled}
          value={value} onChange={e=>onChange(e.target.value)} />{value.toUpperCase()}</label>
      </div>
    </div>
  )
}
