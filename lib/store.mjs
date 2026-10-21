import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export class Store {
  constructor(directory) {
    this.directory = path.resolve(directory);
    this.file = path.join(this.directory, 'store.json');
    this.queue = Promise.resolve();
  }
  async init() {
    await mkdir(this.directory, { recursive: true });
    try { this.state = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error('商品数据库无法读取。请先备份 data 目录，再检查 store.json；软件不会覆盖损坏的数据。');
      this.state = { schema_version: '1.0', settings: { clientId: '', pairToken: randomBytes(24).toString('hex') }, products: [], batches: [], jobs: [], categories: {} };
    }
    if (this.state.schema_version !== '1.0' || !Array.isArray(this.state.products) || !Array.isArray(this.state.batches) || !Array.isArray(this.state.jobs)) throw new Error('不支持的数据库格式，已停止启动以保护原数据。');
    this.state.categories ||= {};
    this.state.settings ||= {};
    this.state.settings.allowEstimates ??= true;
    this.state.settings.pairToken ||= randomBytes(24).toString('hex');
    // Persistent, human-readable product numbers. Backfill old installations once,
    // in creation order, without renumbering products when cards are sorted/deleted.
    const validNo = value => Number.isSafeInteger(value) && value > 0;
    const used = new Set();
    for (const product of this.state.products) {
      if (validNo(product.productNo) && !used.has(product.productNo)) used.add(product.productNo);
      else product.productNo = null;
    }
    let next = validNo(this.state.settings.nextProductNo) ? this.state.settings.nextProductNo : 1;
    for (const value of used) next = Math.max(next,value + 1);
    for (const product of [...this.state.products].sort((a,b) => String(a.createdAt||'').localeCompare(String(b.createdAt||'')) || String(a.id).localeCompare(String(b.id)))) {
      if (validNo(product.productNo)) continue;
      product.productNo = next++;
    }
    this.state.settings.nextProductNo = next;
    this.state.captureJobs ||= [];
    this.state.workflowTasks ||= [];
    this.state.promptVersions ||= [];
    for (const task of this.state.workflowTasks) if (task.status === 'running') {
      task.status = 'interrupted'; task.message = '软件已重启，上次任务未确认完成。请检查产物后继续。';
    }
    for (const job of this.state.captureJobs) if (job.status === 'opening') {
      job.status = 'waiting_user'; job.message = '软件重启，检查浏览器页面后重试采集。'; job.lease = null;
    }
    for (const product of this.state.products) if (product.stockOperation?.status === 'submitting') product.stockOperation.status = 'unknown';
    // A process may have stopped after sending the request but before receiving task_id.
    for (const job of this.state.jobs) {
      if (job.status === 'submitting') {
        job.status = 'unknown';
        job.errors = ['上次提交过程中软件退出，Ozon 是否接收尚不确定。请先在卖家后台核对 offer_id，避免重复提交。'];
        for (const p of this.state.products.filter(p => job.productIds.includes(p.id))) p.status = 'unknown';
      }
    }
    await this.persist(this.state);
    return this;
  }
  snapshot() { return structuredClone(this.state); }
  async persist(state) {
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    await rename(temporary, this.file);
  }
  transact(action) {
    const result = this.queue.then(async () => {
      const next = this.snapshot();
      const value = await action(next);
      await this.persist(next);
      this.state = next;
      return value;
    });
    this.queue = result.catch(() => {});
    return result;
  }
}
