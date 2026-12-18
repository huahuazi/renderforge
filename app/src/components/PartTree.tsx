import { useState } from 'react'
import {
  Box,
  ChevronDown,
  Eye,
  EyeOff,
  Focus,
  Folder,
  FolderPlus,
  Group,
  Layers3,
  Search,
  X,
  Combine,
  Upload,
} from 'lucide-react'
import { family, surface, whole } from '../lib/studio'
import type { Workspace } from '../lib/workspace'
import { Icon, UploadFile, cadTypes } from './Controls'
import { PART_LABEL, type PartInfo } from '../types'
export default function PartTree({ s }: { s: Workspace }) {
  const { parts, p, part, f, picked, choose, select, visible, open, edit, update } = s,
    [query, search] = useState(''),
    [collapsed, fold] = useState<string[]>([])
  const filtered = parts.filter((t) => t.name.toLowerCase().includes(query.trim().toLowerCase())),
    ids = [...new Set(picked.map((t) => t.partId))],
    groups = new Map<string, PartInfo[]>()
  for (const t of filtered) {
    const key = family(t)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(t)
  }
  const row = (t: PartInfo, index?: number) => {
    const hidden = f.hidden.includes(t.id),
      color = surface(t, f.paint).color
    return (
      <div className={`part ${ids.includes(t.id) ? 'selected' : ''} ${hidden ? 'hidden' : ''}`} key={t.id}>
        <button
          className="node"
          title={`${t.name} · ${PART_LABEL[t.kind]} · ${t.faceCount} 面`}
          onClick={(e) => {
            if (hidden) visible([t.id], true)
            choose([whole(t)], e.shiftKey || e.metaKey || e.ctrlKey)
          }}
        >
          <Box />
          <span>
            {t.name}
            {index != null ? ' · ' + (index + 1) : ''}
          </span>
          <i className="dot" style={{ background: color }} />
        </button>
        <Icon title={(hidden ? '显示 ' : '隐藏 ') + t.name} onClick={() => visible([t.id], hidden)}>
          {hidden ? <EyeOff /> : <Eye />}
        </Icon>
      </div>
    )
  }
  return (
    <aside className="tree panel">
      <div className="paneTitle">
        <Layers3 />
        部件树 <b className="count">{parts.length}</b>
        <span className="fill" />
        <Icon title="将所选部件保存为分组" disabled={!ids.length} onClick={() => open('创建分组')}>
          <FolderPlus />
        </Icon>
      </div>
      <div className="search">
        <Search />
        <input placeholder="搜索部件" value={query} onChange={(e) => search(e.target.value)} />
        {query && (
          <Icon title="清空搜索" onClick={() => search('')}>
            <X />
          </Icon>
        )}
      </div>
      <div className="filters">
        <button onClick={() => select(filtered.filter((t) => !f.hidden.includes(t.id)).map(whole))}>
          全选
        </button>
        <button
          disabled={!part}
          onClick={() =>
            select(parts.filter((t) => family(t) === family(part!) && !f.hidden.includes(t.id)).map(whole))
          }
        >
          同类
        </button>
        <button
          disabled={!part}
          onClick={() =>
            select(
              parts
                .filter(
                  (t) =>
                    surface(t, f.paint).color.toLowerCase() === surface(part!, f.paint).color.toLowerCase() &&
                    !f.hidden.includes(t.id),
                )
                .map(whole),
            )
          }
        >
          同色
        </button>
        <button disabled={!ids.length} onClick={() => select([])}>
          清空
        </button>
      </div>
      <div className="treelist scroll">
        {p.groups.map((g, i) => (
          <div className="part" key={g.name + i}>
            <button
              className="node strong"
              onClick={() => {
                visible(g.ids, true)
                select(parts.filter((t) => g.ids.includes(t.id)).map(whole))
              }}
            >
              <Group />
              <span>{g.name}</span>
              <small>{g.ids.length}</small>
            </button>
            <Icon title="移除分组" onClick={() => update({ groups: p.groups.filter((_, j) => i !== j) })}>
              <X />
            </Icon>
          </div>
        ))}
        <div className="treeRoot">
          <ChevronDown />
          <Box />
          <strong>{p.files[0].name}</strong>
          {p.files.length > 1 && <small>+{p.files.length - 1}</small>}
        </div>
        {[...groups].map(([key, list]) =>
          list.length === 1 ? (
            row(list[0])
          ) : (
            <div key={key}>
              <div className="part family">
                <Icon
                  title={collapsed.includes(key) ? '展开' : '折叠'}
                  onClick={() =>
                    fold(collapsed.includes(key) ? collapsed.filter((t) => t !== key) : [...collapsed, key])
                  }
                >
                  <ChevronDown style={{ transform: collapsed.includes(key) ? 'rotate(-90deg)' : '' }} />
                </Icon>
                <button
                  className="node"
                  onClick={(e) => {
                    visible(
                      list.map((t) => t.id),
                      true,
                    )
                    choose(list.map(whole), e.shiftKey)
                  }}
                >
                  <Folder />
                  <span>{list[0].name}</span>
                  <small>{list.length}</small>
                </button>
                <Icon
                  title="显示或隐藏整组"
                  onClick={() =>
                    visible(
                      list.map((t) => t.id),
                      list.some((t) => f.hidden.includes(t.id)),
                    )
                  }
                >
                  {list.some((t) => f.hidden.includes(t.id)) ? <EyeOff /> : <Eye />}
                </Icon>
              </div>
              {!collapsed.includes(key) && <div className="subparts">{list.map(row)}</div>}
            </div>
          ),
        )}
        {!filtered.length && <p className="muted">没有匹配的部件</p>}
      </div>
      <div className="treeFoot">
        <div className="row">
          <button
            disabled={!ids.length}
            onClick={() => edit({ hidden: parts.filter((t) => !ids.includes(t.id)).map((t) => t.id) })}
          >
            <Focus />
            隔离所选
          </button>
          <button disabled={!f.hidden.length} onClick={() => edit({ hidden: [] })}>
            <Eye />
            全部显示
          </button>
        </div>
        <UploadFile cls="wide" accept={cadTypes} onFile={(file) => s.load(file)}>
          <Upload />
          更换模型
        </UploadFile>
        <UploadFile cls="wide" accept={cadTypes} onFile={(file) => s.load(file, -1, true)}>
          <Combine />
          组合导入 CAD
        </UploadFile>
      </div>
    </aside>
  )
}
