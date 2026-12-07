# A6 写作题包完整性审计（writing-task1 / writing-task2）

检查人：DeepSeek 子代理（A6）　日期：2026-12-07　范围：只读检查，未改动任何包/代码。

- `writing-task1` 最新版：`./bankserver/packs/writing-task1/3.ieltspack`（124 单元，1 个写作专辑）
- `writing-task2` 最新版：`./bankserver/packs/writing-task2/3.ieltspack`（252 单元，1 个写作专辑）
- 旧版 `2.ieltspack` 按要求不看。

## 一、结论

**硬性完整性全部通过，内容层面找到 6 类问题。** 合计 387 条问题记录，涉及 277 个单元（占 376 个单元的 74%）。其中：解析写成了改稿日志 61 条、缺中文标题 243 条、标题措辞不一致 35 条、wordCount 虚高 22 条、范文略短 3 条、题干语法 20 条，以及标题与内容不符 1 条、标题带 V2 1 条、重复题 1 对。

通过的项（不是问题，列出来是为了说明查过）：

- `parts[].reference` 五字段齐全：376/376 单元都有 `outlineZh`、`modelEssays`、`analysisZh`、`expressions`；Task1 另有 `chartSummary` 124/124。类型也全对（数组/对象/字符串/整型），没有空数组或空串。
- Task1 图片：124/124 单元的 `assets[].url` 都能在包内找到对应 `media/…` 文件，PIL 全部可解码，无空文件，无跨单元复用同一张图（哈希去重后 0 组重复），也没有明显图文错配（按 `writingTaskType` 与 `chartSummary` 类型关键词逐单元核对无矛盾，另抽看 3 张最小图确认内容与题干一致）。
- 包完整性：`cli.mjs verify` 两个包均 `ok: true`，sha256/大小全对（task1 252 文件、task2 256 文件）。
- 无逐字重复：376 条题干规范化后完全相同的 0 组，`unit.title` 无重名，范文/`expressions`/`outlineZh` 按内容哈希比较均无跨单元复制。唯一的近似重复是 Task2 那对同题副本（见下）。
- `partNum` 与题包一致（Task1 全 `Part 1`，Task2 全 `Part 2`）；`description` 的 “about 20/40 minutes” 全部正确。

### 最严重的 5 条

1. **Task2 有 243/252 个单元没有中文标题 `titleZh`（96%）。** 前端 `WritingView.vue` 卡片标题是 `u.titleZh || u.title`，搜索也匹配 `title+titleZh`，所以这批卡片只显示英文标题、中文搜索搜不到。缺的正好是 id 顺序上的第 10 个之后全部单元，前 9 个（手写种子批次）都有——是一次批量生成的缺口。
2. **61 个单元的 `analysisZh` 写成了“修订日志”，不是给学生看的解析。** 例如 `2072956709287559170`：“原文341词，需减至约295词。删除了第二段中关于同龄讨论和社交媒体如何强化选择性的两句（约46词）……”；`2084887070040981506`：“原文152词，需增加32词至184词。通过补充一个总结性句子……”。学生点开“解析”看到的是改稿记录。Task1 5 个、Task2 56 个。
3. **`2075140007606681601` 标题与内容完全不符。** 标题/中文标题是 `Museum Layout Changes`/“博物馆布局变化”，但题干、图片、`chartSummary`、范文、`writingTopicType`（橄榄油生产）全是 olive oil production。卡片会显示“博物馆布局变化”，点进去是橄榄油流程图。
4. **题干英文有 20 处明确语法错误**（Task1 9 处、Task2 11 处），例如 `The maps below shows`、`The map below show`、`Sunmarise`、`carbonate drinks`、`make a comparisons`、`agree or agree?`、`To what do you agree or disagree?`、`The increase use of mobile phone`、`What causes?`、`eg.,`、`plants and animal species`、`at least 7 years old`，以及一句以句号结尾的 `To what extent do you agree or disagree with this statement.`。逐条见附录 A。
5. **范文词数声明与正文对不上，且界面直接显示声明值。** 22 篇的 `modelEssays[0].wordCount` 比按空格计词的实际值大 3–12 词（Task1 15 篇，最多 +12：`2084279902291951617` 声明 194、实际 182）。`WritingReference.vue` 显示的是 `e.wordCount || countWords(e.text)`，即声明值优先，学生看到的词数是虚高的。另按空格计词，Task2 有 3 篇只有 267/268/269 词，低于 270 下限，正是声明值（270/271）把越界掩盖了。

次要问题：`2084892289269301249` 标题带内部版本标记 “Car Ownership Trends V2”；Task2 `2072957182199529474`（Profit Medical Care）与 `2082276676248076289`（Private Health Care）是同一道题的两个版本（题干 89% 相同，仅 “so that this medical care”/“thus medical care” 之差），两篇范文不同，属于重复题。

| 包 | 单元数 | reference 缺失 | 范文越界 | wordCount 声明不符 | 解析是修订日志 | 缺 titleZh | 标题措辞不一致 | 题干语法 |
|---|---|---|---|---|---|---|---|---|
| writing-task1 | 124 | 0 | 0 | 15 | 5 | 0 | 4 | 9 |
| writing-task2 | 252 | 0 | 3 | 7 | 56 | 243 | 31 | 11 |

## 二、问题表

### 2.1 内容错误（必须改）

| 包 id | 文件内路径 | 问题 | 建议改法 |
|---|---|---|---|
| writing-task1 | `content/writing/units/2075140007606681601.json`（及 `content/writing/album-units/2073433017335480321.json` 同一行） | `unit.title`=`Museum Layout Changes`、`unit.titleZh`=“博物馆布局变化”，但题干是 olive oil production、`writingTopicType`=“橄榄油生产”、`chartSummary`/图片/范文都是橄榄油流程图；`cardBodyText` 也是橄榄油 | 把 `unit.title`/`unit.titleZh` 改成与内容一致（`Olive Oil Production`/“橄榄油生产”），album-units 同行一起改；确认没有另一个真正的博物馆布局单元被覆盖 |
| writing-task2 | 243 个 `content/writing/units/<id>.json` + `content/writing/album-units/2072937087343591426.json` 对应行 | `unit.titleZh` 为空（前 9 个单元有，其余 243 个都没有），卡片只显示英文标题、中文搜索失效 | 批量补中文标题（可用 `writingTopicType` 作底稿，如 “收入平等影响”），`unit.titleZh` 与 album-units 行同步写 |
| writing-task1 / writing-task2 | 61 个 `content/writing/units/<id>.json` 的 `parts[].reference.analysisZh` | 内容改稿记录（“原文341词，需减至约295词。删除了……”），不是范文讲解 | 按每篇范文实际情况重写解析：结构（引言/主体/结论如何分段）、论证手法、语言亮点；不再提“原文多少词”“删了什么” |
| writing-task1 | 9 个单元 `content/writing/units/<id>.json` 的 `parts[].articleJson` | 题干语法/拼写错误（见附录 A） | 按附录 A 逐条改，改完同步 `articleJson.title` 与 `unit.title` 若受影响 |
| writing-task2 | 11 个单元 `content/writing/units/<id>.json` 的 `parts[].articleJson` | 题干语法/标点错误（见附录 A） | 同上 |
| writing-task2 | `content/writing/units/2082090118895173633.json`、`2082273295290925057.json`、`2083119955630407682.json` | 范文按空格计词 269/268/267 词，低于 Task2 要求的 270–320（声明值 271/270/271 掩盖了越界） | 各补 1–3 句（结论展开或补一个例证细节），并把 `wordCount` 改成实际值 |
| writing-task2 | `content/writing/units/2072957182199529474.json` 与 `2082276676248076289.json` | 同一道题的两个副本（题干 89% 相同，只差 “so that this”/“thus”），范文两篇不同 | 删掉一个（建议保留标题更清楚的 `Private Health Care`），或把其中一个改成不同题目 |
| writing-task1 | `content/writing/units/2084892289269301249.json` + album-units 行 | 标题里带内部版本标记 `Car Ownership Trends V2`；且 `articleJson.title` 是 `Car Ownership Patterns` | 标题改为面向用户的名字（如 `Car Ownership Changes`），去掉 V2 |

### 2.2 显示层数据不一致（建议改）

| 包 id | 文件内路径 | 问题 | 建议改法 |
|---|---|---|---|
| writing-task1 | 15 个单元 `parts[].reference.modelEssays[0].wordCount` | 声明值比按空格计词大 3–12 词（清单见附录 B） | 用 “按空白分词” 重算并回写 `wordCount`；或干脆删掉该字段让前端 `countWords()` 自己算 |
| writing-task2 | 7 个单元 `parts[].reference.modelEssays[0].wordCount` | 同上（差 3–4 词，清单见附录 B） | 同上 |
| writing-task1 | 4 个单元 `content/writing/units/<id>.json` | `articleJson.title` 与 `unit.title` 措辞不同（其中 3 处是真实差异：`Working Hours Comparison per Week` vs `…Comparison`、`Car Ownership Trends V2` vs `Car Ownership Patterns`、`International Student Comparison` vs 句首小写） | 以 `unit.title` 为准统一（`articleJson.title` 只作内部字段，但两处不一致容易在别的界面露出） |
| writing-task2 | 31 个单元 `content/writing/units/<id>.json` | `articleJson.title` 用 Title Case，`unit.title` 用 sentence case（如 `Youth Leisure Activities` vs `Youth leisure activities`），清单见附录 C | 统一为 sentence case（与写作其它单元一致） |

### 2.3 观察项（不必改，供判断）

- Task1 有 9 张图短边 < 300px（多为宽表格，7–38 KB）：`2076684626958024705`(666×201)、`2084878143404441601`(665×196)、`2084889472689307650`(523×277)、`2084894574703607810`(739×247)、`2076682223491809282`(997×263)、`2084278147458072577`(756×277)、`2084292499095486465`(512×230)、`2082755013382832130`(512×289)、`2084878727499022337`(641×200)。抽看 3 张（已存 `.qa/ds-A6/*.png`）在 100% 缩放下清晰可读，暂不算缺陷；若前端会 2 倍放大或投屏，可考虑重导出更清晰的源图。
- 每个单元只有 1 篇 band 7.5 范文（376/376），没有低分/高分对照。作为功能完整性没问题，但作为学习材料偏单一。
- `expressions` 条数 6–10 不等（Task1 最少 6 条 11 个单元），`outlineZh` 3–6 条，均非空，未见质量问题。
- 题干大多沿用官方真题/机经原措辞（包括 `What do you think are the causes?` 这类原题风格），我只报了明确错误和几条口语化表达，没有按“非母语感”大改。

## 附录 A　题干语法问题逐条

| # | 包 | 单元 id | 标题 | 原句（问题处） | 建议 |
|---|---|---|---|---|---|
| 1 | writing-task1 | `2074709981111320578` | Evolution of Cutting Tools | …and make the comparisons where relevant.（另：Summarize 为美式拼写，全包其余 120 处的指令句用 Summarise） | 改为 “and make comparisons where relevant”；统一用 Summarise |
| 2 | writing-task1 | `2105217583134359554` | Fruit Jam Production | …and make comparison where relevant. / 前半句 “The diagram shows how to make jam from the fruit.” | 改为 “make comparisons where relevant”；前半句改 “how jam is made from fruit” |
| 3 | writing-task1 | `2105222204464644097` | Carbonated Drink Production | …producing bottled and canned carbonate drinks. | carbonate → carbonated |
| 4 | writing-task1 | `2105264588070141953` | Office Layout Comparison | The graph below shows a typical American and a Japanese office. … and reporting the main features and comparisons where relevant. | The diagram/graph 应为复数 diagrams show；并补出 “and a typical Japanese office”；结尾补 make |
| 5 | writing-task1 | `2105265732972527618` | Sports Center Layout | Sunmarise the information … in 2007 and present. | Sunmarise → Summarise；“and present” → “and at present”；center → centre（与全包体例一致） |
| 6 | writing-task1 | `2105266914101116930` | City Development | The maps below shows a plan of a city in 1950 and at the present. | shows → show；“at the present” → “at present” |
| 7 | writing-task1 | `2105271205037686786` | Accommodation Renovation | …and reporting the main features and making comparisons where relevant. | making → make（与 selecting/reporting 并列） |
| 8 | writing-task1 | `2105272681428500482` | Urban Transformation | …and make a comparisons where relevant.（另：Summarize 美式拼写） | 删掉 “a”，comparisons 复数 |
| 9 | writing-task1 | `2105509301108948994` | Biology School Redevelopment | The map below show the future plan about the Biology School in a particular university. | show → shows；“the future plan about … in a particular university” 改为 “plans for the Biology School of a university” |
| 10 | writing-task2 | `2076492845196836866` | Communication Skills Decline | The increase use of mobile phone and computers makes people lose the ability to communicate face to face. | The increasing use of mobile phones and computers makes … |
| 11 | writing-task2 | `2079851206260883458` | Scientific Research Value | To what extent do you agree or agree? | 第二个 agree → disagree |
| 12 | writing-task2 | `2082027071572869122` | Student volunteer work | To what do you agree or disagree? | To what extent do you agree or disagree? |
| 13 | writing-task2 | `2082029635550904321` | Compulsory art classes | …so they should be a compulsory subject in high school. | they … a compulsory subject 单复数不一致 → “so they should be compulsory subjects” |
| 14 | writing-task2 | `2082090575243837441` | Child independence development | …make their own decisions from early age. | 缺冠词 → from an early age |
| 15 | writing-task2 | `2082091448778948610` | Youth shopping malls | …To what extent do you agree or disagree with this statement.（句号为句点，不是问号） | 结尾改问号 |
| 16 | writing-task2 | `2082722455181918210` | Youth Happiness Decline | …but are less happy. What causes? What can be done to address this situation? | What causes? → What are the causes? |
| 17 | writing-task2 | `2083006982538706945` | Intergenerational Job Competition | What can be reason for this what would you suggest as a solution? | 改 “What can be the reason for this, and what would you suggest as a solution?” |
| 18 | writing-task2 | `2083018711666573314` | Causes Of Crime | …the result of circumstances, eg., poverty and other social problems. | eg., → e.g.（无逗号） |
| 19 | writing-task2 | `2083019437063061505` | Species Protection Debate | Human activities have a negative effect on plants and animal species. | plants → plant |
| 20 | writing-task2 | `2083098974731943937` | School Starting Age | …children should go to school at least 7 years old. | 改 “children should not start school until they are at least seven” |

另 4 条较轻（口语化/体例，不算硬错）：

| 包 | 单元 id | 标题 | 原句 | 建议 |
|---|---|---|---|---|
| writing-task2 | `2081987278013005825` | News Media Value | …so then it is a waste of time… | 删 so，或改 “so it is” |
| writing-task2 | `2082992124183232514` | Elderly Digital Inclusion | However, the old people use them the least. In what aspect do mobile phones and the internet benefit old people? | the old people → older people；In what aspect → In what ways |
| writing-task2 | `2082011197507960833` | Vocational skills training | (e.g. car maintenance, hairdressing) 与其余单元 “(for example, …)” 体例不一 | 统一括号举例格式（可选） |
| writing-task2 | `2082635739645411330` | Instant Gratification Trend | outlineZh 中夹英文单词：“消费文化培养 impatient 心态” | 译成中文“缺乏耐心” |

## 附录 B　wordCount 声明与实际（按空格计词）不符 ≥3 词的单元

| 包 | 单元 id | 声明 | 实际（空格计词） | 差 |
|---|---|---|---|---|
| writing-task1 | `2084279902291951617` | 194 | 182 | +12 |
| writing-task1 | `2084655742720737282` | 198 | 186 | +12 |
| writing-task1 | `2075209205473148930` | 177 | 170 | +7 |
| writing-task1 | `2084275963622391810` | 198 | 191 | +7 |
| writing-task1 | `2076684626958024705` | 179 | 173 | +6 |
| writing-task1 | `2077182932700168193` | 192 | 186 | +6 |
| writing-task1 | `2084653444154064897` | 195 | 189 | +6 |
| writing-task1 | `2084878727499022337` | 177 | 172 | +5 |
| writing-task1 | `2076683426518859777` | 181 | 177 | +4 |
| writing-task1 | `2084885523076808706` | 191 | 187 | +4 |
| writing-task1 | `2105209813999894529` | 196 | 192 | +4 |
| writing-task1 | `2075212240005955586` | 185 | 182 | +3 |
| writing-task1 | `2084271902621761537` | 184 | 181 | +3 |
| writing-task1 | `2084274506688954369` | 178 | 175 | +3 |
| writing-task1 | `2105213503280332801` | 187 | 184 | +3 |
| writing-task2 | `2072957940294811650` | 295 | 291 | +4 |
| writing-task2 | `2083101704074608642` | 302 | 298 | +4 |
| writing-task2 | `2083119955630407682` | 271 | 267 | +4 |
| writing-task2 | `2083121207718232066` | 316 | 312 | +4 |
| writing-task2 | `2080566331380924417` | 293 | 290 | +3 |
| writing-task2 | `2082012267110006785` | 276 | 273 | +3 |
| writing-task2 | `2083000325863686146` | 315 | 312 | +3 |

## 附录 C　`articleJson.title` 与 `unit.title` 不一致的单元

**writing-task1**（4 个）

- `2075140007606681601`：`Museum Layout Changes` ↔ `Olive Oil Production`
- `2084655742720737282`：`Working Hours Comparison per Week` ↔ `Working Hours Comparison`
- `2084892289269301249`：`Car Ownership Trends V2` ↔ `Car Ownership Patterns`
- `2129557985442205697`：`International Student Comparison` ↔ `International student comparison`

**writing-task2**（31 个）

- `2082009981717643265`：`Youth leisure activities` ↔ `Youth Leisure Activities`
- `2082010582790766594`：`Customs and traditions` ↔ `Customs And Traditions`
- `2082011197507960833`：`Vocational skills training` ↔ `Vocational Skills Training`
- `2082011825823088641`：`History learning methods` ↔ `History Learning Methods`
- `2082012267110006785`：`Group activity skills` ↔ `Group Activity Skills`
- `2082013055228116994`：`Age of leaders` ↔ `Age Of Leaders`
- `2082014257663770625`：`Staff holiday benefits` ↔ `Staff Holiday Benefits`
- `2082016030923227137`：`Wild animal protection` ↔ `Wild Animal Protection`
- `2082016623381250050`：`Unhealthy food tax` ↔ `Unhealthy Food Tax`
- `2082019876198219777`：`Traditional education system` ↔ `Traditional Education System`
- `2082021073500045314`：`Unpaid community work` ↔ `Unpaid Community Work`
- `2082027071572869122`：`Student volunteer work` ↔ `Student Volunteer Work`
- `2082027576902615041`：`Average working hours` ↔ `Average Working Hours`
- `2082028220178825218`：`Animal species extinction` ↔ `Animal Species Extinction`
- `2082029635550904321`：`Compulsory art classes` ↔ `Compulsory Art Classes`
- `2082086768304783362`：`Minimum driving age` ↔ `Minimum Driving Age`
- `2082087260720267266`：`School education purpose` ↔ `School Education Purpose`
- `2082087748291330049`：`International aid methods` ↔ `International Aid Methods`
- `2082088206544207873`：`Global English spread` ↔ `Global English Spread`
- `2082088715673993218`：`Employee dress code` ↔ `Employee Dress Code`
- `2082089160526069762`：`Global problem solving` ↔ `Global Problem Solving`
- `2082089645760905218`：`Juvenile crime punishment` ↔ `Juvenile Crime Punishment`
- `2082090118895173633`：`Multinational work experience` ↔ `Multinational Work Experience`
- `2082090575243837441`：`Child independence development` ↔ `Child Independence Development`
- `2082091010503540737`：`Crime media coverage` ↔ `Crime Media Coverage`
- `2082091448778948610`：`Youth shopping malls` ↔ `Youth Shopping Malls`
- `2082636265363668994`：`Ambition and Success` ↔ `Ambition And Success`
- `2083014856862121986`：`Economy and Environment` ↔ `Economy And Environment`
- `2083016219046232066`：`Technology and Crime` ↔ `Technology And Crime`
- `2083017129747070977`：`Libraries and Internet` ↔ `Libraries And Internet`
- `2083110220734709761`：`Youth and Tradition` ↔ `Youth And Tradition`

## 附录 D　解析为修订日志的 61 个单元

**writing-task1（5 个）**：`2075209205473148930`、`2077174428300017666`、`2084887070040981506`、`2105218496381140994`、`2105258670855110658`

**writing-task2（56 个）**：`2072956709287559170`、`2072957182199529474`、`2075122197593653250`、`2075122718689787905`、`2075123427086761986`、`2075391768674238465`、`2075392512051707905`、`2075393886730649602`、`2075427602102288385`、`2075439314104811521`、`2076483104689160194`、`2076486549735276545`、`2076488982771335169`、`2076494028158337025`、`2076494672780918786`、`2076495722678124545`、`2076497213501538305`、`2076497841644699650`、`2076497908057309185`、`2076506968961908738`、`2076507745772175361`、`2079823763819003905`、`2079851964515549186`、`2080464438226911233`、`2080568216271781890`、`2081985502945804289`、`2081987896387633153`、`2082010582790766594`、`2082016623381250050`、`2082019876198219777`、`2082021073500045314`、`2082027071572869122`、`2082027576902615041`、`2082028220178825218`、`2082087260720267266`、`2082088206544207873`、`2082090575243837441`、`2082271954581651457`、`2082276676248076289`、`2082345016534564866`、`2082352582907985922`、`2082641325770473473`、`2082642003993624577`、`2082643077412487169`、`2082643840121503746`、`2082719542468476929`、`2082721901793837057`、`2082722908577792002`、`2083002637747273729`、`2083004158035673089`、`2083005290686496770`、`2083108534389620737`、`2083110947548872705`、`2083112110381907969`、`2083113244240691202`、`2083122065570840578`

## 附录 E　缺 `titleZh` 的 243 个单元（writing-task2）

`2075121030763446273`、`2075121584981999617`、`2075122197593653250`、`2075122718689787905`、`2075123427086761986`、`2075124313406111745`、`2075126001684774914`、`2075126503277395969`、`2075132165113839618`、`2075391768674238465`、`2075392512051707905`、`2075393307467907074`、`2075393886730649602`、`2075394486805528578`、`2075395036204826625`、`2075395622413336577`、`2075421779749830657`、`2075426341403557890`、`2075427026027216897`、`2075427602102288385`、`2075428184699502594`、`2075428814499414018`、`2075429290892656641`、`2075430654469275649`、`2075431217122574338`、`2075431706656571393`、`2075432154591461377`、`2075432496930553857`、`2075434595152101378`、`2075435628276285442`、`2075436303479537666`、`2075436791499390978`、`2075437449489219586`、`2075438799392407553`、`2075439314104811521`、`2076483104689160194`、`2076483755791941634`、`2076484598238871554`、`2076485231725576194`、`2076485842563039233`、`2076486549735276545`、`2076487147486511105`、`2076488437260156930`、`2076488982771335169`、`2076491796176240642`、`2076492845196836866`、`2076493548057329665`、`2076494028158337025`、`2076494672780918786`、`2076495222889054209`、`2076495722678124545`、`2076496214921641986`、`2076497213501538305`、`2076497841644699650`、`2076497908057309185`、`2076501205656862721`、`2076504671347343362`、`2076505463777198081`、`2076506137986400257`、`2076506968961908738`、`2076507745772175361`、`2079815298002255874`、`2079816294556303362`、`2079817041566040065`、`2079817772406734849`、`2079818523254259713`、`2079819426711535617`、`2079820226917629953`、`2079820885062647810`、`2079821458377867265`、`2079822220550012930`、`2079823006805852162`、`2079823763819003905`、`2079829623286857730`、`2079830289690460161`、`2079834057702178817`、`2079835834078003201`、`2079836523583832066`、`2079842427179958273`、`2079851206260883458`、`2079851964515549186`、`2079853626709835777`、`2079854662224773122`、`2080460770853322754`、`2080461330423808001`、`2080462601687990274`、`2080464438226911233`、`2080465144639979521`、`2080566331380924417`、`2080566966440493058`、`2080567550061117442`、`2080568216271781890`、`2080568827675475969`、`2081984870453149697`、`2081985502945804289`、`2081986090295164930`、`2081986613249376257`、`2081987278013005825`、`2081987896387633153`、`2081998691934732290`、`2082001041999069185`、`2082001665276837889`、`2082002294363717634`、`2082004145867915266`、`2082004729463373825`、`2082005920553435137`、`2082009981717643265`、`2082010582790766594`、`2082011197507960833`、`2082011825823088641`、`2082012267110006785`、`2082013055228116994`、`2082014257663770625`、`2082016030923227137`、`2082016623381250050`、`2082019876198219777`、`2082021073500045314`、`2082027071572869122`、`2082027576902615041`、`2082028220178825218`、`2082029635550904321`、`2082086768304783362`、`2082087260720267266`、`2082087748291330049`、`2082088206544207873`、`2082088715673993218`、`2082089160526069762`、`2082089645760905218`、`2082090118895173633`、`2082090575243837441`、`2082091010503540737`、`2082091448778948610`、`2082270144752058370`、`2082270611146080258`、`2082271509591162882`、`2082271954581651457`、`2082272393674948609`、`2082272851986546690`、`2082273295290925057`、`2082276676248076289`、`2082277877412855810`、`2082278476162334722`、`2082279156591689730`、`2082303785741910018`、`2082304370159452161`、`2082304881596104705`、`2082305418966138881`、`2082305930876747777`、`2082344473468665858`、`2082345016534564866`、`2082349329528979458`、`2082349887019089921`、`2082350382332837889`、`2082350967241113602`、`2082352103226408962`、`2082352582907985922`、`2082353354135633922`、`2082355016585773058`、`2082355634218008578`、`2082635739645411330`、`2082636265363668994`、`2082637453052149762`、`2082638128108601345`、`2082639273304588290`、`2082639719125549058`、`2082640176543760385`、`2082641325770473473`、`2082642003993624577`、`2082643077412487169`、`2082643840121503746`、`2082717898745905154`、`2082718427983183874`、`2082718917030641665`、`2082719542468476929`、`2082720037119524865`、`2082720465924194306`、`2082721408786956289`、`2082721901793837057`、`2082722455181918210`、`2082722908577792002`、`2082723485365895170`、`2082990756810768386`、`2082991225452937217`、`2082992124183232514`、`2082992542573445121`、`2082992966613385218`、`2082996112551100417`、`2082998561282244609`、`2082999009489764354`、`2082999849696935937`、`2083000325863686146`、`2083000845198213121`、`2083001307037220865`、`2083002637747273729`、`2083003162530201601`、`2083003690047815682`、`2083004158035673089`、`2083004583069663233`、`2083005290686496770`、`2083005768803598338`、`2083006544879861762`、`2083006982538706945`、`2083012377822937089`、`2083012851057868801`、`2083013498352222210`、`2083013926045401090`、`2083014856862121986`、`2083015293329784834`、`2083015754401234945`、`2083016219046232066`、`2083016670047158274`、`2083017129747070977`、`2083017585416257537`、`2083018148363157506`、`2083018711666573314`、`2083019437063061505`、`2083020351354224642`、`2083021219134750722`、`2083098974731943937`、`2083099546214252546`、`2083100581397839874`、`2083101133225639937`、`2083101704074608642`、`2083105301139079169`、`2083106263211753473`、`2083106762359095298`、`2083107277356711938`、`2083107911925547009`、`2083108534389620737`、`2083109243625455618`、`2083109769645703169`、`2083110220734709761`、`2083110947548872705`、`2083112110381907969`、`2083112554026024962`、`2083113244240691202`、`2083115671387947009`、`2083119955630407682`、`2083120497387683842`、`2083121207718232066`、`2083121643925848067`、`2083122065570840578`、`2083122526210277377`

## 三、检查方法和命令

全程只读：用 Python 直接 `zipfile` 读 zip 内的 `content/writing/units/*.json` 和 `album-units/*.json`，不落盘解包（唯一落盘的是 3 张抽查图片，写在自己的 `.qa/ds-A6/`）。脚本都在 `./.qa/ds-A6/`：

- `a6-check.py`：遍历每单元 → 检查 `reference` 五个键是否缺/空、`outlineZh` 是否中文、`analysisZh` 长度、`expressions` 去重、`modelEssays` 非空且无 HTML/中文、按 Task1 170–200 / Task2 270–320 判字数、`wordCount` 与实测比、Task1 `assets` 图片 URL 是否在包内、题干是否为空、题干全局去重、标题去重。
- `a6-check2.py`：manifest `counts` 与文件数对齐、album-units 行与单元文件双向对齐、`writingTaskType` 分布、`partNum`、`description` 的 20/40 分钟、`articleJson.title` vs `unit.title`、用 PIL 逐张校验图片可解码/尺寸/模式、两种分词口径的字数分布。
- `a6-check3.py`：针对 30 条常见中式英语/拼写/标点正则逐题扫描（复数主语配单数动词、`make a comparisons`、`Sunmarise`、`agree or agree`、`What causes?`、`eg.,`、`plants and animal species`、`at least 7 years old` 等），英式/美式拼写计数，图片哈希查重。
- `a6-prompts.py`：把 376 条题干导出为 `prompts.txt`（包/单元 id/标题/题型/题干），供人工逐行通读。
- `a6-final.py`：汇总成结构化问题清单 `a6-final-issues.json`，产出报告里的计数；`gen-report.py` 生成本报告。

关键命令：

```bash
cd ./.qa/ds-A6
python3 a6-check.py          # 完整性/字数/图片存在性
python3 a6-check2.py         # 目录对齐/图片可解码/字数口径
python3 a6-check3.py         # 题干语法与拼写正则扫描
python3 a6-final.py          # 汇总计数

# 包本身 sha256/大小校验（只读）
cd .
node localapp/pack/cli.mjs verify bankserver/packs/writing-task1/3.ieltspack
node localapp/pack/cli.mjs verify bankserver/packs/writing-task2/3.ieltspack

# 导出 376 条题干供人工逐行阅读（产物 prompts.txt）
cd ./.qa/ds-A6 && python3 a6-prompts.py
```

人工阅读部分：把 376 条题干导出为 `prompts.txt`（`包\t单元id\t标题\t题型\t题干`）后逐行读完；376 条里绝大多数是官方真题原措辞，我按“是不是真错”的标准只留下 20 条硬错 + 4 条提示。

口径说明：报告里的“实际词数”= 按空白分词（`text.split()`），与雅思考场计词一致（连字符词算 1 词）。前端 `countWords()` 用 `[A-Za-z0-9]+([’'-][A-Za-z0-9]+)*`，会把 `people's` 这类算成 1 词、但把 `27°C` 拆成 2 词，所以和空白分词会差 1–3 词；`wordCount` 声明值更接近前端口径而不是空白口径，附录 B 的差值以空白口径为准，判定越界（附录 2.1 那 3 篇）也以空白口径为准。

报告文件：`./reports/ds/audit-A6.md`；脚本与中间数据：`./.qa/ds-A6/`。
