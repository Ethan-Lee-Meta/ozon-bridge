import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

// Classify diagnostics without exposing raw model/tool output, URLs or secrets.
function failureKind(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  if (/usage.limit|quota|insufficient_quota/i.test(text)) return 'usage_limit';
  if (/rate.limit|too many requests|\b429\b/i.test(text)) return 'rate_limit';
  if (/unauthoriz|not.logged.in|authentication|invalid.api.key|\b401\b/i.test(text)) return 'authentication';
  if (/context.window|context.length|too.many.tokens/i.test(text)) return 'context_limit';
  if (/connection|network|timed?.out|stream.disconnected|dns/i.test(text)) return 'connection';
  return null;
}
const failureMessages = {
  usage_limit: 'Codex 用量已达到上限，本次自动转换未完成。可在用量恢复后重新启动；已有商品图文保持不变，软件不会自动重试或重置额度。',
  rate_limit: 'Codex 请求速率受限，本次自动转换未完成；请稍后手动重试。已有商品图文保持不变。',
  authentication: '本机 Codex 登录失效或认证未通过，请在 Codex 完成登录后重新启动转换。',
  context_limit: 'Codex 上下文超限，本次转换未完成。请缩小资料范围后重新启动。',
  connection: 'Codex 连接中断或超时，本次转换未完成。请检查网络后重新启动，软件不会自动重复提交。',
};

export async function findCodex() {
  for (const executable of [process.env.PRODUCT_BRIDGE_CODEX, '/Applications/ChatGPT.app/Contents/Resources/codex', '/Applications/Codex.app/Contents/Resources/codex', 'codex'].filter(Boolean)) {
    try { const { stdout } = await exec(executable, ['--version'], { timeout: 5000 }); return { available: true, executable, version: stdout.trim(), message: '使用本机 Codex 登录与额度；自动转换会消耗用量。' }; } catch { /* Try next supported installation. */ }
  }
  return { available: false, message: '未找到 Codex CLI。可以复制任务到 Codex 手动处理，或设置 PRODUCT_BRIDGE_CODEX。' };
}

export function runCodex({ executable, cwd, prompt, summaryPath, onEvent = () => {}, spawnImpl = spawn, timeoutMs = 45 * 60 * 1000 }) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(executable, ['exec', '--skip-git-repo-check', '--sandbox', 'workspace-write', '--json', '--color', 'never', '-C', cwd, '-o', summaryPath, '-'], { cwd, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    let pending = '', stderr = '', usage = null, settled = false, errorKind = null, terminalFailure = false;
    const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
    const timer = setTimeout(() => { child.kill('SIGTERM'); finish(new Error('Codex 转换超过45分钟，已停止等待。请检查任务文件再继续，软件未发布商品。')); }, timeoutMs);
    const processLine = line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === 'turn.completed') usage = event.usage ?? null;
      if (event.type === 'turn.failed' || event.type === 'error') {
        const kind = failureKind(event.error ?? event.message);
        if (kind) errorKind = kind;
        if (event.type === 'turn.failed') terminalFailure = true;
      }
      onEvent({ type: event.type, item_type: event.item?.type, usage: event.usage, ...(errorKind ? { error_kind: errorKind } : {}) });
    };
    child.stdout.on('data', chunk => {
      pending += chunk.toString();
      if (pending.length > 2 * 1024 * 1024) pending = pending.slice(-2 * 1024 * 1024);
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1);
        processLine(line);
      }
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-1500); });
    child.on('error', () => finish(new Error('无法启动 Codex CLI，请检查安装和本机登录。')));
    child.on('close', code => {
      if (pending.trim()) processLine(pending);
      const kind = errorKind ?? failureKind(stderr);
      finish(code === 0 && !terminalFailure ? null : new Error(failureMessages[kind] ?? `Codex 未完成（退出码 ${code}）。检查本机 Codex 登录、额度和任务文件；软件未发布商品。`), { usage });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}
