# 实验复现与数据核验

本文说明如何从仓库中的实验脚本重建网站数据。实验计算量较大；完整重跑可能需要数小时，建议先阅读每个脚本顶部的实验口径和参数，再按需运行。

## 环境

- Python 3.11+。历史记录数据由 Python 3.13 运行；GitHub Actions 手动复现实验固定使用 Python 3.11。两者的运行环境会分别写入新结果的 `run_metadata`，比较结果时应保留这一差异。
- 项目主要实验代码使用 Python 标准库；PDF 报告构建另需 `reportlab` 与 `markdown`
- 不需要下载职业棋谱或外部模型权重

## 实验入口

从仓库根目录执行：

```bash
# 主实验：基线胜率、算力阶梯、叶子评估与搜索分布等
python experiments.py

# 神经网络两组独立实验
python experiment_policy.py
python experiment_value.py

# 特征级信噪比分析
python experiment_feature_snr.py

# 汇总 data_parts、内联网站数据并同步 docs/
python build_site.py

# 检查数据分片、发布数据、战绩和技术报告是否一致
python validate_results.py
```

`experiments.py` 写入主数据；策略网络、价值网络和特征 SNR 脚本会将结果写入 `data_parts/`，并保留原始日志到 `logs/`。最后运行 `build_site.py`，按现有分片合并顺序更新根目录 `data.json`、`site/data.json` 和页面内联数据。不要手工编辑生成后的 `site/data.json`。

## 当前数据记录的关键配置

| 实验 | 配置 / 采样规模 | 随机种子入口 |
|---|---|---|
| 主胜率 | 9×9、komi 7.5、MCTS 200 模拟；贪心 12 局、随机 6 局 | `experiments.py` 中 `experiment_win_rate` 默认 seed=2026；随机对照显式 seed=2027 |
| CNN 策略先验 | 12 局自对弈、每局最多 24 个快照、标签搜索 80 模拟、40 模拟对照、留出 2 局 | `collect_policy_samples` 默认 base_seed=3000 |
| CNN 价值网络 | 8 局自对弈、每局最多 16 个快照、40 模拟、留出 1 局 | `collect_value_samples` 默认 base_seed=6000 |
| 特征级 SNR | 40 条独立随机自对弈轨迹（每条最多 300 手）各抽取 1 个局面；每局面 8 条 rollout 轨迹、重复测量 | `experiment_feature_snr.py` 中各采样函数的 seed 默认值；总配置写入 `data_parts/_part_featuresnr.json` |

以上种子是脚本中的默认/显式种子入口。历史数据文件没有为每个子实验单独序列化完整 seed manifest，因此不能仅凭历史 `data.json` 证明每个随机流。新运行会写入 `run_metadata`，记录 UTC 时间、Git commit、完整 Python 版本、解释器实现、平台信息、参数和 seed manifest；策略网络、价值网络也会在各自 config 中保留关键随机种子。历史结果不会被追溯补写种子，避免把当前默认值误当成历史真实运行配置。

## GitHub Actions 手动复现实验

仓库提供两项手动工作流，适合在不占用本地设备的情况下重跑当前版本实验：

- [CNN 策略与价值网络](https://github.com/dkekrfn/go-research/actions/workflows/run-cnn-experiments.yml)：选择 `policy`、`value` 或 `both`。默认运行两项，依次执行策略网络和价值网络实验。
- [特征级 SNR](https://github.com/dkekrfn/go-research/actions/workflows/run-feature-snr.yml)：默认使用 40 个独立轨迹局面和种子 `20261217`。

工作流均从触发时的仓库提交运行，并将 JSON 结果作为 GitHub Actions artifact 保存 30 天。CNN 工作流上传两个数据分片和原始日志；SNR 工作流上传单个结果 JSON。

**注意：** artifact 不会自动覆盖仓库中的历史数据，也不会自动更新网站或技术报告。下载结果后，应先核对其中的 `run_metadata`、配置、样本量和完成局数，再有选择地更新 `data_parts/`，运行 `python build_site.py` 与 `python validate_results.py`，并人工审阅报告中的解释和局限。历史结果应保留版本说明，不要静默替换。


## 2026-12-31 最新补充重跑记录

以下两次手动工作流已成功完成，运行均基于提交 `3be3ef5ce5a9c5cb5b4929f9382fc38fc0ca7101`，使用 CPython 3.11.18：

- [CNN Policy / Value 工作流](https://github.com/dkekrfn/go-research/actions/runs/52898681762)：策略网络与价值网络均完成，上传两个 JSON 数据分片及原始日志。
- [特征级 SNR 工作流](https://github.com/dkekrfn/go-research/actions/runs/52898705118)：完成 40 条独立轨迹采样与 rollout 长度扫描，上传结果 JSON。

这两份 artifact 是 2026-12-31 的新实验记录，保留至 2027-01-30。技术报告的 4.8 节已记录本轮配置、结果和解释边界。

**发布状态（2026-12-31 更新）：** 两份 artifact 已完成核对，并已替换 `data_parts/_part_policy_prior.json`、`data_parts/_part_value_net.json` 与 `data_parts/_part_featuresnr.json` 中对应的历史分片；`build_site.py` 已重新生成 `data.json`、`site/data.json`、内联页面数据及 `docs/`。发布数据提交：`0bb6d518a5e9a2f49802e86f8397d90dcf3c7322`。`validate_results.py` 在构建流程中通过。后续复现实验仍应保留新的 artifact 和旧分片来源说明，不要把不同采样口径的数据拼成连续趋势。


## 如何判断是不是同一份数据

- 页面底部的 data fingerprint 是合并后 JSON 内容的 SHA-256 短指纹。
- `data.json` 与 `site/data.json` 应完全一致。
- `data_parts/*.json` 是实验分片来源；构建脚本会把它们合并到发布数据。
- 新实验的 `run_metadata` 用于追踪运行环境和随机种子；它不能替代固定代码版本、输入数据和运行参数，也不能证明实验本身无偏。
- `python validate_results.py` 会检查数据文件一致性、分片是否已合并、胜率是否与胜局/总局数吻合，以及技术报告中的关键结果是否同步。
- 该检查只验证数据链条和文档一致性，不会重新跑对局，也不证明实验方法没有偏差。

## 单元测试与网站发布

```bash
python -m unittest test_go_board test_mcts_correctness test_cnn -v
node --input-type=module --check < site/go.js
node --input-type=module --check < site/app.js
node --check e2e_test.mjs
```

GitHub Actions 的 CI 会执行单元测试、JavaScript 语法检查和数据一致性检查。GitHub Pages 发布会从 `site/` 构建；技术报告 HTML/PDF 由 `TECHNICAL_REPORT.md` 自动生成。

## 研究边界

本项目使用 9×9 棋盘、区域法近似计分和有限局数的弱基线对照。复现相同代码和参数，只能重现本项目的实验口径；不能据此宣称复现 AlphaGo/AlphaZero，也不能把这些结果外推为标准 19×19 围棋棋力。
