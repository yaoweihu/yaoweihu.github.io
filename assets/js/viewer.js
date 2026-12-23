import { viewerToken } from './viewer-password.js';
import { visitorMap } from './viewer-map.js?v=7';

(() => {
  const el = id => document.getElementById(id);
  const api = document.body.dataset.api;
  if (!api) return;
  const password = el('password');
  const toggle = el('toggle-password');
  const submit = el('login').querySelector('button[type="submit"]');
  function showPassword(visible) {
    password.type = visible ? 'text' : 'password';
    toggle.textContent = visible ? 'Hide' : 'Show';
    toggle.setAttribute('aria-label', toggle.textContent + ' password');
  }
  toggle.onclick = event => {
    showPassword(password.type === 'password');
    if (event.detail) password.focus();
  };
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', timeStyle: 'medium', hour12: false,
  });
  const countries = new Intl.DisplayNames('en', { type: 'region' });
  const countryName = code => /^[A-Z]{2}$/.test(code) ? countries.of(code) : null;
  const map = visitorMap(countryName);
  const chicagoDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Chicago' });
  const count = number => number.toLocaleString('en-US');
  let token = '', selected = '', controller, refreshTimer;
  let page = 0, pageCount = 0, cursors = [];

  function signOut() {
    controller?.abort();
    clearTimeout(refreshTimer);
    token = selected = '';
    cursors = [];
    page = pageCount = 0;
    el('pager').hidden = true;
    el('page-number').textContent = '';
    el('dashboard').hidden = el('logout').hidden = true;
    el('rows').replaceChildren();
    el('days').replaceChildren();
    map.clear();
    for (const field of document.querySelectorAll('#metrics strong, #date, #summary, #updated, #error, #tracking')) {
      field.textContent = '';
    }
    el('access').hidden = false;
    el('login').reset();
    showPassword(false);
  }

  function drawWeek(data) {
    const started = data.visitorStart && chicagoDay.format(data.visitorStart);
    el('tracking').textContent = started
      ? 'Unique visitors are counted by browser since ' + started + ' at ' + time.format(data.visitorStart) + ' Chicago time.'
      : 'Unique visitor counts start with the first visit from an updated browser page.';
    const describe = (day, views, visitors) => count(views) + (views === 1 ? ' view' : ' views') +
      (!started || day < started ? ' · Visitors unavailable' :
        ' · ' + count(visitors) + (visitors === 1 ? ' unique visitor' : ' unique visitors'));
    const max = Math.max(1, ...data.daily.map(d => d.views));
    const days = new Map(data.daily.map(d => [d.day, d]));
    const date = new Date(data.start);
    el('days').replaceChildren();
    for (let i = 0; i < 7; i++, date.setUTCDate(date.getUTCDate() + 1)) {
      const day = date.toISOString().slice(0, 10);
      const { views, visitors } = days.get(day) || { views: 0, visitors: 0 };
      const button = document.createElement('button');
      button.setAttribute('aria-pressed', day === data.day);
      button.title = day + ' · ' + describe(day, views, visitors);
      button.setAttribute('aria-label', button.title);
      button.onclick = () => load(day);
      const bars = document.createElement('span');
      for (const value of [views, visitors]) {
        const bar = document.createElement('i');
        bar.style.height = (100 * value / max) + '%';
        bars.append(bar);
      }
      button.append(count(views), bars, day === data.today ? 'Today' : day.slice(5).replace('-', '/'));
      el('days').append(button);
    }
    const today = days.get(data.today);
    el('views').textContent = count(data.totals.views);
    el('visitors').textContent = count(data.totals.visitors);
    el('today-views').textContent = count(today?.views || 0);
    el('today-visitors').textContent = count(today?.visitors || 0);
    const current = days.get(data.day);
    el('date').textContent = data.day;
    el('summary').textContent = count(data.visitCount) + (data.visitCount === 1 ? ' visit · ' : ' visits · ') +
      describe(data.day, current?.views || 0, current?.visitors || 0);
    map.update(data);
  }

  function render(data, target) {
    if (target === null) {
      drawWeek(data);
      el('updated').textContent = time.format(Date.now());
      pageCount = Math.ceil(data.visitCount / data.pageSize);
      // Pin even the first page so new visits don't shift records while paging back.
      cursors = data.rows.length ? [data.rows[0].id + 1] : [];
    }
    selected = data.day;
    page = target ?? 0;
    cursors[page + 1] = data.next;
    el('rows').replaceChildren();
    for (const visit of data.rows) {
      const country = countryName(visit.country);
      const row = el('rows').insertRow();
      for (const value of [time.format(visit.visited_at), visit.ip, country, visit.city, count(visit.views)]) {
        row.insertCell().textContent = value || '—';
      }
    }
    el('empty').hidden = el('rows').rows.length > 0;
    el('pager').hidden = pageCount <= 1;
    el('page-number').textContent = 'Page ' + (page + 1) + ' of ' + pageCount;
    if (target !== null) el('date').scrollIntoView({ block: 'start' });
    el('access').hidden = true;
    el('dashboard').hidden = el('logout').hidden = false;
    if (page === 0 && selected === data.today) {
      refreshTimer = setTimeout(() => {
        if (document.hidden) {
          document.addEventListener('visibilitychange', () => load(), {
            once: true, signal: controller.signal,
          });
        } else {
          load();
        }
      }, 60000);
    }
  }

  async function load(day = '', target = null) {
    clearTimeout(refreshTimer);
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    el('error').textContent = '';
    el('previous').disabled = el('next').disabled = submit.disabled = true;
    const url = new URL(api + '/stats');
    if (day) url.searchParams.set('day', day);
    if (target !== null) url.searchParams.set('before', cursors[target]);
    try {
      const response = await fetch(url, {
        headers: { Authorization: 'Bearer ' + token }, signal,
        credentials: 'omit', redirect: 'error', cache: 'no-store',
      });
      if (response.status === 401) {
        signOut();
        el('error').textContent = 'Incorrect password. Please try again.';
      } else if (response.status === 429) {
        el('error').textContent = 'Too many requests. Wait a minute and try again.';
      } else if (response.status === 400 && day) {
        return load();
      } else if (response.ok) {
        const data = await response.json();
        if (!signal.aborted) render(data, target);
      } else {
        throw new Error();
      }
    } catch {
      if (!signal.aborted) el('error').textContent = 'Could not load analytics. Check your connection and try again.';
    } finally {
      if (signal === controller.signal) {
        el('previous').disabled = page === 0;
        el('next').disabled = !cursors[page + 1];
        submit.disabled = false;
      }
    }
  }

  el('login').onsubmit = async event => {
    event.preventDefault();
    showPassword(false);
    submit.disabled = true;
    el('error').textContent = '';
    controller = new AbortController();
    const { signal } = controller;
    try {
      const pending = viewerToken(password.value);
      password.value = '';
      const result = await pending;
      if (signal.aborted) return;
      token = result;
      await load();
    } catch {
      el('error').textContent = 'Could not sign in. Please use a browser with Web Crypto support.';
    } finally {
      submit.disabled = false;
    }
  };
  el('logout').onclick = signOut;
  el('refresh').onclick = () => load(selected);
  el('previous').onclick = () => load(selected, page - 1);
  el('next').onclick = () => load(selected, page + 1);
  window.addEventListener('pagehide', signOut);
})();
