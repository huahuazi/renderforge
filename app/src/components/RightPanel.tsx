import { useState } from 'react'
import {
  Blend,
  Box,
  Camera,
  Check,
  CirclePlus,
  ImagePlus,
  Layers,
  Palette,
  Pentagon,
  Pipette,
  Plus,
  RotateCcw,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { Icon, Range, Seg, Swatches, UploadFile } from './Controls'
import ColorWheel from './ColorWheel'
import { MATERIAL_PRESETS, MATERIAL_GROUPS, presetById } from '../types'
import {
  emptyPaint,
  entityKey,
  full,
  lights,
  recommend,
  setBasis,
  surface,
  whole,
  type Light,
  type Vec,
} from '../lib/studio'
import { errorText, type Workspace } from '../lib/workspace'
import { readEnvironment } from '../lib/finishes'
import { analyzePhoto, upload } from '../lib/imaging'
export function colorSet(paint: Workspace['f']['paint']) {
  return [
    ...new Set(
      Object.values(paint.surfaces)
        .map((t) => t.color)
        .filter(Boolean),
    ),
  ].slice(0, 4)
}
export function Variants({ s }: { s: Workspace }) {
  const { p, edit, f, open, update } = s
  return (
    <div className="sect">
      <div className="sectTitle">
        配色方案
        <span className="fill" />
        <button className="link" onClick={() => open('保存配色')}>
          <Plus />
          保存
        </button>
      </div>
      {p.variants.length ? (
        <div className="variants">
          {p.variants.map((v) => (
            <div key={v.id} className={v.paint === f.paint ? 'row active' : 'row'}>
              <button onClick={() => edit({ paint: v.paint })}>
                <span>
                  {colorSet(v.paint).map((c) => (
                    <i key={c} style={{ background: c }} />
                  ))}
                </span>
                {v.name}
                {v.paint === f.paint && <Check />}
              </button>
              <Icon
                title="删除配色方案"
                onClick={() => update({ variants: p.variants.filter((t) => t.id !== v.id) })}
              >
                <X />
              </Icon>
            </div>
          ))}
        </div>
      ) : (
        <small>保存当前材质组合，用于切换配色与批量出图。</small>
      )}
      <button className="subtle wide" onClick={() => edit({ paint: emptyPaint() })}>
        <RotateCcw />
        恢复全部 CAD 原色
      </button>
    </div>
  )
}
function Material({ s }: { s: Workspace }) {
  const { part, f, picked, chosen, paint, tool, setTool, open, edit, parts, brand, select } = s
  const finish = part && surface(part, f.paint),
    [group, setGroup] = useState(''),
    [ref, sample] = useState<Awaited<ReturnType<typeof analyzePhoto>>>()
  const family = group || finish?.group || '金属',
    color = chosen
      ? f.paint.details[entityKey(chosen)]?.color ||
        (chosen.kind === 'face' && !f.paint.surfaces[chosen.partId]?.color
          ? s.model?.data.faces[chosen.faceIndex]?.color
          : undefined) ||
        finish?.color ||
        '#ffffff'
      : '#ffffff',
    enabled = picked.length > 0 && picked.every(full)
  const apply = (preset: string) =>
    paint({ preset, roughness: undefined, metalness: undefined, texture: undefined })
  return (
    <>
      {!part ? (
        <>
          <div className="sect">
            <div className="introCard">
              {s.mode === 'face' ? (
                <>
                  <Pentagon />
                  <b>单击模型表面选面</b>
                  <small>
                    {s.smooth ? '按住 Alt 或 Option 可临时只选一个面。' : '按住 Shift 单击可多选。'}
                    部件树和框选会选中整件。
                  </small>
                </>
              ) : (
                <>
                  <Box />
                  <b>选择要编辑的部件</b>
                  <small>单击模型或部件树，按住 Shift 可多选。按 3 可切换到面选择。</small>
                  <button onClick={() => select(parts.filter((t) => !f.hidden.includes(t.id)).map(whole))}>
                    选择全部可见部件
                  </button>
                </>
              )}
            </div>
          </div>
          <Variants s={s} />
          <div className="sect">
            <div className="sectTitle">智能材质</div>
            <p>根据零件名称和原色，批量匹配金属、橡胶、玻璃等表面。</p>
            <button
              className="wide"
              onClick={() => {
                const surfaces = { ...f.paint.surfaces }
                for (const t of parts)
                  if (!f.hidden.includes(t.id))
                    surfaces[t.id] = {
                      ...surfaces[t.id],
                      preset: recommend(t).id,
                      roughness: undefined,
                      metalness: undefined,
                    }
                edit({ paint: { ...f.paint, surfaces } })
                s.notify('已推荐材质，可撤销或逐件微调')
              }}
            >
              <Sparkles />
              为可见部件匹配材质
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="sect">
            <div className="sectTitle">
              <span className="pickBadge">
                {picked.every((t) => t.kind === 'face') ? <Pentagon /> : enabled ? <Box /> : null}
                {s.pickLabel}
              </span>
              <span className="fill ellip" title={picked.length === 1 ? part.name : undefined}>
                {picked.length === 1 && part.name}
              </span>
              <Icon
                title="取样其他部件材质"
                className={tool === 'sample' ? 'on' : ''}
                onClick={() => setTool(tool === 'sample' ? 'rotate' : 'sample')}
              >
                <Pipette />
              </Icon>
              <Icon title="恢复所选原色及材质" onClick={() => paint(null)}>
                <RotateCcw />
              </Icon>
            </div>
            <div className="colorValue">
              <input
                type="color"
                aria-label={enabled ? '部件颜色' : '局部颜色'}
                value={color}
                onChange={(e) => paint({ color: e.target.value }, 'color')}
              />
              <input
                key={entityKey(chosen!) + color}
                aria-label="HEX 色值"
                defaultValue={color.toUpperCase()}
                maxLength={7}
                onBlur={(e) => {
                  const str = e.target.value.replace(/^#/, '')
                  if (/^[a-fA-F0-9]{6}$/.test(str)) {
                    if (color.toLowerCase() !== '#' + str.toLowerCase()) paint({ color: '#' + str })
                  } else {
                    e.target.value = color
                    s.notify('请输入六位 HEX 色值')
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                }}
              />
              <Icon
                title="收藏为品牌色"
                onClick={() => {
                  s.changeBrand({ colors: [...new Set([color, ...brand.colors])] })
                  s.notify('已加入品牌色')
                }}
              >
                <CirclePlus />
              </Icon>
            </div>
            <Swatches
              colors={brand.colors.slice(0, 16)}
              choose={(color) => paint({ color })}
              active={color}
            />
            <details>
              <summary>调色盘</summary>
              <ColorWheel value={color} onChange={(color) => paint({ color }, 'color')} />
            </details>
          </div>
          {enabled && finish ? (
            <div className="sect">
              <div className="sectTitle">
                表面材质
                <span className="fill" />
                <button
                  className="link"
                  onClick={() => {
                    const preset = recommend(part)
                    apply(preset.id)
                    setGroup(preset.group)
                  }}
                >
                  <Sparkles />
                  推荐 {recommend(part).label}
                </button>
              </div>
              <select aria-label="材质类别" value={family} onChange={(e) => setGroup(e.target.value)}>
                {MATERIAL_GROUPS.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </select>
              <div className="materials">
                {MATERIAL_PRESETS.filter((t) => t.group === family).map((t) => (
                  <button
                    key={t.id}
                    title={t.desc}
                    className={finish.id === t.id ? 'on' : ''}
                    onClick={() => apply(t.id)}
                  >
                    <i
                      style={{
                        background:
                          t.id === 'wood'
                            ? 'repeating-linear-gradient(8deg,#b4794b,#e9b87a 3px,#be8a55 5px)'
                            : `radial-gradient(circle at 35% 22%, white, ${t.group === '金属' ? '#c1ced6' : color} ${Math.round(12 + t.roughness * 46)}%, ${t.metalness > 0.5 ? '#42516a' : '#31394b'} 74%, #b6c4d4)`,
                      }}
                    />
                    {t.label}
                  </button>
                ))}
              </div>
              <Range
                label="粗糙度"
                n={finish.roughness}
                set={(roughness) => paint({ roughness }, 'roughness')}
              />
              <Range
                label="金属度"
                n={finish.metalness}
                set={(metalness) => paint({ metalness }, 'metalness')}
              />
              {(finish.texture || /brushed|wood|canvas|marble|leather/.test(finish.id)) && (
                <Range
                  label="纹理方向"
                  n={finish.grain || 0}
                  max={360}
                  step={1}
                  unit="°"
                  set={(grain) => paint({ grain }, 'grain')}
                />
              )}
            </div>
          ) : (
            <div className="sect">
              <small>点、线和面支持局部着色。切换为部件可编辑物理材质。</small>
              <button
                className="wide"
                onClick={() => select(parts.filter((t) => picked.some((a) => a.partId === t.id)).map(whole))}
              >
                选择所属部件
              </button>
            </div>
          )}
          <div className="sect">
            <div className="sectTitle">实拍参考</div>
            <UploadFile
              cls="wide"
              onFile={async (file) => {
                try {
                  sample(await analyzePhoto(await upload(file)))
                } catch (e) {
                  s.notify(errorText(e))
                }
              }}
            >
              <ImagePlus />
              从照片取色与匹配光线
            </UploadFile>
            {ref && (
              <>
                <img
                  className="ref"
                  src={ref.url}
                  alt="点击照片取色"
                  onClick={(e) => {
                    const img = e.currentTarget,
                      b = img.getBoundingClientRect(),
                      c = document.createElement('canvas').getContext('2d')!
                    c.drawImage(
                      img,
                      (-(e.clientX - b.left) * img.naturalWidth) / b.width,
                      (-(e.clientY - b.top) * img.naturalHeight) / b.height,
                    )
                    paint({
                      color:
                        '#' +
                        [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)]
                          .map((t) => t.toString(16).padStart(2, '0'))
                          .join(''),
                    })
                  }}
                />
                <Swatches colors={ref.colors} choose={(color) => paint({ color })} />
                <small>点击照片取色。根据像素亮度、反差估算，非实测材质。</small>
                <div className="row">
                  <button disabled={!enabled} onClick={() => paint({ texture: ref.url, color: '#ffffff' })}>
                    应用贴图
                  </button>
                  <button
                    onClick={() =>
                      edit({
                        light: {
                          ...f.light,
                          exposure: ref.exposure,
                          softness: ref.softness,
                          angle: ref.angle,
                          name: '参考光线',
                        },
                      })
                    }
                  >
                    匹配光线
                  </button>
                </div>
                <button className="wide" disabled={!enabled} onClick={() => apply(ref.preset)}>
                  估算材质 · {presetById(ref.preset)?.label}
                </button>
              </>
            )}
            {finish?.texture && (
              <button className="wide" onClick={() => paint({ texture: undefined })}>
                移除贴图
              </button>
            )}
          </div>
          <Variants s={s} />
        </>
      )}
      <div className="sect">
        <button className="wide" onClick={() => open('品牌素材')}>
          <Palette />
          管理品牌色、Logo 和背景
        </button>
      </div>
    </>
  )
}
function Photography({ s }: { s: Workspace }) {
  const { f, stage, edit, update, p } = s,
    c = f.camera,
    l = f.light
  const set = (patch: Partial<Light>, key = '') => edit({ light: { ...l, ...patch } }, key)
  const lens = (n: number, ortho: boolean) =>
    !f.locked &&
    edit({ camera: stage.current!.switchLens((2 * Math.atan(18 / n) * 180) / Math.PI, ortho) }, 'lens')
  const mm = c ? Math.round(18 / Math.tan((c.fov * Math.PI) / 360)) : 72
  return (
    <>
      <div className="sect">
        <div className="sectTitle">
          相机
          <span className="fill" />
          <button className="link" onClick={() => edit({ locked: !f.locked })}>
            {f.locked ? '解锁机位' : '锁定机位'}
          </button>
        </div>
        <fieldset disabled={f.locked}>
          <Seg
            items={['透视', '正交']}
            active={+(c?.projection === 'orthographic')}
            change={(i) => lens(mm, !!i)}
          />
          {c?.projection !== 'orthographic' && (
            <Range
              label="等效焦距"
              min={18}
              max={160}
              step={1}
              n={mm}
              set={(n) => lens(n, false)}
              unit="mm"
            />
          )}
          <div className="row">
            {(['front', 'bottom'] as const).map((k) => (
              <button
                key={k}
                onClick={() =>
                  edit({
                    ...setBasis(f, stage.current!.getDirection(), k),
                    camera: undefined,
                    view: '45° 主视',
                  })
                }
              >
                设为{k === 'front' ? '正' : '底'}面
              </button>
            ))}
          </div>
        </fieldset>
        <label className="check">
          <input
            type="checkbox"
            checked={p.output.guide}
            onChange={(e) => update({ output: { ...p.output, guide: e.target.checked } })}
          />
          画幅安全框 · {p.output.ratio}
        </label>
        {p.shots.map((t) => (
          <div key={t.id} className="row">
            <button onClick={() => s.jump(t)}>{t.label}</button>
            <Icon title="删除机位" onClick={() => update({ shots: p.shots.filter((a) => t.id !== a.id) })}>
              <Trash2 />
            </Icon>
          </div>
        ))}
      </div>
      <div className="sect">
        <div className="sectTitle">灯光预设</div>
        <div className="lights">
          {lights.map((t) => (
            <button className={l.name === t.name ? 'on' : ''} key={t.name} onClick={() => edit({ light: t })}>
              <i style={{ background: `linear-gradient(${t.angle}deg,${t.background},${t.tint})` }}>
                <Sun />
              </i>
              {t.name}
            </button>
          ))}
        </div>
        <Range label="曝光" n={l.exposure} min={0.15} max={3} set={(exposure) => set({ exposure }, 'exp')} />
        <Range
          label="环境旋转"
          n={l.rotation}
          max={360}
          step={1}
          set={(rotation) => set({ rotation }, 'rot')}
          unit="°"
        />
        <Range
          label="主光方位"
          n={l.angle}
          min={-180}
          max={180}
          step={1}
          set={(angle) => set({ angle }, 'angle')}
          unit="°"
        />
        <Range label="主光强度" n={l.key} max={10} step={0.1} set={(key) => set({ key }, 'key')} />
        <label className="row">
          主光颜色
          <span className="fill" />
          <input type="color" value={l.tint} onChange={(e) => set({ tint: e.target.value }, 'tint')} />
        </label>
        <UploadFile
          cls="wide"
          accept=".hdr"
          onFile={async (file) => {
            try {
              const hdr = await upload(file, true)
              readEnvironment(hdr).dispose()
              set({ hdr, name: '自定义 HDRI' })
            } catch {
              s.notify('无法解析 HDR，请使用 Radiance .hdr 文件')
            }
          }}
        >
          <Upload />
          {l.hdr ? '更换' : '加载'} HDRI 环境
        </UploadFile>
        {l.hdr && (
          <button className="wide" onClick={() => set({ hdr: undefined, name: '自定义' })}>
            移除 HDRI
          </button>
        )}
      </div>
      <div className="sect">
        <div className="sectTitle">地面与背景</div>
        <Range label="阴影浓度" n={l.shadow} set={(shadow) => set({ shadow }, 'shadow')} />
        <Range
          label="阴影柔度"
          n={l.softness}
          max={10}
          step={0.1}
          set={(softness) => set({ softness }, 'soft')}
        />
        <Range
          label="地面反射"
          n={l.reflection}
          max={0.8}
          set={(reflection) => set({ reflection }, 'reflection')}
        />
        <label className="row">
          纯色背景
          <span className="fill" />
          <input
            type="color"
            value={l.background}
            onChange={(e) => set({ background: e.target.value, backdrop: undefined }, 'background')}
          />
        </label>
        <button className="wide" onClick={() => s.open('品牌素材')}>
          从素材库选择背景
        </button>
        {l.backdrop && (
          <button className="wide" onClick={() => set({ backdrop: undefined })}>
            移除背景图片
          </button>
        )}
      </div>
    </>
  )
}
function Structure({ s }: { s: Workspace }) {
  const { f, p, model, edit } = s
  const axes = ['off', 'X', 'Y', 'Z'] as const
  return (
    <>
      <div className="sect">
        <div className="sectTitle">装配与剖切</div>
        <Range
          label="爆炸展开"
          n={f.explode}
          max={2}
          step={0.05}
          set={(explode) => edit({ explode, camera: undefined, view: '45° 主视' }, 'explode')}
        />
        <Seg
          items={['关闭', 'X 剖面', 'Y 剖面', 'Z 剖面']}
          active={axes.indexOf(f.cut)}
          change={(i) => edit({ cut: axes[i] })}
        />
        {f.cut !== 'off' && (
          <Range
            label="剖面位置"
            n={f.plane}
            max={100}
            step={1}
            unit="%"
            set={(plane) => edit({ plane }, 'plane')}
          />
        )}
        <button
          className="wide"
          onClick={() => edit({ cut: 'off', explode: 0, camera: undefined, view: '45° 主视' })}
        >
          复原装配
        </button>
      </div>
      <div className="sect">
        <div className="sectTitle">外形尺寸</div>
        <label className="check">
          <input
            type="checkbox"
            checked={f.dimensions}
            onChange={(e) => edit({ dimensions: e.target.checked })}
          />
          显示 XYZ 标注并随成片导出
        </label>
        <div className="measure">
          {model!.data.bboxSize.map((n, i) => (
            <div key={i}>
              {'XYZ'[i]}
              <b>{+n.toFixed(2)}</b>
            </div>
          ))}
        </div>
        <label className="row">
          单位标签
          <input
            className="tiny"
            value={f.unit}
            onChange={(e) => edit({ unit: e.target.value }, 'unit')}
            maxLength={7}
          />
        </label>
        <small>模型坐标包围盒，标签不换算数值。标注随可见部件更新，不用于生产测量。</small>
      </div>
      <div className="sect">
        <div className="sectTitle">产品组合</div>
        {p.files.map((t, i) => (
          <div key={i} className="modelPos">
            <strong>{t.name}</strong>
            <div className="row">
              {[0, 1, 2].map((j) => (
                <label key={j}>
                  {'XYZ'[j]}
                  <input
                    type="number"
                    aria-label={t.name + ' ' + 'XYZ'[j]}
                    value={+(f.positions[i]?.[j] || 0).toFixed(3)}
                    onChange={(e) => {
                      const positions = p.files.map((_, k) => [...(f.positions[k] || [0, 0, 0])] as Vec)
                      positions[i][j] = +e.target.value
                      edit({ positions, camera: undefined, view: '45° 主视' }, `pos${i}-${j}`)
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
        ))}
        {p.files.length > 1 && (
          <button className="wide" onClick={s.detach}>
            移除最后添加的模型
          </button>
        )}
        <small>从部件树底部组合导入。改变模型组合将重置场景版本与撤销栈。</small>
      </div>
    </>
  )
}
export default function RightPanel({ s }: { s: Workspace }) {
  return (
    <aside className="inspector panel">
      <Seg
        cls="tabs"
        items={[
          <>
            <Blend />
            材质
          </>,
          <>
            <Camera />
            摄影
          </>,
          <>
            <Layers />
            结构
          </>,
        ]}
        active={s.tab}
        change={s.setTab}
      />
      <div className="scroll" key={s.tab}>
        {s.tab === 0 ? <Material s={s} /> : s.tab === 1 ? <Photography s={s} /> : <Structure s={s} />}
      </div>
    </aside>
  )
}
