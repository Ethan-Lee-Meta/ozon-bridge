# 本次图片提示词与复核

工具：内置 image_gen；来源是商品桥实际下载的图片。最终文件同目录保存。图片为AI编辑/场景示意，未当作实物无品牌证明。

## 01-main.png

Use case: precise-object-edit / product-mockup. Create ONE standalone portrait ecommerce main image for a Russian seat cushion draft. Reference/edit target is supplied original gray cushion on chair. Isolate ONLY the gray cushion, remove chair and original background; preserve exactly its plain smooth grey textile, rounded square outline, shallow subtle seat contours, realistic 40x40 cm width/depth and 4 cm thickness proportions. Preserve appearance and proportions, do not turn into a U-shaped orthopedic cushion, do not add perforations/quilting/straps. Remove original white brand lettering from the cushion surface and the Chinese label. White studio background, subtle natural contact shadow, cushion fills most of image, three-quarter top view matching reference. No text, no logo, no watermarks, no claims, no extra items. This is a draft visualization for software testing, not proof the supplied physical branded product is unbranded. Output a single photorealistic image, portrait 3:4.

参考原图：022.jpg。

## 02-office-ru.png

Use case: compositing / ads-marketing. ONE portrait 3:4 Russian ecommerce lifestyle image. Edit/reference target: gray seat cushion in source photo. Preserve the exact rounded square smooth grey cushion shape and shallow contours, thickness about 4 cm, no new holes, straps, quilting or U cutout. Remove Chinese label and all logos on cushion/chair. Place this cushion naturally on a plain light-grey office chair beside a warm wood desk in a sunlit lived-in study, laptop without logo and closed notebook in background. Attractive natural morning light, realistic scale, cushion is central and visible, not obscured by person. No person needed. Typography clean professional Russian sans serif at top, exact headline 'Для работы и учёбы'. Small caption at bottom exact 'Пример использования. Кресло в комплект не входит.' No other text, no English/Chinese, no medical/pain/durability/washing claims, no brand/store/platform/shipping/returns/contact, no watermarks. This is an AI scene illustration for a pending draft; furniture is contextual, only cushion sold. Premium but honest photographic style.

参考原图：022.jpg。

## 03-detail-ru.png（重做后采用）

Use case precise-object-edit and text-localization. Make ONE portrait Russian product-detail photo. Edit target supplied photo gray cushion on white chair: KEEP the original cushion and chair shape, smooth tightly woven textile appearance, grey color and camera angle exactly. Do NOT add piping, side seams, straps, thick coarse weave, grooves, holes, quilting or contours. Remove the small white brand lettering from cushion and remove the Chinese color label. Replace only the background beyond the chair with soft warm ivory interior. Leave chair and cushion in same position and proportions. Add generous plain ivory top margin with exact Russian title 'Подушка для сидения', subtitle 'Серый цвет'. Bottom margin exact 'Кресло в комплект не входит.' Nothing else. No macro inset, no scientific diagrams, no material/health/washing/performance claims or dimensions. No brand, logo, watermark, shop, platform, shipping, return or contact info. Photorealistic restrained product detail. Preserve original product visual identity aside from requested brand removal. Portrait 3:4.

参考原图：022.jpg。之前使用001面料特写辅助的版本改变了侧缝和纹理，已弃用。最终三张逐张复核及摘要见local-image-review.json。用户后续已明确保留原货源，发布去品牌，软件使用omit_brand模式。
