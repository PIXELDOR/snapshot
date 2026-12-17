'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const CHALLENGES = require('./challenges');
const pay = require('./pay');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 8e6, pingTimeout: 30000 });

app.use(express.json({ limit: '20kb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Boutique : quand quelqu'un achète, on met à jour ses parties en cours
pay.routes(app, pid => { for (const g of games.values()) if (g.players.has(pid)) broadcast(g); });
app.get('/health', (_req, res) => res.send('ok'));
// Clé Google Maps (facultative) : variable d'environnement GOOGLE_MAPS_KEY
// Compteur de visites (facultatif) : variable GOATCOUNTER = le nom choisi sur goatcounter.com
app.get('/config', (_req, res) => res.json({
  mapsKey: process.env.GOOGLE_MAPS_KEY || '',
  goat: (process.env.GOATCOUNTER || '').toLowerCase().replace(/[^a-z0-9-]/g, '')
}));

// Réglages du jeu
const RULES = {
  defiPoints: 3,          // points pour un défi réussi
  eclairMult: 2,          // multiplicateur du défi éclair
  eclairChance: 0.25,     // 1 défi sur 4 est un défi éclair
  eclairSecs: 60,
  contractBase: 2,        // bonus fixe en plus des points volés
  wrongCounterPenalty: 2, // contre-attaque ratée
  shieldSecs: 180,
  radarSecs: 10,
  nearMeters: 30,
  nearCooldown: 45000,
  confirmSecs: 40,        // temps pour que la cible confirme la photo
  voteSecs: 20,
  firstChallengeSecs: Number(process.env.FIRST_CHALLENGE_SECS) || 20,
  gpsFreshMs: 120000,
  scanEvery: Number(process.env.SCAN_SECS) || 180, // toutes les 3 min, tout le monde apparaît
  scanSecs: 10,                                    // pendant 10 secondes, sans nom
  outCooldown: 30000,     // délai entre deux alertes « hors zone »
  zoneMin: 100, zoneMax: 5000,
  freeMax: 8, premiumMax: 30,           // joueurs max par partie
  freeDurations: [10, 20, 30, 45, 60, 90], premiumDurations: [120, 180],
  customMax: 30                          // défis perso (Premium)
};
const premiumGame = g => pay.isPremium(g.host);

const games = new Map();
const now = () => Date.now();
const pick = a => a[Math.floor(Math.random() * a.length)];
const uid = () => Math.random().toString(36).slice(2, 10);
const clean = (s, n) => String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const isImage = s => typeof s === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(s) && s.length < 7e6;

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function dist(a, b) {
  const R = 6371000, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function newCode() {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({ length: 4 }, () => pick(L)).join(''); } while (games.has(c));
  return c;
}

const cleanAvatar = a => (isImage(a) && a.length < 200000 ? a : null);

function sendAvatars(g, target) {
  const map = {};
  for (const p of g.players.values()) if (p.avatar) map[p.id] = p.avatar;
  (target || io.to(g.code)).emit('avatars', map);
}

function makePlayer(id, name, avatar) {
  return {
    id, name, avatar: cleanAvatar(avatar), lastOut: 0, score: 0, connected: true, socketId: null, pos: null,
    shieldUntil: 0, bonuses: { radar: 1, shield: 1 },
    stats: { defis: 0, contrats: 0, contre: 0, contreTry: 0, pris: 0 },
    lastNear: 0
  };
}

function resetPlayer(p) {
  p.score = 0; p.shieldUntil = 0; p.bonuses = { radar: 1, shield: 1 };
  p.stats = { defis: 0, contrats: 0, contre: 0, contreTry: 0, pris: 0 };
  p.lastNear = 0;
}

// Les cibles forment une boucle : order[i] chasse order[i+1]
function targetOf(g, pid) {
  const i = g.order.indexOf(pid);
  if (i < 0 || g.order.length < 2) return null;
  return g.order[(i + 1) % g.order.length];
}
function hunterOf(g, pid) {
  const i = g.order.indexOf(pid);
  if (i < 0 || g.order.length < 2) return null;
  return g.order[(i - 1 + g.order.length) % g.order.length];
}
// Déplace un joueur ailleurs dans la boucle (jamais juste après notAfterId)
function reinsert(g, movedId, notAfterId) {
  if (g.order.length < 3) return;
  const rest = g.order.filter(x => x !== movedId);
  const spots = rest.map((_, i) => i).filter(i => rest[i] !== notAfterId);
  const i = spots.length ? pick(spots) : 0;
  rest.splice(i + 1, 0, movedId);
  g.order = rest;
}

function feed(g, text, kind = 'info') {
  g.feed.unshift({ t: now(), text, kind });
  g.feed.length = Math.min(g.feed.length, 30);
}

function emitTo(g, pid, ev, data) {
  const p = g.players.get(pid);
  if (p && p.socketId) io.to(p.socketId).emit(ev, data);
}
function toast(g, pid, text) { emitTo(g, pid, 'toast', { text }); }

function stateFor(g, p) {
  const t = now();
  const tid = g.status === 'playing' ? targetOf(g, p.id) : null;
  return {
    code: g.code, status: g.status, serverNow: t, hostId: g.host,
    premium: premiumGame(g), maxPlayers: premiumGame(g) ? RULES.premiumMax : RULES.freeMax,
    settings: g.settings, endAt: g.endAt, nextChallengeAt: g.nextChallengeAt, nextScanAt: g.nextScanAt,
    you: {
      id: p.id, name: p.name, score: p.score, bonuses: p.bonuses,
      shieldUntil: p.shieldUntil, target: tid ? g.players.get(tid).name : null,
      shop: pay.publicEnt(p.id)
    },
    players: [...g.players.values()]
      .map(x => ({ id: x.id, name: x.name, score: x.score, connected: x.connected, shielded: x.shieldUntil > t, vip: pay.style(x.id).vip }))
      .sort((a, b) => b.score - a.score),
    challenge: g.challenge && {
      id: g.challenge.id, text: g.challenge.text, eclair: g.challenge.eclair,
      endsAt: g.challenge.endsAt, closed: g.challenge.closed,
      winner: g.challenge.winner ? g.players.get(g.challenge.winner)?.name : null
    },
    feed: g.feed.slice(0, 15),
    results: g.status === 'ended' ? g.results : null
  };
}

function broadcast(g) {
  for (const p of g.players.values()) {
    if (p.socketId) io.to(p.socketId).emit('state', stateFor(g, p));
  }
}

// ---------- Déroulé de la partie ----------

function startGame(g) {
  g.status = 'playing';
  // Sans Premium : pas de défis perso ni de très longues parties
  if (!premiumGame(g)) {
    g.settings.custom = [];
    if (!RULES.freeDurations.includes(g.settings.duration)) g.settings.duration = 90;
  }
  g.settings.packs = g.settings.packs.filter(k => pay.ent(g.host).packs[k]);
  g.pool = [...CHALLENGES, ...g.settings.packs.flatMap(k => pay.PACKS[k].challenges), ...g.settings.custom];
  g.order = shuffle([...g.players.keys()]);
  g.startAt = now();
  g.endAt = g.startAt + g.settings.duration * 60000;
  g.nextChallengeAt = g.startAt + RULES.firstChallengeSecs * 1000;
  g.nextScanAt = g.startAt + RULES.scanEvery * 1000;
  g.challenge = null;
  g.pending = new Map();
  g.gallery = [];
  g.feed = [];
  g.results = null;
  for (const p of g.players.values()) resetPlayer(p);
  feed(g, 'La partie commence ! Regarde qui est ta cible.', 'start');
  clearInterval(g.timer);
  g.timer = setInterval(() => tick(g), 1000);
  broadcast(g);
}

function tick(g) {
  if (g.status !== 'playing') return;
  const t = now();
  if (t >= g.endAt) return endGame(g);
  let changed = false;
  const c = g.challenge;
  if (c && !c.winner && !c.closed && t >= c.endsAt) {
    const voting = [...g.pending.values()].some(x => x.kind === 'defi' && x.challengeId === c.id);
    if (!voting) {
      c.closed = true;
      feed(g, `Personne n'a réussi le défi « ${c.text} ».`, 'fail');
      changed = true;
    }
  }
  if (t >= g.nextChallengeAt && g.endAt - t > 30000) { newChallenge(g); changed = true; }
  if (t >= g.nextScanAt) { doScan(g); changed = true; }
  for (const pd of [...g.pending.values()]) {
    if (t >= pd.endsAt) { resolvePending(g, pd); changed = true; }
  }
  if (changed) broadcast(g);
}

function newChallenge(g) {
  const t = now();
  const all = g.pool || CHALLENGES;
  // les défis perso et des packs passent en priorité, une fois chacun
  const special = all.slice(CHALLENGES.length).filter(x => !g.used.has(x));
  let pool = special.length && Math.random() < 0.6 ? special : all.filter(x => !g.used.has(x));
  if (!pool.length) { g.used.clear(); pool = all; }
  const text = pick(pool);
  g.used.add(text);
  const eclair = Math.random() < RULES.eclairChance;
  const interval = g.settings.interval * 60000;
  g.challenge = {
    id: uid(), text, eclair, startAt: t,
    endsAt: t + (eclair ? RULES.eclairSecs * 1000 : interval - 5000),
    winner: null, closed: false
  };
  g.nextChallengeAt = t + interval;
  feed(g, eclair ? `Défi éclair : « ${text} » (points x2)` : `Nouveau défi : « ${text} »`, eclair ? 'eclair' : 'defi');
  io.to(g.code).emit('flash', { type: 'challenge', eclair, text });
}

// Scan : chaque joueur voit les positions des autres, sans les noms
function doScan(g) {
  const t = now();
  g.nextScanAt = t + RULES.scanEvery * 1000;
  const fresh = [...g.players.values()].filter(p => p.pos && t - p.pos.at <= RULES.gpsFreshMs);
  for (const p of g.players.values()) {
    if (!p.socketId) continue;
    const points = shuffle(fresh.filter(x => x.id !== p.id).map(x => ({ lat: x.pos.lat, lng: x.pos.lng })));
    io.to(p.socketId).emit('scan', { points, secs: RULES.scanSecs, total: g.players.size - 1 });
  }
  feed(g, `Scan ! ${fresh.length} joueur(s) repéré(s) sur la carte.`, 'scan');
}

function endGame(g) {
  clearInterval(g.timer);
  g.status = 'ended';
  for (const pd of g.pending.values()) io.to(g.code).emit('askDone', pd.id);
  g.pending.clear();
  g.results = computeResults(g);
  feed(g, 'Fin de la partie !', 'end');
  broadcast(g);
}

function computeResults(g) {
  const ps = [...g.players.values()];
  const ranking = ps
    .map(p => ({ name: p.name, score: p.score, stats: p.stats }))
    .sort((a, b) => b.score - a.score);
  const best = (fn, pool = ps, min = 1) => {
    let top = null;
    for (const p of pool) {
      const v = fn(p);
      if (v < min) continue;
      if (!top || v > fn(top) || (v === fn(top) && p.score > top.score)) top = p;
    }
    return top;
  };
  const titles = [];
  const add = (p, title, desc) => p && titles.push({ name: p.name, title, desc });
  if (ranking.length) titles.push({ name: ranking[0].name, title: 'Le Champion', desc: `${ranking[0].score} points` });
  add(best(p => p.score + 1, ps.filter(p => p.stats.pris === 0)), 'Le Fantôme', 'Jamais pris en photo');
  const pap = best(p => p.stats.defis); add(pap, 'Le Paparazzi', pap && `${pap.stats.defis} défi(s) réussi(s)`);
  const hit = best(p => p.stats.contrats); add(hit, 'Le Tueur à gages', hit && `${hit.stats.contrats} contrat(s)`);
  const par = best(p => p.stats.contreTry); add(par, 'Le Parano', par && `${par.stats.contreTry} contre-attaque(s) tentée(s)`);
  const prey = best(p => p.stats.pris); add(prey, 'La Proie', prey && `Pris ${prey.stats.pris} fois`);
  return { ranking, titles, gallery: g.gallery.slice(-40) };
}

// ---------- Photos en attente (votes et confirmations) ----------

function askPayload(g, pd) {
  const from = g.players.get(pd.from), to = pd.to && g.players.get(pd.to);
  if (pd.kind === 'defi') {
    return {
      id: pd.id, image: pd.image, endsAt: pd.endsAt,
      title: `Défi : « ${pd.text} »`,
      question: `${from.name} dit avoir réussi. Tu valides ?`, yes: 'Valide', no: 'Refuse'
    };
  }
  if (pd.stage === 'confirm') {
    return {
      id: pd.id, image: pd.image, endsAt: pd.endsAt,
      title: 'Quelqu\'un t\'a pris en photo',
      question: 'Est-ce bien toi sur cette photo ? (Sans réponse, la photo est acceptée.)',
      yes: 'Oui, c\'est moi', no: 'Non, ce n\'est pas moi'
    };
  }
  return {
    id: pd.id, image: pd.image, endsAt: pd.endsAt,
    title: 'Litige',
    question: `${to.name} conteste. Est-ce bien ${to.name} sur la photo ?`, yes: 'Oui', no: 'Non'
  };
}

function sendAsks(g, pd) {
  const payload = askPayload(g, pd);
  if (pd.stage === 'confirm') emitTo(g, pd.to, 'ask', payload);
  else for (const v of pd.voters) if (!pd.votes.has(v)) emitTo(g, v, 'ask', payload);
}

function closePending(g, pd) {
  g.pending.delete(pd.id);
  io.to(g.code).emit('askDone', pd.id);
}

function votersExcept(g, ...ids) {
  return [...g.players.values()].filter(x => x.connected && !ids.includes(x.id)).map(x => x.id);
}

function resolvePending(g, pd) {
  closePending(g, pd);
  if (pd.stage === 'confirm') return finishTarget(g, pd, true); // pas de réponse = accepté
  const yes = [...pd.votes.values()].filter(Boolean).length;
  const no = pd.votes.size - yes;
  if (pd.kind === 'defi') return finishDefi(g, pd, no <= yes);
  return finishTarget(g, pd, yes > no);
}

function finishDefi(g, pd, ok) {
  const c = g.challenge, p = g.players.get(pd.from);
  if (!ok) {
    toast(g, p.id, 'Photo refusée par le vote.');
    feed(g, `La photo de ${p.name} a été refusée.`, 'fail');
  } else if (!c || c.id !== pd.challengeId || c.winner) {
    toast(g, p.id, 'Trop tard, quelqu\'un a été plus rapide.');
  } else {
    const pts = RULES.defiPoints * (c.eclair ? RULES.eclairMult : 1);
    c.winner = p.id;
    p.score += pts;
    p.stats.defis++;
    const bonus = pick(['radar', 'shield']);
    p.bonuses[bonus]++;
    toast(g, p.id, `+${pts} points et un bonus ${bonus === 'radar' ? 'Radar' : 'Bouclier'} !`);
    feed(g, `${p.name} remporte le défi « ${c.text} » (+${pts})`, 'win');
    g.gallery.push({ image: pd.image, caption: `${p.name} : ${c.text}` });
    io.to(g.code).emit('flash', { type: 'defiWon', name: p.name, text: c.text });
    // annule les autres photos en vote pour ce défi
    for (const o of [...g.pending.values()]) {
      if (o.kind === 'defi' && o.challengeId === c.id) {
        closePending(g, o);
        toast(g, o.from, 'Trop tard, quelqu\'un a été plus rapide.');
      }
    }
  }
  const cc = g.challenge;
  if (cc && !cc.winner && !cc.closed && now() >= cc.endsAt &&
      ![...g.pending.values()].some(x => x.kind === 'defi' && x.challengeId === cc.id)) {
    cc.closed = true;
  }
  broadcast(g);
}

function finishTarget(g, pd, ok) {
  const from = g.players.get(pd.from), to = g.players.get(pd.to);
  if (!from || !to) return;
  if (!ok) {
    toast(g, from.id, `Photo refusée : ce n'est pas ${to.name}.`);
    return broadcast(g);
  }
  if (pd.kind === 'contrat') {
    if (targetOf(g, from.id) !== to.id) {
      toast(g, from.id, 'Ta cible a changé entre-temps, contrat annulé.');
      return broadcast(g);
    }
    if (to.shieldUntil > now()) {
      toast(g, from.id, `${to.name} a activé un bouclier, contrat bloqué !`);
      return broadcast(g);
    }
    const steal = Math.floor(to.score / 2);
    to.score -= steal;
    from.score += steal + RULES.contractBase;
    from.stats.contrats++;
    to.stats.pris++;
    reinsert(g, to.id, from.id);
    feed(g, `${from.name} a contracté ${to.name} (+${steal + RULES.contractBase})`, 'contrat');
    g.gallery.push({ image: pd.image, caption: `${from.name} a eu ${to.name}`, frame: pay.style(from.id).frame });
    io.to(g.code).emit('killcam', {
      frame: pay.style(from.id).frame, image: pd.image, title: `${from.name} a contracté ${to.name}`,
      sub: `${steal + RULES.contractBase} points pour ${from.name}`
    });
    toast(g, from.id, `Contrat réussi ! Nouvelle cible : ${g.players.get(targetOf(g, from.id))?.name}`);
  } else {
    // contre-attaque : la photo montre bien le suspect
    if (targetOf(g, to.id) === from.id) {
      const steal = Math.floor(to.score / 2);
      to.score -= steal;
      from.score += steal + RULES.contractBase;
      from.stats.contre++;
      to.stats.pris++;
      reinsert(g, from.id, to.id);
      feed(g, `Contre-attaque ! ${from.name} a démasqué son chasseur ${to.name}`, 'contre');
      g.gallery.push({ image: pd.image, caption: `${from.name} démasque ${to.name}`, frame: pay.style(from.id).frame });
      io.to(g.code).emit('killcam', {
        frame: pay.style(from.id).frame, image: pd.image, title: `Contre-attaque de ${from.name}`,
        sub: `${to.name} était son chasseur : ${steal + RULES.contractBase} points pour ${from.name}`
      });
    } else {
      from.score = Math.max(0, from.score - RULES.wrongCounterPenalty);
      toast(g, from.id, `Raté : ${to.name} n'est pas ton chasseur. -${RULES.wrongCounterPenalty} points.`);
      feed(g, `${from.name} a raté une contre-attaque.`, 'fail');
    }
  }
  broadcast(g);
}

function startContest(g, pd) {
  const voters = votersExcept(g, pd.from, pd.to);
  if (!voters.length) { closePending(g, pd); return finishTarget(g, pd, false); }
  pd.stage = 'vote';
  pd.voters = voters;
  pd.votes = new Map();
  pd.endsAt = now() + RULES.voteSecs * 1000;
  emitTo(g, pd.to, 'askDone', pd.id);
  sendAsks(g, pd);
}

function checkNear(g, victimId) {
  const v = g.players.get(victimId), hid = hunterOf(g, victimId);
  const h = hid && g.players.get(hid);
  if (!v || !h || !v.pos || !h.pos) return;
  const t = now();
  if (t - v.pos.at > RULES.gpsFreshMs || t - h.pos.at > RULES.gpsFreshMs) return;
  if (dist(v.pos, h.pos) <= RULES.nearMeters && t - v.lastNear > RULES.nearCooldown) {
    v.lastNear = t;
    emitTo(g, v.id, 'alert', { text: `Ton chasseur est à moins de ${RULES.nearMeters} m !` });
  }
}

// ---------- Connexions ----------

io.on('connection', socket => {
  const ctx = () => {
    const d = socket.data;
    const g = d.code && games.get(d.code);
    const p = g && g.players.get(d.pid);
    if (g) g.touched = now();
    return p ? { g, p } : null;
  };
  const reply = (cb, v) => typeof cb === 'function' && cb(v);

  function attach(g, p) {
    socket.data.code = g.code;
    socket.data.pid = p.id;
    p.socketId = socket.id;
    p.connected = true;
    socket.join(g.code);
    g.touched = now();
  }

  socket.on('create', ({ playerId, name, avatar } = {}, cb) => {
    name = clean(name, 20);
    if (!name) return reply(cb, { error: 'Entre ton prénom.' });
    const id = clean(playerId, 40) || uid();
    const g = {
      code: newCode(), host: id, players: new Map(), order: [], status: 'lobby',
      settings: { duration: 45, interval: 5, zone: null, packs: Object.keys(pay.ent(id).packs), custom: [] }, used: new Set(), pending: new Map(),
      feed: [], gallery: [], challenge: null, endAt: 0, nextChallengeAt: 0, touched: now()
    };
    games.set(g.code, g);
    const p = makePlayer(id, name, avatar);
    g.players.set(id, p);
    attach(g, p);
    reply(cb, { ok: true, code: g.code });
    sendAvatars(g);
    broadcast(g);
  });

  socket.on('join', ({ code, playerId, name, avatar } = {}, cb) => {
    const g = games.get(clean(code, 6).toUpperCase());
    if (!g) return reply(cb, { error: 'Partie introuvable. Vérifie le code.' });
    name = clean(name, 20);
    const id = clean(playerId, 40);
    if (!name || !id) return reply(cb, { error: 'Entre ton prénom.' });
    let p = g.players.get(id);
    if (!p) {
      if (g.status !== 'lobby') return reply(cb, { error: 'La partie a déjà commencé.' });
      if (g.players.size >= (premiumGame(g) ? RULES.premiumMax : RULES.freeMax)) {
        return reply(cb, { error: premiumGame(g) ? 'La partie est pleine.' : `La partie est pleine (${RULES.freeMax} joueurs max en gratuit). Le créateur peut passer en Premium pour jouer jusqu'à ${RULES.premiumMax}.` });
      }
      if ([...g.players.values()].some(x => x.name.toLowerCase() === name.toLowerCase())) {
        return reply(cb, { error: 'Ce prénom est déjà pris dans la partie. Ajoute l\'initiale de ton nom (ex : Léa M.).' });
      }
      p = makePlayer(id, name, avatar);
      g.players.set(id, p);
    } else if (g.status === 'lobby') {
      p.avatar = cleanAvatar(avatar) || p.avatar;
    }
    attach(g, p);
    reply(cb, { ok: true, code: g.code });
    sendAvatars(g);
    broadcast(g);
  });

  socket.on('rejoin', ({ code, playerId } = {}, cb) => {
    const g = games.get(clean(code, 6).toUpperCase());
    const p = g && g.players.get(clean(playerId, 40));
    if (!p) return reply(cb, { error: 'gone' });
    attach(g, p);
    reply(cb, { ok: true, code: g.code });
    sendAvatars(g, socket);
    broadcast(g);
    for (const pd of g.pending.values()) {
      if ((pd.stage === 'confirm' && pd.to === p.id) ||
          (pd.stage === 'vote' && pd.voters.includes(p.id) && !pd.votes.has(p.id))) {
        socket.emit('ask', askPayload(g, pd));
      }
    }
  });

  socket.on('settings', ({ duration, interval, packs, custom } = {}, cb) => {
    const c = ctx(); if (!c) return reply(cb, { error: 'Pas de partie.' });
    const { g, p } = c;
    if (g.host !== p.id || g.status !== 'lobby') return reply(cb, { error: 'Seul le créateur peut changer les réglages.' });
    const prem = premiumGame(g);
    let err = null;
    if (duration !== undefined) {
      if (RULES.freeDurations.includes(+duration) || (prem && RULES.premiumDurations.includes(+duration))) g.settings.duration = +duration;
      else if (RULES.premiumDurations.includes(+duration)) err = { error: 'Les parties de plus de 90 min sont réservées au Premium.', shop: true };
    }
    if (Array.isArray(packs)) { const own = pay.ent(p.id).packs; g.settings.packs = [...new Set(packs)].filter(k => own[k]); }
    if (custom !== undefined) {
      if (!prem) err = { error: 'Les défis perso sont réservés au Premium.', shop: true };
      else g.settings.custom = [...new Set(String(custom).split('\n').map(s => clean(s, 80)).filter(s => s.length > 1))].slice(0, RULES.customMax);
    }
    if ([2, 3, 5, 8].includes(+interval)) g.settings.interval = +interval;
    broadcast(g);
    reply(cb, err || { ok: true });
  });

  socket.on('zone', (z, cb) => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (g.host !== p.id || g.status !== 'lobby') return reply(cb, { error: 'Seul le créateur peut choisir la zone.' });
    if (z === null) { g.settings.zone = null; broadcast(g); return reply(cb, { ok: true }); }
    const lat = Number(z && z.lat), lng = Number(z && z.lng), radius = Math.round(Number(z && z.radius));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 ||
        !(radius >= RULES.zoneMin && radius <= RULES.zoneMax)) {
      return reply(cb, { error: 'Zone invalide.' });
    }
    g.settings.zone = { lat, lng, radius, label: clean(z.label, 80) };
    broadcast(g);
    reply(cb, { ok: true });
  });

  socket.on('start', (_d, cb) => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (g.host !== p.id) return reply(cb, { error: 'Seul le créateur peut lancer.' });
    if (g.status === 'playing') return;
    if (g.players.size < 2) return reply(cb, { error: 'Il faut au moins 2 joueurs (3 ou plus, c\'est mieux).' });
    startGame(g);
    reply(cb, { ok: true });
  });

  socket.on('endNow', () => {
    const c = ctx(); if (!c) return;
    if (c.g.host === c.p.id && c.g.status === 'playing') endGame(c.g);
  });

  socket.on('backToLobby', () => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (g.host !== p.id || g.status !== 'ended') return;
    g.status = 'lobby';
    g.results = null;
    for (const x of g.players.values()) resetPlayer(x);
    broadcast(g);
  });

  socket.on('leave', () => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    socket.leave(g.code);
    socket.data = {};
    if (g.status === 'playing') {
      p.connected = false; p.socketId = null;
    } else {
      g.players.delete(p.id);
      g.order = g.order.filter(x => x !== p.id);
      if (!g.players.size) { clearInterval(g.timer); games.delete(g.code); return; }
      if (g.host === p.id) g.host = g.players.keys().next().value;
    }
    broadcast(g);
  });

  socket.on('pos', ({ lat, lng, acc } = {}) => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (g.status !== 'playing' || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    p.pos = { lat, lng, acc: Number(acc) || 0, at: now() };
    const z = g.settings.zone;
    if (z && dist(p.pos, z) > z.radius + Math.min(p.pos.acc, 50) && now() - p.lastOut > RULES.outCooldown) {
      p.lastOut = now();
      socket.emit('alert', { text: 'Tu es sorti de la zone de jeu ! Reviens vite.' });
    }
    checkNear(g, p.id);
    const t = targetOf(g, p.id);
    if (t) checkNear(g, t);
  });

  socket.on('defiPhoto', ({ challengeId, image } = {}, cb) => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    const ch = g.challenge;
    if (g.status !== 'playing' || !ch || ch.id !== challengeId || ch.winner || ch.closed || now() > ch.endsAt) {
      return reply(cb, { error: 'Ce défi est terminé.' });
    }
    if (!isImage(image)) return reply(cb, { error: 'Photo invalide.' });
    if ([...g.pending.values()].some(x => x.kind === 'defi' && x.from === p.id && x.challengeId === ch.id)) {
      return reply(cb, { error: 'Ta photo est déjà en cours de vote.' });
    }
    const pd = {
      id: uid(), kind: 'defi', stage: 'vote', from: p.id, challengeId: ch.id, text: ch.text,
      image, voters: votersExcept(g, p.id), votes: new Map(), endsAt: now() + RULES.voteSecs * 1000
    };
    if (!pd.voters.length) { reply(cb, { ok: true }); return finishDefi(g, pd, true); }
    g.pending.set(pd.id, pd);
    sendAsks(g, pd);
    reply(cb, { ok: true, msg: 'Photo envoyée, les autres votent…' });
  });

  function targetPhoto(kind, toId, image, cb) {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (g.status !== 'playing') return reply(cb, { error: 'La partie n\'est pas en cours.' });
    if (!isImage(image)) return reply(cb, { error: 'Photo invalide.' });
    const to = g.players.get(toId);
    if (!to || to.id === p.id) return reply(cb, { error: 'Joueur introuvable.' });
    if ([...g.pending.values()].some(x => x.kind !== 'defi' && x.from === p.id)) {
      return reply(cb, { error: 'Tu as déjà une photo en attente.' });
    }
    if (kind === 'contrat' && to.shieldUntil > now()) {
      return reply(cb, { error: `${to.name} a un bouclier actif ! Réessaie plus tard.` });
    }
    if (kind === 'contre') p.stats.contreTry++;
    const pd = {
      id: uid(), kind, stage: 'confirm', from: p.id, to: to.id, image,
      voters: [], votes: new Map(), endsAt: now() + RULES.confirmSecs * 1000
    };
    g.pending.set(pd.id, pd);
    sendAsks(g, pd);
    reply(cb, { ok: true, msg: `Photo envoyée. ${to.name} doit confirmer…` });
  }

  socket.on('contractPhoto', ({ image } = {}, cb) => {
    const c = ctx(); if (!c) return;
    targetPhoto('contrat', targetOf(c.g, c.p.id), image, cb);
  });

  socket.on('counterPhoto', ({ image, suspectId } = {}, cb) => {
    targetPhoto('contre', clean(suspectId, 40), image, cb);
  });

  socket.on('answer', ({ id, yes } = {}) => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    const pd = g.pending.get(id);
    if (!pd) return;
    if (pd.stage === 'confirm') {
      if (p.id !== pd.to) return;
      if (yes) { closePending(g, pd); finishTarget(g, pd, true); }
      else startContest(g, pd);
    } else {
      if (!pd.voters.includes(p.id) || pd.votes.has(p.id)) return;
      pd.votes.set(p.id, !!yes);
      socket.emit('askDone', pd.id);
      if (pd.votes.size >= pd.voters.length) resolvePending(g, pd);
    }
  });

  socket.on('useRadar', (_d, cb) => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (g.status !== 'playing') return;
    if (p.bonuses.radar < 1) return reply(cb, { error: 'Tu n\'as plus de Radar.' });
    const tp = g.players.get(targetOf(g, p.id));
    if (!tp || !tp.pos || now() - tp.pos.at > RULES.gpsFreshMs) {
      return reply(cb, { error: 'Le GPS de ta cible ne répond pas. Radar non utilisé, réessaie.' });
    }
    p.bonuses.radar--;
    reply(cb, { ok: true, radar: { lat: tp.pos.lat, lng: tp.pos.lng, name: tp.name, secs: RULES.radarSecs } });
    broadcast(g);
  });

  socket.on('useShield', (_d, cb) => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (g.status !== 'playing') return;
    if (p.bonuses.shield < 1) return reply(cb, { error: 'Tu n\'as plus de Bouclier.' });
    if (p.shieldUntil > now()) return reply(cb, { error: 'Ton bouclier est déjà actif.' });
    p.bonuses.shield--;
    p.shieldUntil = now() + RULES.shieldSecs * 1000;
    feed(g, `${p.name} active un bouclier pendant ${RULES.shieldSecs / 60} min.`, 'shield');
    reply(cb, { ok: true });
    broadcast(g);
  });

  socket.on('disconnect', () => {
    const c = ctx(); if (!c) return;
    const { g, p } = c;
    if (p.socketId === socket.id) {
      p.connected = false;
      p.socketId = null;
      broadcast(g);
    }
  });
});

// Nettoie les parties inactives depuis 6 h
setInterval(() => {
  const limit = now() - 6 * 3600 * 1000;
  for (const [code, g] of games) {
    if (g.touched < limit) { clearInterval(g.timer); games.delete(code); }
  }
}, 30 * 60 * 1000).unref();

server.listen(PORT, () => console.log(`Snapshot en ligne sur http://localhost:${PORT}`));
