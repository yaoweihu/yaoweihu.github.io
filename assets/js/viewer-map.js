export function visitorMap(countryName) {
  const el = id => document.getElementById(id);
  const map = el('map');
  const world = el('world');
  const pins = el('pins');
  const cities = el('cities');
  let period = 'week', locations, day;
  let scale = 1, centerX = 0.5, centerY = 0.5, drag;
  const format = value => value.toLocaleString('en-US');

  // Coordinates are fractions of the full equirectangular world image.
  function move(zoom, x = centerX, y = centerY) {
    scale = Math.min(32, Math.max(1, zoom));
    const margin = 0.5 / scale;
    const clamp = value => Math.max(margin, Math.min(1 - margin, value));
    centerX = clamp(x);
    centerY = clamp(y);
    world.style.transform = 'translate(' + (50 - centerX * scale * 100) + '%, ' +
      (50 - centerY * scale * 100) + '%) scale(' + scale + ')';
    world.style.setProperty('--inverse', 1 / scale);
    map.classList.toggle('zoomed', scale > 1);
    el('zoom-in').disabled = scale === 32;
    el('zoom-out').disabled = scale === 1;
  }

  el('zoom-in').onclick = () => move(scale * 2);
  el('zoom-out').onclick = () => move(scale / 2);
  el('reset-map').onclick = () => {
    move(1);
    for (const item of map.parentElement.querySelectorAll('.selected')) item.classList.remove('selected');
  };
  map.onpointerdown = event => {
    if (scale === 1 || event.target.closest('button') || !event.isPrimary) return;
    map.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY, centerX, centerY };
  };
  map.onpointermove = event => {
    if (!drag || !map.hasPointerCapture(event.pointerId)) return;
    move(scale, drag.centerX - (event.clientX - drag.x) / (map.clientWidth * scale),
      drag.centerY - (event.clientY - drag.y) / (map.clientHeight * scale));
  };
  map.onlostpointercapture = () => { drag = null; };

  function draw() {
    for (const range of ['all', 'week', 'day']) {
      el('map-' + range).setAttribute('aria-pressed', period === range);
    }
    const points = locations[period];
    const total = points.reduce((sum, point) => sum + point.visitors, 0);
    el('map-total').textContent = format(total) + (total === 1 ? ' unique visitor' : ' unique visitors');
    pins.replaceChildren();
    cities.replaceChildren();
    if (!points.length) cities.textContent = 'No visits recorded for this period.';
    for (const point of points) {
      const located = point.lat != null && point.lng != null;
      const visitsOnly = !point.visitors;
      const visits = format(point.visits || 0) + (point.visits === 1 ? ' visit' : ' visits');
      const estimate = point.estimated === 2 ? 'Estimated · Multiple cities share this name' :
        point.estimated ? 'Estimated city centre' : '';
      const place = [point.city, point.region, countryName(point.country)].filter(Boolean).join(', ');
      const name = place || 'Unknown location';
      const row = document.createElement(located ? 'button' : 'div');
      if (visitsOnly) row.className = 'visits-only';
      const label = document.createElement('span');
      label.textContent = name + (located ? '' : ' · Not mapped');
      const detail = [!visitsOnly && point.visits ? visits : '', estimate].filter(Boolean).join(' · ');
      if (detail) {
        const note = document.createElement('small');
        note.textContent = detail;
        label.append(note);
      }
      const count = document.createElement('b');
      count.textContent = visitsOnly ? visits : format(point.visitors);
      row.append(label, count);
      cities.append(row);
      if (!located) continue;

      const x = (point.lng + 180) / 360;
      const y = (90 - point.lat) / 180;
      const pin = document.createElement('button');
      pin.className = visitsOnly ? 'pin visits-only' : 'pin';
      pin.style.left = (x * 100) + '%';
      pin.style.top = (y * 100) + '%';
      pin.style.setProperty('--size', Math.min(42, 14 + Math.sqrt(point.visitors || point.visits) * 6) + 'px');
      const metric = visitsOnly ? visits : count.textContent + (point.visitors === 1 ? ' unique visitor' : ' unique visitors');
      pin.title = [name, metric, detail].filter(Boolean).join(' · ');
      pin.setAttribute('aria-label', pin.title);
      // The adjacent list provides a keyboard target even for overlapping dots.
      pin.tabIndex = -1;
      pins.append(pin);
      row.onclick = pin.onclick = () => {
        for (const item of map.parentElement.querySelectorAll('.selected')) item.classList.remove('selected');
        row.classList.add('selected');
        pin.classList.add('selected');
        move(Math.max(scale, 4), x, y);
        cities.scrollTop = row.offsetTop - (cities.clientHeight - row.offsetHeight) / 2;
      };
    }
  }

  function select(value) {
    period = value;
    move(1);
    draw();
  }
  el('map-all').onclick = () => select('all');
  el('map-week').onclick = () => select('week');
  el('map-day').onclick = () => select('day');

  return {
    update(data) {
      const changed = day && day !== data.day;
      day = data.day;
      el('map-day').textContent = day === data.today ? 'Today' : day.slice(5).replace('-', '/');
      const next = data.locations;
      if (!changed && locations && JSON.stringify(next) === JSON.stringify(locations)) return;
      locations = next;
      if (changed) select('day');
      else draw();
    },
    clear() {
      locations = day = null;
      period = 'week';
      move(1);
      pins.replaceChildren();
      cities.replaceChildren();
      el('map-total').textContent = '';
    },
  };
}
