# 商品桥四步工作台 Implementation Plan

**Goal:** 同一软件支持可检查的链接采集、OCR、Codex 完整交接和发布核验，四步界面完成主流程。

**Source design:** docs/plans/2026-10-18-workbench-design.md（本轮已批准）

**Architecture:** 在现有本机 HTTP API、Store、Chrome/Edge 扩展基础上新增工作流模块；手动与 CLI 共用 API。

**Technology:** Node.js 20+、原生 HTML/CSS/JS、Manifest V3、macOS Vision、本机 Codex CLI、Ozon Seller API。

**Assumptions:** 真实采集依赖已登录且已配对的浏览器；真实发布依赖店铺凭据、正确类目/库存/图片托管。任务不擅自发布历史商品。目录无 Git，保存计划但不初始化仓库。

## Task 1: 备份和共享工作流基础

**Depends on:** None
**Files:** Create lib/workflow.mjs; modify server.mjs, lib/store.mjs; test tests/workflow.test.mjs.
**Steps:** 备份代码；新增持久任务和摘要日志；新增兼容状态；运行 node --test。
**Acceptance:** 原始数据兼容，接口返回真实产物及状态，无密钥输出。

## Task 2: 链接采集与本机 OCR

**Depends on:** 1
**Files:** Create extension/background.mjs, lib/local-ocr.mjs, scripts/local-ocr.swift; modify extension/manifest.json, extension/popup.mjs, server.mjs; test tests/workflow.test.mjs.
**Steps:** 校验拼多多 URL；配对扩展领取任务和回传；下载并按摘要缓存；OCR 逐图执行，保存原文、识别方法与失败；运行新测试和一张实际原图 OCR。
**Acceptance:** 链接任务能返回商品，缺登录/扩展有明确阻塞；OCR 不调用模型且不伪造成功。

## Task 3: 提示词和 Codex 往返

**Depends on:** 1,2
**Files:** Create lib/codex-runner.mjs; modify lib/handoff.mjs, scripts/bridge-cli.mjs, server.mjs, CODEX-WORKFLOW.md; test tests/workflow.test.mjs.
**Steps:** 固定规则加版本化自定义指令；按批次冻结提示词；启动本机 CLI；记录结果；修复批次读取对完整包的支持；通过相同导入 API 回写。
**Acceptance:** 可复制/保存/回溯提示词；手动和自动得到同一完整包检查；失败有原因和继续入口。

## Task 4: 媒体与发布状态闭环

**Depends on:** 1,3
**Files:** Create lib/media-host.mjs; modify lib/ozon.mjs, server.mjs, scripts/bridge-cli.mjs, lib/content-policy.mjs; test tests/workflow.test.mjs.
**Steps:** 配置商家自己的媒体托管；上传文件并校验实际公开字节；扩展库存和商品状态查询；严格区分已提交、已导入、待审核、可售；补齐客服/退货信息拦截。
**Acceptance:** 无公开图片不发布；重复提交锁仍生效；库存与商品状态来自平台真实回执而非 task_id。

## Task 5: 四步界面和可见检查

**Depends on:** 1–4
**Files:** Modify public/app.js, public/index.html, public/styles.css; create start.command.
**Steps:** 简化首页、商品下一步、图片/OCR检查、导入按钮、提示词编辑和任务结果；保留高级功能；通过浏览器测试按钮和响应布局。
**Acceptance:** 不写 JSON 也能完成主要手工操作，Codex 可按同样按钮验证流程，启动支持当前 Mac。

## Task 6: 完整验收与交付

**Depends on:** 1–5
**Files:** Create docs/2026-10-18-audit-and-validation.md; update README.md, BRIDGE-CLI.md.
**Steps:** node --test；隔离环境运行完整本机链路；真实 OCR 和界面检查；记录未满足的外部条件及恢复方法。
**Acceptance:** 报告明确区分已实现、已测和未做真实平台验证。

| 要求 | 任务 | 证据 |
|---|---|---|
| 链接采集与图片 | 2 | 采集任务测试、下载清单 |
| OCR与汇总下载 | 2,5 | 真图识别、ZIP清单、资料页 |
| Codex一键交接与回导 | 3 | 任务日志、完整包往返测试 |
| 俄语修图和场景图指令 | 3 | 版本化提示词及输出要求 |
| 图片托管与发布核验 | 4 | 模拟API、摘要校验、平台状态 |
| 内容禁止规则 | 3,4,5 | 常驻说明、负面样例测试 |
| 手工/自动共用链路 | 1,3,5 | UI与CLI接口一致、操作记录 |
| 最简操作和Mac启动 | 5,6 | 浏览器实测、启动命令 |
