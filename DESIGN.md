# 系统自学插件 dsh-study · 设计 v5

> 状态：**方案定稿（2026-12-04），代码未开工。**
> 本文件取代 v1 设计。仓库里现有的 `dsh-study/` 是 v1 的早期代码，与新方案不兼容，**定稿后整体重写**，只保留两样东西：文件原子写、依赖关系校验的思路。

---

## 0. 一句话

**一个挂在 DSH 里的学习台账 + 随堂助教**：不排课、不打卡、不打分，只做四件事——记住你卡在哪、陪你讲一遍、替你留底片、让你看得见自己走过哪。

它和"聊天老师"的区别：聊天老师不记得上周你错在哪；这个插件替你管**顺序、检验、遗忘、出处**，以及**中断之后怎么接上**。

---

## 1. 三条设计前提

来自真实使用场景，不是产品偏好：

1. **不是给一个人用的**。别人可能用它学作曲、汉语言文学、科目一。所以插件里不许有"学科味"的结构假设，只抽象"一次学习长什么样"。
2. **节奏必须自由**。使用者可能连学几天，也可能出差、期末、兴致消退，一停几周。任何把计划钉死在日历上的设计都会立刻失效。
3. **兴趣优先于纪律**。这是学"感兴趣或必要的知识"，不是上课。一切让它显得像学校的东西都要砍掉。

---

## 2. 五条不变量

1. **不排程**：没有"应该"，只有"可以"。插件从不判断你今天该不该学、学够没有。
2. **进度是存量**：显示"掌握了什么"，不显示"落后几天"。中断不扣分。
3. **单次自适应**：每次开口说一句"今天 20 分钟"，它按这个裁；不说就按上次实际用时估。
4. **断点可续**：永远从上次停下的那一句接上，不重讲已过的。
5. **回来先体检，再续学**：断得久了先花三分钟抽查，按结果决定从哪接，而不是假装你还站在原地。

---

## 3. 三种学习姿态

同一个人对不同的东西，认真程度不同。插件承认这一点，用"姿态"表示，而不是用"课"和"随便看看"两个产品。

| | **探 explore** | **建 build** | **冲 sprint** |
|---|---|---|---|
| 场景 | 突然好奇天文学某个点 | 逻辑学、作曲、材料学 | 两周过一遍机器学习 |
| 起手要什么 | 一个问题 | 目标 + 学会的证据 + 材料 | 可封闭的大纲 + 截止点 |
| 结构 | 1–3 个松散单元，或没有课纲 | 完整单元树 | 冻结的大纲条目清单 |
| 什么算学完 | **便签写完 + 讲通**（便签见 §8） | 讲通 + 产出物 | 讲通 + 覆盖全部条目 + 综合检验 |
| 进度显示 | 无 | 存量计数 | 覆盖率百分比 |
| 怎么结束 | 便签落定即毕业 | 无终点，随时停 | 到截止日结算 |

### 3.1 姿态怎么产生

不问"你要探还是建"，问三句人话，**推断后确认**：

1. 你想学到什么程度？（能跟人聊 → 探；能独立做出来 → 建；要在 X 天内能用 → 冲）
2. 手头有什么材料？几周内大概能投入多少时间？
3. 有没有一个你想做出来的东西？

推断完只说一句："我理解成『建』——长期学、要有产出，对吗？"对就开，不对让他选。

### 3.2 升降格

- **升格**（探 → 建）：一条命令。笔记、便签、卡片、讲解记录全部带过去，按新目标重生成单元树。
- **降格/归档**（建 → archived）：东西一件不丢，不再出现在主看板。
- 学上瘾和学到一半放弃，都是正常路径，不该有摩擦。

---

## 4. 单元

课纲的基本单位。**宁可拆成两个单元，也不做一个混合体**——因为"能切"是"今天只有 20 分钟"的前提。

| 字段 | 说明 |
|---|---|
| `id` | 稳定短 id（m01、a03） |
| `title` | 标题 |
| `kind` | **自由标签**。核心词表：讲 learn / 读 read / 练 drill / 记 memorize / 做 make。可自定义（"临摹""刷卷""复盘"） |
| `minutes` | 10–60，默认 25 |
| `dependsOn` | 前置单元 id |
| `concepts` | 这个概念清单同时是**便签覆盖度检查**和**知识图谱节点**的来源 |
| `criteria` | 一句话：**这个单元怎么算过** |
| `hasOutput` | 是否有产出物（落到 `portfolio/`） |
| `materials` | 关联的材料 id |

`kind` 只影响两件事：默认的检验手段（§6），以及它是否进"读"类的渲染。插件不认学科，只认这两件事。

**课纲完整度**由姿态决定：

| 姿态 | 规则 |
|---|---|
| 探 | 不生成课纲 |
| 建 | 范围小、能一眼扫完 → 一次列全；范围大或会生长 → 骨架 + 边学边长（**默认这个**） |
| 冲 | 必须一次列全并**冻结**，否则百分比没有意义 |

---

## 5. 一次学习长什么样

```
看板（三段：上次停在哪 / 现在可以做什么 / 别处还有什么）
  ↓ 你挑一个
开节（带今天的可用时长）
  ↓
讲一段（10–15 分钟）→ 检验（按 §6 调度）→ 再讲一段……
  ↓ 板块或有产出单元收尾时
便签 / 板块复盘 / 产出物
  ↓
收尾：写游标（停在哪个单元第几步、你原话卡在哪）、发复习卡、记轨迹
```

技能 `self-study` 负责这个顺序：任何会话、任何模型进来，动作都一致。

### 5.1 起点决定骨架从哪来（v0.6.2 技能层）

第一次碰到一个科目，先问一句「你手头有什么——大纲、书或课、以前学过、题目？」，答案决定骨架的来源，也决定 agent 不许动什么：

| 起点 | 骨架来自 | 硬约束 |
|---|---|---|
| 有大纲 | 用户的大纲，逐条拆单元 | 不改顺序、不加单元、不合并，要动先问 |
| 有资料、没大纲 | 资料的目录或章标题 | 单元标题对齐章节；没有目录要说明是推测 |
| 学过但忘了 | 先体检（有单元）或口头三问写 `baseline` | 不当零基础，也不当已会；只排缺的那几块 |
| 只有题目 | 题目反推的考点 | 题目记为 `kind:'other'` 的材料，说明可能不全 |
| 什么都没有 | 通用路径 | 明说「这是通用路径，不是你材料里的」 |

权威顺序：**用户的大纲 > 用户的资料与题目 > agent 的建议**；冲突时问一句，不静默取舍。提案里必须带一句骨架出处（「按你的大纲拆的 / 按《X》的目录排的 / 按你这些题反推的 / 通用路径」）。

另一个硬约束：某单元没有挂材料、学科也没记材料时，开讲前必须说明「这块没有材料可对照，以下来自模型知识，建议你核对」——不假装有出处。

---

## 6. 检验调度

**判据是"这个单元怎么算过"，检验是手段，按当时情况挑**——不是逢学必考。

| 情况 | 用什么 | 花多久 |
|---|---|---|
| 概念干净、能出成一道题、且最近没连着出题 | 1–2 道轻题 | 2 分钟 |
| 边界模糊、没有标准答案、出成题会死板 | 讲给我听（§7） | 5–8 分钟 |
| 已经连着出了两轮题 | **强制换**成讲或聊 | — |
| 一个板块/章节收尾 | 聊：复盘 + 串联 + 迁移（§7） | 10 分钟 |
| `make` 类单元 | 做 + 按 `criteria` 批改 | 视单元 |
| 距上次 > `checkupAfterDays` | 体检：3–5 道跨前两单元的抽样题 | 3 分钟 |

体检结果三档处置：

| 结果 | 动作 |
|---|---|
| 基本全对 | 原位置续学，落下的卡并入今天 |
| 对一半 | 退一个单元，只重讲要点（10 分钟），再续 |
| 大多错 | 退到最近一个单元起点重学；**旧笔记、便签、产出全部保留**，不清零 |

---

## 7. 讲给我听，和聊

### 7.1 讲给我听（费曼）

**动作**：合上材料 → "讲给我听" → 你讲 3–8 句。

**它的反应**必须落在三类之内，追问**最多 3 次**，不许"为什么？再想想？"式空追问：

1. 指出**没解释的词**——"你用了『辖域』，但我不知道它指什么"
2. 指出**跳步**——"从 A 到 B 中间那步呢"
3. 给一个**反例**——"那这种情况它就不成立了吧"

讲通了，它用自己的话复述一遍确认："我听到的是……对吗？"

**听众档位**（默认外行，可切）：外行 / 半懂 / **故意误解**（故意理解错，看你会不会纠正——最能照出"其实没讲清"）。

**版本化**：每次讲解存成 `explain/<unit>/v1.md`、`v2.md`。三个月后回看第一版，进步看得见。

### 7.2 聊（板块复盘）

板块收尾时不出题，做四件事，**可以不追问**：

1. **重述脉络**：它讲这一板块的三五个节点，你补漏、纠正。
2. **找连接**：连到你已经会的，或别的学科的（"这和你材料学里的实验者效应是不是一回事"）。
3. **挑一点深聊**：这板块里你觉得最反直觉或最有意思的是什么，从这里展开。
4. **留一个开放问题**：不要求现在回答，挂着。

存 `review/<板块>.md`（脉络 + 连接 + 开放问题）。

---

## 8. 便签

**形态轻，内容全**：它是这一块知识点的底片，不是摘要。

```
# 恒星的一生 · 便签

定位：一颗恒星从诞生到终局，取决于它的质量。

要点（每条一行，用自己的话，覆盖全部关键知识）
- 主序星：靠氢核聚变撑住引力，寿命由质量决定
- 红巨星：核心氢耗尽后外壳膨胀
- 白矮星 / 中子星 / 黑洞：终局由初始质量分档
- 超新星：大质量恒星坍缩时的爆发，是重元素的来源

什么时候想起它：看到"铁是最稳定的核"这种说法时

还没搞懂：为什么质量越大寿命反而越短
```

三条规则：

1. **覆盖度可查**：对着单元的 `concepts` 清单，列出便签里没出现的——不是打分，是提醒"你还漏了『钱德拉塞卡极限』"。漏了可以补，也可以明确写"这条暂时跳过"。
2. **每条必须是你自己的话**，抄原文没有回忆价值。
3. **一条要点超过一行半就拆成两条**。

三姿态通用，探默认必留，建和冲可选。

---

## 9. 节奏自由

- **没有日历、没有排程、没有提醒、没有连续天数**。
- **单次时长**：不设默认，每次开节由你当场给（5–120 分钟）——"今天只有 15 分钟"就用 15 分钟裁；你不说数字，它就不开节。
- **复习节流**：到期卡只挑 `clamp(round(minutes / 1.2), 3, 12)` 张进 `today`，排序依据 = 被后续单元的依赖度 × 遗忘风险。其余进 `backlog`，**等你重新打开相关单元时随讲随考**，不逼你先清库存。看板只报"今天这 5 张"，绝不报"你有 213 张到期"。
- **游标**：每节收尾写 `resume.json`——停在哪个单元、第几步、**你原话卡在哪一句**。下次开口先读它。
- **体检阈值** `checkupAfterDays` 学科级可配，默认 7。

---

## 10. 进度显示

| 姿态 | 给什么 | 绝不给什么 |
|---|---|---|
| 探 | 无进度；便签数量作为副产品 | 百分比、里程碑催促 |
| 建 | 存量：`已过 6 个单元 · 掌握 23 个概念 · 3 件产出` | 百分比 |
| 冲 | 覆盖率 = 已覆盖大纲条目 / 总条目，标注"这是覆盖率，不是掌握度" | 假精确到小数 |

**默认一个百分比都不出现。** 用户主动问"我学到哪了"，才给一句**定性位置**：

> 你能独立证 m01–m05 的题，m06 还卡在归谬法的假设消去。

百分比只在冲刺模式里活着，因为只有那里的分母是封闭的。

---

## 11. 学习轨迹与知识图谱

两样都从已有产物**自动长出来**，不许手工维护。

### 11.1 轨迹

`journal.jsonl` 只追加，每次动作一行：

```jsonl
{"at":"2026-12-04T21:10","subject":"logic","unit":"m03","event":"讲","version":1,"verdict":"没讲通：没说清 p→q 何时为真"}
{"at":"2026-12-05T20:40","subject":"logic","unit":"m03","event":"讲","version":2,"verdict":"讲通"}
{"at":"2026-12-05T20:58","subject":"astro","unit":"a01","event":"便签","file":"note.md"}
```

三种看法：**今天**（做了哪几件事）、**这段时间**（一周碰过哪些学科，哪里断了——断就断，不标红）、**里程碑**（第一次独立讲通一整节、第一件产出、第一个毕业的探学科）。里程碑**只进台账，不发奖章、不弹祝贺**。

### 11.2 图谱

节点 = 概念（来自单元 `concepts`、便签要点、跨学科连接），容器 = 单元。

```
graph LR
  条件句[条件句]:::solid
  真值表[真值表]:::solid
  有效性[有效性]:::met
  范式[范式]:::unseen
  条件句 --- 真值表
  条件句 --- 有效性
  条件句 -. 悖论 .- 说谎者[说谎者悖论]:::shaky
  classDef solid fill:#2d6a4f,color:#fff
  classDef met fill:#95d5b2
  classDef unseen fill:#eee,stroke-dasharray:4
  classDef shaky fill:#f4a261
```

| 状态 | 含义 |
|---|---|
| `solid` 实心 | 讲通过一次 |
| `met` 浅色 | 学过但没讲通 |
| `unseen` 虚线灰 | 单元里列了但还没碰 |
| `shaky` 橙色 | 存疑：复习失败或讲不通，等重讲 |

输出：终端树状文本 / Mermaid（贴哪都能渲染）/ 自包含 HTML（可选加分项）。

**防蜘蛛网**：默认只展开当前学科；节点上限 80，超了先砍 `unseen`；跨学科连接单独一层，不混进主图。

---

## 12. 工具面（7 个）

| 工具 | 动作 | 职责 |
|---|---|---|
| `study_curriculum` | `scaffold` / `upsert` / `validate` / `show` / `promote` / `archive` | 建学科（含姿态三问）、写单元树、校验、打印、升格归档 |
| `study_status` | `overview` / `subject` / `reviews` / `trail` | 三段式看板；按姿态给不同仪表；**看前面** |
| `study_session` | `open` / `note` / `explain` / `chat` / `close` | 开节（带当日时长）、记原话、讲给我听、板块复盘、收尾写游标 |
| `study_quiz` | `ask` / `grade` / `checkup` | 只服务于练、记、体检、冲刺；连出两轮自动拒 |
| `study_review` | `due` / `submit` / `skip` | 今日卡（按时间浮动）、backlog 注入、讲一遍为主抽认为辅 |
| `study_materials` | `add` / `cite` / `touch` | 登记材料、标读到哪、标时效（法规 6 个月 / 教材 5 年 / 论文不限） |
| `study_map` | `graph` / `trail` / `export` | **看后面**：图谱、轨迹、导出 |

入口靠技能 `self-study` 路由（"我想学天文学"→ 三问定姿态；"继续"→ 从游标接；"今天 15 分钟"→ 裁小；"考考我"→ 抽考；"我学到哪了"→ 定性位置）。

---

## 13. 数据结构

```
~/.dsh/study/
  index.json                 # 学科列表：姿态、状态(active|paused|archived)、上次触碰
  journal.jsonl              # 只追加的行动台账
  export.md                  # 一键导出的可读台账
  subjects/<id>/
    subject.json             # 姿态、判据、语气、体检阈值、目标、材料起点（单次时长不存默认值）
    units.json               # 单元树（§4 字段）
    units/<unit>.md          # 讲解稿 + 我的原话 + 练习 + 产出说明
    resume.json              # 游标：单元、步骤、卡在哪一句
    cards.json               # 复习卡：due / today / backlog
    note.md                  # 便签（探模式必留，其余可选）
    explain/<unit>/vN.md     # 讲解版本
    review/<板块>.md         # 板块复盘笔记
    portfolio/               # 产出物（小曲、赏析、分析稿）
    knowledge.json           # 图谱缓存（派生，可随时重建）
```

删掉的东西：任何日期网格、任何"第几天"、任何完成百分比（除冲刺模式）。

---

## 14. 反向约束与边界

**四条反学校感的硬约束**：

1. 不出现分数、错误率、排名。错误只进"待重讲"清单，不进台账。
2. 同一天不连着出两轮题，除非用户主动要。
3. 用户说"今天只想听"——就只讲，记录照写，**不算欠账**。
4. 复习可以"跳过，下次再说"，不追问理由，不计入任何指标。

**明确不做**：排程、日历、提醒、打卡、连续天数、排行榜、进度百分比（冲刺除外）、到期队列总清缴、云同步、多用户、AI 代做产出。

---

## 15. 实施顺序

| 阶段 | 内容 | 验收门 |
|---|---|---|
| **1 骨架** | 数据层 + `study_curriculum` + `study_status` | 建一个学科、写单元树、看板三段正确输出；中断后重读一致 |
| **2 闭环** | `study_session` / `study_quiz` / `study_review` + `self-study` 技能 | 用逻辑学连续学三节，讲、题、卡、游标全部落盘，中断一周后能续 |
| **3 回看** | `journal` + `study_map` + 导出 | 图谱从已有数据自动生成；轨迹不评价中断 |
| **4 可选** | 侧栏"今日自学"卡片（Web slot，需先确认 slot 名） | 不阻塞前三阶段 |

---

## 16. 遗留风险

1. **费曼追问的质量取决于模型能不能真的发现你话里的漏洞**。三类约束写进技能，防止退化成"再想想"；实现后要拿真学科试。
2. **探模式若不落便签，几个月后可能连"我学过"都想不起来**。默认留一张极短的便签，不强制、不检查。
3. **图谱在学科变多后会变蜘蛛网**。靠节点上限与分层隔离控制，不做"全局宇宙图"。

---

## 17. 语言（v0.6.0）

**一句话**：装上能选中文还是英文，之后随时能改；用户自己说的话、贴的资料、起的标题永远保持原样。

### 17.1 值域与优先级

| 值 | 含义 |
|---|---|
| `zh` | 中文（默认） |
| `en` | 英文 |

不写布尔、不写 `auto`。布尔让第三个语言无位置；`auto` 会在系统切语言时把用户选好的语言悄悄改掉，而"系统语言"和"我想用哪种语言学"是两件事。

**取词优先级（高到低）**：`settings.json` 的 `language` → Config 里的 `language`（安装时的初始值）→ `zh`。

冲突时以 `settings.json` 为准。理由：设置页改过一次之后，profile 里的旧值不该把它回滚回去；Config 只在第一次运行时说话。

### 17.2 存储：数据根下 `settings.json`

```json
{ "schemaVersion": 1, "language": "zh", "updatedAt": "2026-12-04T00:00:00.000Z", "rev": 3 }
```

- **独立 `schemaVersion: 1`**，不复用学习数据的 `SCHEMA_VERSION = 2`。理由：语言是偏好，学习数据是内容；偏好坏了不该触发内容迁移，内容升级也不该逼偏好换版。
- **不进 `index.json` / `subject.json`**。语言是全局一份，两个学科不该各说一种语言。
- **写**：走 `lib/lock.js` + `lib/atomic.js`，带 `rev` 号。**不写 journal**。理由：语言不是学习行动，进了台账就污染"轨迹"。
- **坏文件**：读路径回退到 Config / `zh` 并附一条 warning；写路径抛 `STUDY_E_CORRUPT_JSON`，不覆盖。理由：一行语言配错不该让人打不开今天的课，但也不能默默盖掉别人的数据。这是对「失败必抛错」的一处**窄化例外**，只作用于 `settings.json` 的读。

### 17.3 入口 (a)：插件详情页里的语言下拉

**先说事实**：DSH 不会照 `export const Config` 自动画表单。`dsh-settings/README.md:39` 原文——表单条目有 `autoGenerate`，默认开，"for clients that build pages from the schema; **no shipped client does so yet**"；四个官方配置页（shell / agent-loop / subagent / web-search）都是各自手写的 companion 客户端。插件管理页只提供三个槽位：`plugins.item`、`plugins.bundle.config`（按 bundle 包名）、`plugins.row.config`（按 `<包名>#<行 id>`）。

**所以入口 (a) 落成**：我们自己注册 `plugins.bundle.config` 槽位（`key: 'dsh-self-study'`），渲染一个 `<select>` 两个选项。`lib/client.js` 已经是 Web 客户端模块，只 `require('react')`，够用。

- 读：`GET /plugins/dsh-self-study/settings` 返回 `{ok, data:{language, source, options:['zh','en']}}`。
- 写：`POST` 同路径，body 只认 `{language}` 一个键，其余一律 400。
- 路由安全沿用卡片那套：同源校验 + `no-store`，失败不 500。
- **POST 这一条未实测**：现有 `lib/card-route.js:104-120` 用的是 `resource` 形态，而 `dsh-host-webserver/README.md` 写明 resource 形态在 HTTP 下只放行 GET/HEAD，其余方法 405 且不读 body。要 POST 得走 `handler` 形态（原生 `req`/`res`）。列为风险 R1，落地第一步先打一发 curl。

**为什么不在 `index.js` 声明 `export const Config`**，三条：

1. **解析不到**。实测：在 `E:\DSHdesign\Plugins\learning\dsh-study` 下 `import.meta.resolve('@deepseek-ai/schemastery')` 直接 `ERR_MODULE_NOT_FOUND`；从 `C:\Users\37685\.dsh\profiles\desktop\node_modules\dsh-plugin-zotero` 才能解析成功。原因是开发形态下 profile 里那个 `dsh-self-study` 是 Junction，Node 按 realpath 解析，跑到仓库路径就找不到。装了 `peerDependencies` 也只在"以 npm 包形态安装"时成立，开发态会先炸。
2. **没必要**。宿主不画表单，声明了也只是一层校验。`dsh-plugin-zotero` 的 README 自己就说："A plugin that declares `Config` validates the row's `config` at activation"——不声明就不校验，`config` 原样到达 `apply`。今天的 `root: 'E:\DSHstudy'` 没有任何 Config 声明也照常工作，就是证据。
3. **不满足热切**。普通 Config 字段改动会重启插件让 `apply` 重建（`configuration.md`：编辑普通字段重启插件，只有 `.volatile()` 原地更新）。语言要"随时改"，重启不是"随时"。

结论：`config.language` 只当**初始默认**，读一次就完事；运行期一切以 `settings.json` 为准。

### 17.4 入口 (b)：一句话切换

**最小改法**：`study_status` 的 `section` 加一个值 `'language'`，再加一个可选参数 `value`。

不新增第八个工具。理由：七个工具名已冻结，`index.js:37-45` 的 `TOOL_NAMES` 是导出常量、测试也在断言七件套；加工具要同时动 `TOOL_NAMES`、`OUTPUT_SCHEMA` 的 `action` 枚举、技能路由和一批测试，而它要做的事只是"改一行偏好"。`study_status` 本来就是"问状态"的入口，语言也是状态。

- 不带 `value`：只读当前语言，不写盘。
- 带 `value`：校验 `zh` / `en`，写盘，用**新语言**回一句话。
- 给别的值：`STUDY_E_INPUT_INVALID`，照旧不写盘。
- 隐性张力：`study_status` 是只读工具，这里会写。收窄成——只有带 `value` 才写；A30 的只读约束本来就只点名 `reviews` / `trail`，语言不属于那两条。写进 SPEC A38 说清。

调用序列：

```
用户：切成英文
agent → study_status { section: "language", value: "en" }
插件 → { text: "Language is now English. Tool output, cards and the skill guide switch from here.",
         data: { language: "en", source: "settings", changed: true } }
agent 之后一律用英文；技能里的示例句也换英文
```

反向对称：`value: "zh"` 回中文。别名表（`中文`/`英文`/`english`/`chinese`/`简体` 之类）由技能层解释成值，工具只认 `zh`/`en`——值域窄，工具就不必懂人话。

### 17.5 首次使用：问一次，答完落盘，不再问

- **技能第一步就问**。`skills/self-study/SKILL.md` 流程第 1 步：先问「English or 中文?」，答完立刻 `study_status {section:'language', value:…}`，再问"这次多久"。
- **用户直接说英文/中文也算回答**。第一句就是 "let's do 20 minutes of logic"，按这句的语言判定，直接落盘，不再回头问。
- **判不出来**（只丢了个学科名）：先按 `zh` 走，第一次收尾前问一次。
- **"问过"的判据**：`settings.json` 里有 `language` 字段。有就不再问，删掉文件才会重新问。

### 17.6 文案层：`lib/i18n.js`

```js
const MESSAGES = {
  'status.overview.title':  { zh: '上次停在哪', en: 'Where you left off' },
  'status.overview.next':   { zh: '现在可以做什么', en: 'What you can do now' },
  'status.overview.elsewhere': { zh: '别处还有什么', en: 'What else is here' },
  // …
};
export function t(key, params, lang)   // lang 省略时按 17.1 的优先级取
export function getLanguage(store)     // 读 settings.json → config → 'zh'
export function setLanguage(store, value) // 校验 + 落盘 + 返回 {changed, rev}
```

- **参数** `{name}` 占位，`t('…', { title })`。不引 ICU、不引复数库：中英都没这个需求，省一个依赖就是省一个装不上的风险。
- **缺失 key**：**回退 `zh` 并附 warning**（不给显式失败）。理由：运行期抛错会把"少翻一句"升级成"工具挂掉"，用户正在学的东西不该被一个漏词打断；但漏词必须能被看见，所以 warning 进工具输出的 `warnings` 数组。另配 key 一致性测试兜底，让回退在真实运行里理论上永不触发。
- **不翻译**：用户原话（`quote` 字段）、学科与单元标题、材料标题、资料引语、导出文件里的用户内容。这些是**内容**不是**界面**，翻了就是改用户原话，撞不变量。
- **全角标点**：英文串里不许出现 `，。；：`，用 lint 式的测试卡住。

### 17.7 影响面

| 面 | 位置 | 中文串量级 | 处理 |
|---|---|---|---|
| 工具描述与参数 `description` | `index.js` | ~103 | 注册期按**启动时**的语言取；运行期不热切（理由见下） |
| 工具输出 `text` / `next` / `warnings` | `lib/*.js` 全程 | ~500 | 全部 `t()` |
| 错误 `message` / `suggestion` | `lib/schema.js` 70 + 各 lib | ~150 | `t()`；**错误码不动** |
| 看板 | `lib/status.js` 60、`lib/render.js` 23 | ~83 | `t()` |
| 课纲 | `lib/curriculum.js` 128 | ~128 | `t()` |
| 轨迹与图谱 | `lib/map.js` 83 | ~83 | `t()` |
| 卡片 | `lib/client.js` 19、`lib/card-data.js` 1 | ~20 | 服务端下发 `strings` + 本地 en 表 |
| 技能文件 | `skills/self-study/SKILL.md` | 全文 | 中英对照（17.8） |
| locale meta | `locale/zh.json`、`locale/en.json` | 2 | 不动。这是 Host 显示插件名/描述用的，和运行期语言无关 |

合计约 **820** 条，合并同一句后估 **600–700 个 key**。

**工具描述为什么不热切**：工具在 `apply` 的 `ctx.effect` 里注册，改语言要 dispose 再 register，注册表一动就可能出现重复工具或正在跑的会话认不出工具。取舍是——输出热切（每次调用都重读 settings），工具面板里的描述要等插件重载。写进 README 的已知限制。

### 17.8 技能双语：选「一份中英对照」

比过两条路：

| 方案 | 做法 | 问题 |
|---|---|---|
| A 两个文件按语言注册 | `SKILL.zh.md` / `SKILL.en.md`，切换时 dispose + 重新 `skills.register` | 依赖重注册；注册表变化对进行中的会话不一定可见；还要解决"启动时读一次"之外的时序 |
| **B 一份中英对照** | 一个 `SKILL.md`，每处先中文短句再英文短句 | 文件变长，模型多读一倍 |

**选 B**。理由：不依赖重注册，切换后**技能描述都不用更新**——描述里本来就同时写着两种语言的句子；代价只是 token。A 的收益（模型少读一半）换不来一个可能失效的重注册路径。

落地：frontmatter 的 `description` 写「中文一句 / English sentence.」；正文每一步给中英各一句短指令；示例对话按语言各给一组；**第 1 步永远是问语言**。

### 17.9 卡片

- `lib/client.js` 现在有一张硬编码 ZH 表 + `props.t` 兜底。改成 **ZH / EN 两张表**，并优先用服务端下发的 `data.strings`。
- 优先级：`data.strings`（跟着 `settings.json` 走）→ 本地表（按 `data.language` 选表）→ key 本身。本地表只兜底 fetch 失败/超时。
- 刷新：沿用 90 秒轮询 + 窗口聚焦重取；面板 POST 成功后立刻重取一次，用户不用等下一轮。

### 17.10 测试

- **默认 zh 必须全绿且不改断言**：210 例原样跑过。`t()` 在 `zh` 下要逐字复现今天的字符串——抽取时是"搬字符串"，不是"重写字符串"。
- **新增**：
  - key 一致性：两份 locale 键集相同、每条 `{name}` 占位符集合相同（1 例）。
  - `settings.json` 读写 + 优先级（6 例）：缺文件、坏 JSON、Config 有值但 settings 有值、`rev` 冲突。
  - `study_status {section:'language'}`（5 例）：只读、写 `en`、写非法值抛 `INPUT_INVALID`、写盘后 `getLanguage` 变、返回文案用新语言。
  - en 全链路（约 20–25 例）：状态/课纲/会话/复习/图谱各来一发。
  - **en 输出不含中文**（1 例，参数化到几个高频输出）：夹具用纯 ASCII 的学科/单元名，剥掉已知的引语字段后断言 `!/[\u4e00-\u9fff]/`。
  - **豁免只走白名单**：`test/language.test.js` 里的 `PENDING_EN` 键列表，只减不增；发布时为空或 ≤10 条，且 CHANGELOG 点名。白名单外漏一个中文就红。
  - 切换前后同一会话输出语言变化（2 例）。
- 估 **+35–40 例**，总数 245–250。
- 改动文件：新增 `lib/i18n.js`、`lib/settings.js`、`test/i18n.test.js`、`test/language.test.js`；改 `index.js`、`lib/{status,schema,curriculum,session,map,render,quiz,review,materials,explain,skill,client,card-data,card-route}.js`、`skills/self-study/SKILL.md`。

### 17.11 分阶段

| 阶段 | 内容 | 验收 | 估时 |
|---|---|---|---|
| **T13** 地基 | `lib/i18n.js` + `lib/settings.js` + 优先级 + `t()` 回退 | 单测过；zh 下 `t('k')` 与旧字符串逐字相同 | 0.5 d |
| **T14** 主干文案 | `index.js` 工具描述 + `status` / `session` / `curriculum` | zh 210 例仍全绿 | 1.5 d |
| **T15** 其余 + 错误 | `map` / `quiz` / `review` / `materials` / `explain` / `render` / `schema` 的 message | 错误码一条没变，message 双语言 | 1 d |
| **T16** 入口 | `study_status` 加 `language` + 设置面板 + 卡片双语 | 两入口都能改，改完下一次工具调用即生效 | 1 d |
| **T17** 技能与验收 | `SKILL.md` 中英对照 + 新测试 + 文档 | 245–250 例全绿；en 无中文残留 | 0.5–1 d |

合计 **4.5–5 人日**。

### 17.12 风险

1. **R1 POST 路由没实测**。resource 形态只吃 GET/HEAD，写要换 handler 形态。落地前先 curl 一发验证，否则入口 (a) 退回"只读展示 + 提示对 agent 说一句"。
2. **R2 bundle 槽位的 `key` 没实测**。`config-ledger.ts` 的 `keysOf()` 读注册项的 `options.key`，理论上 `plugins.bundle.config` + `key:'dsh-self-study'` 就能挂到我们这一行；但没在真实 GUI 里跑过。失败则入口 (a) 降级，不阻塞发布。
3. **R3 820 条机械抽取会丢上下文**。同一句在不同场景该有不同译法，硬抽会出"英文读着像翻译腔"。先抽高频（状态/会话/课纲），低频的进 `PENDING_EN` 白名单（只减不增，发布时 ≤10 条并在 CHANGELOG 点名），既不瞎译，也不静默留中文。
4. **R4 工具描述不热切**。用户切了英文，工具面板里还是旧语言。写进 README 已知限制。
5. **R5 全角标点残留**。中文逗号混进英文串最容易被漏，靠 17.10 的 lint 测试卡。

### 17.13 与冻结契约的关系

| 冻结项 | 本次是否动 | 说明 |
|---|---|---|
| 七工具名 | 不动 | `study_status` 只加 `section` 的一个值和一个可选参数 |
| `OUTPUT_SCHEMA` | 不动 | 新增的是 `data` 里的字段，不改 `action` 枚举 |
| 24 个错误码 | 不动 | 缺词回退 + warning，不抛新错；不做新码 |
| A30 只读 | 窄化解释 | 只有带 `value` 才写，`reviews`/`trail` 仍严格只读 |
| 「失败必抛错」 | 一处窄化 | 仅 `settings.json` 的**读**回退 + warning；写仍抛 `CORRUPT_JSON` |

---

## 18. 阶段 5：数据安全、卡片质量、分享（v0.7 计划，2026-12-05 定）

用户裁定：顺序 **B 数据安全 → A 卡片质量 → C 分享**；便签里 `points` 也可以变成卡，但**收尾时问一句**由用户挑；分享报告里的总投入时长**默认不算，生成前问用户**。

三件事都挂在现有七个工具上，**不新增工具**。

### 18.1 B 数据安全

- **备份**：`study_map {action:'backup'}` 把数据根整目录复制到 `<root>/backups/<YYYYMMDD-HHmmss>/`，先写 `.tmp-<时间>` 再 rename，不复制 `backups/` 自身；保留最近 5 份，多出来的按名字删最旧；同一秒重复触发加 `-2` 后缀。返回 `path / fileCount / bytes / kept / dropped`。
- **只读体检**：`study_curriculum {action:'validate', deep:true}` 在现有课纲校验外追加三类检查——`index.json` 与 `subjects/` 目录是否互相缺项、`cards.json` 是否引用了不存在的学科或单元、`journal.jsonl` 的坏行计数。只报告，绝不自动修。
- **迁移纪律**：新增 `lib/migrations.js`，登记 `{file, from, to, migrate}`。载入时 `schemaVersion` 低于当前 → 先自动备份一次 → 逐级升级 → 原子写回；高于当前 → 报 `STUDY_E_SCHEMA_NEWER` 并拒绝写入；迁移中途失败 → 原文件保持不动。
- 新增目录 `backups/`（不进 `index.json`、不算学科）；journal 新增事件 `备份`、`迁移`，两条都是**根级事件**（顶层 `subject` 允许为 null，既有"每条必带 subject"的校验要为此放行）。
- **恢复是手工步骤**：旧根改名备份 → 把快照整份复制成新根 → 把旧根里的 `backups/` 搬回来。**绝不做镜像删除**——镜像复制会连备份和备份之后新写的东西一起删掉。
- 备份在根锁里做，并发写最多等 30 秒；备份不触发 `cleanupStaleTmp`，也不把 `*.tmp` 算进文件数与哈希。
- **迁移入口**：除 `validate`（只报 `schemaOutdated`）和 `backup`（不迁移，v1 也允许备份）外，所有读写动作先过 `ensureSchema`；它裸读版本号（v1 先备份再逐级迁移，高于当前报 `STUDY_E_SCHEMA_NEWER` 且拒绝写入），`show` 也算读写动作。

### 18.2 A 卡片质量

- `cards.json` 的 `source` 取值取并集：既有 `quiz | explain | checkup | manual`，本次新增 `unclear | points`；旧卡与新卡缺省时一律按 `manual` 读（与现行 `lib/schema.js:1108` 的默认值一致，不改历史数据）。`concept: string|null` 旧卡缺失读作 null，不批量重写文件。
- **同一概念不重复成卡**：同学科内 `concept` 归一化（NFKC、trim、合并空白、转小写）后相同，就更新已存在的卡（重置到期、`lapses+1`），不再新建；比较用归一化后的值，写回保留卡片上原来的写法。合并时保留首张卡的问法与答案，另一张的问法写进返回值的 `mergedCards` 供核对。
- **每单元活跃卡上限 6**：只拒绝 `unclear` / `points` 来源的新卡（回一句：这个单元的卡已经 6 张了，先过几张再变卡。）；`quiz` / `explain` 来源不受限，因为它们对应一次真实的失败或讲不通。
- **来源**：`unclear` 自动成卡；`points` 由用户在收尾时挑选，通过 `note.cardFromPoints: [int]` 传入（0 基下标）。收尾时下标指的是**最近一次便签的要点快照**（存在 `resume.notePoints`，最多 20 条，`close` 成功后清空）；下标越界只跳过那一条并说一声，不整单拒绝。
- `study_status {section:'reviews'}` 加来源计数（句式逐字取 `ARCHITECTURE.md` §15.5 的模板，例如"这一批 5 张：没搞懂 2、要点 1。"）。

### 18.3 C 分享

- `study_map {action:'export', subject, share:true, includeTime?:boolean}` 写单文件 `report.html`（内联 CSS、无外部请求、无脚本）。
- **隐私**：分享版不含 `quote`、不含便签要点与 `unclear` 的原文，只给要点数、未懂数、单元树、材料清单，以及最近 20 条轨迹的**事件名**（不含 payload）。
- **时长**：默认不出现；只有 `includeTime:true` 且 agent 已问过用户时才显示"约 N 小时"（按 30 分钟取整）。
- 与 `export.md` 共用冲突检测：别人改过要 `force`。覆盖上一份属于别的学科的报告时，先把旧文件改名成 `report.<旧学科id>.html` 留一份，再写新的，并提示换了学科。
- 无数据结构变更（纯只读派生）。

### 18.4 技能与文档

- `SKILL.md` §6 收尾加一句"这几条要点要不要变成卡"，§2/§4 的复习措辞带来源说明。
- `DETAIL.md` 增加「备份」「分享报告」两小节；`CHANGELOG` 记 v0.7.0。
- 验收条目待 SPEC 补 A45 起；实现顺序仍是 契约 → 代码 → 审查 → 发布检测。

---

## 附录：v1 作废清单

| v1 的东西 | 为什么废 |
|---|---|
| `minutesPerDay` / `daysPerWeek` | 违反"节奏自由" |
| "今天该学 m03" | 隐含"落后" |
| 90–150 分钟单模块 | 无法切成 20 分钟 |
| 逻辑学味的固定课纲骨架 | 学作曲、科目一用不上 |
| 复习队列全量到期 | 断三周回来即劝退 |
| 打卡、进度条、天数 | 惩罚缺席 |
| 以做题为主判据 | 生硬、消磨兴趣 |

---

## 附录二：阶段 1 落地记录（v2.0.0，2026-12-04）

**已交付（工具层面）**

| 工具 | 已实现 | 尚未实现 |
|---|---|---|
| `study_curriculum` | `scaffold` / `upsert` / `validate` / `show` | `promote` / `archive`（返回 `implemented:false`） |
| `study_status` | `overview` / `subject` | `reviews` / `trail` |

阶段 2 的五个工具（`study_session` / `study_quiz` / `study_review` / `study_materials` / `study_map`）已在 `PLANNED_TOOLS` 里冻结名称，但**没有注册**——按 T00 的范围，它们不出现、也不报错。

**落地时确认的实现约束**（与本文§2–§13 相互印证，供阶段 2 沿用）

1. **语气没有默认值**：`scaffold` 不传 `tone` 直接报 `STUDY_E_TONE_UNKNOWN` 并列出可选值——故意的，语气是每个学习项目自己的决定。
2. **单次时长永不落默认**：`subject.json` 里没有 `defaultMinutes`；`minutes` 只是单元估算。开一节课时必须当场说分钟数（阶段 2 的 `MINUTES_REQUIRED`）。
3. **入库文本先过禁词预检，再拿锁**：`title`/`goal`/`baseline`/`evidence[]`/单元标题与要点/材料标题与备注/`reason` 全部在写盘前用**严格规则**检查（`%` 一律不放过，冲刺覆盖率是渲染时算的），命中就零落盘。
4. **探模式不列单元**：`stance=explore` 时传 `units` 会被拒（`STUDY_E_UNITS_LIMIT`），提示"要系统学就升到 build"。
5. **冲模式创建即冻结**：`stance=sprint` 的 `scaffold` 自动写 `frozen:true`；只有冲刺姿态的状态视图会出现百分比（覆盖率）。
6. **未知参数直接报错**：宿主不执行工具的 `parameters` 校验，所以插件自己对顶层键做白名单，拼错的参数不会被静默忽略。
7. **纯补建免确认**：只缺文件、内容没变时，`scaffold` 补齐并记一条 `升格`（payload 带 `files`）；任何字段/单元/材料的改动都要 `confirmed:true`。
8. **台账只追加**：`journal.jsonl` 永不重写、永不删行；坏行跳过并继续可读。

**质量证据**

- 自动化测试 85 例全过（崩溃恢复、并发 CAS、路径穿越、损坏文件字节不变、禁词零落盘、锁接管）；QA 独立自写用例 182 例全过。
- 规格评审 → 方案确认 → 实现 → 代码审查两轮 → QA 验收两轮，全部工件在 `team/2026-12-04-051201/`（`SPEC.md`、`ARCHITECTURE.md`、`REVIEW.md`、`CODE-REVIEW.md`、`CODE-REVIEW-2.md`、`QA-REPORT.md`）。
- 数据根默认 `~/.dsh/study`；本机已按用户要求迁到 **`E:\DSHstudy`**（profile 的 `cordis.patch.yml` 里加 `- id: study / config: root: 'E:\DSHstudy'` 覆盖，改完 reload 一次生效）。验收结束时该目录为空。

**安装与生效**

- 包：`E:\DSHdesign\Plugins\learning\dsh-study`，v2.0.0；profile 里是 Junction，改源码即改安装副本。
- **改代码后必须重载**（`remove_bundle` + `install_bundle` 即可，或重启 DSH），否则会话里跑的还是旧模块。
- 重载后 live 实证：未知参数被拒、禁词标题零落盘、`validate` 不带 subject 可全量校验。
- 最终结论：**可交付**（QA-REPORT §7 live 复核 6/6 通过）。

**遗留（已进 `TASKS.json` backlog）**

- `T-S7` 同参重复 `scaffold` 应幂等（现状会重写同一内容，不产生错数据）。
- `T-S8` 存量毒文本不应拖垮整个看板（S1 只堵新写入，不改写旧数据；渲染应对存量违规文本降级为提示）。

## 附录三：阶段 2 落地记录（v0.3.2，2026-12-04）

**已交付（7 个工具里 5 个）**

| 工具 | 已实现 | 尚未实现 |
|---|---|---|
| `study_curriculum` | `scaffold` / `upsert` / `validate` / `show` | `promote` / `archive`（仍返回 `implemented:false`，标着"阶段 2"但没做） |
| `study_status` | `overview` / `subject` | `reviews` / `trail`（阶段 3） |
| `study_session` | `open` / `note` / `explain` / `chat` / `close` | — |
| `study_quiz` | `ask` / `grade` / `checkup` | — |
| `study_review` | `due` / `submit` / `skip` | — |
| `study_materials` | 未注册（`PLANNED_TOOLS`） | `add` / `cite` / `touch` |
| `study_map` | 未注册（`PLANNED_TOOLS`） | `graph` / `trail` / `export` |

**入口技能**：`skills/self-study/SKILL.md` 随包分发，`apply()` 里用 `ctx.get('skills').register({..., source:'runtime'})` 注册——装上即进技能目录、卸掉即消失，**不需要重启**。宿主没有技能服务时只打一条 warn，插件照常工作。五类入口：新学科三问定姿态 / 开节（先问时长）/ 讲给我听（三遍追问）/ 考我（一天两轮）/ 忘了或收尾。

**阶段 2 裁定下来的四条产品口径**（写进 `SPEC.md` A15/A19 与 `ARCHITECTURE.md` §6.1）

1. **禁词归属**：产品自己的话（模板/提示/错误/看板/推荐/warning）一个都不许出现分数、正确率、百分比、连续天数、落后、逾期；**用户逐字原话豁免**，但必须整句放进 `「…」` 并标明出处（"上次你说：""当时你说："），原文照录、不脱敏。测试先 `stripLearnerQuotes` 再扫，剔除后必须 0 命中。
2. **下一步只有一个真相**：`close` 的 `unitVerdict !== 'passed'` 时不采用传入的 `nextUnit`，改用拓扑上第一个 ready 未完成单元，正文必须等于 `study_status` 的推荐。
3. **坏数据不推荐**：`units.json` 读不出来的学科不进「现在可以做什么」，只在「别处」提示先 `validate`，且不改动该学科任何字节。
4. **用户可见正文不出现内部 id**：一律用单元标题，同名写「标题（2）」；id 只留在 `data` 与报错里。

**质量证据**

- 自动化 **169/169** + 集成 **2/2**（含崩溃恢复、并发 CAS、路径穿越、损坏文件字节不变、禁词零落盘、锁接管、同名单元、用户原话逐字回显）。
- 代码审查第三轮（`CODE-REVIEW-3.md`）→ 两轮返工 → 复审通过；QA 三轮（`QA-REPORT-2.md` 有条件交付 → `QA-REPORT-3.md` 收官复验 **可交付**）。
- 安装：`dsh-study@0.3.2`，`application:"applied"`；profile 里仍是 `link:E:/DSHdesign/Plugins/learning/dsh-study`（改源码即改安装副本）。
- 数据根：`E:\DSHstudy`（profile 覆盖），验收结束时为空；`C:\Users\37685\.dsh\study` 不存在。

**改完代码怎么生效**：`plugin_manager {action:'remove_bundle', target:'dsh-study'}` 再 `install_bundle`（源码目录路径），或重启 DSH。只改技能文件不用重装——重新对话一次即可读到新 SKILL.md。

**阶段 3 待办**：`study_materials`（add/cite/touch）+ `study_map`（graph/trail/export）+ `status reviews/trail` + `curriculum promote/archive`；再往后是阶段 4 的侧栏「今日自学」卡片（需先现场确认 slot 名）。

## 附录四：阶段 3 落地记录（v0.4.2，2026-12-04）

**七个工具全部上线**（`PLANNED_TOOLS = []`）

| 工具 | 动作 |
|---|---|
| `study_curriculum` | `scaffold` / `upsert` / `validate` / `show` / `promote` / `archive` |
| `study_status` | `overview` / `subject` / `reviews` / `trail` |
| `study_session` | `open` / `note` / `explain` / `chat` / `close` |
| `study_quiz` | `ask` / `grade` / `checkup` |
| `study_review` | `due` / `submit` / `skip` |
| `study_materials` | `add` / `cite` / `touch` |
| `study_map` | `graph` / `trail` / `export` |

**这一轮定死的五条口径**（`ARCHITECTURE.md` §13、`SPEC.md` A20–A37）

1. **图谱是缓存的派生**：`study_map graph` 首次/失配/损坏时从源数据重建并写回 `subjects/<id>/knowledge.json`（命中则直接用、`cached:true`）；**绝不写源数据**；删掉缓存能重建出同一张图。缓存路径相对数据根，是 `subjects/<id>/knowledge.json`。
2. **frozen 只冻课纲**：`upsert` 增删改单元 / `promote` / `archive` 被拒（`STUDY_E_ARCHIVED`，文案「课纲是冻住的，改单元之前先 unfreeze」）；开节、讲、题、复习、材料**照常**——冲刺模式是「大纲冻结、照常学」。
3. **promote 不重生成单元树**：升格只改姿态与目标，`units/note/explain/cards/materials` 原样保留，`units.json` 字节不变，且不接受 `units` 参数；explore→build 缺 `goal`/`baseline` 先问，build→sprint 必填 `deadline`。
4. **节点上限的裁剪顺序**：`unseen → met → solid → shaky`（shaky 最后砍），边随节点一起删，裁了就 `truncated:true`。
5. **导出带原话**：`export.md` 固定六节（概况 / 单元树 / 便签 / 讲解与复盘 / 材料 / 最近轨迹最近 50 条），空节写「（还没有）」；用户原话一律 `> 你的原话：「…」`、上次停的那句 `上次你说：「…」`，引号外禁词为零。

**质量证据**

- 自动化 **197/197** + 集成 **2/2**（materials 去重与迁移、cite 单元校验、24 码、图谱四状态与 shaky、80 节点裁剪、缓存重建一致、promote 字节不变、archive 只读幂等、export 引语）。
- 契约评审 `REVIEW-3.md`（抓出 knowledge.json 四方矛盾与 promote 单元树冲突，已裁定收敛）→ 代码审查 `CODE-REVIEW-4.md`（有条件通过，M1–M3 返工后关闭）→ QA `QA-REPORT-4.md` 0.4.2 收官 **可交付**。
- 安装：`dsh-study@0.4.2`，`application:"applied"`；数据根 `E:\DSHstudy` 验收后为空。

**已知小毛病（不阻断，记着）**

- `note` 的 `unclear` 是追加式的，传 `unclear:[]` 不会清空旧条目——要去掉某条只能改 `note.md` 或整节重写。
- 阶段 1 的 `T-S7`（同参 scaffold 幂等）与 `T-S8`（存量毒文本降级）仍挂在 backlog。

**还剩什么**：阶段 4 的侧栏「今日自学」卡片（Web slot，需先现场确认 slot 名）；以及把 backlog 两条顺手清掉。

## 附录五：阶段 4 落地记录（v0.5.0，2026-12-04）

**「今日自学」卡片**：左侧栏没有常驻卡片位（`slot-catalog` 里 116 个座位，侧栏 31 个全是替换式或悬停式），卡片改挂输入框下方 `conversation.composer.dock`（`order: 40`，可换 `conversation.input.dock`）。

**数据怎么进去**：DSH 的 Web 客户端不能读文件、也调不到工具（client 侧无 `ctx.tools`，`@deepseek-ai/dsh-tools` 从插件路径解析不到），所以 host 开一条只读路由 `GET /plugins/dsh-study/card`（`lib/card-route.js`：`ctx.inject(['webServer'])` + `ctx.effect` 注册，只认 `GET`/`HEAD`，非回环 `Origin` 拒绝，`no-store`，任何异常都回 JSON 不回 500），client（`lib/client.js`，手写 `window.__ModuleLoader__.load`）每 90 秒取一次、页面重新可见时再取一次。

**卡片内容只有三行**：上次停在哪（学科 · 你那句话，截 48 字）、现在可以做什么（`status` 的 `ready.reason`）、今天要过的卡（这一批还剩几张 / 今天没有）。没有分数、百分比、连续天数，也没有按钮——卡片只陈述，不催、不打分。没有学科时只说「还没有开课」；路由缺失或数据读不出来时整张卡片不渲染，七个工具不受影响。

**验收**：自动化 **209/209**（新增 card payload 与路由九条：空根、有学科、坏数据 `{ok:false}`、405、跨源 403、HEAD 无 body、`enableCard:false` 不注册）；真机 `curl` 空根 → `{"ok":true,"subjects":0,...}`，开一节课后 → `resume`/`ready` 正常；探针数据验收后已清空（`E:\DSHstudy` 0 项）。

**怎么看到它**：装/更新之后刷新页面（F5）；若仍不出现，重启一次桌面端（客户端模块图在启动时按安装清单构建）。

**人眼确认（2026-12-04 22:03）**：用户刷新后看到卡片出现在输入框右下角、未遮挡输入框，显示「今日自学 / 还没有开课。跟 agent 说一声就开始。」，位置合适。阶段 4 收口。
