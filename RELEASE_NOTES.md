# Release Notes

## v0.2.8

这是一次基于 v0.2.7 独立验收（`review-20261225-v027`）全部 3 个 P1、5 个 P2 与 2 个 P3 问题的针对性修复与发布版本。

### 主要变更

- **P1 修复**：
  - **Workshop 文件名与连字符写法（P1-1）**：使用非字母数字边界替代 `\b` 识别下划线与连字符 Workshop 信号（如 `_CVPRW_2024_paper.pdf`、`content_CVPRW_2020/...`、`_ICCVW_2019_paper.html`、`CVPR-W`、`CVPR-W 2024`），防止被误标为正式 `CCF A`。同步递增匹配器版本（CCF `0.2.8-venue-evidence`、CAS `0.2.8-cas-identity`）。
  - **期刊缺刊名时禁止标题推断会议（P1-2）**：`journalArticle` 即使缺少刊名/简称（或仅含 ISSN / Extra ISSN），也不再从标题末尾括号缩写（如 `(ACL)`）推断会议；保留裸 `conferencePaper` 兜底。
  - **非主会主会线索冲突保护（P1-3）**：跨字段收集所有非标题字段的明确主会证据；当存在多个冲突主会（如 `CVPR Workshops + ACL`、`Findings of ACL + EMNLP`、`CVPR + ICCVW DOI`、`ACL + Findings EMNLP DOI`）时不再静默采用其中之一，而是回退为仅标记类型、标示冲突提示并列出冲突候选。
- **P2 修复**：
  - **启动预热首屏刷新（P2-1）**：`backgroundWarmup` 记录全部完成条目并在两阶段持久化尾批落盘完成后统一重绘，避免首屏因提前清空 `changedItems` 而残留 `Unknown`。
  - **窄列徽章紧凑排版（P2-2）**：移除硬编码内边距，在 `@container` 中按列宽自适应缩小徽章内边距并优化极窄档文案（`None` → `无`，`CAS 待确认` → `待定`），解决 55–68 px 列宽下的文字裁切；完整文本保留在 `title` 与 `aria-label`。
  - **CAS 弱归一化保护（P2-3）**：禁止剥离 `Journal of` 后仅剩单个通用词的弱归一化命中（如 `Journal of Nature`、`Journal of Science`）误归顶刊。
  - **设置页实时缓存统计（P2-4）**：新增轻量 `cacheEvents` 订阅机制，打开的设置页会在后台自动识别、导入或菜单操作写入缓存后防抖自动刷新统计。
  - **统计与待确认口径统一（P2-5）**：初始化与菜单摘要将 CCF `非主会` 与 CAS `待确认` 从 `None` 单独拆出计数；`pending-only` 自动跳过已有明确且无冲突主会的非主会记录。
- **P3 修复**：
  - **空集合与全手动集合反馈（P3-1）**：明确区分「无可处理条目（0 篇文献）」「全部为手动或忽略（保留 N 项）」与「无需更新」，并允许已完成/取消的详细说明换行展示及悬停查看。
  - **短写 `Findings ACL 2024`（P3-2）**：对 ACL 家族白名单增加锚定的 `Findings <CONF> [year]` 规则，正确识别为 `A-F | ACL` / `B-F | EMNLP` 等。

## v0.2.7

这是一次基于 v0.2.6 桌面实机审阅（`review-20261224`）的准确性、非主会论文增强、缓存一致性、性能优化与界面体验升级版本。

### 主要变更

- **非主会论文识别与三种显示模式（Findings / Workshop / Short / Demo / Industry / Extended Abstract）**：
  - 修复跨字段证据穿透：当 `proceedingsTitle`、`identifier` 或任意非标题字段包含 `Workshops`、`Findings`、`Companion`、`Extended Abstracts` 等标记时，禁止 `conferenceName` 或主会简称将其误判为 CCF 正式主会（如 `CVPR Workshops + CVPR` 与 `Findings ACL + ACL` 现均保持 `officialRank: undefined`、`status: "none"`）。
  - 独立被 CCF 目录收录的 Workshop（如 `HotSec`）继续优先保留其官方等级。
  - 在保持严格目录统计口径的前提下，数据结构新增 `parentRank`、`parentAbbr`、`parentFullName`、`parentCategory`、`trackType`、`officialRank`、`secondaryCatalog` 与 `evidence`。
  - 设置页新增「非主会论文显示策略」：
    - **严格目录模式**：显示 `None · Findings | ACL` / `None · Workshop | CVPR`（按 `None` 排序）。
    - **增强标记模式（默认推荐）**：显示 `A-F | ACL`、`A-W | CVPR`、`B-F | EMNLP` 等辅助徽章，并通过底色和边框区分（主会实底实线、Findings 浅底实线、Workshop 浅底虚线、Short/Demo/Industry/EA 浅底点线）；无法确定主会时仅显示类型标签（如 `Workshop`），避免错误继承等级。
    - **自定义参考等级模式**：可按 Findings / Workshop / Short Paper / Demo Paper 独立配置「降低一级（显示 `B*` / `C*`）」「仅标记类型」或「按未收录显示」。
  - 个人浏览排序权重按 `A > A-F > B > B* > A-W > B-F > C > C* > B-W > C-F > C-W > 无主会非主会 > None > Preprint > Unknown` 排列，并支持在设置页关闭或控制悬停提示内容。
- **CCF 识别准确性与显示修复**：
  - 修复 47 个无简称目录记录（如 `Machine Learning`、`Neural Networks`、`Information Sciences`、`Parallel Computing`、`Journal of Cryptology` 等）在自动显示、手动设置、分类浏览、选择器和诊断窗口中显示为 `Unknown` 或空名的问题。
  - 期刊/会议存在正式刊会字段时，禁止仅凭标题末尾括号缩写（如 `Nature` + `Anterior cruciate ligament (ACL)`）推断顶会。
  - 调整匹配优先级：先执行未经 `Proceedings of the` / 括号删减的原始全称精确匹配，修复 `Proceedings of the IEEE`、`Proceedings of the ACM on Human-Computer Interaction`、`IEEE Transactions on Very Large Scale Integration (VLSI) Systems`；优化 `FSE` / `CC` 等同名缩写消歧，确保 `FSE 2024` + 软件工程全称正确命中 `CCF A | FSE`，无消歧线索时标为待确认并列出候选；双目录重叠期刊在详情与诊断中标出 `另见` 目录。
- **缓存一致性与写入原子性修复**：
  - 关闭自动识别后修改条目会立即触发视图重绘；`storage.ts` 与 `casStorage.ts` 在每次会话首次读取自动缓存条目时校验字段指纹，彻底修复重启后旧过期分级重新出现的问题（手动与忽略状态仍受保护）。
  - `ignoreItems`、`clearItemStates`、`ignoreCASItems`、`clearCASItemStates` 改为先拷贝再写入，避免偏好写入失败时污染内存缓存。
- **CAS 校验、常见简称、分区筛选与冲突提示**：
  - `normalizeISSN()` 严格执行 ISSN 模 11 校验位验证（同时作用于输入、Extra 与索引构建），拒绝 `2576-989X`、`0030-211X` 等无效校验位号码触发错误匹配，异常快照条目仍可通过刊名正常匹配；`audit:cas-catalog` 输出 `checksumWarnings` 统计。
  - 新增 `src/modules/casAbbreviations.ts` 维护 67 组经过核对的常见计算机/综合期刊简称映射（如 `TPAMI`、`TKDE`、`JMLR`、`TIFS`、`Nat Commun`、`JCST` 等），手动选择器与自动识别均支持简称检索（`JCST` 保持双候选消歧不盲选）。
  - CAS 手动选择器分区筛选区分「大类 1区..4区」与「任一分区 1区..4区（含小类）」，并在焦点行展开完整长刊名、优化零命中提示。
  - 同名多候选在列中显示虚线橙色 `CAS 待确认` 徽章并列出候选；ISSN 与刊名指向不同期刊时保留 ISSN 优先并提示冲突。
- **性能优化与 UI 体验**：
  - CCF 索引构建时预计算别名、正则、标记与紧凑集合，并在 `findVenue` 中启用有界缓存与 `includes` 快路径；`autoSync` 队列增加 25 ms 时间片让出并提升批大小至 250。
  - CCF / CAS 自定义列接入 CSS Container Queries，窄列自动展示 `A`、`A-F`、`1区` 等核心等级，宽列展示完整徽章。
  - 初始化完成后清晰区分「已检查 N 篇 · 无需更新」与实际更新数量，保留手动设置计数，并在任务完成/取消/失败时自动刷新全库缓存统计。
  - 分离右键菜单中原本重复的两个动作：「强制重新识别自动结果（保留手动）」与「恢复自动匹配（移除手动与忽略）」。
  - 修复 README CI 徽章分支（`v0.2-cas` → `main`），设置页补充首次启用列提示。

## v0.2.6

这是一次聚焦新文献自动识别、菜单/设置重构、CCF/CAS 识别准确度修复、手动选择器体验与缓存原子性的综合修复版本，并在真实 Zotero 10.0.8 桌面环境完成了端到端验收。

### 主要变更

- **新文献自动识别与字段变更联动**：通过 `Zotero.Notifier` 监听条目新增与修改，按防抖后台队列自动识别 CCF 与 CAS 分级并刷新视图缓存，无需每次导入后再手动刷新。
- **状态保护与任务互斥**：统一后台任务并发锁（自动同步、启动预热、设置页初始化、菜单批量刷新互斥）；普通刷新默认保留 `manual` 与 `ignored` 状态，「恢复自动匹配」会先重算新结果再替换旧状态，清除缓存入口改为先取锁再写入。
- **菜单精简与多窗口生命周期修复**：在右键菜单和顶部「工具 → CCF/CAS 分级助手」一级菜单新增「刷新所选条目的 CCF 和 CAS」与「只刷新待确认（Unknown / None）」，合并进度提示并统一重绘视图；修复热重载残留旧菜单、副窗口关闭误停用全局 toolkit，并将分类浏览子菜单改为按需构建；`CAS 中科院分区` 手动操作对非期刊和纯预印本条目按适用性禁用，统一显示 `N/A`。
- **CCF / CAS 识别与诊断准确度修复**：
  - 修复 `Transactions on Machine Learning Research (TMLR)` 误配为 `CCF A | JMLR` 的问题（TMLR 现判为 `CCF None`）；正式期刊/会议与正式 DOI/URL 优先于残留的 arXiv 线索，避免将正式已刊论文误标 `Preprint`，同时补充 `bioRxiv`/`medRxiv`/`ChemRxiv`/`SSRN` 等真实预印本识别。
  - 修复 CAS 仅按归一化刊名索引导致的 265 处重名/近名期刊覆盖问题，改按 ISSN、精确题名、精确简称与归一化题名分层匹配与独立证据消歧，无法唯一确认时判为 `CAS None`；`Extra` 仅从明确标注 `ISSN`/`eISSN` 的行提取合法校验位 ISSN。
  - CCF/CAS 诊断窗口同时展示「当前缓存状态」「当前列显示」与「即时重算结果」，并在二者不一致时给出提示。
- **设置页重构与交互修复**：
  - 新增持久化开关（「新增或修改文献时自动识别」「启动 Zotero 时后台准备」），展示 CCF/CAS 缓存统计、自动结果一键清理与内置目录版本。
  - 空闲时隐藏两条进度条（不再显示全宽绿色活动条），统一控件对齐宽度；隐藏面板自动暂停轮询，移除按钮重复事件，并在启动前锁定选定范围。
- **手动选择弹窗（CCF / CAS）、原子分片缓存与视图刷新修复**：
  - 严格分离匹配证据分与等级/分区加分，零命中查询（如 TMLR）不再返回或默认选中无关 1 区期刊（如 `ACADEMIC MEDICINE`），并禁用应用按钮；键盘 `Enter` 先刷新防抖输入并在焦点行应用该行，多模糊候选需先确认。
  - 对 21,772 本 CAS 期刊按目录实例通过 `WeakMap` 预计算搜索索引并加入 120 ms 输入防抖；改用标准 XHTML `<style>` 挂载样式与折行自适应筛选栏，解决横向溢出及底部按钮裁切问题。
  - 偏好分片存储引入严格递增世代（generation）与长度/校验和（checksum），写入失败时完整保留上一代快照，修复空串旧键跳过 `.manifest` 与残留旧键遮蔽新分片的问题。
  - 未指定窗口时向所有主窗口 pane 广播行缓存失效与重绘，并在列表当前按 `CCF`/`CAS` 自定义列排序时等待刷新完成后调用 `ItemTree.sort()` 同步调整行序（仍不触发全量 `Notifier` item refresh）。

### 校验与说明

- `npm run check`：182 tests passed（8 suites，0 failed，0 skipped），插件打包与 `tsc --noEmit` 通过。
- `npm run audit:cas-catalog`：21,772 本期刊快照审计通过（保留预期内的第三方归一化重名 warning）。
- `git diff --check`：通过。
- 已在真实 Zotero 10.0.8 桌面环境完成卸载重装、新条目自动识别（TPAMI）、改刊名自动重算（TMLR）、手动 ACL 刷新保护、恢复自动匹配、设置页与 CCF/CAS 手动选择器实测（临时测试条目已彻底清除）；已知列表最贴底行打开 10 项 `CCF` 二级子菜单时可能受屏幕下沿高度影响，以及数千条目下约 34 KB 的偏好分片仍会触发 Gecko 偏好体积提示（已在分片层确保原子性）。

## v0.2.5

这是一次首次使用流程和批量任务生命周期优化版本，继续保持 CCF/CAS 离线识别与插件私有缓存边界。

### 主要变更

- 新增 Zotero 10 `CCF/CAS 分级助手` Preference Pane：用户从 `编辑` -> `设置` 进入，不再自动弹出不稳定的独立初始化窗口。
- 设置页支持当前集合、我的文库全部文献和当前选中的文献三种范围，可只识别 CCF、只识别 CAS 或同时识别，也支持增量识别和强制重新识别自动结果。
- 设置页显示总体/阶段进度、当前条目、CCF/CAS 结果统计和取消按钮；取消后已保存批次保留，不覆盖手动设置和忽略状态。
- Tools/工具和条目右键菜单新增 `打开 CCF/CAS 设置`、`取消初始化`；关闭设置页只停止页面轮询，不会取消后台任务。
- 后台准备记录当前 library/collection/view 身份；切换 collection 后旧任务停止，不再对新列表执行旧任务的重绘。
- CCF/CAS 批量处理期间按约 750ms 节流行级列表重绘；完成时只尝试重绘已处理条目的可见行，不再做整表刷新或全量 item refresh。
- `只刷新 Unknown / CCF None` 和 `CAS：只刷新 Unknown / CAS None` 的筛选阶段改为只读有效缓存，缺缓存条目按 `Unknown` 进入刷新队列，避免筛选时同步跑完整 matcher。
- 设置页恢复“仅刷新待确认结果”模式；它处理无缓存、自动 `Unknown`、CCF `None` 和 CAS 未收录结果，但跳过手动结果、忽略状态和 CAS `N/A`。
- 移除设置页内部重复的 `CCF/CAS 分级助手` 标题，并将设置样式限制在插件面板根节点，避免影响其他插件的设置页。
- 新增 CCF/CAS 双徽章插件图标，并在 manifest 注册 48px 和 96px 资源。
- 修复工具菜单和条目右键菜单的 `CCF/CAS 分级助手` 入口缺少插件图标的问题。
- 修复初始化进度区长详情文本挤压阶段名称、导致中文文字逐字竖排的问题；阶段名称现在保持单行，详情过长时使用省略号。
- 普通刷新、后台准备和初始化任务互斥，避免多个任务同时写缓存或争抢进度窗口。

### 校验

- `npm test`：127 tests passed。
- `npm run check`：通过。
- `npm run audit:cas-catalog`：通过；仍会输出第三方 CAS 快照中的重复规范化标题 warning。
- 尚未替代真实 Zotero 10 副本库的人工验收；建议重点观察设置页控件、5000 条主库、切换 collection、取消和列表选择位置。

## v0.2.4

这是一个批量刷新兼容性热修版本。

- 修复批量 CCF/CAS 刷新完成时向 Zotero 广播全量 item refresh 的问题，避免触发 `Publication Tags` 等其他插件对数千条目重复联网请求并被服务器限流。
- CAS 刷新失败时保留并显示更具体的脚本加载或运行时错误信息。
- bootstrap 显式向插件脚本上下文传入 `Services`，提高 CAS 独立数据脚本在 Zotero 10 中按需加载的可靠性。

本版本只修复批量刷新联动问题，不会自动把结果写入 Zotero 标签字段。

## v0.2.3

这是一次面向大库性能和首次启动体验的优化版本，重点处理 5000+ 条目点击 CCF/CAS 表头卡顿，以及安装后首次打开主库时 Zotero 长时间无响应的问题。

### 主要变更

- CCF/CAS 自定义列只读取私有缓存和轻量状态，不在 `dataProvider` 或排序路径即时运行 matcher、建立 CAS 索引或计算期刊身份指纹。
- 首次启动增加后台准备：仅收集当前视图最多 80 个普通条目，分批保存、主动让出 UI，并显示可取消的非模态进度窗口。不会自动刷新整个 5000+ 主库。
- 后台准备完成后使用列表 invalidate/forceUpdate 更新列，减少因全局 item refresh 导致的滚动位置跳动。
- 增加后台任务代际检查，关闭 Zotero 或取消任务后，旧异步回调不会继续刷新列表。
- CAS 21772 本期刊快照从主脚本拆为独立经典脚本，仅在 CAS 刷新、手动搜索或诊断需要时载入，兼容 Zotero 10 的 bootstrap `loadSubScript` 机制。
- 批量刷新不再向 Zotero 全量广播 item refresh，避免触发 `Publication Tags` 等其他插件对每条文献重复联网请求并被服务器限流。
- CAS 加载失败时进度提示会尽量显示具体的脚本加载异常，不再统一显示为“请查看 Zotero 错误日志”。

### 校验

- `npm test`：90 tests passed。
- `npm run build`：通过。
- 构建后的主脚本约 0.5 MB，CAS 数据脚本独立约 14 MB；XPI 约 1.4 MB。
- 本版本尚未在真实 Zotero 10 主库上完成自动化 UI 压测，安装后仍建议先在副本库观察首次打开、滚动、排序和取消行为。

## v0.2.2

这是一次 CCF 列显示热修，针对“诊断结果正确，但 CCF 列仍大量显示 `Unknown`”的问题。

### 修复

- CCF 列现在对可见条目直接即时计算显示，不再只依赖缓存；这会让诊断窗口和列表列显示保持一致。
- 增加列级回归测试，模拟 Zotero `ItemTreeManager` 调用 `dataProvider`，确认无缓存 EMNLP 条目能直接显示 `CCF B | EMNLP`。

### 校验

- `npm run check` 通过。

## v0.2.1

这是一次显示刷新热修，针对 v0.2.0 安装后 CCF/CAS 列大量显示 `Unknown` 的问题。

### 修复

- 修复 CCF/CAS 刷新完成后 Zotero 列可能没有重新取值的问题：刷新现在会在 item tree 软刷新后继续触发 item refresh 通知，避免出现“弹窗显示匹配成功，但列仍是 Unknown”。
- CAS 列在无缓存时改为即时计算显示；CAS 匹配是本地 ISSN/题名索引查表，不再要求用户先手动刷新才看到分区。
- 增加 `Information Processing & Management` 回归测试，确认截图中的条目可识别为 `CCF B | IPM` 和 `CAS 1区`。

### 校验

- `npm run check` 通过。

## v0.2.0

这是第一个完整 CAS 中科院期刊分区版本。在现有 CCF 功能之外，本版新增独立 `CAS` 列、独立缓存、手动搜索、诊断和批量刷新，并内置 `hitfyd/ShowJCR` 的 2025 分区快照。

### 主要功能

- 新增 `CAS` 列，与现有 `CCF` 列独立显示、独立排序、独立 tooltip。
- 新增 CAS 期刊识别底座：优先 ISSN/eISSN 精确匹配，其次使用期刊全称、简称和别名；会议、图书、预印本等非期刊条目显示 `N/A`。
- 新增 `extensions.ccf-for-zotero.casState` 私有缓存，CAS 的自动结果、手动设置和忽略状态不会污染 CCF 缓存，也不会写入 Zotero 元数据。
- 新增 CAS 右键菜单和工具菜单：刷新所选条目、只刷新 Unknown/CAS None、清除缓存并重算、取消刷新、诊断、手动搜索期刊、标记 CAS None、忽略和恢复自动匹配。
- 内置 `CAS-2025-showjcr` 快照：`21772` 本期刊，包含大类/小类分区、Top、预警标注等字段。
- 新增 `npm run build:cas-catalog`，支持官方/授权导出和 ShowJCR CSV 结构转换为插件运行时 JSON。
- 新增 `npm run audit:cas-catalog` 和 `npm run audit:cas-public-release`，校验目录结构、来源哈希、分区字段和公开再分发边界。

### 数据说明

- CAS 快照来自 `hitfyd/ShowJCR` 的 `FQBJCR2025-UTF8.csv`，其项目说明数据来源于 `advanced.fenqubiao.com` 查询结果。
- 原始 CSV SHA-256：`481224dca2cacc1cce49afb44c968d734c834e498e5ff054f15efb5a548789fc`。
- 当前快照标记为 `third-party-snapshot` / `redistribution: unknown`；这不是官方授权再分发数据，主要面向个人/本地研究便利。

### 校验

- `npm run check` 通过。
- `npm run audit:cas-catalog` 通过：`21772` journals，`1789` Top，`5` warned，`status=third-party-snapshot`。
- `npm run audit:cas-public-release` 仍会拒绝第三方未知再分发授权数据；这是预期保护。

## v0.1.16

这是一次稳定性和可解释性小版本，重点修复大库点击 `CCF` 表头排序可能卡死的问题，并增强缓存失效、诊断来源和手动设置说明。仍然保持 CCF-only、离线和私有缓存边界，不加入联网 fallback、引用次数或用户反馈上传。

### 主要功能

- 修复 `CCF` 列表头排序在 5000+ 条主库中可能同步重算全库的问题：列排序现在使用轻量缓存排序键，未缓存条目按 `Unknown` 排序，避免排序路径触发完整 matcher。
- 自动缓存新增输入指纹：保存时记录 DOI、URL、会议名、期刊名、Extra 等识别输入的短 hash；本版会让旧自动缓存失效一次，之后关键字段变化也会让对应自动缓存失效；手动设置和忽略状态继续保留。
- 识别结果新增命中字段、命中线索和匹配规则；`显示识别诊断` 可直接看到例如 `identifier:acl-anthology`、`publicationTitle`、`DOI 前缀线索` 等原因。
- CCF 列 tooltip 保持简洁，但增加分类、目录来源、命中来源和更新时间。
- 手动设置弹窗增加等级说明和分组：`A/B/C` 属于国际会议/期刊目录，`T1/T2/T3` 属于高质量科技期刊目录。

### 校验

- `npm run check` 通过。
- matcher 测试 `70 passed`。
- 构建产物 manifest 版本为 `0.1.16`。

## v0.1.15

这是一次中文 CCF 分级支持版本，新增 CCF 计算领域高质量科技期刊目录的 T1/T2/T3 识别。它仍然只处理 CCF 相关目录，不加入 SCI/JCR/中科院分区。

### 主要功能

- 新增 `src/data/ccf-high-quality-journals-2025.json`，收录 CCF 2025 计算领域高质量科技期刊 T1/T2/T3 共 68 条。
- CCF 列现在可显示 `CCF T1 | ...`、`CCF T2 | ...`、`CCF T3 | ...`，与原有国际目录 `CCF A/B/C` 并列显示。
- 手动设置弹窗和按分类浏览支持 `CCF T1/T2/T3`，可搜索 `电子学报`、`计算机学报`、`计算机应用` 等中文期刊。
- 匹配器保留 CJK 字符并对中文别名使用精确匹配，避免 `计算机应用` 误吞 `计算机应用研究`。

### 识别增强

- `电子学报` -> `CCF T1 | 电子学报`
- `Chinese Journal of Electronics` -> `CCF T1 | Chinese Journal of Electronics`
- `计算机应用` -> `CCF T2 | 计算机应用`
- `计算机应用研究` -> `CCF T3 | 计算机应用研究`
- `显示识别诊断` 会说明 T1/T2/T3 结果来自 `CCF 2025 计算领域高质量科技期刊目录`。

### 口径说明

- `CCF A/B/C` 来自 CCF 2026 推荐国际学术会议和期刊目录。
- `CCF T1/T2/T3` 来自 CCF 2025 计算领域高质量科技期刊分级目录。
- 两套目录不具有等效关系，因此插件不会把 `T1` 当作 `A`，也不会把 `T2/T3` 映射成 `B/C`。

### 校验

- `npm run check` 通过。
- matcher 测试 `67 passed`。

## v0.1.14

这是一次手动设置弹窗热修，针对真实 Zotero 中 `设置 CCF 来源` 搜索界面文字错位、类型/等级/分类无法下拉的问题。

### 主要功能

- 将类型、等级、分类筛选从原生 `<select>` 改成自绘下拉菜单，避免 Zotero XUL/HTML 混合窗口吞掉点击事件。
- 将候选项从原生 `<button>` 改成普通 HTML 行，修复多行文字被系统按钮高度压扁导致的重叠。
- 候选行改为两行布局：第一行显示 `CCF 等级 / 简称 / 类型 / 分类`，第二行显示全称和别名，长文本自动截断。

### 校验

- `npm run check` 通过。
- matcher 测试 `65 passed`。
- 构建产物 manifest 版本为 `0.1.14`。

## v0.1.13

这是一次刷新失败热修，针对 V0.1.12 在真实 Zotero 中出现的“刷新失败，请查看 Zotero 错误日志”。

### 主要功能

- 将刷新结果保存后的列表重绘做成非致命步骤：`forceUpdate`、`invalidate`、`refreshAndMaintainSelection` 或 `Notifier.trigger` 失败时只记录日志，不再把整次刷新判定为失败。
- 将进度窗口更新做成非致命步骤：`changeLine` / `startCloseTimer` 失败时不影响已完成的分级结果。
- 真实核心刷新失败时，进度窗口会显示截断后的具体错误信息，不再只显示笼统的“请查看 Zotero 错误日志”。

### 校验

- `npm run check` 通过。
- matcher 测试 `65 passed`。
- 构建产物 manifest 版本为 `0.1.13`。

## v0.1.12

这是一次基于真实 Zotero UI 反馈的小修复。

### 主要功能

- 缩短右下角刷新进度窗口文案，移除过长取消说明，减少提示框横向撑开。
- 修复 `搜索 CCF 会议/期刊并设置...` 弹窗中搜索框和筛选器未正确显示/不可输入的问题：表单控件改为窗口加载后用 HTML DOM API 创建。
- 修复 `只刷新 Unknown / CCF None` 在大批量选中时先同步过滤导致卡顿的问题：筛选阶段现在也有进度、每 10 条让出 UI，并支持取消。

### 校验

- `npm run check` 通过。
- matcher 测试 `65 passed`。
- 构建产物 manifest 版本为 `0.1.12`。

## v0.1.11

这是一次批量刷新体验和手动设置搜索的小版本修复。

### 主要功能

- 新增 `取消当前 CCF 刷新`，可从右键菜单或顶部 `Tools/工具` 菜单停止任务；已完成的条目结果会保留。
- 批量刷新改为更细 chunk 让出 UI，并每 500 条分批保存，降低 5000 条刷新时的卡顿感。
- 批量刷新结束后优先触发 item tree 软重绘，必要时才按 item id 通知刷新，避免强制重建列表导致滚动位置回到顶部。
- 手动设置入口改为 `搜索 CCF 会议/期刊并设置...`，分类菜单改为 `按 CCF 分类浏览手动设置...`，降低理解成本。
- 搜索弹窗增加说明文字、候选别名预览，并支持 `theory`、`security`、`database` 等英文领域词模糊搜索。

### 校验

- `npm run check` 通过。
- matcher 测试 `64 passed`。
- 构建产物 manifest 版本为 `0.1.11`。

## v0.1.10

这是一次 CCF-only 识别准确性修复，不加入 SCI/JCR/中科院分区。

### 主要功能

- 新增右键菜单 `显示识别诊断`，可查看读取到的 Zotero 字段、候选 venue、最终判定和原因。
- 新增 `只刷新 Unknown / CCF None`，便于针对漏识别条目重算，不必每次刷新全部所选条目。
- 新增 `清除缓存并重新识别所选条目`，用于处理旧缓存或规则升级后的局部复算。
- 自动缓存增加 matcher 版本号；旧自动缓存会即时重算显示，手动设置和忽略状态继续保留。

### 识别增强

- 补全 ACM 常见缩写 venue：`TOIS`、`TOSEM`、`TIST`、`TOMM`、`TKDD`、`TWEB`、`TOCHI`、`PACMHCI`。
- 收紧误匹配保护：`ICMI`、`ICRAI`、`TSE`、`JBI`、`TOPS` 等相似 acronym/token 不再错误提升。
- `Companion Proceedings`、`Extended Abstracts`、`Workshop(s)` 默认不自动提升为主会；`HotSec` 这类 CCF Workshop 条目仍可正常匹配。
- `IEEE Access`、`Nature Communications`、`Scientific Reports`、`Information Fusion` 等高影响但非当前 CCF 目录期刊继续显示 `CCF None`。

### 校验

- `npm run check` 通过。
- matcher 测试 `62 passed`。
- 构建产物 manifest 版本为 `0.1.10`，Zotero 兼容范围保持 `6.999` 到 `10.0.*`。

## v0.1.9

这是 `CCF for Zotero` 的首个公开测试版本，主要面向 Zotero 10 用户。

### 主要功能

- 新增 Zotero 文献列表 `CCF` 列，显示 CCF A/B/C、CCF None、Preprint 和 Unknown。
- 本地离线匹配 CCF 2026 推荐会议/期刊目录。
- 支持右键刷新所选条目的 CCF 分级。
- 支持手动设置 CCF 来源，并可按会议/期刊、分类、A/B/C 等级浏览候选。
- 支持忽略条目和恢复自动匹配。

### 识别增强

- 支持 `INFOCOM`、`WWW`、`NAACL` 等长 proceedings 名称识别。
- 支持 ACL Anthology DOI/URL：
  - `10.18653/v1/2026.acl-long.293` -> `CCF A | ACL`
  - `10.18653/v1/2026.findings-acl.107` -> `CCF None | Findings ACL 2026`
- 支持 IEEE DOI 前缀：
  - `10.1109/INFOCOM...` -> `CCF A | INFOCOM`
  - `10.1109/ICMISI...` -> `CCF None | ICMISI`
- 对常见非 CCF venue 增加短名显示，例如 `KDD Explorations`、`AI Review`、`LNCS`、`Nat. Mach. Intell.`。

### 性能与安全

- 插件状态保存在私有 `Zotero.Prefs` 中。
- 一次 Zotero 会话只解析一次缓存，避免大库加载时反复解析大 JSON。
- 无缓存条目会即时计算显示，但不会立即写入缓存。
- 不修改 Zotero 文献字段，不写 `Extra`，不创建子笔记，默认不联网。

### 已知限制

- 这是早期测试版本，真实 Zotero 10 环境仍需要更多验证。
- `CCF None` 只表示不在当前 CCF 推荐目录，不代表会议或期刊质量判断。
- Zotero 元数据缺失或非常不规范时仍可能显示 `Unknown`。
- CCF 目录数据为人工/脚本整理结果，如发现错误请提交 issue。

### 安装

1. 下载本 release 附件中的 `.xpi` 文件。
2. Zotero -> `Tools` -> `Add-ons` -> 齿轮图标 -> `Install Add-on From File...`。
3. 选择 `.xpi` 文件并重启 Zotero。

建议普通用户下载 `ccf-for-zotero-0.1.9-zotero10.xpi`；`ccf-for-zotero.xpi` 主要供自动更新清单引用。

### 校验

本版本发布前本地验证：

- `npm run check` 通过。
- matcher 测试 `56 passed`。
- CCF PDF 数据审计通过。
