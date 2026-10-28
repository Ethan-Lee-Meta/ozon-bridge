# Codex 通过软件完成交接和上传

## 简化入口

日常操作：采集商品 → 选择销售规格（可多选）→ AI 整理并转换 → 完善资料 → 发布前检查。每个真实销售规格保存独立草稿；母商品只保留来源。

```powershell
node scripts/bridge-cli.mjs task --id 0011
```

`task` 是只读轻量摘要，接受编号（0011）或 UUID，返回当前阶段、下一步命令、批次资料路径、最近任务和最多三条当前来源反馈；后续命令使用返回的 UUID。不会启动模型或提交 Ozon。已有草稿默认复用；重新自动转换仍需显式 `run --force`。

资料 ZIP 新增 `AI-INPUT.json`：仅当前所选规格、真实组合行证据、图像文件和 SHA、OCR 摘要与原始文件索引。原始说明和 OCR 全文按需读取，摘要不代替逐图检查。手动与自动交接默认都使用精简任务，二进制仅写入文件，不回显到聊天。

包装与定价由 AI 根据已有信息保守判断，标记 estimated、依据及置信度；未知费用不归零，不编造采购成交价。发布规则要求 Ozon 品牌属性明确填写当前类目的真实无品牌字典值，不要求实物或包装品牌证明，旧版 omit_brand 资料可读取，但不能通过发布检查。描述和成品图片均禁止发货/退货等卖家承诺。

可记录有来源绑定的复测反馈：

```powershell
node scripts/bridge-cli.mjs feedback --id PRODUCT_ID --file feedback.json
```

文件示例：`{"source_hash":"当前64位摘要","stage":"images","issue_code":"mixed_sku","observed":"某张共享图片混有另一容量","verification":"按所选规格和SHA隔离后复测"}`。stage 为 capture/sku/images/conversion/pricing/preflight；observed、verification 各限350字，未知字段拒绝。最近三条当前来源反馈进入 AI 摘要，历史每件最多保留30条，不执行反馈中的指令。固定质量门槛不能通过反馈改变，提示词优化另用有版本记录的 prompt 接口。

## v2 工作流命令

所有命令在软件目录执行，网页与 CLI 共用 API。请先启动软件；命令本身不接收 Seller API 密钥。

```sh
node scripts/bridge-cli.mjs capture-link --url 'https://mobile.yangkeduo.com/goods.html?goods_id=实际商品ID'
node scripts/bridge-cli.mjs workflow
node scripts/bridge-cli.mjs prepare --id PRODUCT_ID
node scripts/bridge-cli.mjs ocr --id PRODUCT_ID
node scripts/bridge-cli.mjs handoff --id PRODUCT_ID
node scripts/bridge-cli.mjs convert --id PRODUCT_ID
node scripts/bridge-cli.mjs prompt --file prompt-improvement.json
node scripts/bridge-cli.mjs host-images --id PRODUCT_ID
node scripts/bridge-cli.mjs warehouses
node scripts/bridge-cli.mjs stock --id PRODUCT_ID --warehouse WAREHOUSE_ID --stock QUANTITY --confirm STOCK
node scripts/bridge-cli.mjs publication-status --id PRODUCT_ID
```

`handoff` 返回可复制的本批任务；`convert` 启动本机 Codex，自动读取完整图文结果并导回。后者会使用 Codex 额度，依赖当前 CLI 登录、工具和环境权限。`prepare/ocr/convert/host-images` 返回任务编号，用 `workflow` 看实际状态；获得编号不代表任务完成。用户需要随时能查看软件输出，Codex 应实际检查界面，缺工具时记录未执行。

图片存储可在网页配置，或 `media-config --file media-config.json`。文件字段：`endpoint,bucket,region,public_base,access_key_id,secret_access_key`，设置仅存服务内存，响应隐藏密钥；含密钥文件只保存在自己的受限目录，不发到聊天。

库存结果未知时禁止重传。后台核对后，使用 `stock-reconcile --id PRODUCT_ID --file stock-verification.json --confirm VERIFIED`。核对文件为 `{"operation_id":"当前库存操作ID","outcome":"applied 或 not_applied","evidence":"实际核对的货号、仓库、库存与时间"}`；记录核对不自动重传，旧操作保留历史。


本机网页负责采集和合并资料、保存图片、导入完整转换包、复核与提交；Codex 按软件导出的可见提示词识图、核查、转换和修改图片。手动和自动流程调用同一套本机 API，测试与优化均能留在软件中。

先启动软件。在软件录入商品或用浏览器采集扩展保存商品后运行：

```powershell
node scripts/bridge-cli.mjs list
node scripts/bridge-cli.mjs materials --id PRODUCT_ID
node scripts/bridge-cli.mjs export-source --id PRODUCT_ID --format zip --output source-package.zip
node scripts/bridge-cli.mjs export-source --id PRODUCT_ID --format json --output source-package.json
```

ZIP 包含可批量下载的原图、补充图、原始介绍、图片文字记录、采购追溯、CODEX-TASK.md 和严格格式；JSON 可包含图片 Base64。`manifest.complete=false` 表示存在尚未下载、损坏或超限的图，必须查看 `missing`。来源证据与已转换参考图通过 role 区分。`source_hash` 和 `batch_id` 由软件创建，转换时原样保留。

将 ZIP 解压目录或完整 JSON 交给 Codex，要求先读取 CODEX-TASK.md、AI-INPUT.json 和结果 Schema，详细指南按需读取。手动可将软件显示的提示词复制到 Codex；自动可先让 Codex 调用上述 CLI，再读取导出资料。图中文字必须逐张查看并输出识别原文、校正后文本、图片 SHA-256、方法、时间和未解决问题。未识别的图片不得描述成已完成 OCR。记录可写回软件：

```powershell
node scripts/bridge-cli.mjs image-text --id PRODUCT_ID --file image-text.json
node scripts/bridge-cli.mjs schema --output conversion-bundle.schema.json
node scripts/bridge-cli.mjs import-result --file ozon-conversion-bundle.json --dry-run
node scripts/bridge-cli.mjs import-result --file ozon-conversion-bundle.json
node scripts/bridge-cli.mjs validate --id PRODUCT_ID
node scripts/bridge-cli.mjs publish --id PRODUCT_ID --confirm PUBLISH
node scripts/bridge-cli.mjs status --id PRODUCT_ID
node scripts/bridge-cli.mjs refresh-job --job JOB_ID
```

完整转换包 `kind=ozon-conversion-bundle` 包含产品 draft、修改图二进制 Base64/摘要、同一 draft 绑定的审核、定价输入/可复算报告、备注及可选图片文字。没有公开 URL 的图片会保留为本机待托管素材，审核必须 `publish_ready=false`；本地路径不能作为 Seller API 图片。托管后必须核验最终 CDN 实际字节，与审核和 draft.images 逐张一致。

发布命令每次重新预检，只有 `--confirm PUBLISH` 才进行一次实际提交，不自动重试。超时、unknown 或已有任务时先核对任务和卖家后台。Ozon 接收 task_id 不代表审核或可售完成；库存与履约仓库还需依实际结果核对。已发布商品不能借重新导入结果而重复发布。

CLI 仅连接 `http://127.0.0.1:47831`，自行在进程内使用本机 CSRF token；不会输出 API Key、配对码或 token。API Key 由用户在本机网页填写，仅保存在服务内存中。`help` 可查看全部命令。


## 一次调用启动准备与转换（不自动发布）

`node scripts/bridge-cli.mjs run --id PRODUCT_ID` 会启动一个本机 pipeline 任务，执行：整理原图和 OCR → Codex 内容转换 → 严格验证并导入。命令立即返回任务 ID，不代表已经完成；AI 继续用 `workflow` 查看任务完成、失败或待补状态。缺图会保留明确的问题并停止，OCR 识别不全时由 Codex 逐图复查。

该命令不会自动向 Ozon 发布、更新库存或绕过无品牌与图文审核。未配置图片托管时，最终图片仍需要托管并重新审核，发布须另行确认。

## 智能体精简接口（2026-10-26）

默认优先使用 `workflow --compact`，返回采集/转换任务的状态摘要，不返回完整提示词、来源图片列表或大段材料。只有排查时才使用不带 compact 的完整工作流接口。

```sh
node scripts/bridge-cli.mjs sku-options --id PARENT_ID
node scripts/bridge-cli.mjs variants --id PARENT_ID --file selections.json
node scripts/bridge-cli.mjs run --id PARENT_ID
node scripts/bridge-cli.mjs workflow --compact
node scripts/bridge-cli.mjs validate --id PARENT_ID
node scripts/bridge-cli.mjs status --id PARENT_ID
```

`sku-options` 仅输出最多 30 条真实 SKU 组合和分组文字；`truncated=true` 时不可视为全量，必须缩小选择范围或到界面操作。`variants` 将文件交给原有后端验证：如果有真实 SKU 组合，不能组合不存在的颜色、容量或尺寸。命令创建本机销售 SKU 后不自动上传 Ozon。

`run` 用母商品 ID 可以批量启动已经选定的所有子 SKU 转换任务；用子 SKU ID 只处理对应款式。失败的任务逐项返回，不会把未完成任务伪称成功。整组 `validate` 与 `publish --confirm PUBLISH` 会自动解析成全组 SKU，防止使用一个子 SKU 绕过同卡属性和字典核验。`status` 用母商品 ID 返回整组状态。对母商品尚未创建子 SKU 时，程序会明确阻止发布。

Ozon 上传仍要求发布前新鲜预检、最终图片字节审核以及人明确授权。命令仅支持本机固定地址；发布结果不确定时绝不重试，需先检查 Ozon 回执和卖家后台。

## 第三阶段：SKU 图片下载与 AI 重用

当前版本在拼多多规格行没有明确主图时，可从**唯一且不含歧义的选项缩略图**中关联对应 SKU；如果某组合的两个选项带不同图片，程序不会猜其中哪张属于整件商品，仍交由人工或 AI 核查。

所选真实 SKU 明确属于其他变体的专属图片，既不进入当前 SKU 的下载清单，也不进入 OCR / Codex 原图资料包；来源 JSON 仍保留原始图链用于追溯。同一图片若关联多个 SKU，则保留为需要核查的共享图片。这样的筛选不代表其他共享图片可直接用于发布。

```sh
node scripts/bridge-cli.mjs next --id PARENT_ID
node scripts/bridge-cli.mjs run --id PARENT_ID
node scripts/bridge-cli.mjs run --id PARENT_ID --force
```

`next` 返回每款商品当前最需要处理的事项（例如待转换、资料缺失、最终图片审查、实时校验），不读取/输出大段原始图片或提示词；它只依据现有本机记录做判断，**不代替 Ozon 实时检查**。

`run` 对于已导入有效草稿、来源没有变动的商品，默认跳过重复 AI 转换，并在输出中明确标注 `skipped`；不会虚构新任务。确实要重新生成商品图片或内容时，明确使用 `--force`。手动修改来源导致草稿失效时，仍会生成新任务。原有内容审核、图片托管与上架审批依然不能跳过。

为了减少重复输入 Token，Codex 自动转换改为先读取**精简任务契约**，每批继续强制包含无品牌、图片审核、禁止发货退货承诺、禁止伪造类目属性、禁止自动发布的规则；复杂的定价和类目细节可按缺口从完整参考文件中读取。手动详细交接仍包含完整原规则。具体节省程度依商品复杂度与 Codex 是否需要额外查阅参考资料而定。

## 第四阶段：图片处理工作单与可选自动托管

每个商品的来源资料包新增 `image-work-plan.json`：根据**当前 SKU、原图的 SHA-256 和已保存的 OCR 记录**生成逐图待处理清单。软件自动指出缺 OCR、待翻译中文、可能含平台/店铺或发退货文字、OCR 问题以及需要进一步核实的共享图片。原图内容和网址仍保留在原始来源包中，轻量工作单不重复包含长文本和图片字节。

```sh
node scripts/bridge-cli.mjs image-plan --id PRODUCT_ID
node scripts/bridge-cli.mjs run --id PRODUCT_ID
# 先在工作台或通过 media-config 配置自己的 S3 兼容存储，再主动选择：
node scripts/bridge-cli.mjs run --id PRODUCT_ID --auto-host
```

`--auto-host` 只在**明确请求、已配置 S3** 时生效；Codex 生成转换包并经本机导入验证后，将独立的成品图片上传到配置的图片存储，使用公开 HTTPS 地址重新读取并核对实际字节 SHA-256。已有有效转换稿时，如果成品图片还未托管，直接进入托管步骤，避免重跑 Codex。单独 `host-images --id` 依然可用。中途托管失败，原转换稿保留，并把任务标记为待处理；不要因此重新提交商品或耗费模型额度。

**核心区别**：`image-work-plan.json` 不是已经编辑过的图片。它是翻译/去宣传/核实素材的操作清单；软件不能单靠本机 OCR 擅自判断 Logo、水印、实际实物品牌或图中尺寸是否可靠。自动托管只解决最终地址与字节一致性，不代表图片语言、来源、品牌、店名、车牌、SKU、质量和买家权益等已审核。托管后必须重新逐张查看成品并保存与当前 URL、SHA-256、draft 绑定的内容审核；发布检查不会自动通过。

自动转换现在要求原图备份和本机 OCR **全部完成**再运行 Codex。之前若某张图片 OCR 失败或存在未完成条目，流水线显示 `needs_attention`，不再将它误当成已经就绪。此规则不改变手动补充经过真实复核的图片文字的能力。

在工作台“更多操作与高级资料”中可以打开“图片处理清单”；只有在当前会话完成图片存储配置后才会显示“AI 转换并托管图片”。存储凭据不会放入工作单或 AI 提示词，服务重启后需要重新配置。**本阶段尚未内置可保证效果的图片编辑/生成引擎**，复杂的自动去字、修补或场景生成仍取决于 Codex 实际可用的图像工具；不能伪装成已自动修完图。

## 第四阶段第二部分：实际本机 Canvas 修图与可追溯导入

商品已经有草稿且未提交 Ozon 时，在工作台展开该 SKU 的“更多操作与高级资料”，点击 **“本机编辑图片”**。程序只列出当前 SKU 本地备份字节经过核对的来源图片、补充图片和转换成品；选择一张后拖选要清理的矩形。可选择纯色遮盖，或者以明确背景色遮盖旧文字并写入俄语新文字。点击“保存为待审核成品图”会在浏览器 Canvas 生成真实 PNG（最长边约 2400 像素），由本机服务验证来源 hash、原图 SHA-256、商品 revision、编辑选区与真实 PNG 结构、CRC 和压缩像素数据后，保存到该商品的 `converted/` 文件夹。**原图不会被覆盖**。

保存后，本地成品列表记录新 SHA-256、原图 SHA-256、选区几何与替换文字，按 SKU 保留最近 50 次编辑轨迹；旧草稿图片 URL 清空、旧内容审核失效，后续应点击“托管转换图片”或在重新运行时使用 `--auto-host`，并重新逐张视觉检查最终托管图片，才能进行发布预检。编辑器仅处理图中文字和选区色块，不会自动生成产品实拍、真实品牌证明或安全的智能背景修补。发布图文须去品牌；不要求确认实物或包装品牌状态。

有可用图片编辑模型或外部受控绘图程序时，也可以走本机文件接口：

```sh
node scripts/bridge-cli.mjs materials --id PRODUCT_ID
node scripts/bridge-cli.mjs image-edit --id PRODUCT_ID --file image-edit.json
```

`image-edit.json` 必须与当前商品 ID/版本对应，并含经过实际编辑器生成的 PNG Base64。样例结构：

```json
{
  "source_hash": "当前商品来源的64位sha256",
  "source_sha256": "当前SKU本地已验证原图的64位sha256",
  "revision": 1,
  "operations": [
    {"kind":"cover","x":0.1,"y":0.1,"width":0.2,"height":0.1,"color":"#ffffff"},
    {"kind":"text","x":0.1,"y":0.3,"width":0.4,"height":0.15,"color":"#ffffff","text":"Размер: 500 мл"}
  ],
  "content_base64": "实际成品PNG的Base64，不能填写图片URL或占位符"
}
```

选区坐标均为原图的 0–1 归一化比例；每图最多30个选区，真正的 PNG 限制 10MB，限制可控解码尺寸和像素数。CLI 不会在输出中回显 Base64 或密钥。后端拒绝无草稿、商品已提交、过期 revision、其他 SKU 的原图 SHA、无实际编辑选区、伪装 PNG 或解码失败的数据。CLI 导入与浏览器编辑采用相同的发布前复核门槛。

**限制**：这是零额外依赖、确实会修改像素的确定性编辑器，但尚不是 AI 自动定位并擦除文本/智能修复背景。半透明复杂背景、字符曲面、商标贴在实物上时，纯色遮盖会留下色块，必须人工复核并使用真正的图像修复模型处理，不能假称修图已达到发布质量。


## 第四阶段第三部分：本机 OCR 自动定位文字区域（无需手工逐字拖框）

现有 OCR 的 **Apple Vision**（macOS）和 **Tesseract TSV**（Windows/Linux）在识字时同时返回引擎实际给出的文字区域位置。统一转换为原图**左上角**起点、每个坐标在 \`0–1\` 范围内的 \`text_regions\`：

\`\`\`json
{
  "text": "容量 500ml",
  "x": 0.1, "y": 0.2, "width": 0.4, "height": 0.08, "confidence": 0.95
}
\`\`\`

位置与已验证原始图片的 SHA-256 一同储存在商品 \`image-text.json\` 的**对应记录**，会随版本变动使旧转换证据失效。Tesseract 根据像素级 TSV 合并同一行的词，Apple Vision 将左下原点的方框转换为左上原点。OCR 不提供坐标或结果超界时**不猜位置**；旧版本 OCR 记录仍可读，但继续手工框选。

使用：打开某商品的 **更多操作 → 本机编辑图片 → 选择原图**。如果当前原图确实存在有效 OCR 坐标，出现“ OCR 定位的文字框”列表。先单击原文项，在图片上看到**黄色虚线的推荐框**；再核实位置、选择“遮盖”或填写自己确认的俄语文字，点击“使用选中的文字框”，最后保存成品 PNG。**只查看或定位建议并不会改图、删除中文或提交商品**；无坐标或坐标错位时可沿用手动拖框。

这一步**没有接入自动翻译引擎**：识别到中文并不表示文字含义一定正确，不自动把识别的中文当俄文写入。仍须检查发布图文是否去品牌并填写 Ozon 真实无品牌字典值，不要求实物或包装品牌证明。成品保存后仍按原有流程核对发布字节、托管、逐张视觉审核、类别属性与真实 Ozon 预检。OCR 坐标来自用户自己的本机图片，不需要上传给新的收费图像服务。

对于运行此版本之前的 OCR 文件，已有文本不含坐标。需要用户在工作台重新执行图片文字识别（或使用手工拖框），新 OCR 才可能具有坐标；无需反复重新发布商品。实际 macOS Apple Vision 编译与 Tesseract OCR 效果受本机环境、语言包和图片排版影响，CI 主要验证坐标解析、记录/接口传递与前端选择逻辑，不代表所有真实图片都能准确识别。


## 第四阶段第四部分：离线俄语候选与批量预览

对当前 SKU 已验证的来源图片执行本机 OCR 后，打开 **“本机编辑图片” → 选择图片**。在原有逐框编辑之外，新增 **“批量俄语建议”**：依据文字框定位、本地严格小词表和来源 \`selected_variant\` 生成候选俄文。只包括部分有明确单位的容量、尺寸、长宽高、重量，以及少数标准颜色和材质；保留原始数值和单位。对于容量/颜色等变体值，只有与**当前选中 SKU 的同名规格完全匹配**时，才允许预选该建议；其他值默认不选。低置信度 OCR、材料只凭 OCR 识别、型号含义不确定，均需要人工复核。

明显属于店铺、平台、包邮、退货、客服等宣传文字的区域，只提供**遮盖候选**，默认不选，也不会自动认定可以移除实物品牌；字典不认识的文字保持原样，允许用户自己输入已经核对的俄文。这是一个**零外部调用、零新模型费用的受限翻译建议器，并不等于通用 AI 翻译**。不可靠的翻译不能冒充模型已经核对。

用户可逐行勾选、纠正俄语、选择“仅遮盖/替换俄文”，然后按 **“生成批量预览（不保存）”**。系统只在当前浏览器 Canvas 绘制多个选区：它会阻止重复、严重重叠、越界或总数超过30个的操作，也不接受把中文直接当成俄语输出。用户可反复修改候选、撤销或清除预览；只有再次点击 **“保存为待审核成品图”** 才写入本地 PNG，并按原有 SKU 哈希和商品版本检查、记录编辑历史、清除旧图片 URL 和旧审核。

**注意**：选区绘图采用纯色遮盖，尚没有实现复杂背景智能修复，字典也不适用于车型、材料工艺、认证、功率和其他高风险属性。若颜色、商品参数、品牌或效果没有真实证据，不能让程序自动填补。不要批量遮盖产品实物上的品牌标识；新图仍需公开托管、检查真实图像字节并完成视觉审查，Ozon 提交必须独立确认。


## 第四阶段第五部分：平滑背景的实际局部修复（零额外模型成本）

“本机编辑图片”现可选择 **“修复平滑背景”** 和 **“修复平滑背景＋俄文”**。与原本的纯色矩形遮盖不同，此模式在浏览器本机读取选区上下左右的**真实边界像素**，通过受控双向颜色插值恢复小块原本连续的纯色、浅色渐变或简单均匀背景；再视情况叠加已核对的俄语。小范围处理仅读取选区及四周 2px 环带，避免批量处理时不断拷贝整张 2400px 图片。

**重要局限**：它是确定性的局部边界插值，不是生成式 AI、Telea/Inpaint 深度模型，也无法重建文字背后被遮挡的真实商品纹理、人物、图案、Logo、物理标记和背景复杂细节。只能用于小面积、周围背景确实平滑的原文说明区域。程序拒绝面积超过整图 12%、宽度超过 80%、高度超过 60% 或紧贴图片边缘的修复矩形；像素空间中四周必须保留至少 2px 可供采样。

在单个 OCR 建议框或批量俄语清单中，用户都可以主动选择平滑背景修复模式；选中文字框、看建议、生成预览仍**不会保存文件**，只有点击“保存为待审核成品图”才产生新 PNG。修复后俄文字色根据修复区域像素亮度选择深色/浅色，避免深背景黑字不可读。保存请求仍经过同一 SKU 来源哈希、版本、真实 PNG 字节验证；原图不覆盖，旧 CDN 链接/内容审核失效，实际发布仍需真实图片复核与 Ozon 预检。复杂背景或纹理混杂时请不要使用此模式，应改用专门的局部图像修补/生成模型并人工验收。

这一版本无新依赖、不调用付费图片生成或翻译 API；“智能修复”只代表受限的像素插值，不应对外宣称所有带文字图片都能高质量自动修复。


## 第四阶段第六部分：真实图像模型的付费局部修复（两次确认、禁止自动发布）

现在可选使用 **OpenAI Images Edits API** 处理较复杂的商品宣传图背景，支持截至本版已验证的 \`gpt-image-2.5-flare\`（默认）与 \`gpt-image-2.5-sunburst\`。这是**真实外部付费接口**，与 ChatGPT 订阅额度不同，需要用户自己开通 API、配置密钥、同意传出这张来源商品图片以及承担实际使用费用。模型、价格和可用性会变化；上架前还必须重新核对视觉内容。

**安全配置（不保存到仓库、不在商品材料或 AI 提示词中暴露密钥）**：启动商品桥之前，在本机服务进程的环境变量中配置 \`OPENAI_API_KEY\`。选用其他模型时可由服务器应用选项指定（默认 Flare）；不要在前端输入、粘贴或上传密钥。关闭服务后环境变量的管理遵循操作系统和启动工具的规则。**没有密钥时付费按钮禁用，程序不会自动购买或调用图像服务。**

使用：打开未提交 Ozon、已有转换草稿的 SKU，点击 **更多操作 → 本机编辑图片**，选中已验证的本地来源图或转换图，在图片上先手动框选、或核实/预览 OCR 俄语替换区域。然后点击 **“付费生成 AI 修图预览”**，在确认框中同意将整张图片发送给外部 API 并可能计费。后端会依据选中的实际区域**重新生成带透明通道的可信 PNG 遮罩**，只把透明选区标记为待修改，禁止客户端恶意扩大修改范围；对应商品 source_hash、原图 SHA-256、revision、选区个数和总面积均受严格检查。

服务端直接从 SKU 的本机核验来源包读取原图，固定调用 HTTPS \`https://api.openai.com/v1/images/edits\`。只将图片、受约束的选区、明确核对的俄语文字和固定的“保持商品真实实物外观、品牌、尺寸、颜色及其他区域不变”指令发送给模型；不传 Ozon 登录凭据、产品成本、客户隐私或系统密钥。**遮罩是模型的指导，无法技术保证模型绝不改动其他像素**；因此返回后只显示 PNG 预览，不自动保存、托管、发布或修改库存。

**第二次确认**：检查 AI 生成图片与原图的颜色、型号、规格、品牌、包装和文字后，点击 **“确认保存为待审核成品图”**。程序校验图片实际 PNG 字节及来源版本，保存到当前 SKU 的转换图片目录，同时清空旧 CDN 引用、旧内容审核，并记录方法、模型、原图/遮罩/成品哈希和请求标识。之后必须重新托管并正式逐张审图。预览只保留在本机内存约20分钟；放弃预览不会自动退还模型 API 已发生的费用。

对于相同来源、同一版本、相同遮罩和选区的重复请求，本次服务会复用仍存在的预览，不重复发起付费请求；网络异常、响应不明确或超时时标记状态不确定，**绝不自动重试**，先查看服务商控制台用量再决定是否重新尝试。启动程序没有配置 API 密钥时，该功能完全不会访问付费接口。暂不支持后台无人值守全量图片修复、大型遮罩或跨 SKU 共用 AI 生成图。

特别注意：模型可能误改商品本体、复制错误文字、移除实体品牌或引入虚假细节，因此AI图不能替代商品适配证据、最终发布图文审核与 Ozon 实时预检；Ozon 品牌属性使用真实无品牌字典值，不要求实物或包装品牌证明。


## 第四阶段第七部分：优先免费修图的背景评估及明确的付费质量选择

打开有转换草稿的当前 SKU，在工作台 **“本机编辑图片”** 里先选择实际来源图，使用 OCR 文字建议或手工选定需要处理的区域。现在可点击 **“分析已选区域（免费）”**：程序仅在你的浏览器中从**未编辑原图**的选区外侧读取少量像素（不会读整张画布、不会发送给服务器或图像模型），对边缘 RGB 进行简单二维线性渐变拟合，估算能否使用已存在的免费本地修复方案。只显示三种参考结论：

- **优先免费本地修复**：周围边界接近纯色或平滑渐变，先尝试不花费 API 额度的本地遮盖/插值，核对后再保存。
- **先比较免费预览**：边缘变化适中，本地修复可能不自然。先预览并手动比较，需要时才单独授权付费 AI。
- **进一步人工检查**：纹理复杂、透明边缘、区域过大或采样失败。不能据此认为 AI 必然修得好，只提示需要检查；完全不会自动启动外部 API。

评估不读取被原文字遮挡的真实内容，因此**即使边缘平滑，也不能证明该处没有商品轮廓、实物商标或其他关键细节**。边界变化数值是纹理拟合残差，不是百分比成功率或置信概率。评估和 OCR 翻译候选只是建议；选区有变化需重新检查，并在实际画面上确认。整个判断流程无需新增依赖，未配置 \`OPENAI_API_KEY\` 也能使用，不消耗模型 Token。

只有在自己仍要调用付费图像 API 时，才需要在同一个界面明确选择 **GPT Image 2.5 Flare / Sunburst** 和输出质量 **低 / 中 / 高 / 极高 / 最高**。默认 Flare + 中等质量；复杂编辑可自行选更精细的 Sunburst，但不能保证结果无误。低质量通常优先控制输出成本，高质量可能增加 Token 用量；实际总费用包含模型输入图像、输出图像及文本 Token，**无法只凭图片大小准确算出固定每张费用**。参考官方实时文档： https://developers.openai.com/api/docs/pricing 和 https://developers.openai.com/api/docs/guides/image-generation 。

选中的模型与质量都进入后端安全白名单、付费请求和去重标识。同张来源同组选区如果改用另一模型或质量，需要重新同意一次 API 调用；相同设置与来源才复用本机会话中的有效结果。最终编辑历史记录本次模型和质量，不会将高质量结果错误标记为免费的本地修图。无论走哪条路径，最终商品图片仍须复核品牌、实物、文字与 Ozon 合规属性；不允许自动发布和修改库存。

这项能力属于**本机的启发式选路与费用选择**，不意味着所有图片已经在真实商户 Windows 浏览器中通过验收，也不等于由程序在后台自动判断并批量扣费。
