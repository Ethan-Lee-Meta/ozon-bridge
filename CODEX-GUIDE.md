# 商家使用说明：Codex 中间交接

## 职责与完成标准

本机软件负责采集、图片下载、批次文件、结果导入、校验和 Ozon 提交。Codex 负责无品牌俄语文案、类目属性匹配、包装参数查询/估算、按商家规则测算售价、发布内容审核与依据记录。软件不会暗中调用 AI 或绕过商家规则决定售价。

已完成两款商品的真实采集、结果往返、Ozon提交及卖家后台在售核验：首款SKU6055906693，第二款SKU6063990825，均库存100。详见OZON-LIVE-RESULT.md、SECOND-PRODUCT-RESULT.md和TEST-REPORT.md；它们是历史实际结果，不代表通过后来新增的全部内容标准。Edge/Chrome扩展完整安装发送仍待验证。商品建卡、审核、库存履约配置和最终可售分开核验。

## 每批只发一个短指令

1. 启动商品桥，在已登录拼多多的浏览器中采集，检查所选规格和需要的图片。
2. 先在商品“采购/俄罗斯核实”填写中国采购URL、中文搜索词、俄罗斯市场依据；汽车件另填中俄车型/代际/年份/车身/改款和本件适配依据。需要增加介绍或参考图时保存“补充图文”。未知保持待核实，Codex可先研究；保存任何新证据后再勾选同类商品，“备份图片”“打包给Codex”。参考图不自动当发布图，本体/包装缺失可在交接中研究。
3. 打开 Codex 交接，点击“复制本批提示词”，发给可以读取本机文件的 Codex。本批任务自动包含 Skill、输入、Schema、输出和辅助命令的绝对路径。
4. Codex 保存 `ozon-conversion.json` 和 `conversion-notes.md` 后，在商品桥点击“读取 Codex 结果”。第二个文件供你检查来源和估算，不导入软件。
5. 查看俄语文案、规格、参数依据、定价侧车、逐图审核结果和待补充项。定价报告可用后，按当前店铺已确认的 CNY 回填预算售价；切换店铺或合同币种变化时重新确认，属性仍需真实类目匹配。
6. 软件执行 Ozon 实时校验；全部报错解决后再查看请求预览、确认提交、查询回执。

```text
data/batches/<批次 ID>/
  codex-input.json         固定输入，包含原商品 ID 和来源 hash
  CODEX-TASK.md            本批短任务，引用固定 Skill
  conversion.schema.json  本批 JSON 输出结构
  ozon-conversion.json    Codex 生成，软件只导入这一份
  conversion-notes.md     Codex 生成，包装查询和估算的可读复核记录
  content-review.json     最终无品牌图文审核侧车；每张发布图逐条复核
  pricing/<商品ID>/
    pricing-input.json    单件成本/费率/汇率输入侧车，kind=ozon-pricing
    pricing-report.json   定价脚本生成的证据侧车，kind=ozon-pricing-report
```

输入与结果均为UTF-8 JSON。批次包含supplemental参考素材元数据、listing_context、listing_context_sha256、local_traceability。来源、补充资料及已保存发布上下文共同绑定source_hash；变化后旧draft/审核失效，先保存再重新打包，不能手改hash。多商品结果每条出现一次。

如果市场或适配资料需由Codex研究，可从当前单件GET `/api/products/:id/listing-context`导出，按固定Schema另存`listing-context.<id>.json`建议件，再回表单保存同样内容并重新打包。此建议件不送转换入口；当前没有通用上下文文件导入按钮。详见[发布上下文格式](FORMATS.md#10-俄罗斯发布上下文product-listing-context)。

“俄罗斯规则与采购追溯”页长期显示店铺规则和Ozon→中国来源对应表；商品行也显示采购URL和可复制的中文搜索词。卖家offer、Ozon内部product_id和买家SKU分栏，取得真实SKU后才记录商品URL。已导入商品允许补本地采购/市场映射，不会改历史draft/hash/状态或重新提交；这也不代表平台图文已更新。

补充图文可单独下载为kind=product-supplemental、schema_version=1.0的补充件，携带id/source_hash、description和base64图片；按软件实际模板使用，不送转换结果或Ozon入口。最多20图、单图解码不超过10MB、总解码不超过40MB；本机路径和参考图元数据不混入draft。详情见 [补充图文格式](FORMATS.md#9-补充图文product-supplemental)。

## Skill 和详细提示词

完整 Skill 随软件提供：`.agents/skills/pdd-to-ozon-content/SKILL.md`，参考文件在同目录 `references/`。在 Codex 中以本软件文件夹为项目工作目录时，可按 Codex 的本地发现规则使用该项目 Skill；若暂未出现，重启后重试，或者直接让 Codex 读取本批任务给出的 Skill 路径。无需安装到全局目录。

也可使用根目录 `CODEX-CONVERSION-PROMPT.md` 的独立详细提示词。网页“下载详细提示词”提供同一文件。平常复制短任务即可，无需每次将整份详细提示词、所有图片、整页 HTML 或历史商品库贴到聊天。

参考：[OpenAI 本地 Skill 文档](https://learn.chatgpt.com/docs/build-skills)。Skill 按需读取参考文件能减少重复上下文；这不代表处理图片、研究新商品或生成内容不消耗 token。

## 包装规则与依据

Codex 先确认单件或套装规格，再查本商品包装数据、同款或相近商品；仍缺失时按本体、材质、拆装与包材估算。包装估算与下述费用预算分别记录，不能据此编造品牌、认证、包含物或性能。

启用估算时，结果 `parameter_evidence` 各字段保存 kind、value、basis、confidence，并尽量附链接和 min/max 范围。详细查询日期、原始字段、相似性及推导放在 `conversion-notes.md`。关闭估算时，只能使用本商品实测或供应商明确包装数据。

图片只有本体尺寸/净重时，不能直接说它们是包装尺寸/毛重。估算结果会在上传预览提示；以后取得实测数据可以替换数值及对应证据。

## 所有商品的固定发布内容规则

拼多多页面标注的品牌不直接决定实际发货 SKU；先核实**实际所售商品无品牌**，再按当前类目无品牌字典发布，不能靠去logo把带品牌实物任意改无品牌。审核brand.product_unbranded=true及evidence记录实际依据，选中“Нет бренда”只证明属性选择，不证明实物。允许有据的具体兼容品牌/型号文字，不能宣称无依据OEM/原厂/官方授权。发布图文清除水印、无关品牌、店名、平台、车牌（含空白号牌）、发货/到货时效、包邮、无理由/免费退货和不能兑现的售后承诺。原source、原图和本地研究保留真实来源，不篡改hash。删除营销承诺不影响买家法定权益。

商品品牌属性只选择当前真实类目字典返回的“Нет бренда / Без бренда”及其真实 ID；查不到就保留缺失项，不能硬编码通用属性/字典 ID 或写成其他品牌。Geely Monjaro / KX11 可作为有依据的车型适配信息，例如“适配/совместимо с”，不能填为商品品牌、添加原厂/官方授权说法。未经验证的 −50…80°C、镍材质、高速绝无风噪、胶带品牌等不进入发布内容。

每张最终图片实际打开复核，OCR/正则只辅助。车辆徽标和牌照区须处理，编辑保留真实结构，编辑/裁切/托管转码后重看并对最终字节取SHA256。当前官方图文摘要及本店更严格规则见[RUSSIA-LISTING-RULES.md](RUSSIA-LISTING-RULES.md)，不要把生成的安装效果称为真实实拍或凭其证明适配。

content-review.json记录实物无品牌依据、字典、text、market/fitment、每张图最终URL/字节SHA256/六项标记及阻断项，绑定来源、草稿和发布上下文。市场需passed；汽车适配需passed，普通商品not_applicable。六标记watermark/other_brand/shop_platform/shipping_promise/license_plate/return_promise只有实际确认没有才false。旧侧车仍可读取，缺新增审核不能通过新版发布。详见[审核契约](.agents/skills/pdd-to-ozon-content/references/content-review.md)。审核JSON独立导入，不塞draft或转换入口；JSON/下载/可访问URL不代表内容通过。

## 默认定价与库存规则

本项目已获商家授权：默认目标净利率为 **25%（净利润/实际售价，不是成本加价25%）**；缺失费用可采用有依据的保守预算，并将对应输入项标为 `estimated:true`。采购、国内物流、包装操作、跨境物流、仓储履约、佣金、支付结汇、税费、推广和售后准备均逐项记录。未知费用不能静默记0；明确无此费用才填0并说明。预算结果不保证实单净利润，费率、物流、税务和售后变化时须重算。

逐商品填写 `pricing/<商品ID>/pricing-input.json`，保留原 `product_id/source_hash`，遵循 [定价输入 Schema](schemas/pricing-input.schema.json)，可从 [空白模板](examples/template.pricing-input.json) 开始。脚本输出同目录 `pricing-report.json`，包含计算式、逐项费用/来源/估算标记、售价、测算利润和缺失项。两份均为侧车，不作为转换结果导入。只有报告 `ready=true` 且合同币种已确认，才将 `price` 和对应币种回填 draft；资料不足或模型不支持时保持 `price=null`。

可售库存默认 **100**，按商家后续明确规则覆盖。它表示可售数量，不是每件商品包装内有100件。在 Ozon 卖家后台的独立库存步骤设置100，当前版不自动同步库存。将计划及实际执行/回执状态记在 `conversion-notes.md`；不要向严格 draft 添加 `stock`、`quantity`、`warehouse_id` 等未知键，也不要因写了计划就声称库存已更新。

当前店铺合同币种已确认 **CNY**。切换店铺或合同变化时重新确认；模板 RUB、网页货币符号和唯一缓存类目不能当作确认。所选规格、适配事实和真实无品牌字典值仍须核实；本次某商品的预算价格不能变成其他商品的默认售价。未决项继续留在可导入草稿中。

图片还需分别核对有权使用、俄语图文、本机制作文件、公开 HTTPS 托管以及 Ozon 能否拉取。原图下载完成不代表这些步骤全部完成。

## 离线辅助命令

在本软件目录运行（实际路径由每批任务自动给出）：

```powershell
node scripts/codex-handoff.mjs prepare --input "data/batches/批次ID/codex-input.json" --output "data/batches/批次ID/ozon-conversion.json"
node scripts/codex-handoff.mjs validate --input "data/batches/批次ID/codex-input.json" --result "data/batches/批次ID/ozon-conversion.json"
node scripts/price-product.mjs --input "data/batches/批次ID/pricing/商品ID/pricing-input.json" --output "data/batches/批次ID/pricing/商品ID/pricing-report.json"
```

prepare 保留身份/图片链接，不把来源价当售价，不默认确认 RUB，已有结果会拒绝覆盖。validate 检查严格格式、批次归属、完整成员、hash、证据与估算策略；缺失商业信息单独返回 remaining。`locally_complete` 仅表示离线检查完成；`upload_ready` 总为 false，表示仍要回软件执行实时提交前检查。离线成功不代表 Ozon 已接收或已上架。

定价脚本资料不足时仍保存 `ready=false/price=null` 的报告；支持完整分档费率，按最终售价验档、向上舍入并复算。缺少明确汇率、非线性费用或无有效价格解时不造价格。已有报告需明确加 `--force` 才更新；始终禁止覆盖输入。费用字段细节以根目录 Schema 和 CLI 为准。

这些命令不联网、不读取店铺密钥、不提交商品或库存。移动软件目录后，旧批次绝对路径可能失效；优先从工作台重新打包，或把已有结果通过文件导入。
