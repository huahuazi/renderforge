# 三维渲染系统 PRD

**项目代号**：RenderForge（暂定）
**文档版本**：v1.0
**日期**：2026-11-16
**状态**：待评审

---

## 一、背景与目标

### 1.1 问题陈述

工业产品（家电、五金、化妆品包材、机械零件）的电商与营销素材生产，目前有三个卡点：

1. **建模成果没法直接用**。设计师/工程师手上是 STEP 这类 CAD 文件，但电商详情页、广告投放要的是照片级图像。中间隔着"送拍/请渲染师"这道工序，周期 3–7 天，单款成本数百到数千元。
2. **改一个颜色就得重来一遍**。客户说"这个外壳换成香槟金看看"，传统流程要重新渲染甚至重新拍摄。
3. **场景图需要实拍或租棚**。产品要放进真实使用场景，成本更高。

### 1.2 产品目标

输入一个 STEP 文件，10 分钟内产出可用的商品图和场景图；改颜色材质只需要点几下鼠标。

| 目标 | 指标 | 现状基线 |
|---|---|---|
| 解析成功率 | 常见机械/消费品 STEP（AP203/AP214/AP242）≥ 95% | — |
| 首次出图时长 | 上传 → 商品图 ≤ 5 分钟（P50） | 3–7 天 |
| 单款成本 | ≤ 传统渲染的 5% | — |
| 几何保真 | 生成图与渲染图轮廓 IoU ≥ 0.92 | — |
| 材质编辑响应 | 点击到预览刷新 ≤ 200ms | — |
| 场景图可用率 | 人工抽检通过率 ≥ 70%（首轮） | — |

### 1.3 非目标（本期不做）

- 不做 CAD 建模/编辑（不改几何，只改外观属性）
- 不做 STEP 的逆向导出（不生成新的 STEP）
- 不做动画/视频（预留接口，二期）
- 不做多人实时协同编辑
- 不做 CAE/公差/PMI 语义解析（仅提取名称与颜色）

---

## 二、用户与场景

| 角色 | 核心诉求 | 使用频次 |
|---|---|---|
| 电商运营 | 一款产品要 6–10 张主图 + 3 张场景图，快速迭代 | 高 |
| 产品/结构工程师 | 手里的 STEP 直接出效果图给客户看 | 中 |
| 市场/品牌 | 同一产品换配色做多版本投放素材 | 高 |
| 外部客户（分享链接） | 只看结果、点选换色，不接触系统 | 低 |

**典型叙事**：运营上传一个电水壶 STEP → 系统自动摆好 8 个机位 → 挑主视角出白底图 → 发现壶身颜色不对，点一下壶身，选"哑光米白" → 实时看到变化 → 一键重出 → 再选"厨房台面"场景 → 生成场景图 → 下载。

---

## 三、总体方案

### 3.1 一句话架构

**用 CAD 内核把 STEP 变成"带语义的三角网格"，用 WebGL 做实时交互与几何约束渲染，用生成模型做质感与场景——渲染负责"对不对"，生成负责"好不好看"。**

### 3.2 关键技术判断（全文最重要的一条）

**纯生图模型无法保证工业品的颜色、材质、结构准确。** 一个 STEP 零件的价值就在于它的精确几何和精确表面处理，而扩散模型本质是"按概率重绘"。直接把渲染图丢给 SDXL/img2img，出来的一定是"看起来像但不是这个产品"的东西——孔位会漂、倒角会糊、铭牌文字会变乱码。

所以本系统采用**双轨制**：

| 轨道 | 职责 | 技术 |
|---|---|---|
| 结构轨（Structure） | 保证几何、比例、视角、材质颜色正确 | OCCT 解析 + Three.js 实时 PBR + 服务端确定性渲染 |
| 生成轨（Appearance） | 负责光照真实感、材质细节、场景融合 | ControlNet 结构约束 + 生成模型精修 + Inpainting |

生图模型的输入**永远不是"一张白图"**，而是"彩色渲染图 + 深度图 + 法线图 + 部件分割 mask + 边缘图"这套像素级对齐的条件包。这是把"生成"关进笼子的唯一办法。

### 3.3 系统分层

```
┌──────────────────────────────────────────────────────────────┐
│  接入层  Web SPA (React + Three.js)  │  分享页  │  开放 API    │
├──────────────────────────────────────────────────────────────┤
│  应用层  FastAPI：项目/资产/部件/材质/任务/导出               │
├──────────────────────────────────────────────────────────────┤
│  解析层  OCCT Worker（子进程沙箱）：STEP → XDE → 三角化       │
├──────────────────────────────────────────────────────────────┤
│  渲染层  A. 前端实时渲染（Three.js PBR + IBL）                │
│          B. 服务端确定性渲染（Playwright/Chromium 复用同一套  │
│             渲染代码，输出 RGBA/Depth/Normal/Mask AOV）       │
│          C. 高保真光追（Blender Cycles headless，Hero 档）    │
├──────────────────────────────────────────────────────────────┤
│  生成层  ComfyUI 自建管线（SDXL/FLUX + ControlNet + 抠图）    │
│          + 托管 API Provider（Seedream / 万相 / Kontext）     │
├──────────────────────────────────────────────────────────────┤
│  基础层  Postgres │ Redis + Celery │ MinIO/S3 │ GPU 队列      │
└──────────────────────────────────────────────────────────────┘
```

### 3.4 为什么前后端共用一套渲染代码

这是本架构最省事的一个决定。Three.js 场景描述（相机、光照、材质）序列化成 JSON，前端用它做实时预览，服务端用 Playwright 起 Chromium 加载同一个渲染页、注入同一份场景 JSON、调用 `canvas.toDataURL()` 或 WebGL 离屏读像素。

好处：预览和出图**不可能不一致**。坏处：需要处理 headless WebGL（走 SwiftShader 或 GPU 直通），深度/法线 AOV 需要自定义 shader 通道。这个代价远比维护两套渲染器小。

---

## 四、端到端流程

```
上传 STEP
  → [1] 格式校验 / 病毒扫描 / 单位探测
  → [2] OCCT 解析（STEPCAFControl_Reader）→ XDE 装配树 + 颜色 + 名称
  → [3] 部件推断与归一化（无装配信息的单实体降级处理）
  → [4] 自适应三角化（3 级 LOD）→ GLB + faceId 映射表
  → [5] 朝向规整（最小体积 OBB）→ 落地平面检测
  → [6] 自动取景（32 候选方向打分 → 8 机位）
  → [7] 批量渲染 AOV（Color/Depth/Normal/Mask/Edge）  ← 并行
  → [8] 商品图生成（ControlNet 精修 + 白底合成）
  → [9] 场景图生成（构图合成 → 生成式融合 → 接触阴影校正）
  → [10] 质量守门（IoU / DINO 相似度 / 人工抽检）→ 入库
```

用户在 [3] 之后就可以进入 3D 编辑器做交互编辑，编辑结果回写材质绑定表，触发 [7] 开始的重新渲染。

---

## 五、模块设计

### 5.1 模块一：模型接入与 STEP 解析

**输入**：`.step` / `.stp`，单文件 ≤ 100MB。
**输出**：`model_version` 记录 + GLB（3 级 LOD）+ face 映射表 + 装配树 + 缩略图。

#### 关键实现

1. **用 `STEPCAFControl_Reader` 而不是 `STEPControl_Reader`**
   前者读出 XDE 文档，能拿到装配层级、部件名称（`TDataStd_Name`）、每层的颜色（`XCAFDoc_ColorTool`）。后者只给你一个扁平的 `TopoDS_Compound`，所有语义全丢。这是整个解析环节的第一个分水岭——用错了，后面"点选某个部件"就只能靠猜。

2. **单位探测与归一化**
   STEP 文件的长度单位可能是 mm / inch / m，且不同 CAD 导出的处理不一致。策略：读文件头单位声明 → 读 `Bnd_Box` 对角线长度做合理性校验（消费品合理区间 1–10000mm）→ 统一归一到 mm → 记录原始单位供回显。

3. **自适应三角化**
   ```python
   BRepMesh_IncrementalMesh(shape, linearDeflection=0.05, isRelative=True,
                            angularDeflection=0.3, isInParallel=True)
   ```
   相对偏差按包围盒尺寸算，保证 5cm 的零件和 5m 的设备视觉精度一致。生成 3 级：预览级（0.3%）、编辑级（0.1%）、出图级（0.02%）。

4. **face 索引的持久化与稳定性**
   OCCT 的 `TopExp_Explorer` 遍历顺序在同一文件、同一 OCCT 版本下是确定的，但升级内核或重新导出后会变。所以不能只用序号。**每个 face 计算指纹**：`hash(面积 + 质心 + 法向 + 顶点数 + 邻接面数)`，四舍五入到容差内。指纹作为主键，序号作为辅助。这样换内核版本、甚至用户重新上传同一模型的微调版本，材质绑定能自动继承。

5. **崩溃隔离**
   OCCT 解析恶意或畸形 STEP 有内存越界前科。解析必须跑在独立子进程，带 `RLIMIT_AS` 内存上限、180s 超时、失败自动重试一次；主服务只收结果，不加载 OCCT。

#### 输出 GLB 的组织方式

每个 `TopoDS_Face` 输出为一个 glTF primitive，`extras` 里带：
```json
{ "faceId": "f_a3f9c1", "faceIndex": 137, "solidId": "s_02",
  "area": 1240.5, "normal": [0,0,1], "color": "#B8BCC2" }
```
面数极多时（>200 万），按 solid 合并 primitive，改用顶点属性 `_faceId` + 自定义材质数组来减少 draw call。

---

### 5.2 模块二：装配语义与部件推断

用户要"点选某个部件"，前提是系统知道什么是"部件"。分三种情况：

| 情况 | 判断依据 | 处理策略 |
|---|---|---|
| A. 有完整装配树 | XDE 装配节点存在且 ≥ 2 层 | 直接映射为部件树，名称取 `TDataStd_Name`（无名称则 `Part_1`） |
| B. 多实体无装配 | 顶层为 `TopoDS_Compound` 含多个 `TopoDS_Solid` | 每个 Solid 视为一个部件 |
| C. 单一实体 | 只有一个 Solid | **部件推断**：按颜色分组合并 → 按连通性（`TopExp::MapShapesAndAncestors`）拆分 → 按面法向聚类（平滑度阈值 30°）做"疑似独立件"提示 |

C 类是消费电子和五金件最常见的形态（一个零件一个 Solid，但视觉上有外壳、按键、装饰圈）。纯几何推断无法 100% 正确，所以**提供人工干预**：

- 在 3D 视图里框选/点选多个面 → "合并为部件"并命名
- 对已推断部件 → "拆分"、"重命名"、"设为不参与渲染"

这些操作写入 `part_face_map` 表，与指纹绑定，下次上传同族模型自动套用规则。

---

### 5.3 模块三：自动多角度取景

不是简单转一圈。要做三件事：**摆正、定机位、自动选优**。

#### 5.3.1 朝向规整

1. 对三角网格顶点做体素下采样（≤ 5 万个点），算协方差矩阵，取特征向量得三个主轴。
2. 用主轴构造最小体积 OBB（旋转卡壳在三个方向上搜索）。
3. 判定规则：**OBB 最长边水平（X 轴），次长边为深度（Z），最短边为竖直（Y）**——符合"产品立着放"的直觉；对扁平件（如面板、标牌）例外，让最大面朝上。
4. 落地平面检测：找与 -Y 方向法向夹角 < 10° 且面积最大的平面，作为 `ground_plane`。它是后续场景合成里"产品踩在地面上"的依据。

#### 5.3.2 机位生成

固定骨架 + 自由寻优：

- **强制机位 6 个**：前（-Z）、左（-X）、右（+X）、后（+Z）、顶（+Y）、45° 等距前视（Hero）。
- **寻优机位 2–4 个**：Fibonaaci 球面均匀撒 32 个方向，对每个方向做可见性评估——用 GPU 遮挡查询统计可见三角面面积占投影面积之比，再乘轮廓复杂度（投影轮廓的周长²/面积，越高说明越"有型"）。取 top-N 且与已选机位夹角 > 25° 去重。

#### 5.3.3 相机构图

```python
radius  = 0.5 * bounding_sphere_diameter
dist    = radius / sin(min(vfov, hfov) / 2) * 1.18   # 1.18 = 留白系数
camera  = PerspectiveCamera(fov=28°, near=dist-radius*2, far=dist+radius*4)
```
用 28° 长焦（等效约 85mm）而非 50°，避免近大远小的透视畸变——这是产品摄影的行业惯例，也是让生成图看起来"专业"的隐性关键。

目标点默认取 OBB 中心；Hero 视角取"视觉重心"（投影面积加权质心），构图更舒服。

#### 5.3.4 一次渲染，多路 AOV

同一机位一次性输出 5 张**像素严格对齐**的图，这是生成环节的条件包：

| AOV | 用途 | 格式 |
|---|---|---|
| Beauty（PBR 着色 + IBL + 阴影） | 生成模型的底图、最终交付 | PNG 8bit sRGB |
| Depth（线性深度，归一化） | ControlNet depth、场景合成时的透视匹配 | PNG 16bit |
| Normal（视空间法线） | ControlNet normal、边缘稳定性 | PNG 8bit RGB |
| PartMask（按 solidId 上色的 instance mask） | 局部重绘、部件颜色校正 | PNG 8bit indexed |
| Edge（曲率 + 轮廓线） | ControlNet canny/lineart 替代品，比真实 Canny 干净 | PNG 1bit |

> 用自渲染的干净 Edge 替代 Canny，是踩过坑之后的结论：Canny 在低对比度区域会漏边、在贴图区域会爆出噪点，生成的图会跟着乱。

---

### 5.4 模块四：实时交互编辑

#### 5.4.1 选择

- **射线拾取**：`Raycaster.intersectObject()` 拿到 `intersection.faceIndex` → 查 `triangleToFace` 映射表 → `faceId`。
- **高亮**：不改几何，用 `MeshPhysicalMaterial` 的 `emissive` 抬亮 + 后处理描边（`OutlinePass`）。多选时描边合并。
- **面 → 部件一键升格**：点一次选中面，再点"选择整个部件"用 `part_face_map` 扩展选区；Shift 加选、Alt 减选。
- **框选**：屏幕上拉矩形，做 GPU picking pass 取 ID buffer，支持一次选一堆面合并为自定义部件。

#### 5.4.2 材质参数

编辑对象是 `MaterialBinding`，绑定到 `(model_version, faceId|partId)`。参数面：

| 分组 | 参数 | 说明 |
|---|---|---|
| 基础 | baseColor、metalness、roughness | 覆盖 90% 场景 |
| 涂层 | clearcoat、clearcoatRoughness | 汽车漆、钢琴烤漆必需 |
| 透射 | transmission、ior、thickness | 玻璃、亚克力 |
| 各向异性 | anisotropy、anisotropyRotation | 拉丝金属、CD 纹 |
| 织物 | sheen、sheenColor、sheenRoughness | 布艺、皮革 |
| 贴图 | normalMap、roughnessMap、aoMap | 上传或从材质库继承 |

**材质库**：预置 24 组 PBR 预设（哑光 ABS、亮面 PC、拉丝铝、阳极氧化、不锈钢镜面、玻璃、陶瓷、皮革、织物、木纹），每组带贴图和环境响应标定。

#### 5.4.3 实时预览的质量

- 环境光照：3 套 HDRI（影棚柔光箱、室内窗光、户外阴天），可切换，直接决定"看起来像不像照片"。
- 软阴影：`PCFSoftShadowMap` + 一盏主光 + 一盏补光 + 半球光。
- 地面接触阴影：渲染一张独立的接触阴影贴图贴在地面 plane 上，比实时 shadow map 干净。
- **增强档**：`three-gpu-pathtracer` 路径追踪，静态时渐进收敛，4090 级别可做到 1–2 秒出接近离线质量的图。作为"高保真预览"开关，默认关。

#### 5.4.4 编辑如何影响生成

**Render-truth 原则**：材质改完 → 重新走服务端渲染 → 用新的 Beauty 图作为生成底图。颜色/材质由渲染保证，生成模型只做质感增强，不参与决定颜色。

兜底：如果生成图仍出现颜色偏移（比如金属高光被模型"理解"成别的颜色），用 PartMask 做局部 inpainting，把参考色作为条件重新生成该区域。

---

### 5.5 模块五：商品图生成

**目标**：把渲染图变成"看起来是棚拍的"商品图——背景干净、光照通透、材质有细节、边缘锐利。

#### 5.5.1 管线

```
Beauty 渲染图 + Depth + Normal + Edge
  → ControlNet 三重约束（depth 0.6 / normal 0.4 / edge 0.35）
  → 提示词模板（类目化：家电/五金/化妆品/工业件）
  → 生成 4 张候选（不同 seed）
  → 抠图（BiRefNet）→ 白底/灰底/透明底合成
  → 质量守门（轮廓 IoU vs 渲染 mask、DINOv2 相似度）
  → 通过 → 入库；不通过 → 调权重重试（最多 2 轮）
```

#### 5.5.2 三种背景模式

| 模式 | 实现 | 适用 |
|---|---|---|
| 纯白底（电商主图） | 生成透明底 → 程序合成到 #FFFFFF，加接触阴影 | 淘宝/京东主图 |
| 影棚渐变底 | 生成时用 depth+edge 约束 + "seamless backdrop" 提示词 | 品牌视觉 |
| 场景底 | 见 5.6 | 详情页 |

#### 5.5.3 质量守门的具体指标

- **轮廓 IoU**：生成图抠图 mask vs 渲染 alpha mask，阈值 0.92。低于阈值说明形体被改了，直接丢弃。
- **DINOv2 特征余弦相似度**：生成图 vs 渲染图，阈值 0.85。衡量"还是不是这个东西"。
- **部件颜色一致性**：在 PartMask 各区域内分别算 HSV 均值，与渲染图对应区域比对，ΔE < 8。
- 三项全过才进候选池，否则重试。**这是把"AI 乱画"挡在交付之外的最后一道闸。**

---

### 5.6 模块六：场景合成

**目标**：把产品放进真实场景，透视正确、光照匹配、有阴影、有环境反射。

#### 5.6.1 两段式管线（几何正确 → 质感融合）

**第一段：几何一致的构图合成（确定性）**

1. 场景来源：内置场景库（16 个，含台面/桌面/客厅/户外/展台，每个场景有标注好的 `ground_plane` 与 `light_direction`）+ 用户上传场景图。
2. 用户上传的场景图 → Depth Anything V2 估深度 → 拟合地面平面 + 消失点 → 得到场景的相机参数（俯仰角、焦距估计）。
3. 把产品的渲染图按场景相机参数做透视变换，放到用户指定的落点，尺度按"接地宽度 vs 场景参考物尺寸"估算（提供手动滑块微调）。
4. 渲染接触阴影：把产品的深度图与地面平面做距离场投影，生成软阴影（比 AI 画阴影可控得多）。
5. 合成出"构图正确但光影生硬"的中间图 `comp.png`。

**第二段：生成式融合**

```
comp.png（结构参考，ControlNet depth 权重 0.5）
  + 产品参考图（IP-Adapter / 多图参考，权重 0.7）
  + 场景提示词
  → 生成融合图
  → 用 PartMask 局部重绘：只让模型重画产品区域边缘与阴影过渡
  → IC-Light 重打光：按场景光向统一产品光照
```

#### 5.6.2 为什么必须两段

一段式（产品图 + 场景图直接喂多图模型）出来的结果，透视经常是"产品悬浮"或"地平线穿模"，阴影方向也常和场景主光方向打架。眼睛对这种错误极其敏感——AI 图"假"的感觉，八成来自阴影不一致。

先确定性地把几何和阴影摆对，再让模型去修复质感，错误率会低一个量级。

#### 5.6.3 场景库设计

每个场景资产包含：底图（4K）、深度图、地面平面参数、主光方向与色温、可放置区域多边形。16 个起步，按品类分布：3C 桌面、厨房台面、卫浴、客厅、户外木桌、石材台面、亚克力展台、纯色影棚等。

---

### 5.7 模块七：资产与版本

- `Project` → `Model` → `ModelVersion`（每次上传/重解析）
- 材质绑定、部件划分、机位选择都挂在 `ModelVersion` 上，可版本对比、可回滚
- 每次生成记录完整 `GenerationJob`：输入 AOV 的 hash、workflow 版本、模型版本、seed、权重、耗时、成本
- **生成结果可复现**：固定 seed + 固定 workflow 版本 + 固定输入 hash = 固定输出（同硬件）

---

### 5.8 模块八：任务编排

三类队列，隔离资源与优先级：

| 队列 | 内容 | 资源 | 超时 |
|---|---|---|---|
| `parse` | STEP 解析、三角化 | CPU 密集，可水平扩 | 180s |
| `render` | 服务端 AOV 渲染 | CPU/低端 GPU（Chromium） | 120s |
| `generate` | 生图推理 | GPU，限并发 1–2/卡 | 300s |

- 任务状态机：`queued → running → succeeded / failed / canceled`，失败带 `error_code` + `retryable` 标记
- 进度推送：SSE（`/jobs/{id}/events`），带 stage 名与百分比
- 幂等：`idempotency_key = hash(输入) + workflow_version`，重复提交直接返回已有结果

---

## 六、关键技术选型与理由

### 6.1 STEP 解析引擎

| 方案 | 能力 | 成本 | 结论 |
|---|---|---|---|
| **OpenCascade 7.8 + pythonocc-core** | AP203/214/242 全覆盖，B-rep 布尔/三角化/装配树/颜色，工业事实标准 | LGPL，免费 | ✅ **主选** |
| opencascade.js（OCCT WASM） | 同上，浏览器内运行 | 免费，WASM 约 35MB | 备用：客户端快速预览/降级方案 |
| CAD Exchanger SDK | 更强，含 PMI、格式修复、多格式 | 商业，年费数万美金 | 商业版备选（客户要求多格式时） |
| HOOPS Exchange | 工业标杆 | 商业，极贵 | ❌ |
| Aspose.CAD | STEP 支持薄弱，偏 2D/DWG | 商业 | ❌ |
| FreeCAD headless | 基于 OCCT，脚本化可用 | 免费但笨重 | 兜底验证工具 |
| trimesh / assimp | **不支持 STEP**（B-rep 非网格） | — | ❌ 根本性不适用 |

**选 OCCT 的理由**：STEP 不是网格格式，是 ISO 10303 的 B-rep 实体描述，必须先做三角化才能上 GPU。全世界开源方案里能完整做这件事的只有 OCCT。它的坑（pythonocc 只能 conda 装、编译重、偶发崩溃）都是工程问题，可以隔离；换别家就是钱的问题。

### 6.2 前端 3D 引擎

| 方案 | 优势 | 劣势 | 结论 |
|---|---|---|---|
| **Three.js** | 生态最大、PBR/IBL 完整、raycaster 精确到三角形、社区方案多 | 需要自己搭渲染管线 | ✅ **主选** |
| Babylon.js | 内置功能更全（ inspector、物理） | 包体大，社区资源少于 Three | 备选 |
| PlayCanvas | 引擎化程度高 | 商业条款、定制受限 | ❌ |
| Unity WebGL | 质量高 | 包体 20MB+、加载慢、与 Web 生态割裂 | ❌ |

**核心理由**：Three.js 和 headless Chromium 配合最好，能做到"前端预览 = 服务端出图"。这一点决定了整个系统的可维护性。

### 6.3 服务端渲染

| 方案 | 质量 | 速度 | 一致性 | 结论 |
|---|---|---|---|---|
| **Playwright + Chromium + Three.js** | 中高（PBR+软阴影） | 1–3s/张 | 与前端 100% 一致 | ✅ **默认档** |
| **Blender 4.2 Cycles headless** | 极高（真实光追、焦散、次表面） | 30–120s/张 | 需维护第二套材质映射 | ✅ **Hero 档** |
| VTK / OSPRay | 科学可视化风 | 快 | 不适合产品图 | ❌ |
| three-gpu-pathtracer | 高 | 慢（浏览器内） | 一致 | 增强：交互式高保真预览 |

**双档设计**：Standard 档走 Chromium（快、便宜、够用），Hero 档走 Blender（客户重点款、终稿）。GLB 到 Blender 的材质映射做一次，之后复用。

### 6.4 生成模型

| 方案 | 结构控制 | 材质质感 | 多图参考 | 成本 | 结论 |
|---|---|---|---|---|---|
| **SDXL + ControlNet(depth/normal/seg) + IP-Adapter（ComfyUI 自建）** | 强（可调权重） | 中上 | 中 | 自有 GPU | ✅ **主选（Standard 档）** |
| **FLUX.1 dev + ControlNet + FLUX.1 Fill** | 强 | 很好 | 中 | 自有 GPU，显存 24G+ | ✅ **Hero 档** |
| Seedream 4.0（火山方舟） | 中 | 很好，电商风强 | 强 | 按张计费 | ✅ **快速验证首选** |
| 通义万相 2.5 | 中 | 好 | 强 | 按张计费 | 备选 |
| Nano Banana（Gemini 2.5 Flash Image） | 中 | 很好 | 很强（多图编辑） | 按张计费 | ✅ 场景融合首选 |
| FLUX.1 Kontext [pro] | 中 | 很好 | 强（指令编辑） | 按张计费 | 局部改色备选 |
| GPT-image-1 | 弱（不接受 ControlNet） | 很好 | 强 | 按张计费 | 仅概念图 |

**策略：Provider 抽象层 + 双轨并行**

1. 第一版先接 **2 个托管 API**（Seedream + Nano Banana）。理由：不用自己搭 GPU 农场，一周内能跑通端到端，先验证产品价值。
2. 同时搭 **ComfyUI 自建管线**（SDXL 起步，Hero 升 FLUX）。理由：ControlNet 权重、AOV 注入、批量并发这些精细控制，托管 API 给不了；量大之后成本也差 5–10 倍。
3. 统一 `ImageProvider` 接口（`generate(condition_pack, params) -> images`），两者可热切换，A/B 对比。

> 不选"纯 API"的理由：托管 API 不接受 depth/normal 双条件输入，结构控制力不够，产品形态会漂——这正是本系统的命门。不选"纯自建"的理由：第一版就搭 GPU 农场，验证周期从一周变成两个月。

### 6.5 抠图与分割

| 用途 | 选型 | 理由 |
|---|---|---|
| 生成图抠图 | **BiRefNet** | 发丝级边缘，工业件硬边表现优于 SAM |
| 场景理解 | **Depth Anything V2** | 单目深度，泛化好，跑得快 |
| 部件分割辅助 | 渲染 PartMask（程序生成） | 比任何 AI 分割都准，因为是我们自己渲的 |

**关键洞察**：部件分割不需要 AI。渲染时按 `solidId` 输出 instance mask，精度 100%。AI 分割只在"解析阶段推断部件"时用作辅助。

### 6.6 存储与调度

| 组件 | 选型 | 理由 |
|---|---|---|
| 元数据 | Postgres 16 | JSONB 存材质参数、AOV 元信息，够用 |
| 任务队列 | Celery + Redis 7 | 成熟、支持多队列/优先级/重试；GPU 队列独立 worker |
| 对象存储 | MinIO（自建）/ 阿里云 OSS | S3 协议兼容，本地开发用 MinIO |
| 前端 | React 19 + Vite + Tailwind + zustand | 与 Three.js 集成顺畅 |

---

## 七、数据模型（核心表）

```sql
project          (id, name, owner_id, created_at)
model            (id, project_id, name, source_filename)
model_version    (id, model_id, step_uri, glb_uri, lods_json,
                  unit, bbox_json, obb_json, ground_plane_json,
                  occt_version, status, parse_log)
part             (id, model_version_id, name, solid_fingerprint,
                  parent_part_id, source)          -- source: assembly|solid|inferred|manual
face             (id, model_version_id, part_id, fingerprint,
                  face_index, area, centroid, normal)
material_binding (id, model_version_id, target_type, target_id,  -- face|part
                  base_color, metalness, roughness, clearcoat, ...,
                  texture_json)
camera_preset    (id, model_version_id, name, position, target, fov, is_hero)
render_job       (id, model_version_id, camera_preset_id, lod, status, ...)
render_output    (id, render_job_id, beauty_uri, depth_uri, normal_uri,
                  mask_uri, edge_uri, hash)
generation_job   (id, project_id, type, provider, workflow_version,
                  input_hash, params_json, seed, status, cost_ms, cost_credit)
generation_out   (id, generation_job_id, uri, width, height,
                  iou, dino_sim, delta_e, verdict)
scene_asset      (id, name, image_uri, depth_uri, ground_plane_json,
                  light_json, category)
```

---

## 八、API 设计（节选）

```
POST   /api/v1/models                      上传 STEP，返回 model_id + job_id
GET    /api/v1/jobs/{job_id}/events        SSE 进度流
GET    /api/v1/model-versions/{id}/tree    装配树 + 部件 + 面统计
PATCH  /api/v1/parts/{id}                  重命名 / 合并面 / 拆分
POST   /api/v1/model-versions/{id}/cameras 重新生成机位
GET    /api/v1/model-versions/{id}/glb?lod=edit
PUT    /api/v1/material-bindings           批量 upsert（点选改材质）
POST   /api/v1/renders                     提交渲染（指定机位 + LOD）
POST   /api/v1/generations                 提交生成（type: product|scene）
GET    /api/v1/generations/{id}            结果 + 质量指标
POST   /api/v1/exports                     打包导出（指定分辨率/背景/格式）
```

约定：所有写操作返回 `job_id`；长任务一律异步；错误带 `code` + `retryable`。

---

## 九、非功能需求

| 类别 | 要求 |
|---|---|
| 性能 | 50MB STEP 解析 ≤ 60s；第一张预览图 ≤ 15s（渐进式：先 LOD-0 灰模，再上材质） |
| 大模型 | 面数 > 200 万的模型自动降 LOD + 提示"编辑精度已降低" |
| 并发 | 单 GPU 生图并发 1–2；解析 worker 可水平扩到 8 |
| 可靠性 | 解析失败率 < 5%；任务失败可重试；服务端渲染失败自动回落到低一档参数 |
| 安全 | STEP 解析沙箱（子进程 + 内存/时间限制 + 无网络）；上传文件类型与魔数双校验；生成内容加隐式水印 |
| 可观测 | 每个 job 记录 stage 耗时、GPU 显存峰值、生成成本；埋点看"改色次数/出图采纳率" |
| 兼容 | Chrome/Edge 最新两个大版本；WebGL2 必需，无 WebGL2 时降级到服务端渲染出图模式 |

---

## 十、里程碑

| 阶段 | 周期 | 交付 | 验收标准 |
|---|---|---|---|
| **M0 技术验证** | 2 周 | STEP → GLB → 浏览器可转可点选；单机位服务端渲染出 AOV | 3 个真实 STEP 全部解析成功，面选中准确率 100% |
| **M1 商品图 MVP** | 4 周 | 自动取景 + 8 机位 + 商品图生成（单 Provider） | 出图 ≤ 5 分钟，轮廓 IoU ≥ 0.92，肉眼可用率 ≥ 60% |
| **M2 场景合成** | 3 周 | 场景库 16 个 + 两段式合成 + 手动落点 | 场景图可用率 ≥ 60%，阴影方向正确率 ≥ 80% |
| **M3 交互编辑** | 3 周 | 面/部件点选、材质库、实时预览、编辑后重出图 | 编辑到预览 ≤ 200ms，改色后出图颜色 ΔE < 8 |
| **M4 工程化** | 3 周 | 批量、导出、分享页、权限、成本看板 | 单项目管理 50 个模型不降级 |

总计约 15 周（1 人全职 + 1 人兼职前端）。若只做 M0–M1 验证产品价值，6 周。

---

## 十一、风险与对策

| 风险 | 影响 | 对策 |
|---|---|---|
| **生成形态漂移**（最关键） | 产品"变形"，交付不可用 | 三重 ControlNet 约束 + IoU/DINO 硬门禁 + 失败重试；关键客户可只用确定性渲染档 |
| STEP 无装配语义 | 部件选择退化为"选面" | 5.2 的三级降级 + 人工合并工具 + 规则记忆 |
| OCCT 崩溃/内存爆 | 服务不可用 | 子进程沙箱 + 超时 + 重试 + 畸形文件黑名单 |
| GPU 成本失控 | 单位经济性崩塌 | 结果缓存（同模型同机位同材质 hash 命中即复用）+ 分级档位 + 批量合并推理 |
| 托管 API 不稳定/涨价 | 交付中断 | Provider 抽象层 + 自建 ComfyUI 双轨，随时切换 |
| 大装配性能 | 浏览器卡死 | LOD + 实例化 + 分块加载 + Web Worker 解析 |
| 材质与真实不符 | 客户信任受损 | 材质库做实测标定（真实样件拍摄对比），提供"物理校准"开关 |
| 生成内容合规 | 平台风险 | 隐式水印 + 生成记录留痕 + 商用授权说明 |

---

## 十二、待确认问题

1. **目标品类**：优先做哪一类（3C/家电/五金/化妆品包材）？品类决定材质库优先级和场景库选题。
2. **保真度红线**：客户能接受"渲染感"还是必须"照片级"？如果能接受渲染感，M1 可以砍掉一半生成环节，成本降 70%。
3. **部署形态**：私有化（客户内网）还是 SaaS？私有化意味着 GPU 型号不可控，需要做低显存降级方案。
4. **是否要视频**：如果需要 5 秒产品旋转视频，M0 就要把相机轨迹 API 设计进去。
5. **STEP 之外**：是否需要 IGES / STL / 3MF / SolidWorks / Creo 原生格式？多格式会把 OCCT 换成 CAD Exchanger，成本结构完全不同。
6. **生成模型合规**：是否允许调用境外 API（Nano Banana / FLUX）？不允许的话，自建 ComfyUI 必须进 M1 而不是 M2。
