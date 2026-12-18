import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Box,
  Boxes,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Clock3,
  Copy,
  Download,
  FileBox,
  FileDown,
  FolderOpen,
  HelpCircle,
  History,
  House,
  ImagePlus,
  Images,
  Layers,
  Layers3,
  LoaderCircle,
  LockKeyhole,
  Palette,
  Plus,
  Redo2,
  Settings2,
  Sparkles,
  SquareTerminal,
  Trash2,
  Undo2,
  Upload,
  UploadCloud,
  X,
} from 'lucide-react'
import { errorText, useWorkspace, type Workspace } from './lib/workspace'
import { alter, interpret, uid } from './lib/studio'
import { exportProject } from './lib/projects'
import { upload } from './lib/imaging'
import PartTree from './components/PartTree'
import Viewport from './components/Viewport'
import RightPanel from './components/RightPanel'
import GeneratePanel, { History as Results } from './components/GeneratePanel'
import Delivery from './components/Delivery'
import EndpointPanel from './components/EndpointPanel'
import { Icon, UploadFile, cadTypes } from './components/Controls'
function Logo() {
  return (
    <span className="logo">
      <i>
        <Layers3 strokeWidth={2.3} />
      </i>
      RenderForge
    </span>
  )
}
function Import({ s, main = false }: { s: Workspace; main?: boolean }) {
  return (
    <UploadFile
      accept={cadTypes + ',.rfpack'}
      cls={main ? 'primary large' : 'wide'}
      onFile={(file) => s.load(file)}
    >
      <Upload />
      {main ? '导入 CAD 文件' : '更换模型 / 打开项目包'}
    </UploadFile>
  )
}
function Recents({ s }: { s: Workspace }) {
  return (
    <div className="recents">
      {s.recents.map((t) => (
        <div key={t.id} className="recent">
          <button disabled={s.p?.id === t.id} onClick={() => s.load(t.id)}>
            <FileBox />
            <span>
              <strong>{t.name}</strong>
              <small>{s.p?.id === t.id ? '当前项目' : new Date(t.time).toLocaleString()}</small>
            </span>
          </button>
          {t.id !== s.p?.id && (
            <Icon title="从本机移除项目" onClick={() => s.remove(t.id)}>
              <Trash2 />
            </Icon>
          )}
        </div>
      ))}
    </div>
  )
}
function Home({ s }: { s: Workspace }) {
  return (
    <div className="home">
      <header>
        <Logo />
        <span className="fill" />
        <button onClick={() => s.open('品牌素材')}>
          <Palette />
          品牌素材
        </button>
        <button onClick={() => s.open('服务设置')}>
          <Settings2 />
          服务设置
        </button>
      </header>
      <main>
        <div className="hero">
          <div className="orbitArt" />
          <img alt="装配件示例渲染" src="/studio-hero.webp" />
          <div className="heroCopy">
            <div className="eyebrow">
              <span /> PRODUCT STUDIO
            </div>
            <h1>
              从 CAD 模型到
              <br />
              <em>产品展示图</em>
            </h1>
            <p>
              调整材质与光影，选择拍摄角度。
              <br />
              在本机批量渲染，或用 AI 创作实景图。
            </p>
            <div className="row">
              <Import s={s} main />
              <button className="large" onClick={() => s.load('', 0)}>
                体验示例 <ArrowRight />
              </button>
            </div>
            <small>可直接拖入 STEP、IGES、BREP 或 .rfpack 项目包</small>
          </div>
          <span className="badge">
            <Box /> 精密装配件　/　深海蓝
          </span>
        </div>
        {s.recents.length ? (
          <>
            <h2>
              <Clock3 /> 最近项目
              <span className="fill" />
              <button className="link" onClick={() => s.load('', 1)}>
                打开台灯示例 <ArrowRight />
              </button>
            </h2>
            <Recents s={s} />
          </>
        ) : (
          <>
            <h2>开始创作</h2>
            <div className="starts">
              {[
                <>
                  <Boxes />
                  <span>
                    <strong>装配件示例</strong>
                    <small>试用三套配色与材质编辑</small>
                  </span>
                </>,
                <>
                  <FileBox />
                  <span>
                    <strong>台灯示例</strong>
                    <small>试用黄铜、烤漆和暖白灯罩</small>
                  </span>
                </>,
                <>
                  <Palette />
                  <span>
                    <strong>建立品牌素材库</strong>
                    <small>集中管理品牌色、Logo 和背景</small>
                  </span>
                </>,
              ].map((content, i) => (
                <button key={i} onClick={() => (i === 2 ? s.open('品牌素材') : s.load('', i))}>
                  {content}
                  <ChevronRight />
                </button>
              ))}
            </div>
          </>
        )}
        <footer>
          <LockKeyhole /> CAD 在浏览器本地解析，单个模型最大 100 MB。仅在使用图像服务时发送渲染参考图。
        </footer>
      </main>
    </div>
  )
}
function Editor({ s }: { s: Workspace }) {
  const { p, open, parts, model, f, play } = s
  return (
    <>
      <header className="bar">
        <button onClick={s.home} title="保存并返回首页">
          <Logo />
        </button>
        <i />
        <button className="name" title="切换项目 / 换模型" onClick={() => open('项目管理')}>
          <FolderOpen />
          <span>{p.name}</span>
          <ChevronDown />
        </button>
        <span className="saved">
          <CircleCheck />
          {s.save}
        </span>
        <span className="fill" />
        <Icon title="撤销 (⌘Z)" disabled={!s.canUndo || play} onClick={() => s.step()}>
          <Undo2 />
        </Icon>
        <Icon title="重做 (⇧⌘Z)" disabled={!s.canRedo || play} onClick={() => s.step(false)}>
          <Redo2 />
        </Icon>
        <i />
        <button className="cmd" title="中文指令 (/)" onClick={() => open('中文指令')}>
          <SquareTerminal />
          指令
        </button>
        <Icon title="版本记录" onClick={() => open('版本记录')}>
          <History />
        </Icon>
        <Icon title="服务设置" onClick={() => open('服务设置')}>
          <Settings2 />
        </Icon>
        <i />
        <button onClick={() => open('成片历史')}>
          <Images />
          成片{p.results.length > 0 && <b>{p.results.length}</b>}
        </button>
        <button
          className="outline"
          onClick={() => {
            s.setDelivery(0)
            open('交付中心')
          }}
        >
          <Download />
          交付中心
        </button>
        <button className="primary" onClick={() => open('生产队列')}>
          <Sparkles />
          批量出图
        </button>
      </header>
      <main className={'editor' + (play ? ' playing' : '')}>
        <PartTree s={s} />
        <Viewport s={s} />
        <RightPanel s={s} />
      </main>
      <footer className="status">
        <span className="online" />
        本地工作台
        <i />
        {parts.length} 部件 · {model!.data.faces.length} 面 · {model!.data.totalTriangles.toLocaleString()}{' '}
        三角面
        <i />
        <span>
          {model!.data.bboxSize.map((t) => +t.toFixed(1)).join(' × ')} {f.unit}
        </span>
        <span className="fill" />
        <button
          onClick={() => {
            s.setDelivery(1)
            open('交付中心')
          }}
        >
          <Layers />
          六通道 {s.pack ? '· 已生成' : ''}
        </button>
        <button onClick={() => open('快捷操作')}>
          <HelpCircle />
          快捷操作
        </button>
      </footer>
    </>
  )
}
function Library({ s }: { s: Workspace }) {
  const { brand: b, changeBrand: set, p } = s,
    [color, tint] = useState('#137d79')
  async function add(file: File, logo = false) {
    try {
      const data = await upload(file)
      set(logo ? { logo: data } : { backgrounds: [data, ...b.backgrounds] })
    } catch (e) {
      s.notify(errorText(e))
    }
  }
  return (
    <>
      <h4>企业色</h4>
      <div className="row wrap">
        {b.colors.map((t, i) => (
          <button
            style={{ background: t }}
            key={i}
            className="brandColor"
            title={'移除 ' + t}
            onClick={() => set({ colors: b.colors.filter((_, j) => i !== j) })}
          >
            <X />
          </button>
        ))}
        <input type="color" value={color} onChange={(e) => tint(e.target.value)} />
        <button onClick={() => set({ colors: [...new Set([color, ...b.colors])] })}>
          <Plus />
          收藏颜色
        </button>
      </div>
      <h4>品牌 Logo</h4>
      <div className="row">
        {b.logo && (
          <>
            <img src={b.logo} className="brandImg" />
            <Icon title="删除 Logo" onClick={() => set({ logo: undefined })}>
              <X />
            </Icon>
          </>
        )}
        <UploadFile onFile={(file) => add(file, true)}>上传 Logo</UploadFile>
        {p && (
          <button
            onClick={() => {
              s.setDelivery(0)
              s.open('交付中心')
            }}
          >
            调整位置
          </button>
        )}
      </div>
      <h4>背景图库</h4>
      <UploadFile onFile={(file) => add(file)}>
        <ImagePlus />
        添加背景图片
      </UploadFile>
      <div className="library">
        {b.backgrounds.map((t, i) => (
          <div key={i}>
            <img src={t} />
            <div className="row">
              {p && (
                <button
                  onClick={() => {
                    s.edit({ light: { ...s.f.light, backdrop: t } })
                    s.open('')
                  }}
                >
                  应用背景
                </button>
              )}
              <Icon
                title="移除背景"
                onClick={() => set({ backgrounds: b.backgrounds.filter((_, j) => j !== i) })}
              >
                <Trash2 />
              </Icon>
            </div>
          </div>
        ))}
      </div>
      <small>素材库保存在此浏览器，供本机项目共用。</small>
    </>
  )
}
function Tools({ s }: { s: Workspace }) {
  const { dialog: d, p, f, picked, open, update, edit } = s,
    [text, set] = useState('')
  const name = text.trim()
  function submit() {
    if (!name) return
    try {
      switch (d) {
        case '保存配色':
          update({ variants: [{ id: uid(), name, paint: f.paint }, ...p.variants] })
          break
        case '创建分组':
          update({ groups: [...p.groups, { name, ids: [...new Set(picked.map((t) => t.partId))] }] })
          break
        case '保存机位':
          update({
            shots: [{ id: uid(), label: name, camera: s.stage.current!.getCameraState() }, ...p.shots],
          })
          edit({ view: name })
          break
        case '保存版本':
          update({ versions: [{ name, frame: f }, ...p.versions] })
          break
        case '中文指令': {
          const result = interpret(name, s.parts, picked)
          if (result.visible != null) {
            const ids = result.targets.map((t) => t.partId)
            if (!s.visible(ids, result.visible)) return
          } else {
            edit({ paint: alter(f.paint, result.targets, result.patch) })
            s.select(result.targets)
          }
          s.notify(`已匹配 ${result.targets.length} 项`)
          break
        }
      }
      open('')
    } catch (e) {
      s.notify(errorText(e))
    }
  }
  switch (d) {
    case '品牌素材':
      return <Library s={s} />
    case '交付中心':
      return <Delivery s={s} />
    case '生产队列':
      return <GeneratePanel s={s} />
    case '成片历史':
      return <Results s={s} />
    case '服务设置':
      return <EndpointPanel {...s.endpoint} />
    case '项目管理':
      return (
        <>
          <h4>项目名称 / SKU</h4>
          <input value={p.name} onChange={(e) => update({ name: e.target.value })} />
          <div className="row wrap">
            <button onClick={() => exportProject(p).catch((e) => s.notify(errorText(e)))}>
              <FileDown />
              导出项目包
            </button>
            <button onClick={() => s.load({ ...p, id: uid(), name: p.name + ' 副本' })}>
              <Copy />
              创建副本
            </button>
            <button onClick={s.home}>
              <House />
              首页
            </button>
          </div>
          <Import s={s} />
          <p>
            换模型：导入新的 CAD 会自动新建对应项目，当前项目仍保留在「最近项目」里；同一文件会恢复它的历史项目。项目包包含原始
            CAD、配色、机位和成片记录，不包含端点密钥。清除浏览器数据前请备份。
          </p>
          <h4>最近项目</h4>
          <Recents s={s} />
        </>
      )
    case '版本记录':
      return (
        <>
          <button className="primary" onClick={() => open('保存版本')}>
            <Plus />
            保存当前场景版本
          </button>
          <p>版本包含材质、显示状态、结构、机位和灯光。</p>
          {p.versions.map((t, i) => (
            <div className="row" key={i}>
              <strong>{t.name}</strong>
              <span className="fill" />
              <button
                onClick={() => {
                  edit(t.frame)
                  s.select([])
                  open('')
                }}
              >
                恢复
              </button>
              <Icon
                title="删除版本"
                onClick={() => update({ versions: p.versions.filter((_, j) => i !== j) })}
              >
                <Trash2 />
              </Icon>
            </div>
          ))}
        </>
      )
    case '快捷操作':
      return (
        <>
          {[
            '1 / 2 / 3 / 4　切换点、线、面、体选择',
            '选面时请单击模型表面。部件树和框选会选中整件。',
            'Alt 或 Option + 单击　平滑连选时临时选择单面',
            'Shift + 单击　添加或移出选区',
            '拖动 / 滚轮　旋转或平移 / 缩放',
            'F　重新取景',
            'H　隐藏所选部件',
            '/　输入中文指令',
            'Ctrl 或 ⌘ + Z　撤销，按住 Shift 重做',
            'Ctrl 或 ⌘ + S　保存到本机',
            'Esc　退出弹窗、转台或清空选择',
          ].map((t) => (
            <p key={t}>{t}</p>
          ))}
        </>
      )
    default:
      return (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <input
            autoFocus
            placeholder={d === '中文指令' ? '例：把所有螺丝改成银色拉丝不锈钢' : '输入名称'}
            value={text}
            onChange={(e) => set(e.target.value)}
          />
          {d === '中文指令' && (
            <>
              <p>本地规则匹配部件名、常用零件、选区、颜色及材质，不调用外部 AI。</p>
              <div className="chips">
                {[
                  '把所有螺丝改成银色拉丝不锈钢',
                  '选中部件换成深蓝色',
                  '底板改成 #196579',
                  '隐藏螺母',
                  '显示全部部件',
                ].map((t) => (
                  <button key={t} type="button" onClick={() => set(t)}>
                    {t}
                  </button>
                ))}
              </div>
            </>
          )}
          <button disabled={!name} className="primary wide">
            {d === '中文指令' ? '执行指令' : '保存'}
          </button>
        </form>
      )
  }
}
function Modal({ s }: { s: Workspace }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  const close = () => {
    if (!s.loading && !s.busy) s.open('')
  }
  return (
    <dialog
      ref={ref}
      className={['生产队列', '成片历史', '交付中心'].includes(s.dialog) ? 'big' : ''}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div>
        <div className="modalTitle">
          <strong>{s.dialog}</strong>
          <Icon title="关闭" disabled={!!s.busy} onClick={close}>
            <X />
          </Icon>
        </div>
        <div className="modalBody scroll">
          <Tools s={s} />
        </div>
        {s.loading && (
          <div className="veil">
            <LoaderCircle className="loader" />
            {s.loading}
          </div>
        )}
        {s.message && <div className="toast">{s.message}</div>}
      </div>
    </dialog>
  )
}
export default function App() {
  const s = useWorkspace(),
    [drag, setDrag] = useState(false)
  return (
    <div
      className="app"
      onDragOver={(e) => {
        e.preventDefault()
        if (!s.busy && !s.loading && !s.dialog) setDrag(true)
      }}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        const file = e.dataTransfer.files[0]
        if (file && !s.busy && !s.loading && !s.dialog) s.load(file)
      }}
      onDragLeave={(e) => {
        if (!e.relatedTarget) setDrag(false)
      }}
    >
      {s.p ? <Editor key={s.p.id} s={s} /> : <Home s={s} />}
      {s.dialog && <Modal key={s.dialog} s={s} />}
      {(s.loading || drag) && (
        <div className="veil">
          {drag ? <UploadCloud /> : <LoaderCircle className="loader" />}
          {drag ? '松开以打开 CAD 或项目包' : s.loading}
        </div>
      )}
      {s.message && !s.dialog && <div className="toast">{s.message}</div>}
    </div>
  )
}
