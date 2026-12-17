# 围棋国手 —— 人工智能概论大作业

## AI 使用声明

本项目在开发过程中深度使用了 AI 辅助工具（Workbuddy 等），分工如实声明如下：

**AI 参与**：研究方案的起草与候选方案生成、全部代码的实现初稿（规则内核、MCTS 引擎、
实验脚本、测试体系、网站）、实验的执行与数据产出、文档与《研究地图》的初稿撰写。

**本人拍板**：研究主题与研究问题的最终选定、实验口径（9×9 棋盘 / komi 7.5 / 区域法计分 /
基线选择）的确认、每轮实验结果是否采信的判断、数据口径修正与全量重跑的决策、
十二个坑的定位与修复方向的确认、提交内容的取舍。

**验证方式**：AI 产出的代码受 35 条单元测试、Python/JS 跨语言对拍与端到端测试约束，
测试不通过不合并；我对每个关键结论做了一致的追问与复核（如 SNR 噪声阈值 ±0.07~0.21
的设定），确认其与原始数据一致后才采信。

**依据的原则**：AI 承担执行与初稿，本人承担全部决策、验证与学术责任。
本声明的分工描述与 git 提交记录、《研究地图》中的决策记录可互相印证。

> 课程：人工智能概论（苏州大学）· 大作业
> 教材对应：第三篇「人工智能应用」第 **32** 节 · 围棋国手（博弈决策）
> 主题：**从极小极大到 AlphaGo —— 亲手实现 MCTS 的搜索骨架，并用自己的数据回答「去掉深度学习之后还剩下什么」**
> 说明：项目于 12 月 10 日（上周四）开工，12 月 17 日首次推送至 GitHub。
> 此前的开发记录保留在本地，自本次推送起按课程要求的每周四节奏提交。

---

## 这个项目在做什么

不是复述 AlphaGo 有多强，而是**自己实现它的搜索骨架**，然后用自己跑出来的数据回答：

> 在 AlphaGo 那套「搜索 + 学习」的框架里，到底哪一部分决定了棋力？

结论（详见 `研究地图.md` 第 4 节与网站「核心实验」板块）：

**决定棋力的是评估质量，不是搜索深度。**

去掉神经网络后，MCTS 的骨架依然完整——但它优化的是一个手工评估函数给出的近似值。
关键在于**这个近似值还携带多少原局面的信息**。本项目用一个不需要外部真值的指标
把它量化了：

> **叶子值信噪比 SNR = σ_μ / σ_p**
> σ_μ = 不同原局面之间叶子值均值的标准差（信号）
> σ_p = 同一局面内不同随机轨迹叶子值的标准差（噪声）

实测：随机模拟长度从 10 步加到 120 步，信噪比从 **4.70 掉到 0.80**（衰减 5.9 倍）。
信噪比落到 1 附近时，搜索面对的基本是噪声——这就是「随机化走得越远，棋力反而越差」的机制。

### 主要数据

| 实验 | 结果 | 说明 |
|---|---|---|
| MCTS vs 纯随机 | **6/6 = 100%** | 搜索框架本身有效 |
| MCTS vs 单步贪心（同评估函数） | **12/12 = 100%** | 搜索深度确实换来了棋力（基线用的是同一套评估函数，只是不搜索） |
| 算力-胜率曲线（40/100/200/400 模拟） | **30% → 70% → 90% → 90%** | 每档 10 局，单调上升：算力换棋力 |
| 算力阶梯 MCTS(200) vs MCTS(40) | 7/8 = 88% | 同引擎同评估，只变模拟次数 |
| 叶子值信噪比（rollout 10 → 120） | **4.70 → 0.80** | 核心结论：评估信号随随机化迅速衰减（5.9 倍） |
| 特征级 SNR 分解 | territory 2.95→0.64，liberty 0.83→0.42 | 定位到衰减来源：**权重最大的那个特征最经不起扰动** |
| 手工权重的泛化能力（交叉验证 R²） | **−0.98**（对强引擎胜负）<br>**−0.05**（对 MCTS 搜索结果） | 两个来源不同的标签，都得出"这套手工权重在没见过的局面上不可用" |

> **数据口径**：以上全部来自修复了探索折扣 bug 之后的引擎。
> 修复前 MCTS 对贪心基线只有 4/8 = 50%，算力分布 top1 高达 72.5%
> （算力塌进单一分支）——旧数据不是噪声，是引擎行为失真。详见 `研究地图.md`。

每个数字都带**误差棒**（重复测量 6 次取均值 ± 标准差）。
SNR 自身的测量噪声是 ±0.07~0.21，差异小于它的都不算结论——
这是踩过坑之后加的约束，详见 `研究地图.md` 的坑 12。
## 这个研究有什么用：从棋盘到芯片

**应用不是推演，是已经发生的产业事实。** 本项目实现的 MCTS + PUCT 搜索骨架，正是 Google DeepMind **AlphaChip** 的核心组件——它把芯片布局（floorplanning）形式化为"下一盘棋"：棋盘 → 硅片网格，落子 → 放置一个电路元件，胜负 → 线长/功耗/面积评估。这套方法至今仍在为 Google TPU 和联发科的量产芯片自动布图，2021 年登上《Nature》，2024 年定名 AlphaChip 并开源了代码与预训练权重。

**本项目与它的接口恰好在评估函数上。** AlphaChip 相对 AlphaGo 最大的改动，是把手工评估换成学习出来的 GNN 价值网络——因为线长、拥塞、时序、功耗的权衡，手工规则写不出来。这不是产业界的随手选择，而是本项目用叶子值信噪比定量测出的同一件事：随机模拟越长，评估信号衰减越快（**4.70 → 0.80，衰减 5.9 倍**），信号落进噪声后，加算力只是把噪声搜得更细。**AlphaChip 在产线上做的评估函数替换，正是这条衰减曲线的工程对策。**

- 围棋 ↔ 芯片布局的逐槽位对照、继承与替换分析、落地战绩，见网站 **Part IV「走进真实产线」第 12 节**；
- 除博弈决策外，"模拟 + 评估"骨架同样适用于调度、规划等组合优化问题；
- 工程层面：AI 系统的 bug 表现为"能跑但很笨"，本项目的**行为性质测试、跨语言对拍与 CI** 正是针对这一产业痛点的质量体系。

**边界声明**：AlphaChip 的产业数据引自公开论文与报道；本项目的实测结论限于「实验口径」所述设定，迁移方向属结构相似性推演，尚未实测。
---

## 目录结构

```
go_project/
├── go_board.py           围棋规则内核（提子 / 禁自杀 / 简单劫 / 终局判定 / 区域法计分）
├── mcts.py               MCTS 搜索引擎（PUCT 选择、随机模拟、价值回传、启发式评估）
├── experiments.py        主实验脚本，产出网站数据
├── experiment_feature_snr.py  特征级信噪比分解（为什么 SNR 会衰减）
├── experiment_baseline_labels.py  强弱对战标签（预训练实验出路 A）
├── pretrain.py           评估函数权重拟合的基础设施（岭回归 / SNR 测量）
├── build_site.py         构建入口：合并实验分片 + 内联数据 + 注入版本信息
├── publish.sh            一键提交并推送（跑测试 → 构建 → 提交 → 推送）
├── test_go_board.py      规则内核单元测试
├── test_mcts_correctness.py  搜索引擎正确性测试
├── parity_gen.py         生成跨语言测试数据（局面 + 评估 + 搜索结果）
├── parity_test.mjs       Python / JavaScript 双实现的跨语言一致性测试
├── parity_rollout_gen.py 生成 rollout 轨迹对拍数据
├── parity_rollout_test.mjs  rollout 轨迹逐格跨语言对拍（1925 步）
├── smoke_test.mjs        网站逻辑冒烟测试（DOM 桩，Node 跑）
├── e2e_test.mjs          浏览器端到端测试（Playwright 驱动真实 Edge）
├── perf_e2e.mjs          性能实测：主线程冻结时长、点击响应
├── ui_audit.mjs          UI 审查：行宽、溢出、对比度、导航死链
├── bench_go.mjs          JS 引擎性能基准
├── verify_sampling.mjs   拒绝采样的统计等价性验证（卡方检验）
├── VERSION               版本号（构建时注入页脚）
├── REPO_URL              仓库地址（纯文本一行，改地址不用改代码）
├── 研究地图.md            16 个应用主题的学习地图 + 本项目的完整研究记录
├── data_parts/           分段实验的原始输出（合并进 site/data.json 的来源）
├── logs/                 每次实验的运行日志
└── site/                 个人网站
    ├── index.html
    ├── style.css
    ├── app.js
    ├── go.js             浏览器内的 9 路围棋引擎（可与人对弈）
    ├── motion.js         GSAP 滚动动效
    ├── neon.js           深色主题的霓虹氛围动效
    ├── chart.umd.js      Chart.js（本地引入，离线可用）
    └── data.json         全部实验数据（由构建脚本生成）
```

---

## 怎么跑

### 1. 跑测试

```bash
python -m unittest test_go_board test_mcts_correctness -v
```

35 条测试，覆盖提子、自杀、劫、终局、黑白对称性、搜索深度增长、价值符号一致性。

### 2. 跑实验

```bash
python experiments.py                    # 全部实验（较慢，约 25 分钟）
python experiments.py --only ladder      # 只跑算力阶梯
python experiments.py --only rollout     # 只跑 rollout 长度扫描
python experiments.py --only leaf_info   # 只跑叶子值信噪比测量
```

实验结果默认写到 `site/data.json`。想分段跑、互不覆盖时用 `--out` 写分片，
最后统一合并：

```bash
python experiments.py --only ladder  --out data_parts/_part_ladder.json
python experiments.py --only rollout --out data_parts/_part_rollout.json
python build_site.py                    # 合并全部分片 + 内联 + 注入版本信息
```

### 3. 构建网站

```bash
python build_site.py            # 合并数据 + 内联进 HTML + 注入版本信息
python build_site.py --bump 1.3 # 同时把版本号升到 1.3
```

`build_site.py` 做三件事：合并 `data_parts/` 的实验分片 → `site/data.json`；
把数据内联进 `site/index.html`（让 `file://` 双击打开也能工作）；
把版本号、构建时间、提交号注入页脚的版本区块。

### 4. 看网站

直接用浏览器**双击打开 `site/index.html`** 即可——Chart.js 已本地引入，
实验数据也以一份内联副本嵌在页面里（`file://` 下 fetch 会被跨域策略拦掉，
所以做了兜底）。部署到服务器时则优先读 `site/data.json`。

### 5. 跑跨语言一致性测试

```bash
python parity_gen.py     # 生成测试数据（8 个局面 + 搜索结果）
node parity_test.mjs     # 两边逐位对比
```

这一步不能省。历史上出现过三个"只有 JS 版有"的 bug：
evaluate 把颜色写死、提子条件写错、rollout 叶子打分与 Python 不一致。
它们都不报错，只是让网站上的棋下得又臭又偏——
**而实验数据是 Python 跑的**，两边不一致就意味着"网站能玩"和"数据可信"是两件事。

旧版 parity 测试用了一份 evaluate 的本地副本做检查，
所以这类 bug 永远抓不到（副本永远是"对"的）。现在直接对比真实实现。

### 6. 跑网站冒烟测试

```bash
node smoke_test.mjs            # 在线模式：数据来自 data.json
node smoke_test.mjs --offline  # 离线模式：数据来自页面内联副本
node motion_test.mjs           # 动效系统
node motion_safe.mjs          # 动效降级（禁用 JS / GSAP 加载失败）
```

用 DOM 桩把 `app.js` 完整跑一遍，验证数据能正确渲染成文字与图表。

### 7. 跑浏览器端到端测试

```bash
# 先起服务器
cd site && python -m http.server 8765 --bind 127.0.0.1

# 另开一个终端
npm install playwright --no-save
node e2e_test.mjs              # HEADED=1 node e2e_test.mjs 可以看着它点
```

用 Playwright 驱动真实 Edge 打开页面，**实际点一次棋盘**，验证：
遮罩层不拦截点击、人能落子、AI 会应手、回合交回、悔棋与重开正常、无 JS 异常。

这一步不是走过场——开发过程中真的有两个 bug 只有它能抓到：
CSS 的 `display` 覆盖了 HTML `hidden` 属性（棋盘点不动），
以及 `const` 变量在循环里被重新赋值（AI 从来不出手）。
两者都不会让页面报错，静态检查全部通过，只有真点一次才发现得了。

**验证测试本身有效**：把这两个修复回滚，端到端测试会精确报出 7 项失败，
症状与用户实际看到的完全一致。

---

## 每周四的发布流程

网站托管在 GitHub Pages，**网址保持不变**，每次只更新内容。


---

## 目录补充

```
├── data_parts/     分段实验的原始输出（合并进 site/data.json 的来源）
├── logs/           每次实验的运行日志
└── smoke_test.mjs  网站逻辑冒烟测试
```

---

## 实验口径（任何数字脱离口径就没有意义）

| 项目 | 取值 |
|---|---|
| 棋盘 | 9×9（非标准 19 路） |
| 贴目 | komi = 7.5，白方 |
| 终局 | 剩余空点 ≤ 2 时双方各停一手 |
| 计分 | 区域法：棋子数 + 被完全围住的空点；不做死活判定 |
| 基线 | 贪心引擎（单步评估、无搜索）与纯随机引擎 |
| 算力 | 每次决策的 MCTS 模拟次数 |
| 先后手 | 黑白各半，消除贴目带来的系统偏差 |
| rollout | 主实验 30 步；叶子评估对照实验 120 步（原因见下） |

### 为什么叶子评估对照实验要用 rollout=120

当 rollout 很短（30 步）时，随机走子几乎不可能走到双方连续停手的终局，
于是「终局计分」会退化成启发式评估——**两种策略变成同一件事，测不出任何差异**。
只有 rollout 足够长时，这个对照才成立。

---

## 开发中踩过的坑

三个真实的 bug，都是「不崩溃、只是静默变弱」类型（详见 `研究地图.md` 4.1 节）：

1. **局面分析缓存未失效** → 落子后仍用旧棋盘信息做合法性判断，引擎偶尔输出非法着法
2. **评估函数把黑白写死** → 黑方视角整体反转，表现为「MCTS 执黑必败、执白必胜」
3. **搜索在浅层横向扩散** → PUCT 探索项在未访问子节点上偏大，搜索深度恒为 8 层不随算力增长

结论：AI 系统的 bug 往往表现为「能跑，但很笨」。所以单元测试必须验证**行为性质**
（对称性、深度增长、算力集中度），而不只是「没抛异常」。

---

## 参考资料

- Silver et al. (2016) *Mastering the game of Go with deep neural networks and tree search.* Nature.
- Silver et al. (2017) *Mastering the game of Go without human knowledge.* Nature.
- Silver et al. (2017) *Mastering chess and shogi by self-play...* arXiv:1712.01815.
- Schrittwieser et al. (2020) *Mastering Atari, Chess, Shogi and Go with a general RL algorithm.* Nature.
- Kocsis & Szepesvári (2006) *Bandit based Monte-Carlo Planning.* ECML.
- Sutton & Barto (2018) *Reinforcement Learning: An Introduction.* 2nd ed.
- Wu, D. J. *KataGo* — 开源围棋引擎

完整列表见网站「参考资料」板块。
