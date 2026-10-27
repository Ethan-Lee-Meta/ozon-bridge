import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

test('REAL ARCHIVE REGRESSION: exported Codex guide must not claim unrelated 2026 historical SKU already passed Ozon live',async()=>{
 const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const guide=await readFile(path.join(root,'CODEX-GUIDE.md'),'utf8');
 assert.doesNotMatch(guide,/首款SKU6055906693|第二款SKU6063990825/);
 assert.doesNotMatch(guide,/已完成两款商品的真实采集、结果往返、Ozon提交/);
 assert.match(guide,/当前资料包的商品不能因过去其他商品的历史记录/);
 assert.match(guide,/SKU|商品/);
});
