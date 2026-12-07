# 写作范文与词书配图

## 数据范围与生成方法

- 写作以题库服务的 v1 写作包为底稿，包含 124 道小作文和 252 道大作文。2026-12-06 用一张太阳能板原图请求 `deepseek-v4.1-flash`，模型读出了 “Box with a Transparent Top” 和 “Cool Air In”等图中标签。Task 1 走 DeepSeek 图文接口。
- 写作参考包括 3–6 条中文提纲、1 篇 Band 7.5 范文、中文讲解和 6–10 条双语表达。程序按英语分词重新计数。Task 1 为 170–200 词，Task 2 为 270–320 词。另起一次调用单独复核四项评分，每项至少 7 分才可入包，四项平均值至少 7.25。图文复核发现事实偏差时先修转写再重写。范文分档为模型估计。[IELTS 写作评分描述](https://ielts.org/cdn/Guides/ielts-writing-band-descriptors.pdf)
- 词书源包为 `vocab-ielts-core`、`vocab-ielts-intermediate`、`vocab-ielts-advanced` v4，每册 1,680 词。按首个雅思常考义及该义项的例句生成英文分镜说明，然后在本机生成 512 × 512 插画。生图使用 Apache-2.0 版 SANA-Sprint 0.6B，模型包含适用 Gemma 条款的文本编码器。题包包含生成的 WebP 插画及来源和许可记录。[SANA-Sprint 模型与许可](https://huggingface.co/Efficient-Large-Model/Sana_Sprint_0.6B_1024px_diffusers/tree/aa76e7f4f4928f378716b6716a2130fba3caf5b1) · [Gemma 使用条款](https://gemma.ai/resources/terms/#33-generated-output)
- 内容使用现有的 `parts[i].reference` 和 `entries[].imageRef`。更新包沿用源包收录范围、题目或词条 ID、已有媒体文件和访问权限。数据规范已补充至 题包格式（`localapp/pack/SCHEMA.md#35-写作参考和词书插画`） 和 词书格式（`vocab/SCHEMA-vocab.md`）。

## 小作文原图抽查

逐张对照原始题图。图上印出的表格值逐项比对，折线和柱状图的未标注读数按刻度取近似值。以目视核定的文本覆盖这十题的首轮转写，重写并复核引用对应字段的范文。

| 题目和原图 | 首轮转写与目视核对 |
| --- | --- |
| Solar Panel（`vocab/work/writing-vocab/charts/2072162752265293825-0.png`） | 两种用途的入口、出口和水管位置相符。顶盖上方的蓝箭头指向盖板放置位置。图中没有温度数据。 |
| Household Spending（`vocab/work/writing-vocab/charts/2072159049189789698-0.jpg`） | 食物六根柱与首轮近似值相符。其他商品 1998 年德国约 17%、英格兰约 8%，首轮分别写成约 16% 和 7%。 |
| Marriage Trends（`vocab/work/writing-vocab/charts/2072965097434185730-0.png`） | 1971 年所有婚姻峰值由约 45 万修正为约 46 万，1981 年由约 43 万修正为约 44 万。2001 年三条线约 38 万、26 万、21 万。按图读取各序列，不由图中另外两条线推算总数。 |
| Beachfront Changes（`vocab/work/writing-vocab/charts/2072965638721699842-0.jpg`） | 两张图的餐桌标记均为四个，首轮误写三个。左泳池从 25 米变为 50 米，右泳池保持 25 米，海滩两侧各新增一个冲浪俱乐部。 |
| Aluminum Recycling（`vocab/work/writing-vocab/charts/2072966169728974849-0.jpg`） | 图中标注英国 74% 及轧制厚度 2.5–6 毫米，两项数值相符。步骤从投放旧罐，经收集、清洁、分拣、粉碎、压缩、熔化、轧制，到制成新罐和再利用。 |
| Evolution of Cutting Tools（`vocab/work/writing-vocab/charts/2074709193098067969-0.png`） | 两件工具分别距今 140 万年和 80 万年，两幅均有 5 厘米比例尺。首轮误写 B 正背轮廓更窄，图中 B 更长、更宽，侧视相对细长。 |
| Government Spending Trends（`vocab/work/writing-vocab/charts/2075206589104062466-0.png`） | 2025 年卫生约 7.5%、教育约 3.9%、公路与铁路约 3.6%。首轮文字末段误称教育最低。运输谷底约 3%，回升峰值近 4%。 |
| Transport Usage Comparison（`vocab/work/writing-vocab/charts/2075211801843793922-0.png`） | 总数约 98→112 十亿客公里。2000 年公交和铁路两柱约为 47，航空约 8。首轮约读为 111、46、46、7。 |
| Student Distribution（`vocab/work/writing-vocab/charts/2075215281232871426-0.png`） | 抽读 18 个百分数，与表格逐格一致。人文女性占比 72%，工程 15%。IT 与物理的境外出生比例同为 56%。 |
| Potato Consumption and Production（`vocab/work/writing-vocab/charts/2076682945620934658-0.png`） | 两张表 10 个数值均一致。欧洲消费量最高，为人均 96.1 千克。亚洲和大洋洲产量领先，为 131.2 百万吨，欧洲为 126.3 百万吨。 |

## 已发布题包及验证

| 题包 | 版本和权限 | 内容 | 结果 |
| --- | --- | --- | --- |
| `writing-task1` | v1 → v2，`code` | 124 篇范文及 124 张原题图 | 252 个包内文件完整，断网导入后逐条读取 124 个写作单元 |
| `writing-task2` | v1 → v2，`code` | 252 篇范文 | 256 个包内文件完整，断网导入后逐条读取 252 个写作单元 |

```bash
systemd-run --user --scope -p MemoryMax=6G python3 vocab/scripts/writing_vocab_pack.py build writing-task1
systemd-run --user --scope -p MemoryMax=6G unshare -Urn sh -c 'ip link set lo up && ELECTRON_RUN_AS_NODE=1 linux-run/node_modules/electron/dist/electron vocab/scripts/verify-writing-vocab.mjs writing-task1'
systemd-run --user --scope -p MemoryMax=6G python3 vocab/scripts/writing_vocab_pack.py publish writing-task1
python3 vocab/scripts/verify-writing-vocab-bank.py writing-task1
```

构建调用现有 `cli.mjs verify` 核对 SHA-256、大小和 CRC，返回 `ok: true`、`problemCount: 0`。发布脚本以 `flock ./bankserver/.publish.lock node bankserver/publish.mjs --from-pack …` 串行更新。源站实测匿名下载 401、授权下载 200、Range 206，整包 56,872,991 字节，SHA-256 与目录一致。构建日志（`vocab/work/writing-vocab/task1-build.log`） · 断网升级日志（`vocab/work/writing-vocab/task1-app.log`） · 源站验证日志（`vocab/work/writing-vocab/task1-bank.log`）

Task 1 词数范围为 170–200，中位数 189。逐篇取四项复核中的最低分，有 33 篇为 7 分、91 篇为 8 分。Task 2 词数范围为 270–320，中位数 299。逐篇最低分中，178 篇为 7 分、74 篇为 8 分。两包写作内容中原平台名称匹配 0 处。除上述 10 张原图外，另目视检查首轮未通过复核的 13 张图，并修订其中存在的空间方位、数字和图例错误。

大作文以相同顺序运行以上四步，命令中的包 ID 改为 `writing-task2`。源站验证返回无码 401、带码 200、续传 206，整包为 790,082 字节，SHA-256 与目录一致。构建日志（`vocab/work/writing-vocab/task2-build.log`） · 断网升级日志（`vocab/work/writing-vocab/task2-app.log`） · 源站验证日志（`vocab/work/writing-vocab/task2-bank.log`）

## 词书配图准备与测试

三本词书的 5,040 条释义和例句场景已全部生成画面提示词。SANA-Sprint 与 CLIP 权重已下载，分段下载文件按发布方 SHA-256 校验。CPU 预检确认可载入 SANA 配置和 Gemma 分词器，CLIP 试算可以返回图文余弦分，OCR 可区分空白图和含字样图。试跑目视发现原 OCR 会漏掉小号仿字，正式脚本加入四块交叠局部扫描，并将试跑图单独留存。

正式生图逐张保存 512 × 512 WebP。CLIP 余弦相似度低于 0.22 或 OCR 有文字的图重生成，最多两次。打包前核验每个 `imageRef` 对应的词义索引、模型来源及实际媒体文件。已用一个隔离词条样本验证这三个字段的装包关联。生图预检日志（`vocab/work/writing-vocab/images-preflight.log`）

## 5090 操作记录

试跑前创建自己的空 `STOP`，RTX 5090 的已用显存从 2,762 MiB 降到 167 MiB。首批试跑的第三次候选生成触发 SANA 两步调度器的参数限制。已统一为两步推理，试跑产物单独留存。执行恢复流程时删除本次的 `STOP`，计划任务返回成功。

| 独立读取时间（主机本地时间） | 矿机状态 | accepted |
| --- | --- | ---: |
| 18:54:11 | `full-gpu` | 9 |
| 18:56:11 | `full-gpu` | 13 |

准备续跑时另一任务已经创建 `STOP`，排他创建返回 “cannot overwrite existing file”。本次未接管对方的 GPU 会话。试跑日志（`vocab/work/writing-vocab/gpu-run.log`） · 恢复读数（`vocab/work/writing-vocab/mining-restore.jsonl`） · 续跑检查（`vocab/work/writing-vocab/gpu-resume.log`）

## 剩余工作

写作 376 题和 5,040 条词图提示词已齐。正式词图批次仍需 5090 空闲窗口，截至 19:43，本机 5090 仍由另一任务占用，使用显存为 29,756 MiB。同一个外部 `STOP` 已持续约 46 分钟。已结束本次等待进程。正式配图、三张 10 × 10 宫格、词书 v5 的构建、断网升级验证和发布仍待可用 GPU 窗口。生图、恢复与打包脚本及全部提示词已保存在本项目。

## 写作范文抽样

抽样 10 篇 Task 1、10 篇 Task 2。各篇分项顺序为任务完成或回应、连贯衔接、词汇、语法。以下为通过复核的英文正文。

### 1. Solar Panel

Task 1，185 词，四项复核 7 / 8 / 7 / 8。

The three diagrams illustrate the design of a solar panel and two ways in which it can be used to heat air and water.

Overall, the panel is a shallow rectangular box with a transparent cover and pipes at opposite ends. In both applications, the sun provides heat through the cover, but the heating medium differs: air flows directly through the box, whereas water passes through a winding pipe inside it.

The structure diagram shows a shallow box with a transparent cover positioned above it, indicated by four downward arrows. Short pipes are attached at opposite ends of the box, serving as an inlet and an outlet.

In the air-heating mode, cool air enters through the left pipe and is heated by the sun as it passes through the box, exiting as warm air on the right. In the water-heating mode, cool water enters through the left pipe and travels through a winding pipe inside the box before leaving warm on the right. Both versions share the same inlet and outlet arrangement, but the water system includes an internal coil that the air system lacks.

### 2. Household Spending

Task 1，200 词，四项复核 9 / 8 / 8 / 9。

The two bar charts compare the percentage of income allocated to food and other goods by consumers in France, Germany and England in 1998 and 2008.

Overall, spending on both categories rose in all three countries over the decade. France recorded the most dramatic increases and, by 2008, had the highest proportion of income spent on both food and other goods. Germany, by contrast, began with the highest food share but ended with the lowest figure for other goods.

In 1998, food accounted for approximately 25% of income in Germany, compared with 15% in France and 10% in England. By 2008, the French figure had surged to 40%, overtaking Germany, where the share rose more modestly to 30%. England experienced a smaller increase, from 10% to 15%, and thus remained the lowest of the three throughout the period.

Turning to other goods, the 1998 proportions were lower, at 17% in Germany, 9% in France and 8% in England. By 2008, however, France's share had climbed steeply to 40%, matching its food figure, while England's rose to 35%. Germany saw the smallest rise, to 24%, which left it with the lowest proportion in this category at the end of the period.

### 3. Marriage Trends

Task 1，190 词，四项复核 9 / 8 / 8 / 8。

The line graph illustrates the number of marriages in the United Kingdom over a 50-year period from 1951 to 2001, broken down into all marriages, first marriages, and remarriages.

Overall, the total number of marriages and first marriages followed a similar pattern, peaking in 1971 before declining steadily. In contrast, remarriages remained relatively stable until 1991 and then rose markedly, diverging from the other two categories.

In 1951, all marriages stood at approximately 405,000, while first marriages accounted for about 345,000. Both figures climbed to a peak in 1971, at around 460,000 and 360,000 respectively. After this peak, they experienced a continuous decline, with all marriages falling to roughly 380,000 and first marriages to about 260,000 by 2001. Notably, first marriages dropped more sharply in the final decade, from around 305,000 in 1991 to 260,000 in 2001.

Remarriages, by contrast, began at approximately 150,000 in 1951 and fluctuated only slightly, staying close to this level until 1991. Thereafter, they increased noticeably, reaching around 210,000 in 2001. This upward trend contrasts with the downward trajectories of the other two series, highlighting a shift in the composition of marriages over the period.

### 4. Beachfront Changes

Task 1，180 词，四项复核 7 / 8 / 7 / 8。

The two maps illustrate the transformation of a beachfront area in Australia from 1950 to the present day.

Overall, the area has undergone significant redevelopment, with expanded road access, additional parking, and larger swimming facilities, while several original features have been retained.

In 1950, the road from the city ran across the top of the map and turned down to a single car park on the right. Today, the road continues around the right side towards the lighthouse. A second car park has been added on the left, occupying the former playground area, while the right car park remains and appears larger.

Regarding leisure facilities, the left 25-metre pool has been replaced by a 50-metre pool, and a new restaurant and surf club have been built nearby. The right 25-metre pool, the pavilion, the four dining tables, and the lighthouse all remain in their original positions. Additionally, a second new surf club now stands near the right pool and lighthouse.

In summary, the beachfront has evolved from a simple recreational layout into a more developed tourist destination with enhanced amenities.

### 5. Aluminum Recycling

Task 1，182 词，四项复核 7 / 8 / 7 / 8。

The diagram illustrates the cyclical process by which aluminium cans are recycled. Overall, the process consists of four main stages: collection, preparation, melting and rolling, and the production of new cans, which are then reused, completing the cycle.

First, used aluminium cans are placed in a dedicated recycling bin and collected by a truck. The collected cans are then transported to a facility where a machine performs several functions: it cleans, sorts, shreds and compresses the cans. This preparatory stage ensures that the material is ready for melting.

Next, the compressed aluminium is heated and melted. The molten metal is then rolled into sheets that are between 2.5 mm and 6 mm thick. These sheets serve as the raw material for manufacturing new cans. Once produced, the new cans are used again, and the recycling loop continues.

A note on the diagram indicates that in the UK, 74% of aluminium cans are recycled. The process is continuous, with no specific times, temperatures or dates provided. The cycle demonstrates how used cans are transformed into new ones, reducing the need for raw materials.

### 6. Evolution of Cutting Tools

Task 1，179 词，四项复核 9 / 8 / 8 / 8。

The diagram illustrates two stone cutting tools from the Stone Age, labelled A and B, dating to 1.4 million and 0.8 million years ago respectively. Each tool is shown in front, side and back views, with a 5 cm scale for reference.

Overall, Tool B is noticeably larger and more refined in shape than Tool A. While both tools share a similar basic form, the later tool exhibits greater symmetry and a more defined tip.

In the front and back views, Tool A appears relatively small and irregular, with a blunt and uneven upper outline. In contrast, Tool B is taller and broader, featuring a wide, rounded base that is more symmetrical and a clearly tapered tip. The side view of Tool A shows a bulging, irregular profile with visible facets, whereas Tool B's side view is a long, narrow and smoother sliver, appearing slimmer relative to its length.

In summary, the development from Tool A to Tool B indicates an increase in size and a shift towards a more regular, symmetrical shape, though exact dimensions are not provided.

### 7. Government Spending Trends

Task 1，194 词，四项复核 8 / 8 / 8 / 8。

The line graph illustrates changes in government spending as a proportion of GDP across three sectors—education, health, and roads and railways—over the period from 2000 to 2025, including projected figures.

Overall, health spending experienced a substantial increase and became the highest of the three by 2025, while education expenditure declined steadily throughout. Spending on roads and railways fluctuated but ended slightly lower than its starting level. Notably, health overtook education before 2005 and remained above it thereafter.

In 2000, education received the largest share at 5% of GDP, whereas health stood at 4%. However, health spending rose consistently, surpassing education before 2005 and reaching approximately 6% in 2010 and 7% in 2020, before finishing at around 7.5% in 2025. In contrast, education funding fell gradually from 5% to about 3.9% by 2025, remaining above transport spending throughout the period.

Roads and railways began at just under 4% in 2000, dipped to just below 3% between 2005 and 2010, then recovered to almost 4% between 2015 and 2020, and finally settled at around 3.6% in 2025. Thus, by the end of the period, health was the highest-spending area, while transport was the lowest.

### 8. Transport Usage Comparison

Task 1，185 词，四项复核 8 / 8 / 8 / 8。

The bar chart compares the passenger kilometres travelled by five different modes of transport in the UK in 1990 and 2000, with a separate total for all modes.

Overall, the total distance increased over the decade, driven mainly by growth in air, bus and rail travel. Bus and rail were the dominant individual modes in both years, while bicycle and motorbike use declined slightly.

In 1990, buses accounted for approximately 43 billion passenger kilometres, the highest of any single mode, followed closely by rail at around 38 billion. By 2000, both had risen to roughly 47 billion, making them level. The total for all modes climbed from just under 100 billion to a little over 110 billion, reflecting these increases.

Air travel saw the most striking relative growth, more than doubling from about 4–5 billion to 8 billion passenger kilometres. In contrast, the two smaller land-based modes both decreased: bicycle travel fell from 4 billion to 3–4 billion, and motorbike travel dropped from 5–6 billion to about 5 billion. Thus, while public transport and air travel expanded, the least-used modes contracted slightly.

### 9. Student Distribution

Task 1，195 词，四项复核 7 / 8 / 7 / 8。

The table compares the proportions of students in six university departments in 2011 according to gender, first language, and birthplace.

Overall, the humanities and education departments had the highest shares of female students, whereas engineering and IT were heavily male-dominated. In terms of linguistic and overseas background, IT and physics stood out with the largest proportions of students whose first language was not English and who were born outside Australia, while the humanities recorded the lowest figures on both measures.

Female representation varied markedly. Humanities topped the table at 72%, closely followed by education at 68%. Science and physics were more balanced, at 52% and 56% respectively. In contrast, only 17% of IT students and 15% of engineering students were female.

Regarding first language, IT had the highest proportion of non-native English speakers at 49%, with science (45%) and engineering (42%) also recording substantial shares. Physics followed at 38%, while education (16%) and humanities (12%) had far fewer such students. A similar pattern emerged for birthplace: IT and physics each had 56% of students born overseas, compared with 48% in engineering and 31% in science. Education (23%) and humanities (20%) again had the lowest percentages.

### 10. Potato Consumption and Production

Task 1，181 词，四项复核 9 / 9 / 8 / 9。

The tables compare the amount of potatoes consumed per person and the total quantity produced in five global regions in 2006.

Overall, Europe recorded the highest per capita consumption and the second largest production, while Africa had the lowest consumption per person. In terms of total output, Asia/Oceania led, closely followed by Europe, whereas South and Central America produced the least.

In 2006, potato consumption varied considerably. Europeans consumed 96.1 kg per person, far exceeding other regions. North America ranked second at 57.9 kg, while Asia/Oceania and South and Central America showed similar figures of 25.8 kg and 23.6 kg respectively. Africa recorded the lowest intake at 14.1 kg per person.

Production figures presented a different picture. Asia/Oceania produced the most potatoes at 131.2 million tonnes, just ahead of Europe’s 126.3 million tonnes. North America and Africa followed with 24.7 and 16.4 million tonnes respectively. South and Central America had the smallest output at 15.6 million tonnes. Notably, despite its high production, Asia/Oceania’s per capita consumption remained modest, whereas Europe combined high production with the highest consumption.

### 11. Online Privacy Sharing

Task 2，302 词，四项复核 8 / 8 / 8 / 8。

Sharing addresses, phone numbers and card details online has become routine for banking, shopping and socialising. While this brings obvious convenience, I believe it is a negative development overall, because the risks are irreversible and fall disproportionately on individuals rather than the organisations that collect the data.

The benefits are real but limited. Storing card details speeds up checkout, and a phone number lets friends and delivery drivers reach us instantly. Social platforms also rely on personal profiles to connect people with shared interests. Yet these gains are largely substitutable: one-time payment codes, in-app messaging and pseudonymous accounts can deliver similar convenience with far less exposure. In other words, the upside is convenient but replaceable, whereas the downside is neither.

The central problem is that leaked information cannot be recalled. A single breach can expose a home address or card number to fraudsters for years, enabling phishing, identity theft and unwanted visits. Unlike a password, an address cannot be changed. Moreover, the burden of monitoring suspicious activity usually falls on the individual, while companies that suffer breaches often continue operating with limited consequences. This asymmetry encourages careless data collection and leaves ordinary users to absorb the harm. For example, someone who has used the same address and card number across a decade of online purchases cannot withdraw that information once copied, so a breach at any one service exposes them to fraud that can resurface long after the incident is forgotten. Recovering from such exposure demands time and vigilance from the individual alone, while the responsible company simply issues a notification and carries on.

In conclusion, although online disclosure oils the wheels of daily life, its irreversible risks outweigh the replaceable benefits. Platforms should collect only essential data, and users should treat personal details as a last resort rather than a default.

### 12. Private Scientific Research

Task 2，270 词，四项复核 7 / 8 / 8 / 8。

In recent decades, private companies have increasingly taken over the funding and execution of scientific research, a shift that has sparked debate about its overall impact. While this trend raises legitimate concerns, I believe its advantages outweigh the disadvantages, provided that appropriate oversight is maintained.

The primary benefit of corporate-led research lies in its efficiency and capacity for rapid innovation. Unlike government agencies, which often operate under bureaucratic constraints and tight budgets, private firms can allocate resources swiftly to promising areas. For instance, pharmaceutical companies invested heavily in mRNA technology, enabling the development of COVID-19 vaccines in record time. Similarly, tech giants like Google and Apple drive advances in artificial intelligence and consumer electronics, translating discoveries into practical products that benefit millions. Moreover, private funding diversifies the financial base of research, reducing reliance on taxpayer money and allowing a broader range of projects to proceed.

However, profit-driven research carries inherent risks. Companies naturally prioritise projects with commercial potential, potentially neglecting fields such as basic science or public health issues that lack immediate returns. This can lead to a skewed research landscape where socially valuable but unprofitable areas—like rare diseases or environmental conservation—receive insufficient attention. Additionally, private firms may keep findings confidential to protect intellectual property, hindering the open exchange of knowledge that often accelerates scientific progress. Without government intervention, such gaps could widen, ultimately harming society.

In conclusion, while private-sector dominance in research poses challenges, its advantages in driving innovation and efficiency are substantial. A balanced approach, where governments regulate and supplement corporate efforts, can mitigate the drawbacks and ensure that scientific advancement serves the broader public good.

### 13. Junk Food Education

Task 2，306 词，四项复核 7 / 8 / 7 / 8。

The health risks of junk food are well documented, and how to address them is debated. While some argue education is key to changing dietary habits, others believe it is insufficient. In my view, education is necessary but must be complemented by broader measures.

Those who champion education point to the power of knowledge. When people understand the link between processed foods and conditions such as obesity and diabetes, they are more likely to make healthier choices. School programmes teaching cooking skills and nutrition can equip children with lifelong habits. Public awareness campaigns have also reduced smoking rates, suggesting informed individuals can change behaviour. Education thus empowers people to take responsibility for their health. For instance, a parent who has learned in a nutrition workshop how to read food labels may still reach for a cheap ready meal after a long shift, simply because the supermarket near home stocks little else and the price gap is too wide to ignore. This gap between knowing and doing shows why lessons about diet need to be reinforced by changes in the surrounding food environment, so that the healthier option is also the easier one to choose.

However, critics argue education alone is ineffective because it ignores daily realities. Many people, particularly those on low incomes, cannot afford fresh, healthy food, or live where junk food is more accessible than nutritious alternatives. Aggressive marketing of unhealthy products also undermines educational messages. In such environments, knowledge alone does not translate into action. Without subsidies for healthy foods, restrictions on advertising, or improved urban planning, education may have limited impact.

In conclusion, while education is a vital foundation for healthier eating, it cannot succeed in isolation. Governments must pair educational initiatives with policies that make healthy choices affordable and accessible. Only through such a comprehensive approach can real progress be made.

### 14. Male Caregiving Trend

Task 2，290 词，四项复核 7 / 8 / 7 / 8。

In many countries, it is increasingly common for fathers to stay at home while mothers work full-time. This shift reflects both economic calculations and evolving social norms, and I believe it is largely a positive development, despite some challenges.

The primary driver is economic. As women have gained access to higher education and professional careers, their earning potential has risen. For many families, it makes financial sense for the lower earner—often the father—to leave the workforce and handle childcare, especially when formal childcare is expensive. Additionally, changing attitudes towards gender roles have encouraged men to embrace caregiving. Policies such as shared parental leave and flexible working arrangements have further legitimised this choice, making it more socially acceptable for fathers to be primary carers. For instance, when a family faces steep nursery fees that rival one parent's take-home pay, having the father step out of the labour market can free up income and reduce the strain of juggling work and childcare. Over time, this arrangement can also strengthen the father's bond with his children and make the division of household responsibilities more balanced.

On balance, this trend is beneficial. Children benefit from active paternal involvement, which can enhance their emotional and social development. Women, meanwhile, can pursue careers without the burden of full-time caregiving, promoting workplace gender equality. However, there are potential downsides: stay-at-home fathers may face social stigma or career setbacks, and families relying on a single income can be financially vulnerable. These issues, though, can be mitigated by supportive policies and gradual cultural change.

In conclusion, the rise of stay-at-home fathers is driven by economic pragmatism and shifting gender norms. While not without difficulties, it represents a positive step towards greater flexibility and equality in family life.

### 15. News Media Value

Task 2，302 词，四项复核 8 / 8 / 8 / 8。

Some argue that news is disconnected from ordinary life and that consuming it via newspapers or television is therefore a waste of time. I strongly disagree. News is not an abstract spectacle; it is a practical resource that shapes daily decisions and safeguards public interests.

First, news delivers information that directly affects personal welfare. Weather forecasts help commuters plan their journeys, while reports on food recalls or disease outbreaks enable families to avoid harm. For instance, local news about a contaminated water supply can prompt residents to boil tap water or buy bottled alternatives. Similarly, coverage of school closures or exam changes allows parents to adjust childcare and study plans. Without such updates, individuals would be less informed and more vulnerable to preventable risks. Beyond immediate safety alerts, this flow of information also shapes routine financial choices: when a news report explains a rise in fuel prices or an adjustment to interest rates, households can decide whether to consolidate errands, delay a major purchase, or revisit their savings plans, turning a seemingly distant bulletin into a concrete budgeting decision.

Second, even stories that seem remote often have indirect consequences. Political negotiations over tax rates or healthcare funding eventually influence household budgets and public services. Investigative journalism exposing corruption or unsafe products can lead to regulatory action, protecting consumers. Moreover, following international events fosters empathy and informed citizenship; people who understand global conflicts or climate agreements are better equipped to support humanitarian efforts or adopt sustainable habits. Thus, news consumption is not passive entertainment but a form of civic participation that ultimately benefits individuals.

In conclusion, news is far from irrelevant to people's lives. It provides essential practical guidance and underpins democratic accountability. Rather than dismissing it as a waste of time, individuals should consume news selectively and critically to maximise its benefits.

### 16. Increasing Business Sales

Task 2，283 词，四项复核 8 / 8 / 8 / 8。

Businesses employ a range of strategies to boost sales, from aggressive advertising to product innovation. While each method has its merits, I believe that pricing strategy is generally the most effective, provided it is used thoughtfully.

Companies commonly increase sales through advertising and promotions, which raise brand awareness and stimulate impulse purchases. Another approach is product development: by improving existing items or launching new ones, firms can attract customers seeking better features. Expanding distribution channels, such as moving into online marketplaces or new regions, also widens the customer base. Additionally, customer relationship management—loyalty programmes and personalised service—encourages repeat business. These methods are widely used and can be successful, but they often require substantial investment and time to yield results.

Pricing strategy, by contrast, tends to have a more immediate and widespread impact. Lowering prices or offering discounts directly appeals to price-sensitive consumers, who form a large segment in many markets. For example, a supermarket that cuts prices on staple goods can quickly draw shoppers away from competitors. Moreover, psychological pricing, such as charging $9.99 instead of $10, can subtly increase perceived value. Unlike advertising, which may take months to build brand recognition, a price change is visible at once and can be adjusted flexibly. However, it is not without risks: excessive discounting can erode profit margins and damage brand image. Therefore, it works best when combined with other methods, but its directness makes it the most powerful single lever in most situations.

In conclusion, while advertising, innovation, distribution and customer loyalty all contribute to sales growth, pricing strategy stands out as the most effective because it acts quickly and broadly. Companies should still integrate it with other approaches for sustainable success.

### 17. Widespread Robot Use

Task 2，287 词，四项复核 8 / 8 / 8 / 8。

Robots are increasingly performing tasks that were once the domain of humans, from vacuuming floors to assembling products on factory lines. While this shift raises legitimate concerns about job displacement, I believe it is largely a positive development, provided that societies manage the transition thoughtfully.

The benefits of robotic assistance are substantial. In the home, devices such as robot vacuum cleaners free individuals from repetitive chores, allowing them to spend time on work, family, or leisure. In the workplace, robots handle dangerous, dirty, or precision-intensive tasks—welding car parts or handling toxic materials, for instance—reducing human exposure to hazards and improving product consistency. By automating routine labour, companies can also boost productivity and lower costs, which may translate into lower prices for consumers. These gains in efficiency and safety enhance overall quality of life. For example, a hospital that deploys robots to transport linens and medications allows nurses to devote more time to direct patient care, which improves both staff morale and patient outcomes.

Nevertheless, the negative consequences cannot be ignored. Workers in low-skilled roles, such as assembly-line operatives or warehouse packers, are most vulnerable to automation. Without support, these individuals may face prolonged unemployment, widening income inequality, and social discontent. However, this is not an argument against robots per se but against unmanaged adoption. Governments and employers can mitigate the damage through retraining programmes, stronger social safety nets, and incentives for job creation in new sectors. Countries that have invested in such measures have seen smoother transitions.

In conclusion, while robotisation poses real risks to certain jobs, its potential to improve efficiency, safety, and daily life is too significant to dismiss. A proactive approach to managing displacement ensures that the positive effects outweigh the negative.

### 18. Moving For Work

Task 2，273 词，四项复核 7 / 8 / 7 / 8。

In today's globalised economy, it is increasingly common for individuals to relocate away from their friends and family in pursuit of career opportunities. While this trend can bring certain benefits, I believe that the disadvantages, particularly in terms of emotional well-being and social ties, are more significant.

On the one hand, moving away for work can offer clear advantages. Professionally, it opens up access to better jobs, higher salaries and career progression that may not be available locally. For ambitious individuals, such mobility is often essential for advancement. Personally, living independently can foster resilience and self-reliance, as people learn to manage daily life and solve problems on their own. For example, a young graduate who moves to a big city for a specialised role may develop valuable skills and confidence that would be harder to gain at home.

However, the drawbacks are considerable. The absence of a familiar support network can lead to loneliness and increased stress, especially during difficult times. Without friends and family nearby, individuals may struggle to cope with illness, financial setbacks or emotional crises. Moreover, physical distance can weaken family bonds over time. Regular contact may become sporadic, and important moments such as birthdays or family gatherings are missed. This can create a sense of disconnection and guilt, particularly for those who feel torn between their career and their loved ones. In the long run, such isolation can affect mental health and overall life satisfaction.

In conclusion, while moving away for work may enhance career prospects and personal growth, the emotional and social costs often outweigh these benefits. Therefore, I consider this development to have more disadvantages than advantages.

### 19. School Starting Age

Task 2，300 词，四项复核 7 / 8 / 7 / 8。

The question of when formal education should begin is a subject of debate. While some argue that children benefit from starting school as early as possible, others believe that waiting until at least seven is more advantageous. In my view, although early schooling offers some social and cognitive benefits, a later start at around seven is generally more beneficial for children's overall development.

Advocates of early schooling point to the social and cognitive advantages. Attending school from a young age provides structured opportunities for children to interact with peers, which can foster communication skills and emotional regulation. Moreover, early exposure to literacy and numeracy can build a foundation for later learning. However, there are risks: young children may struggle with the demands of a formal classroom, leading to stress and a negative attitude towards education. For instance, a child who is not emotionally ready may find it difficult to sit still and follow instructions, which can hinder rather than help their progress.

On the other hand, starting school at seven allows children to develop essential skills through play and exploration in their early years. By this age, most children have greater emotional maturity and can cope better with structured learning. Countries like Finland, where formal schooling begins at seven, have demonstrated strong educational outcomes, suggesting that a later start can be effective. Furthermore, a later start gives children more time to develop language and social skills in a less pressured environment, which can lead to a more positive attitude towards school.

In conclusion, while early schooling may offer some benefits, I believe that starting at seven is more advantageous as it aligns with children's developmental needs and can foster a lifelong love of learning. A balanced approach that prioritises readiness over early entry is likely to yield the best results.

### 20. Hard Work Culture

Task 2，278 词，四项复核 7 / 8 / 7 / 8。

In both education and employment, disparities in effort are striking: some individuals consistently go the extra mile while others do the bare minimum. This essay will examine the reasons behind such differences and argue that hard work, though generally beneficial, is not always a good thing.

The primary driver of exceptional effort is often intrinsic motivation. Passion for a subject or a strong sense of purpose can make long hours feel rewarding. For instance, a researcher absorbed in a groundbreaking project may work tirelessly, driven by curiosity rather than external rewards. Similarly, students who find joy in learning naturally invest more time in their studies. Such internal drive sustains effort without the need for constant supervision.

External pressures also play a significant role. In competitive environments, the fear of falling behind or losing a job can push people to work harder. Economic necessity is another factor: those supporting a family may take on extra shifts or study late into the night to secure better prospects. Social expectations, such as the desire to meet family or cultural standards, further amplify effort. These external forces can be powerful motivators, but they often come at a cost.

While hard work typically leads to achievement and skill development, it is not universally beneficial. Overwork can result in burnout, declining health, and strained relationships. Moreover, excessive effort without strategic direction may be inefficient; sometimes working smarter, not harder, yields better results. Therefore, hard work should be balanced with rest and reflection.

In conclusion, while intrinsic passion and external pressures explain why some work harder, persistent overwork can be detrimental. A balanced approach that values both effort and well-being is essential for sustainable success.

## 正式词书配图批次与 v5 发布判定（2026-12-06）

三册 5,040 条词均完成生成和质检，3,627 张 WebP 通过，1,413 条在两次重生后仍未通过。合计未通过率为 **28.04%**，超过 15% 的发布门槛，三册 v5 停发。本次验收了现有 v4 的断网基线，v5 构建、题包 CLI 校验和断网升级验收随发布停止。题库源站匿名目录中的三册仍为 v4，目录 SHA-256 与任务开始时记录一致。

沿用已有的 5,040 条提示词、SANA-Sprint 0.6B 两步推理和 512 × 512 WebP 格式。CLIP 余弦相似度至少为 0.22，RapidOCR 检查整图及四块交叠局部。每条最多三个候选。首段测出 CPU OCR 吞吐偏低，结束该进程并核实矿机恢复后，从 128 张已通过、45 条已用尽重试的检查点续跑。相同的 12 张测试图在 GPU OCR 上耗时 5.34 秒，CPU OCR 耗时 39.3 秒。续跑按尝试次数集中成批，保留原有逐词计数和门槛。

| 词书 | 总词条 | 通过 | 未通过 | 未通过率 | 仅 CLIP 低分 | 仅 OCR 有字样 | 两项均未通过 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Core | 1,680 | 1,173 | 507 | 30.18% | 8 | 483 | 16 |
| Intermediate | 1,680 | 1,218 | 462 | 27.50% | 18 | 416 | 28 |
| Advanced | 1,680 | 1,236 | 444 | 26.43% | 5 | 400 | 39 |
| 合计 | 5,040 | 3,627 | 1,413 | 28.04% | 31 | 1,299 | 83 |

失败原因按最后一个候选归类。逐词清单含词书、词条 ID、词面、义项索引、最后的失败类型和各次尝试的 CLIP 分数及 OCR 命中。通过的图保存在 `vocab/work/writing-vocab/illustrations/`。打包代码已支持通过项写 `imageRef`、用尽重试的失败项保留 `null`，并在三册合计未通过率超过 15% 时拦截构建和发布。逐词失败清单（`vocab/work/writing-vocab/image-failures.json`） · 质检汇总（`vocab/work/writing-vocab/image-summary.json`）

### 验证与抽样宫格

```bash
vocab/scripts/run-writing-vocab-5090.sh --adopt-existing-stop --batch-size 8 --skip-review
vocab/scripts/run-writing-vocab-5090.sh --batch-size 12 --ocr-cuda --skip-review
systemd-run --user --scope -p MemoryMax=6G vocab/work/writing-vocab/venv/bin/python vocab/scripts/writing_vocab_images.py --review-only
systemd-run --user --scope -p MemoryMax=6G unshare -Urn sh -c 'ip link set lo up && node vocab/scripts/verify-vocab-images-ui.mjs --baseline'
```

续跑命令通过项目工作目录内的 ONNX Runtime GPU 依赖加载 CUDA OCR。生成与核验均在本次会话中等到结束。独立核验逐张解码了 3,627 个 WebP，尺寸全部为 512 × 512。逐条核对了 5,040 份质检记录，1,413 条失败记录均有三个候选，失败清单和最后一轮记录一致。三张 1,440 × 1,680 PNG 各含 100 个唯一的通过词条，已目视检查。用本次实际结果调用发布门槛检查，返回 `1413/5040 failed QA, above the 15% release limit`。首段生成日志（`vocab/work/writing-vocab/gpu-v5-run.log`） · 续跑日志（`vocab/work/writing-vocab/gpu-v5-resumed.log`） · 质检和源站核验日志（`vocab/work/writing-vocab/vocab-v5-qa-verification.log`）

三册 v4 在仅有回环网卡的 Electron 测试档案中成功导入，抽样词卡能显示生词本标记，原版词卡无图时可正常显示词头和释义。v4 断网基线日志（`vocab/work/writing-vocab/vocab-v5-ui-baseline.log`）

- Core 10 × 10 抽样宫格（`vocab/review/images-core.png`）
- Intermediate 10 × 10 抽样宫格（`vocab/review/images-intermediate.png`）
- Advanced 10 × 10 抽样宫格（`vocab/review/images-advanced.png`）

### 5090 恢复记录

首次接管前显存占用 167 MiB，GPU 进程表为空。首段释放时刻为 20:09:52，随后 20:11:52 和 20:13:52 的 `full-gpu` 读数分别为 10 和 14。全量结束后于 **21:06:52（UTC−08:00）** 清除 `STOP` 并成功触发 `Kryptex 5090 Full GPU` 计划任务。恢复日志（`vocab/work/writing-vocab/mining-restore.jsonl`）

| 本机时间（UTC−08:00） | state | accepted |
| --- | --- | ---: |
| 21:08:52 | `full-gpu` | 9 |
| 21:10:52 | `full-gpu` | 14 |

## 词书配图第 2 轮与 v5 发布（2026-12-06）

三册 v5 已串行发布，公网匿名目录可见。首轮 1,413 条未通过词条中，补图通过 **973 条（68.86%）**，主动保留无图 **439 条（31.07%）**，仍未通过 **1 条（0.07%）**。成包后共有 4,600/5,040 条带图（91.27%）。按排除主动无图词条的发布口径，质检未通过率为 **1/4,601（0.02%）**，低于 15% 门槛。

| 词书 | 本轮补图通过 | 主动无图 | 仍未通过 | v5 有图 / 总词条 | 保存的失败候选 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Core | 335 | 171 | 1 | 1,508 / 1,680 | 23 |
| Intermediate | 331 | 131 | 0 | 1,549 / 1,680 | 27 |
| Advanced | 307 | 137 | 0 | 1,543 / 1,680 | 19 |
| 合计 | 973 | 439 | 1 | 4,600 / 5,040 | 69 |

### 可画性分级和重画

使用 `deepseek-v4.1-flash` 逐词判断首个雅思常考义，最多并发 6 个请求。1,413 条分为 258 条具体、716 条可场景化、439 条难画。`go`、`all`、`make` 等难画词的 `imageRef` 为 `null`。974 条可画词的提示词改用无标记的道具和动作来表现目标义项，统一采用暖色扁平插画。沿用本地 SANA-Sprint 0.6B 两步推理、512 × 512 WebP 和 CLIP 0.22 门槛。分级日志（`vocab/work/writing-vocab/pass2/classification.log`） · 逐词结果（`vocab/work/writing-vocab/pass2/outcomes.json`）

本轮生成 1,042 个候选，919 条首张即通过、43 条第二张通过、11 条第三张通过。最后的 `discount` 四张候选中，首张 CLIP 为 0.2156，其余三张命中 OCR。69 张失败候选均留存在 `vocab/work/writing-vocab/rejected/<entryId>/`，包括后来补图通过的词。独立检查逐张解码全部 4,600 张通过图和 69 张失败候选，均为 512 × 512 WebP。失败候选目录（`vocab/work/writing-vocab/rejected`） · 图片验收日志（`vocab/work/writing-vocab/pass2/asset-verify.log`） · 新通过 100 图宫格（`vocab/review/images-pass2-new-passes.png`） · 仍失败词的四张候选（`vocab/review/images-pass2-still-failed.png`）

### OCR 校准

在 CPU 上复扫首轮通过的 3,627 张、7 张 pilot 图以及 288 张带真实英文字母或数字的合成图。合成图记录文字位置，只有命中该位置才计为检出。96 张用于校准，96 张用于复核，另用不同底图、字号和旋转角生成 96 张独立验证图。复扫沿用原有整图及四块交叠局部。切换到 OpenVINO FP32 检测加速前，同一批 40 张图的命中框、识别文本和置信度在两种 CPU 实现中逐项一致。全量 OCR 日志（`vocab/work/writing-vocab/pass2/ocr.log`） · 对照指标（`vocab/work/writing-vocab/pass2/ocr/metrics.json`） · 抽查宫格（`vocab/review/images-pass2-ocr-audit.png`）

| 判据 | 首轮通过图命中（负例基准） | Pilot 命中 | 288 张合成图漏报 | 独立验证漏报 |
| --- | ---: | ---: | ---: | ---: |
| 旧规则，任意字母或数字命中 | 137/3,627（3.78%） | 5/7 | 0/288（0.00%） | 0/96 |
| 仅连续 ≥3 字母、置信度 ≥0.60 | 0/3,627（0.00%） | 0/7 | 95/288（32.99%） | 32/96 |
| 采用规则，加入词典和高置信短文本 | **0/3,627（0.00%）** | **0/7** | **2/288（0.69%）** | **1/96（1.04%）** |

采用规则在连续 ≥3 个英文字母且置信度 ≥0.60 时拦截。词典命中放宽到 ≥0.50，常用双字母词须 ≥0.94。连续三位以上数字须 ≥0.88，其他双字符字母数字串须 ≥0.96，单字符须 ≥0.985。两处漏报都是单独的 `D`。旧规则命中抽查覆盖 24 张首轮通过图，场景中的衣褶、面部轮廓和道具边缘可触发低置信识别。首轮失败项只留有识别记录，误报率的分母采用本轮复扫的首轮通过图。个别通过图仍有无法可靠识别的装饰性伪字形，例如 `rendezvous` 图的下边缘。

### 断网升级与发布

```bash
books=(vocab-ielts-core vocab-ielts-intermediate vocab-ielts-advanced)
systemd-run --user --scope -p MemoryMax=6G python3 -u vocab/scripts/vocab_images_pass2_prepare.py
systemd-run --user --scope -p MemoryMax=6G env CUDA_VISIBLE_DEVICES=-1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 PYTHONPATH=speaking/work/openvino-deps vocab/work/writing-vocab/venv/bin/python -u vocab/scripts/vocab_images_pass2_ocr.py --openvino-cpu --workers 10
vocab/scripts/run-vocab-images-pass2-5090.sh --adopt-existing-stop --batch-size 12
systemd-run --user --scope -p MemoryMax=6G vocab/work/writing-vocab/venv/bin/python -u vocab/scripts/vocab_images_pass2.py --review-only
systemd-run --user --scope -p MemoryMax=6G vocab/work/writing-vocab/venv/bin/python -u vocab/scripts/writing_vocab_pack.py build --pass2 "${books[@]}"
systemd-run --user --scope -p MemoryMax=6G unshare -Urn sh -c 'ip link set lo up && ELECTRON_RUN_AS_NODE=1 linux-run/node_modules/electron/dist/electron vocab/scripts/verify-writing-vocab.mjs --pass2 "$@"' sh "${books[@]}"
systemd-run --user --scope -p MemoryMax=6G unshare -Urn sh -c 'ip link set lo up && node vocab/scripts/verify-vocab-images-ui.mjs --pass2'
systemd-run --user --scope -p MemoryMax=6G vocab/work/writing-vocab/venv/bin/python -u vocab/scripts/writing_vocab_pack.py publish --pass2 "${books[@]}"
python3 -u vocab/scripts/verify-writing-vocab-bank.py "${books[@]}"
```

构建逐包执行 `node localapp/pack/cli.mjs verify`，三包均为 `ok: true`、`problemCount: 0`。另逐条核对 `imageRef` 的义项、来源、素材 ID 和包内媒体路径，核对 v4 原有音频及其他媒体的文件清单。通过断网验收后，各包分别经 `flock ./bankserver/.publish.lock node bankserver/publish.mjs` 发布。源站匿名完整下载 200、Range 206，三包整包 SHA-256 均匹配目录。公网用 `curl` 复查目录和 64 字节续传，三包均为 v5 且结果与源站一致。构建及 CLI 校验（`vocab/work/writing-vocab/pass2/build.log`） · 包内容校验（`vocab/work/writing-vocab/pass2/pack-delta.log`） · 发布日志（`vocab/work/writing-vocab/pass2/publish.log`） · 源站验收（`vocab/work/writing-vocab/pass2/bank.log`） · 公网验收（`vocab/work/writing-vocab/pass2/public-bank.log`）

| 公开词书 | 版本 | CLI 校验文件数 | 发布字节数 |
| --- | --- | ---: | ---: |
| `vocab-ielts-core` | v5 | 8,849 | 198,021,508 |
| `vocab-ielts-intermediate` | v5 | 4,915 | 87,682,454 |
| `vocab-ielts-advanced` | v5 | 4,909 | 88,192,635 |

在只有回环网卡的 Electron 档案中先导入 v4、写入学习状态，再导入三册 v5。逐册核对共 5,040 条词条，9 条 FSRS 卡、9 条作答日志、学词设置、生词本与打卡记录在升级前后逐字段相同。界面验收也核对了样本的学习状态和生词本标记，以及无图卡的释义、版面和无占位行为。仍有一个前端缓存现象，同一个已打开的渲染会话直接导入后仍读取旧词条，重新载入页面后显示 v5 插画。界面验收脚本等待新文档加载完成后再切换词卡。断网接口验收（`vocab/work/writing-vocab/pass2/offline-api.log`） · 断网 Electron 验收（`vocab/work/writing-vocab/pass2/offline-ui.log`） · Core 词卡（`vocab/review/vocab-v5-core-detail.png`） · Intermediate 词卡（`vocab/review/vocab-v5-intermediate-detail.png`） · Advanced 词卡（`vocab/review/vocab-v5-advanced-detail.png`） · 仍未通过的无图词卡（`vocab/review/vocab-v5-core-no-image-rejected.png`）

### 5090 交接与挖矿恢复

初次检查发现已有 `STOP` 和计算进程，连续按间隔复查。收到用户授权接管现有 `STOP` 后，于 **22:58:37（UTC−08:00）** 确认 Linux GPU 计算进程表为空、Windows 侧只见桌面系统进程、显存占用 167 MiB，接管原标记并开跑。**23:03:01（UTC−08:00）** 生成进程退出并释放 GPU，移除本次接管的 `STOP`，执行 `ssh win5090 'schtasks /run /tn "Kryptex 5090 Full GPU"'` 返回成功。GPU 交接与运行日志（`vocab/work/writing-vocab/pass2/gpu.log`） · 释放时间（`vocab/work/writing-vocab/pass2/mining-released-at.txt`） · 挖矿恢复读数（`vocab/work/writing-vocab/pass2/mining-restore.jsonl`）

| 本机时间（UTC−08:00） | state | accepted |
| --- | --- | ---: |
| 23:05:02 | `full-gpu` | 9 |
| 23:07:02 | `full-gpu` | 18 |

## 词书配图第 3 轮（2026-12-07）

NAWL、NGSL 和 16 册话题词书均已公开发布新版。18 册的 11,802 条词条中，10,916 条有图，覆盖率 **92.49%**。其中 8,966 条复用三级雅思词书 v6 的 4,538 张原图，1,950 条引用本轮通过的 1,637 张新图。882 条虚词、裸露相关词或难画词保留无图，4 条质检未通过。

| 词书 | 版本 | 复用图 | 新配图 | 主动无图 | 未通过 | 总词条 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| NAWL | v5 → v6 | 411 | 399 | 146 | 1 | 957 |
| NGSL | v5 → v6 | 1,311 | 1,069 | 427 | 2 | 2,809 |
| 建筑 | v4 → v5 | 289 | 14 | 8 | 0 | 311 |
| 文化与艺术 | v5 → v6 | 497 | 37 | 14 | 0 | 548 |
| 日常生活 | v5 → v6 | 853 | 35 | 28 | 0 | 916 |
| 教育 | v5 → v6 | 568 | 50 | 40 | 1 | 659 |
| 环境 | v4 → v5 | 496 | 34 | 20 | 0 | 550 |
| 食物 | v5 → v6 | 259 | 10 | 2 | 0 | 271 |
| 通用 | v4 → v5 | 62 | 10 | 14 | 0 | 86 |
| 健康 | v5 → v6 | 498 | 27 | 6 | 0 | 531 |
| 媒体 | v5 → v6 | 208 | 21 | 18 | 0 | 247 |
| 自然 | v5 → v6 | 494 | 14 | 7 | 0 | 515 |
| 科学 | v5 → v6 | 359 | 31 | 27 | 0 | 417 |
| 社会 | v5 → v6 | 831 | 72 | 49 | 0 | 952 |
| 科技 | v5 → v6 | 200 | 14 | 12 | 0 | 226 |
| 旅游 | v4 → v5 | 312 | 9 | 7 | 0 | 328 |
| 城市与交通 | v5 → v6 | 512 | 29 | 20 | 0 | 561 |
| 经济与工作 | v5 → v6 | 806 | 75 | 37 | 0 | 918 |
| 合计 | 18 册 | 8,966 | 1,950 | 882 | 4 | 11,802 |

### 匹配、生成与质检

按稳定词条 ID、词性和中文释义匹配源图，复用时填入目标分册的义项索引。4,538 张原图全部逐张解码核对尺寸和 SHA-256。规则预先排除了 182 条虚词和 19 条裸露相关词。DeepSeek 在新加坡时间 19:30 后按最多 6 并发完成 2,131 个去重义项的分级，353 个为具体、1,288 个可场景化、490 个难画。490 个难画义项对应 681 条跨册词条。模型沿用本地缓存，新增工作产物保存在 `vocab/work/writing-vocab/pass3/`，新增磁盘峰值估算低于 8 GB。 复用匹配（`vocab/work/writing-vocab/pass3/prepare.log`） · 复用校验（`vocab/work/writing-vocab/pass3/reuse-verify.log`） · 描述分级（`vocab/work/writing-vocab/pass3/classification-summary.json`）

沿用 SANA-Sprint 0.6B 两步推理、512 × 512 WebP、CLIP 0.22 和第 2 轮校准的整图及四块局部 OCR 判据。自动质检每个义项最多四张候选，保留了 140 张自动未通过的候选。三处含游泳场景的描述后来改写并重画。人工复核保留了 `championship` 和 `facilities` 的重画图。重画后的 `third` 仍把人物画在最高台，因此保留无图。`rejection`、`foundation` 和 `poet` 四次均未通过自动质检。包括人工撤图在内，发布未通过率为 **4/1,641（0.24%）**，低于 15% 门槛。 逐词质检（`vocab/work/writing-vocab/pass3/outcomes.json`） · 自动失败候选（`vocab/work/writing-vocab/pass3/rejected`） · 三处重画复核图（`vocab/work/writing-vocab/pass3/scene-corrections/preview.png`） · 人工撤图记录（`vocab/work/writing-vocab/pass3/manual-review.log`）

- 100 张复用图抽样宫格（`vocab/review/images-pass3-reuse.png`）
- 100 张新通过图抽样宫格（`vocab/review/images-pass3-new-passes.png`）
- 3 个自动质检未通过义项的 12 张候选（`vocab/review/images-pass3-still-failed.png`）

### 断网升级与发布验证

```bash
pass3_dir=vocab/work/writing-vocab/pass3
pass3_python=vocab/work/writing-vocab/venv/bin/python
systemd-run --user --scope -p MemoryMax=6G "$pass3_python" vocab/scripts/vocab_images_pass3_prepare.py prepare
systemd-run --user --scope -p MemoryMax=6G "$pass3_python" vocab/scripts/vocab_images_pass3_prepare.py classify --workers 6
systemd-run --user --scope -p MemoryMax=6G "$pass3_python" vocab/scripts/vocab_images_pass3.py --reuse-only
vocab/scripts/run-vocab-images-pass2-5090.sh --pass3 --windows-lan --batch-size 12
systemd-run --user --scope -p MemoryMax=6G "$pass3_python" vocab/scripts/vocab_images_pass3.py --review-only
systemd-run --user --scope -p MemoryMax=6G "$pass3_python" vocab/scripts/vocab_images_pass3_pack.py build
mapfile -t pass3_books < <(python3 -c 'import json,sys; print(*json.load(open(sys.argv[1])),sep="\n")' "$pass3_dir/release.json")
systemd-run --user --scope --expand-environment=no -p MemoryMax=6G unshare -Urn sh -c 'ip link set lo up && ELECTRON_RUN_AS_NODE=1 linux-run/node_modules/electron/dist/electron vocab/scripts/verify-writing-vocab.mjs --pass3 "$@"' sh "${pass3_books[@]}"
systemd-run --user --scope -p MemoryMax=6G "$pass3_python" vocab/scripts/vocab_images_pass3_pack.py publish
"$pass3_python" vocab/scripts/vocab_images_pass3_pack.py verify-service
```

18 个包逐个通过 `node localapp/pack/cli.mjs verify`，共校验 44,472 个文件，问题数为零。在只有回环网卡的 Electron 测试档案中升级 18 册并核对全部 11,802 条词条。逐册验证升级前后的 FSRS 卡、作答日志、学词设置、生词本和打卡记录完全一致，抽样 WebP 内容哈希和音频 Range 请求通过。断网验收脚本使用现有本地鉴权与选包登记接口。 构建与 CLI 校验（`vocab/work/writing-vocab/pass3/build-final.log`） · 断网升级日志（`vocab/work/writing-vocab/pass3/offline-api-final.log`）

发布脚本持有 `bankserver/.publish.lock`，串行调用 `node bankserver/publish.mjs --from-pack …`。18 个上线包合计 891,149,753 字节，SHA-256 与断网验收的包完全一致。源站匿名完整下载均返回 200，续传均返回 206，完整下载哈希与目录匹配。公网匿名目录和源站一致，18 个包的 64 字节续传均返回 206，内容与源站逐字节相同。 发布日志及最终门槛（`vocab/work/writing-vocab/pass3/publish.log`） · 源站验证（`vocab/work/writing-vocab/pass3/bank.log`） · 公网验证（`vocab/work/writing-vocab/pass3/public-bank-final.log`）

### 5090 交接与恢复

原 Windows SSH 回连端口拒绝连接后，使用已有的 Windows 局域网 SSH 通道。两轮接管前均确认无其他项目的计算进程，创建本轮的 `STOP` 后在前台运行。主批次于 03:39:33、三图重画于 03:44:28 释放 GPU，均按顺序删除本轮 `STOP` 并成功触发 `Kryptex 5090 Full GPU`。下表为本机时间（UTC−08:00），最终确认 `STOP` 已移除。 主批次（`vocab/work/writing-vocab/pass3/gpu.log`） · 重画批次（`vocab/work/writing-vocab/pass3/gpu-corrections.log`） · 恢复原始读数（`vocab/work/writing-vocab/pass3/mining-restore.jsonl`）

| 恢复 | 检查时刻 | 状态 | accepted |
| --- | --- | --- | ---: |
| 主批次 | 03:41:33 | `full-gpu` | 5 |
| 主批次 | 03:43:33 | `full-gpu` | 13 |
| 重画批次 | 03:46:28 | `full-gpu` | 5 |
| 重画批次 | 03:48:28 | `full-gpu` | 11 |
