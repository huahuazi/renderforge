import { useRef, type ReactNode, type ButtonHTMLAttributes } from 'react'
import { Check, Upload } from 'lucide-react'
export function Icon({
  title,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      {...props}
      className={'icon ' + (props.className || '')}
    >
      {children}
    </button>
  )
}
export function Range({
  label,
  n,
  min = 0,
  max = 1,
  step = 0.01,
  set,
  unit = '',
}: {
  label: string
  n: number
  min?: number
  max?: number
  step?: number
  set: (n: number) => void
  unit?: string
}) {
  return (
    <label className="range">
      <span>{label}</span>
      <input
        aria-label={label}
        type="range"
        value={n}
        min={min}
        max={max}
        step={step}
        style={{
          background: `linear-gradient(90deg,var(--teal) ${((n - min) / (max - min)) * 100}%,#e1e7ed 0)`,
        }}
        onChange={(e) => set(+e.target.value)}
      />
      <output>
        {+n.toFixed(2)}
        {unit}
      </output>
    </label>
  )
}
export function UploadFile({
  onFile,
  accept = 'image/png,image/jpeg,image/webp',
  children,
  cls = '',
  disabled = false,
}: {
  onFile: (file: File) => void
  accept?: string
  children?: ReactNode
  cls?: string
  disabled?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <button disabled={disabled} className={cls} onClick={() => ref.current?.click()}>
        {children || (
          <>
            <Upload /> 上传图片
          </>
        )}
      </button>
      <input
        hidden
        type="file"
        ref={ref}
        accept={accept}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) onFile(file)
        }}
      />
    </>
  )
}
export const cadTypes = '.stp,.step,.iges,.igs,.brep'
export function Seg({
  items,
  active,
  change,
  cls = '',
}: {
  items: ReactNode[]
  active: number
  change: (i: number) => void
  cls?: string
}) {
  return (
    <div className={'seg ' + cls}>
      {items.map((label, i) => (
        <button className={active === i ? 'on' : ''} key={i} onClick={() => change(i)}>
          {label}
        </button>
      ))}
    </div>
  )
}
export function Swatches({
  colors,
  active,
  choose,
}: {
  colors: string[]
  active?: string
  choose: (hex: string) => void
}) {
  return (
    <div className="swatches">
      {colors.map((c, i) => (
        <button key={i} aria-label={c} title={c} onClick={() => choose(c)} style={{ background: c }}>
          {c.toLowerCase() === active?.toLowerCase() && <Check />}
        </button>
      ))}
    </div>
  )
}
export function CheckList({
  list,
  selected,
  change,
}: {
  list: { id: string; label: string }[]
  selected: string[]
  change: (next: string[]) => void
}) {
  return (
    <div className="chips">
      {list.map((t) => (
        <button
          key={t.id}
          className={selected.includes(t.id) ? 'on' : ''}
          onClick={() =>
            change(selected.includes(t.id) ? selected.filter((x) => x !== t.id) : [...selected, t.id])
          }
        >
          {selected.includes(t.id) && <Check />}
          {t.label}
        </button>
      ))}
    </div>
  )
}
