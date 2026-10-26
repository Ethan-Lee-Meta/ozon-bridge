// This must be an external file: server.mjs CSP uses script-src 'self'
// and deliberately forbids unsafe-inline JavaScript.
(() => {
  let reported=false;
  const renderFailure=(message)=>{
    if(reported)return;
    const root=document.getElementById('app');
    if(!root||root.getAttribute('aria-busy')!=='true')return;
    reported=true;
    root.setAttribute('aria-busy','false');
    root.replaceChildren();
    const section=document.createElement('section');
    section.className='fatal-error';
    const heading=document.createElement('h2');
    heading.textContent='本机工作台未完成加载';
    const description=document.createElement('p');
    description.textContent=message;
    const help=document.createElement('p');
    help.textContent='商品记录未删除。请退出旧版服务器、重新启动，再按 Ctrl+Shift+R 强制刷新。如仍失败，打开 F12 → Console 查看第一条红色错误。';
    const reload=document.createElement('button');
    reload.type='button';
    reload.className='button primary';
    reload.textContent='重新加载工作台';
    reload.addEventListener('click',()=>location.reload());
    section.append(heading,description,help,reload);
    root.append(section);
    const connection=document.getElementById('connection');
    if(connection){connection.textContent='工作台初始化失败';connection.classList.add('failed');}
  };
  window.addEventListener('error',event=>{
    if(event.target instanceof HTMLScriptElement){
      renderFailure('工作台 JavaScript 模块加载失败。请检查 F12 → Network 中 /app.js 及依赖模块是否返回 200。');
    }else{
      // Browser console retains the original stack. Never display untrusted
      // exception details in HTML or copy local file paths/tokens into the UI.
      renderFailure('工作台脚本发生错误。请查看 F12 → Console 第一条红色异常及所在文件行号。');
    }
  },true);
  window.addEventListener('unhandledrejection',()=>{
    renderFailure('工作台启动时的异步任务失败，请在浏览器 F12 → Console 查看报错。');
  });
  window.setTimeout(()=>{
    renderFailure('启动超过 15 秒：浏览器模块没有正常运行，或本机状态请求没有响应。请先检查 /api/state，再检查 F12 → Console 和 Network。');
  },15000);
})();
