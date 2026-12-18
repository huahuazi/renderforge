import { useEffect, useState } from 'react'
import {
  Camera,
  Download,
  FolderArchive,
  Image,
  Images,
  LoaderCircle,
  Package,
  Rotate3D,
  Share2,
  X,
} from 'lucide-react'
import { Icon, Range, Seg } from './Controls'
import { type Workspace, errorText } from '../lib/workspace'
import { type Output } from '../lib/studio'
import { dimensions, download, filename, localImage } from '../lib/imaging'
import { buildConditionPack, CONDITION_PACK_CHANNELS } from '../lib/exportPack'
import { CHANNEL_META } from '../types'
export default function Delivery({ s }: { s: Workspace }) {
  const { p, update, f, brand, delivery, setDelivery, size, resizePack, pack, capture, busy, spinExport } = s,
    out = p.output,
    set = (patch: Partial<Output>) => update({ output: { ...out, ...patch } }),
    [count, frames] = useState(24),
    [all, colors] = useState(false),
    [preview, image] = useState(''),
    [large, zoom] = useState('')
  const ratios = ['1:1', '4:5', '3:4', '16:9', '9:16']
  const formats = ['png', 'jpeg', 'webp'] as const
  useEffect(() => {
    if (delivery || !s.stage.current || busy) return
    let stale = false
    const timer = setTimeout(async () => {
      try {
        const v = s.stage.current!
        await v.waitTextures()
        if (stale) return
        const url = await localImage(v, f, { ...out, size: 540 }, brand)
        if (!stale) image(url)
      } catch (e) {
        if (!stale) s.notify(errorText(e))
      }
    }, 130)
    return () => {
      clearTimeout(timer)
      stale = true
    }
  }, [out, brand, delivery, !!busy])
  const name = filename(p, '当前配色', f.view, f.light.name, p.results.length + 1)
  return (
    <>
      <fieldset disabled={!!busy}>
        <Seg
          items={[
            <>
              <Image />
              成片规格
            </>,
            <>
              <Images />
              六通道
            </>,
            <>
              <Rotate3D />
              360° 分享
            </>,
          ]}
          active={delivery}
          change={(i) => {
            zoom('')
            setDelivery(i)
          }}
        />
        {!delivery ? (
          <div className="two">
            <div>
              <h4>交付画幅</h4>
              <Seg
                items={ratios}
                active={ratios.indexOf(out.ratio)}
                change={(i) => set({ ratio: ratios[i] })}
              />
              <h4>长边像素与格式</h4>
              <div className="row">
                <select
                  aria-label="长边尺寸"
                  value={out.size}
                  onChange={(e) => set({ size: +e.target.value })}
                >
                  {[1024, 1536, 2048, 3072, 4096].map((t) => (
                    <option value={t} key={t}>
                      {t} px
                    </option>
                  ))}
                </select>
                <select
                  aria-label="文件格式"
                  value={out.format}
                  onChange={(e) => {
                    const format = e.target.value as Output['format']
                    set({
                      format,
                      background:
                        format === 'jpeg' && out.background === 'transparent' ? 'white' : out.background,
                    })
                  }}
                >
                  {formats.map((t) => (
                    <option key={t} value={t}>
                      {t === 'jpeg' ? 'JPG' : t.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <h4>本地成片背景</h4>
              <div className="row">
                <select
                  aria-label="成片背景"
                  value={out.background}
                  onChange={(e) => set({ background: e.target.value as Output['background'] })}
                >
                  <option value="studio">摄影设置</option>
                  <option value="white">纯白底</option>
                  <option disabled={out.format === 'jpeg'} value="transparent">
                    透明底（PNG / WebP）
                  </option>
                  <option value="custom">自定义颜色</option>
                </select>
                {out.background === 'custom' && (
                  <input type="color" value={out.bg} onChange={(e) => set({ bg: e.target.value })} />
                )}
              </div>
              <label className="check">
                <input type="checkbox" checked={out.trim} onChange={(e) => set({ trim: e.target.checked })} />
                自动裁切，统一主体占比
              </label>
              {out.trim && (
                <Range
                  label="安全留白"
                  n={out.padding}
                  max={35}
                  step={1}
                  set={(padding) => set({ padding })}
                  unit="%"
                />
              )}
              <h4>品牌与水印</h4>
              <input
                placeholder="文字水印（可选）"
                value={out.mark}
                onChange={(e) => set({ mark: e.target.value })}
              />
              {brand.logo ? (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={out.logo}
                    onChange={(e) => set({ logo: e.target.checked })}
                  />
                  添加品牌 Logo
                </label>
              ) : (
                <button className="link" onClick={() => s.open('品牌素材')}>
                  上传品牌 Logo
                </button>
              )}
              {out.logo && brand.logo && (
                <>
                  {(['x', 'y', 'scale'] as const).map((key, i) => (
                    <Range
                      key={key}
                      label={['水平位置', '垂直位置', '标志大小'][i]}
                      n={out[key]}
                      max={i === 2 ? 65 : 100}
                      step={1}
                      unit="%"
                      set={(n) => set({ [key]: n })}
                    />
                  ))}
                </>
              )}
              <h4>命名模板</h4>
              <input
                aria-label="命名模板"
                value={out.template}
                onChange={(e) => set({ template: e.target.value })}
              />
              <small>{'{sku} {配色} {机位} {场景} {序号}'}</small>
            </div>
            <div className="summaryCol">
              <div className="proof">{preview && <img alt="成片预览" src={preview} />}</div>
              <h4>
                {dimensions(out).join(' × ')} · {out.format.toUpperCase()}
              </h4>
              <small>{name}</small>
              <button
                className="wide primary large"
                onClick={() => {
                  s.setKind('local')
                  s.run([
                    {
                      id: 'quick',
                      state: '等待',
                      kind: 'local',
                      ai: p.ai,
                      paint: f.paint,
                      variant: '当前配色',
                      light: f.light,
                      shot: { camera: f.camera, id: 'now', label: f.view },
                      scene: f.light.name,
                    },
                  ])
                }}
              >
                <Camera />
                渲染当前画面
              </button>
              <button className="wide" onClick={() => s.open('生产队列')}>
                批量出图
              </button>
            </div>
          </div>
        ) : delivery === 1 ? (
          <>
            <div className="row wrap">
              <strong>{f.view}</strong>
              <select
                className="short"
                aria-label="通道尺寸"
                value={size}
                onChange={(e) => resizePack(+e.target.value)}
              >
                {[1024, 1536, 2048, 4096].map((n) => (
                  <option value={n} key={n}>
                    {n} × {n}
                  </option>
                ))}
              </select>
              <span className="fill" />
              <button onClick={capture} className={pack ? '' : 'primary'}>
                {pack ? '重新生成' : '生成六通道'}
              </button>
              <button
                className="primary"
                disabled={!pack}
                onClick={() => {
                  try {
                    const result = buildConditionPack(pack!)
                    downloadBlobSafe(result.blob, result.fileName)
                  } catch (e) {
                    s.notify(errorText(e))
                  }
                }}
              >
                <FolderArchive />
                打包 ZIP
              </button>
            </div>
            <p>
              固定 1:1，不叠加水印。机位、材质、模型或通道尺寸变动后需重算，AI 参考图独立生成。ZIP
              内含相机与部件颜色字典。
            </p>
            <div className="channels">
              {CONDITION_PACK_CHANNELS.map((id) => {
                const url = pack?.channels[id]
                return (
                  <div key={id}>
                    <button disabled={!url} className="proof" onClick={() => zoom(url || '')}>
                      {url ? <img src={url} /> : <Images />}
                    </button>
                    <div className="row">
                      <strong>{CHANNEL_META[id].label}</strong>
                      <span className="fill" />
                      <Icon
                        title={'下载 ' + id}
                        disabled={!url}
                        onClick={() => download(url!, `${p.name}_${f.view}_${id}.png`)}
                      >
                        <Download />
                      </Icon>
                    </div>
                    <small>{CHANNEL_META[id].hint}</small>
                  </div>
                )
              })}
            </div>
            {large && (
              <button className="zoomed" onClick={() => zoom('')}>
                <img src={large} />
                <X />
              </button>
            )}
          </>
        ) : (
          <div className="spin">
            <Rotate3D />
            <h3>把产品转台带给客户</h3>
            <p>
              在当前机位绕产品上轴旋转一圈。离线 HTML 支持拖动、自动播放和切换配色；只含成片与名称，不包含
              CAD。分享版长边上限 1024 px，序列使用成片规格。为避免画面跳动，转台不自动裁切。
            </p>
            <Seg
              items={['12 帧', '24 帧', '36 帧', '48 帧']}
              active={[12, 24, 36, 48].indexOf(count)}
              change={(i) => frames([12, 24, 36, 48][i])}
            />
            <label className="check">
              <input
                type="checkbox"
                disabled={!p.variants.length}
                checked={all}
                onChange={(e) => colors(e.target.checked)}
              />
              同时导出 {p.variants.length} 个已存配色
            </label>
            <div className="row">
              <button onClick={() => spinExport(count, false, all)}>
                <Package />
                帧序列 ZIP
              </button>
              <button className="primary" onClick={() => spinExport(count, true, all)}>
                <Share2 />
                离线分享页 HTML
              </button>
            </div>
            <hr />
            <h4>自由视角三维展厅</h4>
            <p>
              可拖动旋转、缩放和切换配色。页面包含可见部件的三角网格，可离线打开或放到网站。材质为轻量近似，不附原始
              CAD、贴图和背景照片。
            </p>
            <button disabled={f.cut !== 'off'} onClick={() => s.share3D(all)}>
              <Share2 />
              导出三维网页 HTML
            </button>
            {f.cut !== 'off' && <p>请先关闭剖面，避免分享切面背后的模型。</p>}
          </div>
        )}
      </fieldset>
      {busy && (
        <div className="row progressDock">
          <LoaderCircle className="loader" />
          {busy}
          <button onClick={s.cancel}>取消</button>
        </div>
      )}
    </>
  )
}
import { downloadBlob as downloadBlobSafe } from '../lib/exportPack'
