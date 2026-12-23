(() => {
  if (location.origin !== 'https://yaoweihu.github.io' || navigator.doNotTrack === '1' ||
      navigator.globalPrivacyControl || document.prerendering) return;

  // Use the build-time path so query strings and fragments stay private.
  const { api, path } = document.currentScript.dataset;
  function collect() {
    let visitor;
    try {
      if (localStorage.getItem('site_owner') === '1' ||
          localStorage.getItem('analytics_opt_out') === '1') return;
      visitor = localStorage.getItem('viewer_visitor');
      if (!visitor) {
        visitor = crypto.randomUUID();
        localStorage.setItem('viewer_visitor', visitor);
      }
    } catch {
      return;
    }
    fetch(api + '/visit', {
      method: 'POST', body: JSON.stringify({ path, visitor }), credentials: 'omit',
      referrerPolicy: 'no-referrer', keepalive: true, redirect: 'error',
    }).catch(() => {});
  }
  // Serialize first visits from simultaneous tabs where Web Locks are available.
  if (navigator.locks) navigator.locks.request('viewer_visitor', collect).catch(collect);
  else collect();
})();
