# NOTICE · 来源与许可证说明

本模块的比赛引擎行为规格与配置结构参考了以下上游项目，其 MIT 许可证声明与版权信息保留在 [LICENSE](./LICENSE) 中：

- FlandreSatori/astrbot_plugin_horserace — https://github.com/FlandreSatori/astrbot_plugin_horserace
- 上游 Cvandia/astrbot_plugin_horserace（Copyright (c) 2021 decade）

参考并复现的行为/结构包括：

- 前 12 回合可触发普通随机事件、之后进入冲刺阶段（`max_rounds = 12`）；
- 每匹有效马每回合 15% 的事件触发率（`event_rate = 150‰`）；
- 强事件仅 5% 保持原强度（`rare_percent = 5`）；
- 死亡效果保留概率 85%（`death_percent = 85`）；
- 同回合冲线者并列并占用名次位的排名方式；
- 死亡/离场马不获得名次、只剩一匹有效马时提前结束；
- 赛道长度 20、基础前进 1～3 的默认数值结构。

`events.json` 中的事件文案为本项目原创，未直接复制上游事件包文本；但事件池的字段结构与概率语义沿用上游设计，因此按上游要求一并保留 MIT 声明。

本模块是面向 AuraBot 模块 API 3 的独立 ES Module 实现，未使用 AstrBot 的 Python 接口；五马认领流程、Bot 选马、虚拟玩家分配与「用户 vs Bot 名次比较」均为新增设计。

`aurabot` 由 AuraBot 宿主在运行时提供，本仓库不打包该 SDK；仅运行测试时用 `test/schema-shim.mjs` 提供最小 Schema 兼容层，该文件为本项目原创，未复制 AuraBot SDK 代码。AuraBot 项目地址：https://github.com/aureth-labs/dsh-aurabot-qq （MIT，Copyright (c) 2026 Aurabot contributors）。
