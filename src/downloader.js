const SDK_URL = 'https://api.vevioz.com/static/vevioz-download-button.js?v=7';
let sdkPromise;

function loadVeviozSdk(){
  if (window.VeviozDownloadButton) return Promise.resolve(window.VeviozDownloadButton);
  if (!sdkPromise) {
    sdkPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-vevioz-sdk]');
      const script = existing || document.createElement('script');
      const cleanup = () => { script.removeEventListener('load', onLoad); script.removeEventListener('error', onError); };
      const onLoad = () => { cleanup(); if (window.VeviozDownloadButton?.bind) resolve(window.VeviozDownloadButton); else reject(new Error('Vevioz SDK загрузился, но его интерфейс недоступен.')); };
      const onError = () => { cleanup(); sdkPromise = null; script.remove(); reject(new Error('Не удалось подключить Vevioz. Проверьте соединение и попробуйте ещё раз.')); };
      script.addEventListener('load', onLoad, { once: true });
      script.addEventListener('error', onError, { once: true });
      if (!existing) { script.src = SDK_URL; script.async = true; script.dataset.veviozSdk = 'true'; document.head.append(script); }
    });
  }
  return sdkPromise;
}

export async function bindDownloadButton(button, videoUrl, onError = () => {}){
  if (!button || !videoUrl || button.dataset.veviozBound === 'true') return;
  button.disabled = true; button.classList.add('is-loading');
  try {
    const sdk = await loadVeviozSdk();
    if (!button.isConnected) return;
    sdk.bind(button, { url: videoUrl, mode: 'buttons' });
    button.dataset.veviozBound = 'true'; button.classList.remove('is-loading'); button.classList.add('download-ready');
    button.disabled = false; button.title = 'Скачать через Vevioz';
  } catch (error) {
    button.classList.remove('is-loading'); button.disabled = false;
    button.title = 'Не удалось подключить загрузчик. Нажмите, чтобы повторить.';
    onError(error);
    button.addEventListener('click', () => bindDownloadButton(button, videoUrl, onError), { once: true });
  }
}

export function downloadStatus(){return{provider:'Vevioz Button SDK',configured:true,loaded:Boolean(window.VeviozDownloadButton?.bind),message:'Veyro подключает сторонний Button SDK Vevioz на странице просмотра. Доступность и поддерживаемые форматы зависят от сервиса. Используйте скачивание только для материалов, которые разрешено сохранять.'};}
