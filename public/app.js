{
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const safeImg = s => (typeof s === 'string' && s.startsWith('data:image/') ? s : '');
  const socket = io();
  const SAFETY_VERSION = 1;

  // ---------- Profil enregistré sur le téléphone ----------
  const KEY = 'snaphunt';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(me)); } catch {} };
  const me = load();
  if (!me.playerId) {
    me.playerId = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).slice(0, 36);
    save();
  }
  // ---------- Statistiques (GoatCounter : sans cookie, sans pistage) ----------
  const statQueue = [];
  function stat(path, title) {
    const g = window.goatcounter;
    if (g && g.count) g.count({ path, title, event: true });
    else statQueue.push([path, title]);
  }
  fetch('/config').then(r => r.json()).then(c => {
    if (!c.goat) return;
    const s = document.createElement('script');
    s.async = true; s.src = 'https://gc.zgo.at/count.js';
    s.dataset.goatcounter = `https://${c.goat}.goatcounter.com/count`;
    s.onload = () => setTimeout(() => statQueue.splice(0).forEach(([p, t]) => stat(p, t)), 300);
    document.head.appendChild(s);
  }).catch(() => {});

  const urlCode = new URLSearchParams(location.search).get('code');
  if (urlCode) $('#code').value = urlCode.toUpperCase().slice(0, 4);

  let S = null;            // état reçu du serveur
  let offset = 0;          // décalage d'horloge avec le serveur
  let avatars = {};        // photos de profil des joueurs
  const asks = [];         // photos à valider
  let camAction = null;    // ce qu'on fait de la prochaine photo
  let draftAvatar = null;  // selfie en cours sur l'écran profil
  let forceScreen = null;  // écran règles/profil ouvert depuis l'accueil
  const serverTime = () => Date.now() + offset;

  // ---------- Petits outils ----------
  let toastT;
  function toast(text, ms = 3500) {
    const t = $('#toast');
    t.textContent = text; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms);
  }
  let alertT;
  function alertBar(text) {
    const a = $('#alert');
    a.textContent = text; a.hidden = false;
    buzz([300, 100, 300, 100, 300]);
    clearTimeout(alertT); alertT = setTimeout(() => (a.hidden = true), 6000);
  }
  function camFlash() {
    const f = $('#flash');
    f.classList.remove('on'); void f.offsetWidth; f.classList.add('on');
  }
  function buzz(p) { try { navigator.vibrate && navigator.vibrate(p); } catch {} }

  // ---------- Sons (fabriqués par le navigateur, aucun fichier) ----------
  let actx = null;
  const sfx = {
    ctx() {
      if (me.mute) return null;
      try {
        actx = actx || new (window.AudioContext || window.webkitAudioContext)();
        if (actx.state === 'suspended') actx.resume();
      } catch { return null; }
      return actx;
    },
    tone(freq, dur = 0.15, type = 'sine', vol = 0.15, when = 0, slideTo) {
      const c = this.ctx(); if (!c) return;
      const t0 = c.currentTime + when, o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.setValueAtTime(freq, t0);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
      g.gain.setValueAtTime(vol, t0); g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
      o.connect(g).connect(c.destination); o.start(t0); o.stop(t0 + dur + 0.02);
    },
    noise(dur = 0.06, vol = 0.25, when = 0) {
      const c = this.ctx(); if (!c) return;
      const b = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
      const s = c.createBufferSource(), g = c.createGain();
      s.buffer = b; g.gain.value = vol; s.connect(g).connect(c.destination); s.start(c.currentTime + when);
    },
    shutter() { this.noise(0.04, 0.35); this.noise(0.07, 0.22, 0.07); },
    ping() { this.tone(880, 0.12, 'sine', 0.12); this.tone(1320, 0.18, 'sine', 0.1, 0.1); },
    win() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.16, 'triangle', 0.13, i * 0.09)); },
    lose() { this.tone(330, 0.3, 'sawtooth', 0.07, 0, 150); },
    alarm() { [0, 0.22, 0.44].forEach(w => this.tone(760, 0.14, 'square', 0.06, w)); },
    scan() { this.tone(260, 0.9, 'sine', 0.13, 0, 1500); this.tone(1500, 0.12, 'sine', 0.1, 0.95); },
    eclair() { [0, 0.08, 0.16, 0.24].forEach(w => this.tone(1250, 0.06, 'square', 0.05, w)); }
  };
  addEventListener('pointerdown', () => sfx.ctx(), { once: true });
  function paintMute() { $('#muteBtn').textContent = me.mute ? 'Muet' : 'Son'; $('#muteBtn').classList.toggle('off', !!me.mute); }
  $('#muteBtn').addEventListener('click', () => { me.mute = !me.mute; save(); paintMute(); if (!me.mute) sfx.ping(); });
  paintMute();

  // ---------- Confettis et +points ----------
  function confetti(n = 42) {
    const fx = $('#fx'), colors = ['#ffd84a', '#ff3d7f', '#7b5cff', '#5dffb0', '#fffbef'];
    for (let i = 0; i < n; i++) {
      const p = document.createElement('i');
      p.style.left = Math.random() * 100 + 'vw';
      p.style.background = colors[i % colors.length];
      p.style.setProperty('--dx', (Math.random() * 160 - 80) + 'px');
      p.style.setProperty('--rot', (Math.random() * 720 - 360) + 'deg');
      p.style.animationDelay = Math.random() * 0.3 + 's';
      fx.appendChild(p);
      setTimeout(() => p.remove(), 2200);
    }
  }
  function showPlus(d) {
    const el = $('#plus'), sc = $('#myScore');
    el.textContent = (d > 0 ? '+' : '') + d;
    el.classList.toggle('minus', d < 0);
    el.classList.remove('go'); sc.classList.remove('bump'); void el.offsetWidth;
    el.classList.add('go'); if (d > 0) sc.classList.add('bump');
  }

  // ---------- Exemple de partie sur l'accueil ----------
  const TICKS = [
    'Léa a contracté Max (+6)', 'Défi éclair : « Un chien » (points x2)', 'Scan ! 6 joueurs repérés sur la carte',
    'Contre-attaque ! Inès a démasqué son chasseur Tom', 'Sam remporte le défi « Un truc rouge » (+3)',
    'Nora active un bouclier pendant 3 min', 'Ton chasseur est à moins de 30 m !'
  ];
  let tickI = 0;
  setInterval(() => {
    if ($('#home').hidden) return;
    tickI = (tickI + 1) % TICKS.length;
    const el = $('#tick');
    el.textContent = TICKS[tickI];
    el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
  }, 2600);
  const mmss = ms => {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const hhmm = t => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const meters = m => (m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 1 : 0).replace('.', ',')} km` : `${m} m`);
  function show(id) {
    const was = document.querySelector('.screen:not([hidden])');
    for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
    if (was && was.id !== id) scrollTo(0, 0);
  }
  const emit = (ev, data) => new Promise(res => socket.emit(ev, data, r => res(r || {})));
  function avatarHtml(id, name, src) {
    const img = safeImg(src || avatars[id]);
    return img ? `<span class="avatar"><img src="${img}" alt=""></span>`
      : `<span class="avatar">${esc((name || '?').trim().charAt(0).toUpperCase())}</span>`;
  }

  // ---------- Photos ----------
  async function compress(file, max = 900, quality = 0.68, square = false) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      const c = document.createElement('canvas');
      const w = img.naturalWidth, h = img.naturalHeight;
      if (square) {
        const side = Math.min(w, h), k = Math.min(1, max / side);
        c.width = c.height = Math.round(side * k);
        c.getContext('2d').drawImage(img, (w - side) / 2, (h - side) / 2, side, side, 0, 0, c.width, c.height);
      } else {
        const k = Math.min(1, max / Math.max(w, h));
        c.width = Math.round(w * k); c.height = Math.round(h * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      }
      return c.toDataURL('image/jpeg', quality);
    } finally { URL.revokeObjectURL(url); }
  }
  function takePhoto(action) {
    camAction = action;
    const cam = $('#cam');
    cam.value = '';
    cam.click();
  }
  $('#cam').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    const action = camAction; camAction = null;
    if (!f || !action) return;
    camFlash();
    sfx.shutter();
    toast('Envoi de la photo…', 10000);
    try {
      const image = await compress(f);
      const r = await action(image);
      if (r.error) toast(r.error); else toast(r.msg || 'Photo envoyée !');
    } catch { toast('Impossible de lire cette photo.'); }
  });

  // ---------- Règles de sécurité ----------
  $('#accept').addEventListener('change', e => ($('#acceptBtn').disabled = !e.target.checked));
  $('#acceptBtn').addEventListener('click', () => {
    me.accepted = SAFETY_VERSION; save();
    forceScreen = null;
    render();
  });
  $('#showSafety').addEventListener('click', () => {
    forceScreen = 'safety';
    $('#accept').checked = false; $('#acceptBtn').disabled = true;
    render(); scrollTo(0, 0);
  });

  // ---------- Profil ----------
  function openProfile() {
    draftAvatar = me.avatar || null;
    $('#name').value = me.name || '';
    $('#saveProfile').textContent = me.name ? 'Enregistrer' : 'Créer mon profil';
    paintDraft();
  }
  function paintDraft() {
    const img = $('#avatarImg'), src = safeImg(draftAvatar);
    img.hidden = !src; if (src) img.src = src;
    $('#avatarPh').style.display = src ? 'none' : '';
    $('#avatarBtn').classList.toggle('has', !!src);
    $('#avatarBtn2').textContent = src ? 'Reprendre le selfie' : 'Prendre un selfie';
  }
  const pickSelfie = () => { $('#selfie').value = ''; $('#selfie').click(); };
  $('#avatarBtn').addEventListener('click', pickSelfie);
  $('#avatarBtn2').addEventListener('click', pickSelfie);
  $('#selfie').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    try { draftAvatar = await compress(f, 240, 0.75, true); paintDraft(); }
    catch { toast('Impossible de lire cette photo.'); }
  });
  $('#saveProfile').addEventListener('click', () => {
    const n = $('#name').value.trim().replace(/\s+/g, ' ');
    if (n.length < 2) { toast('Entre ton prénom (2 lettres minimum).'); $('#name').focus(); return; }
    if (!me.name) stat('joueur-nouveau', 'Nouveau joueur (profil créé)');
    me.name = n.slice(0, 20);
    me.avatar = draftAvatar;
    save();
    forceScreen = null;
    render();
  });
  $('#name').addEventListener('keydown', e => { if (e.key === 'Enter') $('#saveProfile').click(); });
  $('#editProfile').addEventListener('click', () => { forceScreen = 'profile'; render(); });

  // ---------- Accueil ----------
  $('#create').addEventListener('click', async () => {
    const r = await emit('create', { playerId: me.playerId, name: me.name, avatar: me.avatar });
    if (r.error) return toast(r.error);
    stat('partie-creee', 'Partie créée');
    me.code = r.code; save();
  });
  $('#join').addEventListener('click', async () => {
    const code = $('#code').value.trim().toUpperCase();
    if (code.length !== 4) return toast('Le code fait 4 lettres.');
    const r = await emit('join', { playerId: me.playerId, name: me.name, avatar: me.avatar, code });
    if (r.error) return toast(r.error);
    stat('partie-rejointe', 'Partie rejointe');
    me.code = r.code; save();
  });
  $('#code').addEventListener('keydown', e => { if (e.key === 'Enter') $('#join').click(); });

  // ---------- Salle d'attente ----------
  $('#duration').addEventListener('change', async e => {
    const r = await emit('settings', { duration: +e.target.value });
    if (r.error) { e.target.value = S.settings.duration; openShop(r.error); }
  });
  $('#interval').addEventListener('change', e => socket.emit('settings', { interval: +e.target.value }));
  $('#start').addEventListener('click', async () => {
    if (!S.settings.zone && !$('#start').dataset.sure) {
      $('#start').dataset.sure = '1';
      $('#start').textContent = 'Lancer sans zone ?';
      return toast('Conseil : choisis une zone de jeu pour que tout le monde reste au même endroit.', 5000);
    }
    const r = await emit('start');
    if (r.error) toast(r.error);
    else stat('partie-lancee', `Partie lancée (${S.players.length} joueurs)`);
  });
  $('#copyCode').addEventListener('click', async () => {
    const link = `${location.origin}/?code=${S.code}`;
    try { await navigator.clipboard.writeText(link); toast('Lien copié, envoie-le à tes potes !'); }
    catch { toast(link, 8000); }
  });
  function leave() {
    socket.emit('leave');
    delete me.code; save();
    S = null; asks.length = 0; renderAsk(); stopGps();
    render();
  }
  $('#leave').addEventListener('click', leave);
  $('#quit').addEventListener('click', leave);
  $('#again').addEventListener('click', () => socket.emit('backToLobby'));
  $('#endNow').addEventListener('click', () => {
    if ($('#endNow').dataset.sure) socket.emit('endNow');
    else { $('#endNow').dataset.sure = '1'; $('#endNow').textContent = 'Appuie encore pour confirmer'; }
  });

  // ---------- Choix de la zone ----------
  let zp = null, zpCenter = null, zpLabel = '';
  const radius = () => +$('#radius').value;
  function paintZone() {
    $('#radiusLabel').textContent = meters(radius());
    $('#zoneOk').disabled = !zpCenter;
    if (!zp || !zpCenter) return;
    zp.circle('zone', zpCenter, radius());
    zp.dot('center', zpCenter, { color: '#ff3d7f' });
  }
  async function openZonePicker() {
    $('#zonePicker').hidden = false;
    const z = S.settings.zone;
    zpCenter = z ? [z.lat, z.lng] : null;
    zpLabel = z ? z.label : '';
    $('#radius').value = z ? z.radius : 500;
    if (!zp) {
      zp = await GameMap.create($('#zoneMap'), { center: zpCenter || [48.8566, 2.3522], zoom: zpCenter ? 15 : 12 });
      zp.onClick(ll => { zpCenter = ll; zpLabel = ''; paintZone(); });
    } else {
      zp.remove('zone'); zp.remove('center');
      if (zpCenter) zp.setView(zpCenter, 15);
    }
    setTimeout(() => { zp.refresh(); if (zpCenter) zp.fitCircle(zpCenter, radius()); }, 60);
    if (!zpCenter) centerOnMe(true);
    paintZone();
  }
  function centerOnMe(silent) {
    if (!navigator.geolocation) return silent || toast('Pas de GPS sur cet appareil.');
    navigator.geolocation.getCurrentPosition(p => {
      const ll = [p.coords.latitude, p.coords.longitude];
      if (!silent || !zpCenter) zp && zp.setView(ll, 16);
      if (!silent) { zpCenter = ll; zpLabel = 'Autour de ma position'; paintZone(); }
    }, () => silent || toast('Impossible de trouver ta position. Cherche le lieu à la place.'), { enableHighAccuracy: true, timeout: 10000 });
  }
  $('#zoneBtn').addEventListener('click', openZonePicker);
  $('#zoneMe').addEventListener('click', () => centerOnMe(false));
  $('#zoneCancel').addEventListener('click', () => ($('#zonePicker').hidden = true));
  $('#radius').addEventListener('input', paintZone);
  $('#zoneSearch').addEventListener('submit', async e => {
    e.preventDefault();
    const q = $('#zoneQuery').value.trim();
    if (!q) return;
    try {
      const r = await GameMap.search(q);
      if (!r) return toast('Lieu introuvable. Essaie avec la ville en plus.');
      zpCenter = r.center; zpLabel = r.label;
      paintZone();
      zp.fitCircle(r.center, radius());
      toast('Trouvé ! Touche la carte pour ajuster le centre.');
    } catch { toast('La recherche ne marche pas pour le moment.'); }
  });
  $('#zoneOk').addEventListener('click', async () => {
    const label = (zpLabel || $('#zoneQuery').value.trim() || 'Zone choisie sur la carte').split(',').slice(0, 2).join(',');
    const r = await emit('zone', { lat: zpCenter[0], lng: zpCenter[1], radius: radius(), label });
    if (r.error) return toast(r.error);
    $('#zonePicker').hidden = true;
    toast('Zone enregistrée !');
  });

  let zonePrev = null, zonePrevKey = '';
  async function renderZonePreview() {
    const z = S.settings.zone;
    $('#zonePreviewWrap').hidden = !z;
    if (!z) return;
    const k = `${z.lat},${z.lng},${z.radius}`;
    if (k === zonePrevKey) return;
    zonePrevKey = k;
    if (!zonePrev) zonePrev = await GameMap.create($('#zonePreview'), { center: [z.lat, z.lng], zoom: 15 });
    zonePrev.circle('zone', [z.lat, z.lng], z.radius);
    setTimeout(() => { zonePrev.refresh(); zonePrev.fitCircle([z.lat, z.lng], z.radius); }, 60);
  }

  // ---------- Bonus ----------
  $('#chalBtn').addEventListener('click', () => {
    if (!S?.challenge) return;
    const id = S.challenge.id;
    takePhoto(image => emit('defiPhoto', { challengeId: id, image }));
  });
  $('#contractBtn').addEventListener('click', () => takePhoto(image => emit('contractPhoto', { image })));
  $('#counterBtn').addEventListener('click', () => {
    const others = S.players.filter(p => p.id !== S.you.id);
    $('#pickList').innerHTML = others.map(p => `<button class="btn alt pickbtn" data-id="${esc(p.id)}">${avatarHtml(p.id, p.name)}<span>${esc(p.name)}</span></button>`).join('');
    $('#picker').hidden = false;
  });
  $('#pickList').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    const suspectId = b.dataset.id;
    $('#picker').hidden = true;
    takePhoto(image => emit('counterPhoto', { image, suspectId }));
  });
  $('#pickCancel').addEventListener('click', () => ($('#picker').hidden = true));
  $('#shieldBtn').addEventListener('click', async () => {
    const r = await emit('useShield');
    if (r.error) toast(r.error); else toast('Bouclier activé pour 3 minutes !');
  });
  $('#radarBtn').addEventListener('click', async () => {
    const r = await emit('useRadar');
    if (r.error) return toast(r.error);
    showRadar(r.radar);
  });

  // ---------- Carte du jeu & GPS ----------
  let map = null, mapLoading = false, gpsWatch = null, lastSent = 0, myPos = null, zoneKey = '';
  async function ensureMap() {
    if (map || mapLoading) return;
    mapLoading = true;
    const z = S?.settings?.zone;
    map = await GameMap.create($('#map'), { center: z ? [z.lat, z.lng] : (myPos || [48.8566, 2.3522]), zoom: 16 });
    mapLoading = false;
    paintGameZone();
    if (myPos) map.dot('me', myPos);
  }
  function paintGameZone() {
    if (!map || !S) return;
    const z = S.settings.zone, k = z ? `${z.lat},${z.lng},${z.radius}` : '';
    if (k === zoneKey) return;
    zoneKey = k;
    map.remove('zone');
    if (z) { map.circle('zone', [z.lat, z.lng], z.radius); setTimeout(() => { map.refresh(); map.fitCircle([z.lat, z.lng], z.radius); }, 80); }
  }
  function startGps() {
    if (gpsWatch !== null) return;
    if (!navigator.geolocation) return setGps('Pas de GPS', 'offline');
    gpsWatch = navigator.geolocation.watchPosition(pos => {
      const { latitude: lat, longitude: lng, accuracy: acc } = pos.coords;
      const first = !myPos;
      myPos = [lat, lng];
      setGps('GPS actif', 'on');
      if (map) { map.dot('me', myPos); if (first && !S?.settings?.zone) map.setView(myPos, 17); }
      if (Date.now() - lastSent > 4000) { lastSent = Date.now(); socket.emit('pos', { lat, lng, acc }); }
    }, err => {
      setGps(err.code === 1 ? 'GPS refusé' : 'GPS perdu', 'offline');
      if (err.code === 1) toast('Active la localisation pour le Radar, la zone et les alertes chasseur.', 6000);
    }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 20000 });
  }
  function stopGps() {
    if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
    gpsWatch = null;
  }
  function setGps(text, cls) { const g = $('#gpsState'); g.textContent = text; g.className = 'gps ' + cls; }
  async function showRadar(r) {
    await ensureMap();
    if (!map) return toast(`${r.name} repéré, mais la carte n'a pas chargé.`);
    map.dot('radar', [r.lat, r.lng], { color: '#ff3d7f', label: r.name });
    map.circle('radarC', [r.lat, r.lng], 25, { color: '#ff3d7f' });
    const pts = [[r.lat, r.lng]]; if (myPos) pts.push(myPos);
    map.fit(pts);
    $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast(`Radar : ${r.name} est ici pendant ${r.secs} secondes !`);
    setTimeout(() => { map.remove('radar'); map.remove('radarC'); }, r.secs * 1000);
  }

  // ---------- Scan : tout le monde apparaît 10 secondes ----------
  let scanMap = null, scanIds = [], scanTimer = null;
  async function showScan(d) {
    sfx.scan();
    buzz([80, 60, 80, 60, 300]);
    $('#scan').hidden = false;
    const n = d.points.length;
    $('#scanCount').textContent = n ? `${n} joueur${n > 1 ? 's' : ''} repéré${n > 1 ? 's' : ''}` : 'Personne repéré (GPS coupés)';
    const end = Date.now() + d.secs * 1000;
    const paintT = () => {
      const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
      $('#scanTime').textContent = left;
      if (!left) hideScan();
    };
    clearInterval(scanTimer); scanTimer = setInterval(paintT, 250); paintT();

    const z = S?.settings?.zone;
    const pts = d.points.map(p => [p.lat, p.lng]);
    if (!scanMap) scanMap = await GameMap.create($('#scanMap'), { center: pts[0] || myPos || (z ? [z.lat, z.lng] : [48.8566, 2.3522]), zoom: 16 });
    scanIds.forEach(id => { scanMap.remove(id); map && map.remove(id); });
    scanIds = [];
    if (z) scanMap.circle('zone', [z.lat, z.lng], z.radius);
    pts.forEach((ll, i) => {
      const id = 'scan' + i;
      scanMap.dot(id, ll, { color: '#ff3d7f', pulse: true });
      if (map) map.dot(id, ll, { color: '#ff3d7f', pulse: true });
      scanIds.push(id);
    });
    if (myPos) scanMap.dot('me', myPos);
    const all = myPos ? [...pts, myPos] : pts;
    setTimeout(() => {
      scanMap.refresh();
      if (all.length) scanMap.fit(all);
      else if (z) scanMap.fitCircle([z.lat, z.lng], z.radius);
    }, 80);
  }
  function hideScan() {
    clearInterval(scanTimer);
    $('#scan').hidden = true;
    scanIds.forEach(id => { scanMap && scanMap.remove(id); map && map.remove(id); });
    scanIds = [];
  }
  $('#scanClose').addEventListener('click', () => ($('#scan').hidden = true));

  // ---------- Validation des photos ----------
  function renderAsk() {
    const a = asks[0];
    $('#ask').hidden = !a;
    if (!a) return;
    $('#askTitle').textContent = a.title;
    $('#askImg').src = safeImg(a.image);
    $('#askQ').textContent = a.question;
    $('#askYes').textContent = a.yes;
    $('#askNo').textContent = a.no;
  }
  function answer(yes) {
    const a = asks.shift(); if (!a) return;
    socket.emit('answer', { id: a.id, yes });
    renderAsk();
  }
  $('#askYes').addEventListener('click', () => answer(true));
  $('#askNo').addEventListener('click', () => answer(false));

  // ---------- Boutique ----------
  let SHOP = null, shopFrom = null, shopLoading = false;
  const euros = c => (c / 100).toFixed(2).replace('.', ',') + ' €';
  const CROWN = '<svg class="crown" viewBox="0 0 24 24" aria-label="VIP"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z" fill="currentColor"/></svg>';
  async function loadShop() {
    shopLoading = true;
    try { SHOP = await fetch('/api/shop?pid=' + encodeURIComponent(me.playerId)).then(r => r.json()); }
    catch { SHOP = null; }
    shopLoading = false;
    return SHOP;
  }
  async function openShop(why) {
    shopFrom = forceScreen === 'shop' ? shopFrom : forceScreen;
    forceScreen = 'shop'; shopLoading = true;
    render(); scrollTo(0, 0);
    if (why) toast(why, 5000);
    await loadShop();
    if (forceScreen === 'shop') renderShop();
  }
  const owned = (e, it) => {
    if (it.id === 'premium') return e.premium;
    if (it.id === 'pass24') return e.passUntil > Date.now();
    if (it.id === 'pack_all') return e.packs.length >= 4;
    if (it.id.startsWith('pack_')) return e.packs.includes(it.id.slice(5));
    if (it.id.startsWith('frame_')) return e.frames.includes(it.id.slice(6));
    if (it.id === 'vip') return e.vip;
    if (it.id === 'album') return e.album;
    return false;
  };
  const SHOP_CATS = [
    ['premium', 'Premium', 'Pour le créateur de la partie : tout le groupe en profite.'],
    ['packs', 'Packs de défis', 'Le créateur choisit les packs à mettre dans la partie.'],
    ['style', 'Style', 'Pour frimer. Ça ne donne aucun avantage dans le jeu.'],
    ['album', 'Album souvenir', ''],
    ['don', 'Soutenir Pixel d\'or', 'Tu aimes le jeu ? Aide-nous à en créer d\'autres.']
  ];
  function renderShop() {
    show('shop');
    $('#myCode').textContent = me.playerId;
    if (!SHOP) { $('#shopBody').innerHTML = shopLoading ? '<p class="muted center">Chargement…</p>' : '<p class="muted center">Boutique injoignable. Vérifie ta connexion.</p>'; return; }
    const e = SHOP.ent, m = $('#shopMode');
    m.hidden = SHOP.mode === 'live';
    m.textContent = SHOP.mode === 'off' ? 'La boutique ouvre très bientôt !'
      : SHOP.mode === 'demo' ? 'Mode démo : aucun vrai paiement, c\'est pour tester.'
      : 'Mode test Stripe : utilise la carte 4242 4242 4242 4242.';
    $('#shopBody').innerHTML = SHOP_CATS.map(([cat, title, sub]) => {
      const items = SHOP.catalog.filter(i => i.cat === cat);
      const rows = items.map(it => {
        const has = owned(e, it);
        let btn = `<button class="btn small buy" data-item="${esc(it.id)}" ${SHOP.mode === 'off' ? 'disabled' : ''}>${euros(it.price)}</button>`;
        if (it.id === 'pass24' && has) btn = `<span class="have">Actif jusqu'à ${hhmm(e.passUntil)}</span>`;
        else if (it.id.startsWith('frame_') && has) {
          const f = it.id.slice(6), on = e.frameOn === f;
          btn = `<button class="btn small ${on ? '' : 'alt'} useFrame" data-frame="${on ? '' : esc(f)}">${on ? 'Utilisé ✓' : 'Utiliser'}</button>`;
        } else if (has) btn = '<span class="have">Acheté ✓</span>';
        const prev = it.id.startsWith('frame_') ? `<span class="fprev frame-${esc(it.id.slice(6))}"></span>` : it.id === 'vip' ? `<span class="fprev vipprev">${CROWN}</span>` : '';
        const title = cat === 'don' ? `Don de ${euros(it.price)}` : esc(it.name);
        return `<li class="item ${has ? 'owned' : ''}">${prev}<span class="tinfo"><b>${title}</b><span class="muted">${esc(it.desc)}</span></span>${btn}</li>`;
      }).join('');
      const extra = cat === 'don' && e.dons ? `<p class="thanks">Merci ! Tu as déjà donné ${euros(e.dons)}.</p>` : '';
      return `<div class="card shopcat ${cat}"><h2>${title}</h2>${sub ? `<p class="muted">${sub}</p>` : ''}<ul class="items">${rows}</ul>${extra}</div>`;
    }).join('');
  }
  $('#shopBody').addEventListener('click', async ev => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.classList.contains('useFrame')) {
      const r = await fetch('/api/frame', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: me.playerId, frame: b.dataset.frame || null }) }).then(r => r.json()).catch(() => ({ error: 'Pas de connexion.' }));
      if (r.error) return toast(r.error);
      SHOP.ent = r.ent; renderShop(); return;
    }
    if (!b.classList.contains('buy')) return;
    b.disabled = true; b.textContent = '…';
    const r = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: me.playerId, item: b.dataset.item }) }).then(r => r.json()).catch(() => ({ error: 'Pas de connexion.' }));
    if (r.error) { toast(r.error); renderShop(); return; }
    location.href = r.url;
  });
  $('#shopBtn').addEventListener('click', () => openShop());
  document.addEventListener('click', e => { if (e.target.closest('.goShop')) openShop(); });
  $('#shopBack').addEventListener('click', () => { forceScreen = shopFrom === 'shop' ? null : shopFrom; render(); });
  $('#copyMyCode').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(me.playerId); toast('Code copié. Garde-le précieusement !'); } catch { toast(me.playerId, 8000); }
  });
  $('#restore').addEventListener('click', async () => {
    const code = $('#restoreCode').value.trim() || me.playerId;
    if (!/^[\w-]{6,40}$/.test(code)) return toast('Ce code n\'a pas le bon format.');
    if (code !== me.playerId && me.code) return toast('Quitte la partie en cours avant de changer de code.');
    toast('Recherche de tes achats…', 10000);
    const r = await fetch('/api/restore', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: code }) }).then(r => r.json()).catch(() => ({ error: 'Pas de connexion.' }));
    if (r.error) return toast(r.error);
    me.playerId = code; save();
    $('#restoreCode').value = '';
    toast(r.found ? `C'est bon : ${r.found} achat(s) retrouvé(s) !` : 'Aucun achat trouvé avec ce code.');
    await loadShop(); renderShop();
  });
  // Code cadeau (gardé sur le téléphone, renvoyé à chaque visite au cas où le serveur a redémarré)
  const sendGift = code => fetch('/api/gift', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pid: me.playerId, code }) }).then(r => r.json()).catch(() => ({ error: 'Pas de connexion.' }));
  $('#giftBtn').addEventListener('click', async () => {
    const code = $('#giftCode').value.trim();
    if (!code) return toast('Écris ton code cadeau.');
    const r = await sendGift(code);
    if (r.error) return toast(r.error);
    me.gift = code; save(); $('#giftCode').value = '';
    confetti(70); sfx.win(); toast('Code validé : tout est débloqué !', 6000);
    stat('cadeau', 'Code cadeau utilisé');
    await loadShop(); renderShop();
  });
  if (me.gift) sendGift(me.gift).then(r => { if (r.error === 'Code invalide.') { delete me.gift; save(); } });
  // Retour de la page de paiement
  (async () => {
    const q = new URLSearchParams(location.search), paid = q.get('paid');
    if (!paid && !q.has('shop')) return;
    history.replaceState(null, '', location.pathname + (urlCode ? `?code=${urlCode}` : ''));
    if (paid && paid !== 'demo') {
      toast('Vérification du paiement…', 15000);
      const r = await fetch('/api/confirm?session=' + encodeURIComponent(paid)).then(r => r.json()).catch(() => ({ error: 'Pas de connexion.' }));
      if (r.error) toast(r.error, 7000);
      else {
        if (r.pid && r.pid !== me.playerId && !me.code) { me.playerId = r.pid; save(); }
        confetti(70); sfx.win(); toast(`Merci ! « ${r.item} » est débloqué.`, 6000);
        stat('achat', `Achat : ${r.item}`);
      }
    } else if (paid === 'demo') { confetti(70); sfx.win(); toast(`Merci ! « ${q.get('item') || 'Achat'} » est débloqué (démo).`, 6000); }
    openShop();
  })();

  // ---------- Album souvenir ----------
  async function makeAlbum() {
    const r = S.results, pics = r.gallery.slice(-9);
    await document.fonts.ready;
    const c = document.createElement('canvas'); c.width = 1080; c.height = 1350;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, 0, 1350); bg.addColorStop(0, '#22104f'); bg.addColorStop(1, '#140b33');
    g.fillStyle = bg; g.fillRect(0, 0, 1080, 1350);
    g.textAlign = 'center'; g.fillStyle = '#ffd84a'; g.font = '96px Bungee'; g.fillText('SNAPSHOT', 540, 130);
    g.fillStyle = '#e9e2ff'; g.font = '600 34px Archivo';
    g.fillText(new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) + (r.ranking[0] ? ` · Champion : ${r.ranking[0].name}` : ''), 540, 190);
    const imgs = await Promise.all(pics.map(p => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = p.image; })));
    const n = pics.length, cols = n <= 1 ? 1 : n <= 4 ? 2 : 3, rows = Math.max(1, Math.ceil(n / cols));
    const cw = 1000 / cols, ch = 980 / rows, w = Math.min(cw - 40, (ch - 70) * .95);
    imgs.forEach((im, k) => {
      const cx = 40 + cw * (k % cols) + cw / 2, cy = 230 + ch * Math.floor(k / cols) + ch / 2;
      g.save(); g.translate(cx, cy); g.rotate(((k % 3) - 1) * .04);
      g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 24; g.fillStyle = '#fffbef'; g.fillRect(-w / 2 - 14, -w / 2 - 14, w + 28, w + 70);
      g.shadowBlur = 0;
      if (im) { const s = Math.min(im.width, im.height); g.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, -w / 2, -w / 2, w, w); }
      g.fillStyle = '#22104f'; g.font = `${Math.round(w / 12)}px "Permanent Marker"`; g.fillText(pics[k].caption.slice(0, 28), 0, w / 2 + 42);
      g.restore();
    });
    if (!n) { g.fillStyle = '#d8cff5'; g.font = '600 40px Archivo'; g.fillText('Aucune photo cette fois !', 540, 700); }
    g.fillStyle = '#d8cff5'; g.font = '600 30px Archivo'; g.fillText('Jeu créé par', 450, 1300);
    g.fillStyle = '#ffd84a'; g.font = '34px Bungee'; g.textAlign = 'left'; g.fillText("PIXEL D'OR", 540, 1302);
    return new Promise(res => c.toBlob(res, 'image/jpeg', .92));
  }
  async function saveFile(blob, name) {
    const file = new File([blob], name, { type: blob.type });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) return await navigator.share({ files: [file], title: 'Snapshot' }); } catch (e) { if (e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  $('#albumBtn').addEventListener('click', async () => {
    if (!S?.you?.shop?.album) return openShop('Débloque l\'album souvenir pour télécharger l\'affiche et les photos en grand.');
    toast('Création de l\'album…');
    await saveFile(await makeAlbum(), 'snapshot-album.jpg');
  });
  $('#gallery').addEventListener('click', async e => {
    const f = e.target.closest('figure'); if (!f || !S?.you?.shop?.album) return;
    const img = f.querySelector('img'); if (!img) return;
    const blob = await fetch(img.src).then(r => r.blob());
    saveFile(blob, `snapshot-photo-${[...f.parentNode.children].indexOf(f) + 1}.jpg`);
  });

  // ---------- Réglages Premium de la salle d'attente ----------
  const PACK_NAMES = { ville: 'Pack Ville', plage: 'Pack Plage', nuit: 'Pack Soirée', halloween: 'Pack Halloween' };
  $('#packList').addEventListener('change', () => {
    socket.emit('settings', { packs: [...document.querySelectorAll('#packList input:checked')].map(i => i.value) });
  });
  $('#customSave').addEventListener('click', async () => {
    const r = await emit('settings', { custom: $('#custom').value });
    if (r.error) return r.shop ? openShop(r.error) : toast(r.error);
    toast('Défis perso enregistrés !');
    $('#custom').dataset.dirty = '';
  });
  $('#custom').addEventListener('input', () => ($('#custom').dataset.dirty = '1'));
  function renderPremiumLobby(host) {
    const prem = S.premium, mine = S.you.shop || { packs: [] };
    $('#premiumBox').innerHTML = prem
      ? `<span class="pill gold">Premium</span> <b>Partie Premium</b><p class="muted">Jusqu'à ${S.maxPlayers} joueurs, parties jusqu'à 3 h${host ? ', défis perso' : ''}.</p>`
      : `<b>Partie gratuite</b><p class="muted">${S.maxPlayers} joueurs max, parties jusqu'à 90 min.${host ? ' Passe en Premium pour aller jusqu\'à 30 joueurs et inventer tes défis.' : ''}</p>${host ? '<button class="btn small goShop" type="button">Passer en Premium · dès 1,49 €</button>' : ''}`;
    const packs = S.settings.packs || [];
    $('#packsCard').hidden = !host && !packs.length;
    $('#packList').innerHTML = host
      ? Object.entries(PACK_NAMES).map(([k, n]) => mine.packs.includes(k)
        ? `<label class="packrow"><input type="checkbox" value="${k}" ${packs.includes(k) ? 'checked' : ''}><span>${n}</span></label>`
        : `<div class="packrow locked"><span>${n}</span><button class="btn small alt goShop" type="button">0,99 €</button></div>`).join('')
      : `<p class="muted">Dans cette partie : ${packs.map(k => PACK_NAMES[k]).join(', ')}.</p>`;
    $('#customCard').hidden = !host;
    $('#customOn').hidden = !prem; $('#customOff').hidden = prem;
    if (prem && !$('#custom').dataset.dirty && document.activeElement !== $('#custom')) $('#custom').value = (S.settings.custom || []).join('\n');
    for (const o of $('#duration').options) if (+o.value > 90) o.textContent = `${+o.value / 60} h${prem ? '' : ' · Premium'}`;
  }

  // ---------- Rendu ----------
  function render() {
    if (forceScreen === 'safety' || me.accepted !== SAFETY_VERSION) { show('safety'); return; }
    if (forceScreen === 'profile' || !me.name) { if ($('#profile').hidden) openProfile(); show('profile'); return; }
    if (forceScreen === 'shop') { if ($('#shop').hidden) renderShop(); return; }
    if (!S) return renderHome();
    if (S.status === 'lobby') return renderLobby();
    if (S.status === 'playing') return renderGame();
    renderEnd();
  }

  function renderHome() {
    show('home');
    $('#meName').textContent = me.name;
    $('#meAvatar').outerHTML = avatarHtml('me', me.name, me.avatar).replace('class="avatar"', 'class="avatar" id="meAvatar"');
  }

  const playerRow = (p, extra = '') =>
    `<li class="${p.id === S.you.id ? 'me' : ''} ${p.connected ? '' : 'off'}"><span class="who">${avatarHtml(p.id, p.name)}<span class="n"><span class="${p.vip ? 'vipname' : ''}">${p.vip ? CROWN : ''}${esc(p.name)}</span>${extra}</span></span>`;

  function renderLobby() {
    show('lobby');
    stopGps();
    const host = S.hostId === S.you.id;
    $('#lobbyCode').textContent = S.code;
    $('#lobbyCount').textContent = `${S.players.length}/${S.maxPlayers}`;
    $('#lobbyPlayers').innerHTML = S.players.map(p =>
      playerRow(p, p.id === S.hostId ? ' · créateur' : '') + (p.connected ? '' : '<span class="muted">hors ligne</span>') + '</li>'
    ).join('');
    $('#hostSettings').hidden = !host;
    $('#guestSettings').hidden = host;
    $('#guestSettings').textContent = `Partie de ${S.settings.duration} min, un défi toutes les ${S.settings.interval} min.`;
    $('#duration').value = S.settings.duration;
    $('#interval').value = S.settings.interval;
    const z = S.settings.zone;
    $('#zoneText').textContent = z ? `${meters(z.radius)} autour de : ${z.label}` : (host ? 'Aucune zone choisie. Touche le bouton pour la placer sur la carte.' : 'Le créateur n\'a pas encore choisi la zone.');
    $('#zoneBtn').hidden = !host;
    $('#zoneBtn').textContent = z ? 'Modifier la zone' : 'Choisir la zone';
    renderZonePreview();
    $('#start').hidden = !host;
    if (z || !$('#start').dataset.sure) { delete $('#start').dataset.sure; $('#start').textContent = 'Lancer la partie'; }
    $('#waitHost').hidden = host;
    renderPremiumLobby(host);
  }

  function renderGame() {
    show('game');
    $('#zonePicker').hidden = true;
    ensureMap().then(() => { map && setTimeout(() => map.refresh(), 50); paintGameZone(); });
    startGps();
    const y = S.you;
    $('#myScore').textContent = y.score;
    $('#targetName').textContent = y.target || '?';
    const t = S.players.find(p => p.name === y.target);
    $('#targetAvatar').outerHTML = avatarHtml(t?.id, y.target).replace('class="avatar"', 'class="avatar" id="targetAvatar"');
    $('#radarN').textContent = y.bonuses.radar;
    $('#shieldN').textContent = y.bonuses.shield;
    $('#radarBtn').disabled = y.bonuses.radar < 1;
    $('#shieldBtn').disabled = y.bonuses.shield < 1;
    $('#endNow').hidden = S.hostId !== y.id;
    const now = Date.now();
    $('#scores').innerHTML = S.players.map(p => {
      const m = rankMarks[p.id];
      const arrow = m && m.until > now ? `<span class="rk ${m.dir}">${m.dir === 'up' ? '▲' : '▼'}</span>` : '';
      return playerRow(p, (p.shielded ? ' · bouclier' : '') + arrow) + `<span class="score">${p.score}</span></li>`;
    }).join('');
    $('#feed').innerHTML = S.feed.map(f => {
      const k = FEED_IC[f.kind] ? f.kind : 'info';
      return `<li class="${f.t > lastFeedSeen ? 'new' : ''}"><span class="ic ${k}">${FEED_IC[k]}</span><span class="txt"><time>${hhmm(f.t)}</time>${esc(f.text)}</span></li>`;
    }).join('') || '<li class="muted">Rien pour l\'instant.</li>';
    if (S.feed[0]) lastFeedSeen = Math.max(lastFeedSeen, S.feed[0].t);
    const c = S.challenge;
    if (c && c.id !== lastChalId) {
      lastChalId = c.id;
      const box = $('#chal');
      box.classList.remove('dev'); void box.offsetWidth; box.classList.add('dev');
    }
    tickUi();
  }
  const FEED_IC = { start: 'GO', defi: 'D', eclair: '!', win: '+', contrat: 'X', contre: 'C', shield: 'B', scan: 'S', fail: '–', end: '★', info: 'i' };
  let lastFeedSeen = 0, lastChalId = null;
  const rankMarks = {};
  let lastOrder = [];

  function tickUi() {
    if (!S || S.status !== 'playing') return;
    const t = serverTime();
    $('#timer').textContent = mmss(S.endAt - t);
    $('#timer').classList.toggle('warn', S.endAt - t < 60000);
    $('#nextDefi').textContent = mmss(S.nextChallengeAt - t);
    const ns = S.nextScanAt - t;
    $('#nextScan').textContent = mmss(ns);
    document.querySelector('.scanchip').classList.toggle('soon', ns < 15000);
    const ri = S.players.findIndex(p => p.id === S.you.id);
    $('#myRank').textContent = ri >= 0 ? `${ri + 1}/${S.players.length}` : '-';
    const c = S.challenge, box = $('#chal'), btn = $('#chalBtn');
    const open = c && !c.winner && !c.closed && t < c.endsAt;
    box.classList.toggle('eclair', !!(open && c.eclair));
    box.classList.toggle('done', !open);
    if (!c) {
      $('#chalTag').textContent = 'Défi';
      $('#chalText').textContent = 'Le premier défi arrive…';
      $('#chalTime').textContent = `Dans ${mmss(S.nextChallengeAt - t)}`;
    } else {
      $('#chalTag').textContent = c.eclair ? 'Défi éclair · points x2' : 'Défi photo';
      $('#chalText').textContent = c.text;
      if (open) $('#chalTime').textContent = `Encore ${mmss(c.endsAt - t)}`;
      else if (c.winner) $('#chalTime').textContent = `Gagné par ${c.winner} · prochain défi dans ${mmss(S.nextChallengeAt - t)}`;
      else $('#chalTime').textContent = `Terminé · prochain défi dans ${mmss(S.nextChallengeAt - t)}`;
    }
    btn.disabled = !open;
    const sh = S.you.shieldUntil - t;
    $('#shieldState').hidden = sh <= 0;
    if (sh > 0) $('#shieldState').textContent = `Bouclier actif : ${mmss(sh)}`;
    const a = asks[0];
    $('#askTime').textContent = a && a.endsAt ? `Réponds dans ${mmss(a.endsAt - t)}` : '';
  }
  setInterval(tickUi, 500);

  function renderEnd() {
    show('end');
    stopGps();
    const r = S.results || { ranking: [], titles: [], gallery: [] };
    const idOf = n => S.players.find(p => p.name === n)?.id;
    $('#titles').innerHTML = r.titles.map(t =>
      `<div class="card">${avatarHtml(idOf(t.name), t.name)}<div class="t">${esc(t.title)}</div><div class="who">${esc(t.name)}</div><div class="muted">${esc(t.desc)}</div></div>`
    ).join('');
    $('#ranking').innerHTML = r.ranking.map(p =>
      `<li class="${p.name === S.you.name ? 'me' : ''}"><span class="who">${avatarHtml(idOf(p.name), p.name)}<span class="n">${esc(p.name)}</span></span><span class="score">${p.score}</span></li>`
    ).join('');
    $('#gallery').innerHTML = r.gallery.map((g, i) =>
      `<figure class="${g.frame ? 'frame-' + esc(g.frame) : ''}" style="--r:${(i % 2 ? 1 : -1) * (1 + (i % 3))}deg"><img src="${safeImg(g.image)}" alt=""><figcaption>${esc(g.caption)}</figcaption></figure>`
    ).join('') || '<p class="muted">Aucune photo cette fois.</p>';
    $('#again').hidden = S.hostId !== S.you.id;
    const al = !!S.you.shop?.album;
    $('#albumBtn').textContent = al ? 'Télécharger l\'album souvenir' : 'Album souvenir · 1,49 €';
    $('#albumHint').hidden = !al || !r.gallery.length;
    const btn = $('#endNow'); delete btn.dataset.sure; btn.textContent = 'Terminer la partie maintenant';
  }

  // ---------- Événements du serveur ----------
  socket.on('connect', async () => {
    if (!me.code || !me.name) return render();
    const r = await emit('rejoin', { code: me.code, playerId: me.playerId });
    if (r.error) { delete me.code; save(); S = null; render(); }
  });
  socket.on('disconnect', () => setGps('Hors ligne', 'offline'));
  socket.on('avatars', m => { avatars = m || {}; if (S) render(); });
  socket.on('state', st => {
    const prevTarget = S?.you?.target, prevStatus = S?.status, prevScore = S?.you?.score;
    S = st;
    offset = st.serverNow - Date.now();
    if (st.status === 'playing') {
      if (prevStatus === 'playing' && prevScore !== undefined && st.you.score !== prevScore) {
        const d = st.you.score - prevScore;
        showPlus(d);
        if (d > 0) { confetti(); sfx.win(); } else sfx.lose();
      }
      const order = st.players.map(p => p.id);
      order.forEach((id, i) => {
        const was = lastOrder.indexOf(id);
        if (was >= 0 && was !== i) rankMarks[id] = { dir: i < was ? 'up' : 'down', until: Date.now() + 8000 };
      });
      lastOrder = order;
    }
    if (st.status === 'ended' && prevStatus === 'playing') { confetti(90); sfx.win(); }
    if (st.status === 'playing' && prevStatus === 'playing' && prevTarget && st.you.target !== prevTarget) {
      toast(`Nouvelle cible : ${st.you.target}`);
    }
    if (st.status === 'playing' && prevStatus !== 'playing') {
      buzz([200, 100, 200]);
      toast(`C'est parti ! Ta cible : ${st.you.target}`, 5000);
    }
    render();
  });
  socket.on('ask', a => {
    if (asks.some(x => x.id === a.id)) return;
    asks.push(a); buzz(200); sfx.ping(); renderAsk();
  });
  socket.on('askDone', id => {
    const i = asks.findIndex(x => x.id === id);
    if (i >= 0) { asks.splice(i, 1); renderAsk(); }
  });
  socket.on('toast', d => toast(d.text, 5000));
  socket.on('alert', d => { sfx.alarm(); alertBar(d.text); });
  socket.on('scan', d => { if (S?.status === 'playing') showScan(d); });
  socket.on('flash', d => {
    if (d.type === 'challenge') {
      if (d.eclair) { camFlash(); sfx.eclair(); } else sfx.ping();
      buzz(d.eclair ? [100, 60, 100, 60, 100, 60, 400] : [250]);
      toast(d.eclair ? `Défi éclair : ${d.text} !` : `Nouveau défi : ${d.text}`, 5000);
    } else if (d.type === 'defiWon' && d.name !== S?.you?.name) {
      toast(`${d.name} a réussi le défi.`);
    }
  });
  let killT;
  socket.on('killcam', d => {
    $('#killImg').src = safeImg(d.image);
    $('#killcam .modal').className = 'modal polaroid killpol' + (d.frame ? ' frame-' + d.frame : '');
    $('#killTitle').textContent = d.title;
    $('#killSub').textContent = d.sub;
    $('#killcam').hidden = false;
    camFlash();
    buzz([500]);
    sfx.shutter();
    clearTimeout(killT); killT = setTimeout(() => ($('#killcam').hidden = true), 5000);
  });
  $('#killcam').addEventListener('click', () => ($('#killcam').hidden = true));

  render();
}
