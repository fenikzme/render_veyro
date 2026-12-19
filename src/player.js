const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export async function mountPlayer(root, id) {
  if (!root || !/^[a-zA-Z0-9_-]{11}$/.test(String(id || ''))) {
    if (root) root.textContent = 'Некорректный идентификатор видео.';
    return () => {};
  }

  let destroyed = false;
  const origin = window.location.origin;
  const src = new URL('https://www.youtube.com/embed/' + encodeURIComponent(id));
  src.searchParams.set('enablejsapi', '1');
  src.searchParams.set('origin', origin);
  src.searchParams.set('playsinline', '1');
  src.searchParams.set('rel', '0');
  src.searchParams.set('autoplay', '0');
  src.searchParams.set('controls', '1');

  root.innerHTML = '<div class="veyro-player veyro-youtube-player"><iframe title="YouTube video player" src="' +
    esc(src.toString()) +
    '" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe></div>';

  const frame = root.querySelector('iframe');
  frame.addEventListener('error', () => {
    if (!destroyed) root.insertAdjacentHTML('beforeend',
      '<div class="player-embed-note">Не удалось загрузить YouTube-плеер. Проверьте соединение и попробуйте ещё раз.</div>');
  });

  return () => {
    destroyed = true;
    if (frame) frame.src = 'about:blank';
    root.replaceChildren();
  };
}
