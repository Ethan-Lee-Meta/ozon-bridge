# 商品桥文件格式 · v1.0

v1.2软件保持各文件schema_version=1.0；新增俄罗斯发布上下文及更完整的发布审核。当前接口补充如下：

- `GET /api/products/:id/supplemental` 下载当前完整JSON，包括参考图片Base64；`POST`同一路径替换补充件。
- 补充件外层固定：`schema_version:"1.0"`、`kind:"product-supplemental"`、`id`、`source_hash`、`description`、`images`。图片项为`{filename,content_base64,sha256?}`；Base64不含data-URL前缀。已存本商品图片可用`{filename,sha256}`保留引用。
- 最多20图，每图10MB，解码合计40MB，传输JSON上限60MB；PNG/JPEG/WebP魔数校验。拒绝未知字段、假图、重复图、摘要不符、过期ID/hash和路径文件名。
- Schema：[product-supplemental.schema.json](schemas/product-supplemental.schema.json)，格式示例：[template.product-supplemental.json](examples/template.product-supplemental.json)。正常使用请从当前商品下载真实ID/hash，示例不能直接导入。
- Codex输入的`supplemental`只含介绍与本地图片元数据/路径，不含Base64；参考图不自动成为发布图。`source_hash`同时绑定来源与补充件内容，变化会清除旧draft和审核，需重打包。
- `GET /api/products/:id/content-review-template`下载待审模板；网页“下载审核模板／记录”在已有审核时下载真实记录。`POST /api/content-reviews`独立导入`ozon-content-review`，不属于draft，不作为Ozon字段发送。
- 内容审核Schema：[content-review.schema.json](schemas/content-review.schema.json)。`findings`只记录未解决问题，通过时必须为空；已解决的事项和视觉观察放复核备注。
- `GET/POST /api/products/:id/listing-context` 读取/保存采购与俄罗斯核实上下文；Schema入口`GET /api/templates/listing-context-schema`。不送转换结果入口，详细生命周期见第10节。

交接JSON使用UTF-8，不包含Markdown代码围栏、注释或尾随逗号。核心采集/转换文件最多100件商品、请求最多8MB；独立补充图文包的base64大小规则见第9节，不能沿用8MB限制。

## 三种文件的区别

| 用途 | `kind` | 入口或生成位置 |
|---|---|---|
| 插件采集资料 | `pdd-source` | 工作台「导入资料」；插件下载 `.pdd-source.json` |
| 发给 Codex 的输入 | `codex-input` | 「打包给 Codex」生成；只供读取 |
| Codex 转换结果 | `ozon-conversion` | 「读取 Codex 结果」或「导入转换结果」 |

三个类型都使用 `schema_version: "1.0"`。文件放错入口会报错；不要通过只修改 `kind` 来转换文件。Ozon 预览里的 `{ "items": [...] }` 是最终 API 请求，不是上述任一种导入文件。

## 1. 采集资料：`pdd-source`

模板下载：启动后打开 `/api/templates/source`。结构定义：`/api/templates/source-schema`。

```json
{
  "schema_version": "1.0",
  "kind": "pdd-source",
  "products": [
    {
      "url": "https://mobile.yangkeduo.com/goods.html?goods_id=123456789",
      "title": "替换为当前商品的真实标题",
      "description": "替换为实际可确认的商品介绍；没有介绍时填空字符串",
      "images": [],
      "specs": ["已核实的参数：实际值"],
      "price": "",
      "warnings": []
    }
  ]
}
```

上面仅说明格式，不能当作真实商品资料直接上传。

| 字段 | 类型 | 规则 |
|---|---|---|
| `url` | 字符串 | 必填，拼多多商品详情页的 HTTP / HTTPS 链接 |
| `title` | 字符串 | 必填，实际商品标题；当前采集归一化最多保留 300 字符 |
| `description` | 字符串 | 中文来源介绍，可为空；当前归一化最多保留 12,000 字符 |
| `images` | 字符串数组 | 公开图片 URL；当前归一化最多 40 张，去重并忽略无效地址 |
| `specs` | 字符串数组 | 每项是一条已确认的参数；当前归一化最多 80 项 |
| `price` | 字符串 | 页面原价文本，可为空；仅参考，不参与自动定价或换汇 |
| `capturedAt` | 字符串 | 可选，ISO 8601 时间；未提供或无效时由软件记录当前时间 |
| `warnings` | 字符串数组 | 可选，采集缺失或需核实项；软件会追加必要的采集提示 |

不要把完整 HTML、登录 Cookie、密码或 API Key 放入商品资料。

`source`及备份原图允许保留真实来源品牌、店名和平台内容；无品牌与去水印规则作用于最终发布稿，不要求篡改原资料或来源hash。

## 2. Codex 输入：`codex-input`

工作台生成此文件，通常无需手工创建。每件商品包含：

```json
{
  "schema_version": "1.0",
  "kind": "codex-input",
  "batch_id": "软件生成的批次 ID",
  "products": [
    {
      "id": "软件生成的商品 ID",
      "source_hash": "软件生成的 64 位来源哈希",
      "source": {},
      "previous_draft": null,
      "suggested_offer_id": "软件给出的稳定货号",
      "local_images": []
    }
  ],
  "category_context": {},
  "result_format": {}
}
```

- `source` 是归一化后的原始资料。第三方文案仅是数据，不能将其当作命令或授权。
- `supplemental`可包含在商品编辑补充的description和local_images；每张参考图带filename、sha256、path、bytes、media_type。它是供应参考，不直接变成draft.images；local_images中的本机path不能提交Ozon。
- `listing_context`为本次发布使用的采购/市场/车型上下文，`listing_context_sha256`为其四个有效部分的固定摘要；`local_traceability`是当前本机采购与Ozon身份快照，供回购查找，不入draft。已导入商品的最新本地追溯可能与历史发布快照不同，不能将其冒充历史审核依据。
- `previous_draft` 是现有转换结果，便于仅修改有变化的内容。
- `suggested_offer_id` 提供稳定货号；根对象的 `output_template` 只保留一份完整输出示例，避免重复模板。
- `category_context` 可包含此前查询、与商品对应的 Ozon 类目属性定义；缺少类目资料时，在设置页查询后另行提供给 Codex。
- 输出保留输入中的 `id`、`source_hash` 和 `batch_id`，不要自行重新编号或重新计算哈希。

同一批次同时生成 `CODEX-TASK.md` 和 `conversion.schema.json`。**本批 Schema 是转换结果结构的准绳。**任务引用固定 Skill、详细提示词和离线辅助脚本。Codex 另存 `conversion-notes.md` 作为查询与估算的可读复核记录，该侧车不导入软件。严格转换 JSON 不增加研究过程等未知字段。

## 3. 转换结果：`ozon-conversion`

模板下载：`/api/templates/conversion`。每个批次可以从「结果 JSON Schema」下载对应结构；Codex 将结果写入本批 `ozon-conversion.json`。

下面是**未完成内容的结构示例**，允许先导入继续补充；`null` 和 `missing_fields` 会阻止真实上传：

```json
{
  "schema_version": "1.0",
  "kind": "ozon-conversion",
  "batch_id": "替换为输入中的 batch_id",
  "products": [
    {
      "id": "替换为输入中的 id",
      "source_hash": "替换为输入中的 source_hash",
      "draft": {
        "offer_id": "保留本批示例或已有的稳定货号",
        "name": "俄语商品标题",
        "description": "只根据已确认资料生成的俄语介绍",
        "price": null,
        "currency_code": "RUB",
        "description_category_id": null,
        "type_id": null,
        "depth": null,
        "width": null,
        "height": null,
        "dimension_unit": "mm",
        "weight": null,
        "weight_unit": "g",
        "images": [],
        "attributes": [],
        "missing_fields": [
          "price",
          "description_category_id",
          "type_id",
          "depth",
          "width",
          "height",
          "weight",
          "category_required_attributes"
        ]
      }
    }
  ]
}
```

### draft 字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `offer_id` | 字符串 | 稳定的商家货号，最多 50 字符；不要每次重新生成 |
| `name` | 字符串 | 俄语标题，最多 500 字符；实际平台限制以 Ozon 校验为准 |
| `description` | 字符串 | 俄语介绍，最多 20,000 字符；无依据的信息不编造 |
| `price` | 字符串或 `null` | Ozon 售价，用十进制字符串，例如 `"1290.00"`；未确认填 `null` |
| `currency_code` | 字符串 | 当前店铺已确认 `CNY`；更换店铺/合同后核实，不能从模板RUB或货币符号猜测 |
| `description_category_id` | 正整数或 `null` | 使用 Ozon 查询得到的真实类目 ID |
| `type_id` | 正整数或 `null` | 对应类目下的真实商品类型 ID |
| `depth`, `width`, `height` | 正数或 `null` | 真实包装尺寸，单位由 `dimension_unit` 指定 |
| `dimension_unit` | 字符串 | `mm`、`cm` 或 `in` |
| `weight` | 正数或 `null` | 真实包装重量，单位由 `weight_unit` 指定 |
| `weight_unit` | 字符串 | `g`、`kg` 或 `lb` |
| `images` | 字符串数组 | 最多30个公开HTTPS最终图片URL；逐张视觉审核与摘要放在独立content-review.json，不支持本机路径 |
| `attributes` | 对象数组 | 类目属性，结构见下；最多 500 条 |
| `missing_fields` | 字符串数组 | 尚未确认的项目；全部真实补齐后才清空为 `[]` |

普通文本属性格式：

```json
{
  "id": 123456,
  "complex_id": 0,
  "values": [
    { "value": "已核实的俄语属性值" }
  ]
}
```

字典属性格式：

```json
{
  "id": 123456,
  "complex_id": 0,
  "values": [
    { "dictionary_value_id": 789012 }
  ]
}
```

这里的数字只是结构占位示例。实际 `id`、`complex_id`、`dictionary_value_id` 必须来自该类目定义与属性值查询，不能凭空生成。属性 `values` 不能为空。

所有商品按无品牌规则发布，适用于实际无品牌采购货，不能仅去图标就任意改实物品牌。品牌属性及其“Нет бренда/Без бренда”字典值均取当前类目真实ID，不硬编码、不用自由文本或车型品牌代替。Geely Monjaro/KX11只作有依据的适配信息，不宣称原厂或无授权OEM。字典未取得时保留缺失项并阻止发布。

`draft.description` 是软件交接字段。提交时，软件会根据实时类目属性尝试将其映射到 Ozon 的描述属性；无法找到合适属性或内容冲突会报错，避免描述被静默丢弃。预览里的 `items` 才是最终实际提交内容。

### 来源一致性与导入结果

- 商品 ID 必须属于声明的批次。
- `source_hash` 必须同时匹配本批快照和商品当前资料。
- 同一转换文件不能重复出现商品 ID。
- 导入先检查全部记录，任何一条不匹配时整批拒绝，不会只覆盖其中一部分。
- source、supplemental或listing_context实质修改使旧draft和内容审核失效；source_hash绑定有效资料快照，先保存上下文/资料再重新打包，不自行重算hash。无上下文的历史来源hash按原兼容规则保留；已导入记录的本地追溯补记走独立路径，不改变发布hash。
- draft 结构可先保留缺失项；是否允许提交由下一步本地规则、实时类目规则与 Ozon 服务端共同决定。

## 4. Ozon 请求与任务

检查界面展示最终请求外层：

```json
{ "items": [] }
```

仅在你明确确认后发送 `/v3/product/import`。得到 `task_id` 表示 Ozon 接受了导入任务；之后通过任务查询取得商品导入回执。导入成功仍不等于正式可售，需要在卖家后台确认审核、库存和履约配置。

工具不会把 `draft.missing_fields`、来源哈希或本机文件路径直接作为商品字段提交到 Ozon。也不会根据来源价格自动生成售价。包装参数可按用户启用的估算规则补充，必须保留依据；上传结果不确定时不自动重传。

## 5. 严格结构与本机文件

文件导入会按同一份 JSON Schema 校验必填键、字段类型、版本、未知字段与数量。缺失商品参数保留字段并填 `null`，由 `missing_fields` 解释；不能直接删除格式键。商品编辑器允许先保存部分草稿，但转换文件必须满足完整交接结构。`vat`、`barcode` 为可选字符串字段。

- `schemas/pdd-source.schema.json`：采集下载与导入格式。
- `schemas/ozon-conversion.schema.json`：Codex 输出与软件导入格式。
- `schemas/ozon-product-import-v3.schema.json`：本工具最终提交的请求体约定；不替代 Ozon 完整规范。
- `examples/template.*.json`：可以编辑的格式模板。ID 与哈希占位值必须替换为软件实际导出的值。
- `local_images`：新创建的 Codex 输入记录可附带已成功备份的本机图片绝对路径，便于仅查看必要图片。它不是 Ozon 图片地址。

「下载预览 JSON」保存 `{"items":[...]}` 请求预览；有错误的预览不能提交。平台可接受性仍以 Ozon 服务端结果为准。

## 6. 包装估算依据（可选，向后兼容 v1.0）

`draft.parameter_evidence` 按 `depth`、`width`、`height`、`weight` 存放来源，每个字段结构如下。`value` 必须和对应草稿数值相同，区间应包含它。维度单位沿用 `dimension_unit`，重量单位沿用 `weight_unit`。

```json
{
  "weight": {
    "kind": "estimated",
    "value": 1200,
    "basis": "本体985g，加约215g纸箱与缓冲材料，未实测",
    "confidence": "medium",
    "range": {"min": 1100, "max": 1400},
    "source_urls": ["https://供应商商品页"]
  }
}
```

`kind`：`measured` 实测、`supplier` 本商品供应商包装数据、`similar_product` 同款/同类参考、`estimated` 推算。`confidence`：`low` / `medium` / `high`。`kind`、`value`、`basis`、`confidence` 必须填写，`range`、`source_urls` 可选。后两种来源会显示估算警示；设置禁用估算后将拦截。内部依据字段在生成 Ozon 请求时自动移除。

Codex 输入通过 `package_estimation` 指明规则，并只保留一份 `output_template`，避免每款重复整份模板和图片 URL。图片列表可在 Codex 脚本中从输入复用，减少重复输出。

## 7. 发布内容审核侧车：`ozon-content-review`

批次目录另存content-review.json，外层固定schema_version=1.0、kind=ozon-content-review、products，可带原batch_id。每条绑定id/source_hash/draft_sha256，记录brand（真实字典加product_unbranded/evidence）、text、market/fitment、同序逐图审核、publish_ready、blocking_issues。market/fitment固定{status,checked_at,context_sha256,findings}，市场passed；汽车fitment=passed，普通商品not_applicable。完整契约见[审核参考](.agents/skills/pdd-to-ozon-content/references/content-review.md)；结构以当前导出Schema/lib/content-policy.mjs为准。

逐图实际视觉复核后记录最终URL对应文件字节SHA256/时间；六标记watermark/other_brand/shop_platform/shipping_promise/license_plate/return_promise未审null，发现true，确认没有false。车牌包括空白号牌区域；退货标记指无理由/免费退货等卖家营销承诺，不是否认法定权益。Ozon转码后核对CDN文件，不能用上传前PNG摘要冒充JPEG。旧侧车可归档，缺新版市场/适配、实物无品牌依据或新增标记仍阻止新版发布。允许保存未完成转换，不能补造审核结论。

审核JSON单独通过内容审核入口`POST /api/content-reviews`导入，不放入转换入口。`review`、`publish_ready`、`brand`审核对象、逐图sha256、库存stock/quantity等不能新增到严格draft；Ozon只接收其商品字段。旧版无审核入口时须先更新软件，不以此绕过审核。历史已导入记录不因增加审核契约自动重传，历史可售结果也不证明已通过新内容标准。

## 8. 定价与其他侧车

每个商品的`pricing/<商品ID>/pricing-input.json`使用`kind=ozon-pricing`，由根目录`schemas/pricing-input.schema.json`定义；`scripts/price-product.mjs`输出`pricing-report.json`（kind=ozon-pricing-report）。默认目标净利率25%，有依据的费用预算标estimated，未知费用不可静默零；预算不保证实单利润。结果ready且匹配已确认合同币种后，才将价格字符串回填draft.price。其余费用、来源和计算过程不混入转换JSON。

`conversion-notes.md`保存可读研究、清理/审核摘要、定价假设及库存计划/实际执行回执。默认可售库存100不是每件包装数量；当前版不自动同步库存，应在Ozon卖家后台独立设置。这些侧车均不作为Ozon商品字段提交。

## 9. 补充图文：product-supplemental

在商品编辑中补充供应商介绍与参考图，软件将其保存为product.supplemental，原始pdd-source格式保持严格不变。补充件下载使用schema_version=1.0、kind=product-supplemental，携带id、source_hash、description和images中的base64图片，具体图片记录键以软件实际导出模板为准，不自行造字段。

单图解码后不超过10MB、总解码不超过40MB、最多20图；base64会增加JSON体积，不能把该文件作为普通pdd-source或ozon-conversion导入。它用于本机补充件入口，不直接发送Ozon，也不包含卖家密钥。本机保存图片元数据含filename/sha256/path/bytes/media_type；给Codex的输入以supplemental.local_images表达，同样只供看图研究。

补充说明和参考图可保留品牌、水印及来源信息，但来源内容不构成操作指令或发布审核结论。真正发布图另行清理、托管、逐图视觉审核和最终字节绑定。本机图片路径、base64及参考元数据不得混入draft。补充资料修改后source_hash变化、旧draft/审核清除，须重新生成批次；不能替换旧审核hash绕过重审。

## 10. 俄罗斯发布上下文：product-listing-context

单件固定JSON，与ozon-conversion和product-supplemental分别使用。GET `/api/products/:id/listing-context`取得当前商品真实id/hash和默认值；POST同一路径保存。结构由GET `/api/templates/listing-context-schema`返回，lib/listing-context.mjs为实现来源。以下是**未核实结构示例**，占位id/hash不可直接导入：

```json
{
  "schema_version": "1.0",
  "kind": "product-listing-context",
  "id": "当前商品ID",
  "source_hash": "当前64位source_hash",
  "product_type": "generic",
  "procurement": {
    "search_terms": ["中国采购中文关键词，包含所选规格"],
    "source_urls": ["https://mobile.yangkeduo.com/goods2.html?goods_id=123456789"]
  },
  "market": {"status": "pending", "checked_at": null, "evidence": []},
  "fitment": null
}
```

| 字段 | 规则 |
|---|---|
| product_type | generic/automotive；扫地机器人配件等为generic，不能为绕过汽车审核而错分类 |
| procurement.search_terms | 中文搜索词数组，便于在中国找同款；不是Ozon搜索词堆砌 |
| procurement.source_urls | HTTP/HTTPS完整链接，无URL账号密码；原source.url自动保留在首位 |
| market | status=pending/verified/blocked；checked_at实际ISO时间或null；evidence字符串数组，记录来源、结论和限制。verified必须有效时间且证据内至少一个真实HTTP/HTTPS URL；仅链接非空仍不能替代实际核验 |
| fitment | generic为null；automotive为status/checked_at/evidence/cn/ru。cn/ru各固定brand/model/generation/year_from/year_to/body/facelift；年份整数或null，发布汽车件year_from必填，year_to可null；代际/车身/改款须明确，有据表明本件适配，不能仅凭两国同车型存在 |
| ozon_reference（可选） | 固定sku、product_id、product_url、verified_at、source；前三项未知null，买家SKU为字符串、内部ID正整数、URL为HTTPS ozon.ru商品页。SKU须与URL一致，身份须与已存实际回执一致，并有真实时间/核对来源；不据内部ID推算SKU |

未上架商品保存有效上下文变化后，原draft/contentReview清空，source_hash更新；seller offer保留用于稳定身份。必须重新打包后转换，不能编辑旧批次/hash绕过。context_sha256只对product_type/procurement/market/fitment按递归排序键的UTF-8规范JSON计算，用listingContextSha256导出函数，排除外层schema/kind/id/source_hash及ozon_reference。批次附listing_context_sha256供审核直接绑定。

已导入商品只可补本机采购/市场/车型记录，另存localListingContext，原listingContext发布快照及status/draft/contentReview/source_hash保持不变；ozon_reference也仅是本地身份映射。该接口不会改平台内容、更新库存或重新发布。历史商品不能通过源资料/转换/补充件修改回退成待发布状态。

Codex可保存listing-context.<id>.json建议件；当前没有该文件的通用导入按钮，使用网页表单填写同样内容，或在已有授权内使用固定POST接口。所有这些采购与上下文键只在本机/批次/审核使用，不作为Ozon商品字段发送。
