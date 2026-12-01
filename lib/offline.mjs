export async function enableOffline(button) {
  if (!button || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  const scope = new URL('../', import.meta.url);
  const script = new URL('sw.js', scope);
  const registered = await navigator.serviceWorker.getRegistration(scope.href);
  button.hidden = false;
  if (registered?.active?.scriptURL === script.href) button.textContent = '工作台已可离线使用';
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = '正在保存工作台和样片…';
    try {
      const registration = await navigator.serviceWorker.register(script, { scope: scope.pathname });
      await registration.update();
      const installing = registration.installing;
      if (installing && !['activated', 'installed'].includes(installing.state)) {
        await new Promise((resolve, reject) => {
          const onChange = () => {
            if (!['installed', 'activated', 'redundant'].includes(installing.state)) return;
            installing.removeEventListener('statechange', onChange);
            if (installing.state === 'redundant') reject(Error('下载未完成'));
            else resolve();
          };
          installing.addEventListener('statechange', onChange);
          onChange();
        });
      }
      await navigator.serviceWorker.ready;
      button.textContent = '工作台已可离线使用';
    } catch {
      button.textContent = '保存失败，点击重试';
    } finally {
      button.disabled = false;
    }
  });
}
