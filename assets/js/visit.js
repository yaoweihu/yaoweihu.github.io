(() => {
  if (location.origin !== 'https://yaoweihu.github.io' || navigator.doNotTrack === '1' ||
      navigator.globalPrivacyControl || document.prerendering) return;
  try {
    if (localStorage.getItem('site_owner') === '1' ||
        localStorage.getItem('analytics_opt_out') === '1') return;
  } catch {
    return;
  }

  // Use the page's build-time path so query strings and fragments stay private.
  const { api, path } = document.currentScript.dataset;
  fetch(api + '/visit', {
    method: 'POST', body: path, credentials: 'omit', referrerPolicy: 'no-referrer',
    keepalive: true, redirect: 'error',
  }).catch(() => {});
})();
