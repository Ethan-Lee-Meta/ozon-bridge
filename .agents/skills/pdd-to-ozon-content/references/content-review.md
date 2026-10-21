# 发布内容审核与固定侧车 v1.0

## 当前品牌规则（2026-10-20，用户明确更新）

保留现有货源；Ozon 所有发布信息不展示商品自身品牌，包括标题、描述、图片、可选品牌属性。原始品牌证据仅保留本机追溯，不要求更换货源，不将有品牌实物虚报为无品牌。配件仍可保留有依据的兼容品牌和型号。

默认内容审核 `brand.mode="omit_brand"`，`attribute_id=null`、`dictionary_value_id=null`、`value=""`；`product_unbranded` 如实保留 false/null，不为过检写 true，`evidence` 记录来源品牌及去标处理。实时类目元数据必须证明品牌可省略；若品牌必填，软件明确列出平台限制，不伪造品牌字典值。所有发布图文仍须逐张/逐项去品牌并审核。

下文“实际无品牌货源、无品牌字典、product_unbranded=true”等要求仅适用于兼容保留的 `no_brand` 模式，不是当前 `omit_brand` 模式的选品要求。当前任务不得要求因来源有品牌而更换货源，也不得因此停止其他转换工作。


每批另存UTF-8 `content-review.json`，它是审核侧车，不是`ozon-conversion`，不放入draft，不作为Ozon商品字段发送。保留原始source、原图和supplemental供应参考素材；清理、编辑和审核只针对最终发布内容。补充图上传成功不代表已经成为可发布图，只有经过清理、最终文件审核和公开URL绑定才能进入发布列表。无品牌用于实际无品牌采购货；仅去掉图片logo不会改变实物品牌，不能将实际品牌货任意改成无品牌。若采购货/规格不能满足无品牌条件，记录阻断项并更换合适货源或规格，不宣称无授权OEM、原厂或官方授权。

## 固定发布规则

- 标题、描述、销售属性和最终图片清除水印、无关商品品牌、店名、平台信息、发货/到货时效、包邮、无理由/免费退货和不能兑现的售后承诺；未经验证的温度、材质、无风噪或胶带品牌等删除。车辆图移除可识别徽标及整个牌照区域，包括空白号牌。删除营销承诺不影响法定权益。
- 品牌使用当前类目真实品牌属性与真实“Нет бренда/Без бренда”字典值；查不到则阻止发布，不硬编码属性ID或字典ID，不用自由文本假冒字典选择。
- Geely Monjaro/KX11可作为有依据的车型适配信息，例如“совместимо с Geely Monjaro (KX11)”，不能作为商品品牌或原厂证明。只保留与本商品实际规格对应的适配信息；车辆图上可识别徽标也应清除。
- 每张最终发布图片实际打开视觉检查，包括四角、淡色/半透明字样、贴纸、包装、车标和细小字。OCR/关键词/正则只能辅助，不能证明图中没有水印。图看不清或无法加载时保持pending，不能填passed。
- 修图使用可用的内置imagegen；保留商品结构、数量、安装位置和实际外观，不为去标而改变商品事实。编辑后重新看最终文件；托管后核对发布URL确实对应该文件。仅展示主图或检查一张不能覆盖整组图。

## 侧车结构

外层固定为`schema_version:"1.0"`、`kind:"ozon-content-review"`、原`batch_id`、`products`。每个待审商品一次，每条只用下表字段；结构模板从软件/当前`lib/content-policy.mjs`导出的`contentReviewSchema`取得，不能把文中的占位字符串直接当有效审核。

| 字段 | 固定含义 |
|---|---|
| `id`, `source_hash` | 原商品ID与原64位来源hash |
| `draft_sha256` | 最终完整draft的SHA256；用`lib/content-policy.mjs`的`draftSha256(draft)`生成，不能复用旧草稿摘要 |
| `brand` | `{mode:"no_brand",attribute_id,dictionary_value_id,value,dictionary_checked_at,dictionary_source,product_unbranded,evidence}`；ID为当前类目的真实正整数，未查到为null；value为实际无品牌标签；核验时间实际ISO或未查null；source记录实际类目/type/属性查询；product_unbranded未核实时null，确认实物无品牌才true；evidence记所选规格、供应商实物说明/所见包装与商品标识及来源，不能用字典选择代替实物证明 |
| `text` | `{status,checked_at,removed_claims,findings}`；status为pending/blocked/passed，时间未审时null；后两项为字符串数组，记录删除内容及仍存在的问题 |
| `market` | `{status,checked_at,context_sha256,findings}`；俄罗斯市场实际存在和适用性审核，未完成pending，证据不足/不符blocked，实际完成才passed；摘要来自当前listing_context |
| `fitment` | 同market结构；汽车件需中俄车型和实物适配依据后passed；普通商品固定not_applicable，对应listing_context.fitment=null |
| `images` | 按最终`draft.images`同序逐条列出，不能漏行或只审主图；每条结构见下 |
| `publish_ready` | 布尔值；仅本条图文、字典和绑定均通过时true，不代表Ozon已审核或已可售 |
| `blocking_issues` | 字符串数组；未审、品牌不适用、字典未取得、处理未完成等实际阻断项；通过时为空 |

每条images固定为：

```json
{
  "url": "与该位置draft.images严格相同的最终公开HTTPS地址",
  "sha256": "",
  "visual_status": "pending",
  "checked_at": null,
  "watermark": null,
  "other_brand": null,
  "shop_platform": null,
  "shipping_promise": null,
  "license_plate": null,
  "return_promise": null,
  "findings": ["尚未实际查看最终图片，不能发布"]
}
```

`sha256`是实际查看的最终图片**原始文件字节**的64位SHA256，不是URL文本hash；未取得文件用空字符串。Ozon可能把PNG转成CDN JPEG：必须打开并核对最终URL图片，再对实际发布字节取摘要，不能复用上传前附件hash。当前软件的安全字节复核支持拼多多CDN与Ozon的ir/ir-*.ozone.ru最终图片；其他图床不能仅因HTTP成功就称已通过。最终文件、sha256与URL对应记在conversion-notes。

六个标记依次表示发现水印、禁用品牌露出、店名/平台信息、发货/到货/运费承诺、牌照区域（包括空白号牌）、无理由/免费退货等退款营销承诺。未审null，发现true，实际看过且没有才false。other_brand不把允许的纯文字兼容品牌型号误判为商品品牌，车辆可识别徽标仍须处理。findings只放尚未解决的问题；passed记录必须为空，正面观察和已解决事项放notes或text.removed_claims。

## 绑定与发布门槛

草稿摘要按`canonicalDraftJson`的规则生成：对象键递归排序、数组顺序保留，再对UTF-8 JSON取SHA256；使用导出的函数避免各批自行实现不同序列化。来源hash、当前draft摘要、图片URL列表/顺序及所审文件字节必须对应。修改标题、描述、属性、图片或其他draft值后重新绑定并复核受影响内容；不能只把旧审核记录的hash换成新值。文件替换或同URL图片字节变化后，旧逐图审核失效。

brand.mode=no_brand只表示目标模式；product_unbranded=true且evidence非空才表达已核实实物无品牌，图标清除本身不是依据。实物未知、不符或字典未取得时记录blocking_issues。draft品牌values同时带真实dictionary_value_id与value标签，和review.brand精确一致。text=passed涵盖当前标题、描述和全部销售属性，不能只审标题。

market/fitment的context_sha256使用输入listing_context_sha256，或用listingContextSha256对当前上下文计算。仅摘要product_type/procurement/market/fitment，排除外层ID/hash与ozon_reference；不能直接hash整个文件。市场/汽车适配记录verified时须真实核验时间及至少一个真实HTTP/HTTPS来源URL；链接非空不等于证明结论。汽车另核验中俄品牌、车型、代际、起止年款、车身、改款与本件实物，普通商品不填汽车对象。passed审核时间有效、findings为空；普通商品not_applicable的checked_at可null。

最终发布须同时满足：实物无品牌有依据且真实无品牌字典匹配；market=passed，汽车fitment=passed/普通商品not_applicable；完整text=passed；每张图有真实文件hash/时间、visual_status=passed、六项标记全false；publish_ready=true且无blocking_issues；当前来源/草稿/上下文/图片绑定一致。否则保存未完成草稿并阻止最终发布。结构校验、模型自报、正则和HTTP成功不能代替事实或视觉检查。

v1.0侧车版本号保持不变；旧侧车可以读取/导入归档，缺少market/fitment、实物无品牌依据或两项新图片标记的记录不能通过新版发布检查。不要给历史记录补造核验时间或结论。已导入商品也不会因为升级而重新上传。

软件支持时单独导入该侧车到内容审核入口（`POST /api/content-reviews`），不能上传到转换结果入口。它不创建商品或库存。若运行中的旧版尚无审核入口，保留侧车并更新软件后再提交，不能因此绕过审核。最终Ozon接收、图片处理、审核与可售仍需各自核验。
