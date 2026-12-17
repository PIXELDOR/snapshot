// Carte du jeu : Google Maps si une clé est configurée sur le serveur (GOOGLE_MAPS_KEY),
// sinon OpenStreetMap. Les deux s'utilisent de la même façon.
window.GameMap = (() => {
  let ready = null;
  let provider = 'osm';

  function loadGoogle(key) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Google Maps ne répond pas')), 12000);
      window.__snapshotMaps = () => { clearTimeout(t); resolve(); };
      window.gm_authFailure = () => console.warn('Clé Google Maps refusée : vérifie la clé et les API activées.');
      const s = document.createElement('script');
      s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=__snapshotMaps&v=weekly&language=fr`;
      s.async = true;
      s.onerror = () => { clearTimeout(t); reject(new Error('Chargement de Google Maps impossible')); };
      document.head.appendChild(s);
    });
  }

  function init() {
    if (!ready) {
      ready = (async () => {
        let key = '';
        try { key = (await (await fetch('/config')).json()).mapsKey || ''; } catch {}
        if (key) {
          try { await loadGoogle(key); provider = 'google'; } catch (e) { console.warn(e); }
        }
        return provider;
      })();
    }
    return ready;
  }

  const DEFAULT = [48.8566, 2.3522];

  function createOsm(el, center, zoom) {
    const m = L.map(el, { zoomControl: false }).setView(center, zoom);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(m);
    const items = {};
    return {
      setView: (ll, z) => m.setView(ll, z ?? m.getZoom()),
      fit(pts) {
        if (pts.length === 1) m.setView(pts[0], 17);
        else m.fitBounds(L.latLngBounds(pts).pad(0.35), { maxZoom: 18 });
      },
      fitCircle: (ll, r) => m.fitBounds(L.latLng(ll).toBounds(r * 2.4)),
      dot(id, ll, { color = '#2b7bff', label, pulse } = {}) {
        let it = items[id];
        if (!it) {
          it = L.circleMarker(ll, { radius: 9, color: '#111', weight: 3, fillColor: color, fillOpacity: 1, interactive: !!label, className: pulse ? 'pulse' : '' }).addTo(m);
          if (label) it.bindTooltip(label, { permanent: true, direction: 'top', offset: [0, -8] });
          items[id] = it;
        } else it.setLatLng(ll);
      },
      circle(id, ll, radius, { color = '#ffd84a' } = {}) {
        let it = items[id];
        if (!it) {
          it = L.circle(ll, { radius, color, weight: 3, fillColor: color, fillOpacity: 0.12, dashArray: '10 8', interactive: false }).addTo(m);
          items[id] = it;
        } else { it.setLatLng(ll); it.setRadius(radius); }
      },
      remove(id) { if (items[id]) { items[id].remove(); delete items[id]; } },
      onClick: cb => m.on('click', e => cb([e.latlng.lat, e.latlng.lng])),
      refresh: () => m.invalidateSize()
    };
  }

  function createGoogle(el, center, zoom) {
    const g = google.maps;
    const pos = ll => ({ lat: ll[0], lng: ll[1] });
    const m = new g.Map(el, {
      center: pos(center), zoom, disableDefaultUI: true, zoomControl: true,
      gestureHandling: 'greedy', clickableIcons: false
    });
    const items = {};
    return {
      setView(ll, z) { m.setCenter(pos(ll)); if (z) m.setZoom(z); },
      fit(pts) {
        if (pts.length === 1) { m.setCenter(pos(pts[0])); m.setZoom(17); return; }
        const b = new g.LatLngBounds();
        pts.forEach(p => b.extend(pos(p)));
        m.fitBounds(b, 60);
      },
      fitCircle(ll, r) { m.fitBounds(new g.Circle({ center: pos(ll), radius: r * 1.15 }).getBounds(), 10); },
      dot(id, ll, { color = '#2b7bff', label } = {}) {
        let it = items[id];
        if (!it) {
          it = new g.Marker({
            position: pos(ll), map: m, clickable: false,
            icon: { path: g.SymbolPath.CIRCLE, scale: 9, fillColor: color, fillOpacity: 1, strokeColor: '#111', strokeWeight: 3, labelOrigin: new g.Point(0, -2.8) },
            label: label ? { text: label, color: '#111', fontWeight: '800', fontSize: '14px' } : undefined
          });
          items[id] = it;
        } else it.setPosition(pos(ll));
      },
      circle(id, ll, radius, { color = '#ffd84a' } = {}) {
        let it = items[id];
        if (!it) {
          it = new g.Circle({ center: pos(ll), radius, map: m, strokeColor: color, strokeWeight: 3, fillColor: color, fillOpacity: 0.15, clickable: false });
          items[id] = it;
        } else { it.setCenter(pos(ll)); it.setRadius(radius); }
      },
      remove(id) { if (items[id]) { items[id].setMap(null); delete items[id]; } },
      onClick: cb => m.addListener('click', e => cb([e.latLng.lat(), e.latLng.lng()])),
      refresh() {}
    };
  }

  async function create(el, { center = DEFAULT, zoom = 15 } = {}) {
    await init();
    return provider === 'google' ? createGoogle(el, center, zoom) : createOsm(el, center, zoom);
  }

  // Recherche d'un lieu : renvoie { center: [lat, lng], label } ou null
  async function search(q) {
    await init();
    if (provider === 'google') {
      const { results } = await new google.maps.Geocoder().geocode({ address: q });
      const r = results && results[0];
      if (!r) return null;
      return { center: [r.geometry.location.lat(), r.geometry.location.lng()], label: r.formatted_address };
    }
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=fr&q=${encodeURIComponent(q)}`);
    const arr = await res.json();
    if (!arr.length) return null;
    return { center: [Number(arr[0].lat), Number(arr[0].lon)], label: arr[0].display_name };
  }

  return { init, create, search, get provider() { return provider; } };
})();
