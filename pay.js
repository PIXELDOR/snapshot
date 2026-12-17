'use strict';
// Boutique Snapshot : catalogue, achats et paiement Stripe.
//   STRIPE_SECRET_KEY  -> vrais paiements (sk_live_...) ou test Stripe (sk_test_...)
//   sans clé           -> boutique en "mode démo" en local, fermée en production
//   PAY_DEMO=1         -> force le mode démo (jamais en vrai sur un site public !)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KEY = process.env.STRIPE_SECRET_KEY || '';
const DEMO = !KEY && (process.env.PAY_DEMO === '1' || (process.env.NODE_ENV !== 'production' && !process.env.RENDER));
const MODE = KEY ? (KEY.startsWith('sk_test') ? 'test' : 'live') : DEMO ? 'demo' : 'off';

const PACKS = {
  ville: {
    name: 'Pack Ville', challenges: [
      'Un taxi', 'Un feu piéton vert', 'Une terrasse de café', 'Un vélo en libre-service',
      'Un numéro de rue à 3 chiffres', 'Une vitrine avec un mannequin', 'Un plan de métro ou de bus',
      'Une sonnette avec 10 boutons ou plus', 'Une affiche de concert', 'Une plaque d\'égout avec un dessin',
      'Un toit avec une antenne', 'Un pont'
    ]
  },
  plage: {
    name: 'Pack Plage', challenges: [
      'Un château de sable', 'Un coquillage', 'Un parasol rayé', 'Une mouette', 'Un bateau',
      'Des traces de pas dans le sable', 'Une bouée', 'Un drapeau de baignade', 'Une glace (pas encore mangée)',
      'Un rocher qui ressemble à un visage', 'Une serviette avec un motif', 'Une algue'
    ]
  },
  nuit: {
    name: 'Pack Soirée', challenges: [
      'La lune', 'Une vitrine allumée', 'Un néon de couleur', 'Un reflet de lumière dans une flaque',
      'Une lumière verte', 'Trois lumières de couleurs différentes', 'Un panneau qui brille',
      'Ton visage éclairé par ton téléphone', 'Le bâtiment le plus éclairé du coin', 'Une bougie ou une lanterne',
      'Ton ombre sous un lampadaire', 'Une étoile (ou un avion)'
    ]
  },
  halloween: {
    name: 'Pack Halloween', challenges: [
      'Une citrouille', 'Une toile d\'araignée', 'Une feuille morte orange', 'Un truc qui ressemble à un fantôme',
      'Une porte qui fait peur', 'Un arbre sans feuilles', 'Une chauve-souris (même dessinée)',
      'Un squelette (même en déco)', 'Quelque chose de noir et orange', 'Une ombre qui fait peur',
      'Une sorcière (déco, dessin…)', 'Un bonbon'
    ]
  }
};
const FRAMES = { or: 'Cadre Or', neon: 'Cadre Néon', feu: 'Cadre Flammes' };

// Prix en centimes d'euro
const CATALOG = [
  { id: 'premium', cat: 'premium', name: 'Snapshot Premium', price: 299, desc: 'À vie. Jusqu\'à 30 joueurs (8 en gratuit), parties jusqu\'à 3 h, et tes propres défis. Tout ton groupe en profite.' },
  { id: 'pass24', cat: 'premium', name: 'Pass Soirée 24 h', price: 149, desc: 'Tout le Premium pendant 24 heures. Parfait pour une grosse soirée.' },
  { id: 'pack_ville', cat: 'packs', name: 'Pack Ville', price: 99, desc: '12 défis en plein centre-ville.' },
  { id: 'pack_plage', cat: 'packs', name: 'Pack Plage', price: 99, desc: '12 défis pour l\'été.' },
  { id: 'pack_nuit', cat: 'packs', name: 'Pack Soirée', price: 99, desc: '12 défis à faire de nuit.' },
  { id: 'pack_halloween', cat: 'packs', name: 'Pack Halloween', price: 99, desc: '12 défis qui font peur.' },
  { id: 'pack_all', cat: 'packs', name: 'Tous les packs', price: 249, desc: 'Les 4 packs d\'un coup (au lieu de 3,96 €).' },
  { id: 'frame_or', cat: 'style', name: 'Cadre Or', price: 99, desc: 'Tes photos de Killcam dans un cadre doré.' },
  { id: 'frame_neon', cat: 'style', name: 'Cadre Néon', price: 99, desc: 'Tes photos de Killcam qui brillent.' },
  { id: 'frame_feu', cat: 'style', name: 'Cadre Flammes', price: 99, desc: 'Tes photos de Killcam en feu.' },
  { id: 'vip', cat: 'style', name: 'Badge VIP', price: 199, desc: 'Une couronne et ton prénom en or dans toutes les parties.' },
  { id: 'album', cat: 'album', name: 'Album souvenir', price: 149, desc: 'À vie. À la fin de chaque partie, télécharge une affiche avec les meilleures photos et toutes les photos en grand.' },
  { id: 'don2', cat: 'don', name: 'Soutenir Pixel d\'or', price: 200, desc: 'Un petit merci.' },
  { id: 'don5', cat: 'don', name: 'Soutenir Pixel d\'or', price: 500, desc: 'Un gros merci.' },
  { id: 'don10', cat: 'don', name: 'Soutenir Pixel d\'or', price: 1000, desc: 'Un énorme merci.' }
];
const ITEM = Object.fromEntries(CATALOG.map(i => [i.id, i]));

// ---------- Achats enregistrés ----------
const FILE = process.env.PURCHASES_FILE || path.join(__dirname, 'data', 'purchases.json');
let db = {};
try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}
let saveT = null;
function persist() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(db)); } catch (e) { console.error('Achats non enregistrés :', e.message); }
  }, 300);
}
const blank = () => ({ premium: false, passUntil: 0, packs: {}, frames: {}, frameOn: null, vip: false, album: false, dons: 0, applied: {} });
const cleanId = s => String(s || '').replace(/[^\w-]/g, '').slice(0, 40);
function ent(pid) { pid = cleanId(pid); return pid && db[pid] ? db[pid] : blank(); }
function entRW(pid) { pid = cleanId(pid); if (!db[pid]) db[pid] = blank(); return db[pid]; }

function grant(pid, item, key, at = Date.now()) {
  const e = entRW(pid);
  if (key && e.applied[key]) return e;
  if (key) e.applied[key] = 1;
  if (item === 'premium') e.premium = true;
  else if (item === 'pass24') e.passUntil = Math.max(e.passUntil, at) + 24 * 3600e3;
  else if (item === 'pack_all') for (const k of Object.keys(PACKS)) e.packs[k] = 1;
  else if (item.startsWith('pack_')) e.packs[item.slice(5)] = 1;
  else if (item.startsWith('frame_')) { e.frames[item.slice(6)] = 1; if (!e.frameOn) e.frameOn = item.slice(6); }
  else if (item === 'vip') e.vip = true;
  else if (item === 'album') e.album = true;
  else if (item.startsWith('don')) e.dons += ITEM[item].price;
  persist();
  return e;
}

const isPremium = pid => { const e = ent(pid); return e.premium || e.passUntil > Date.now(); };
const publicEnt = pid => {
  const e = ent(pid);
  return { premium: e.premium, passUntil: e.passUntil, packs: Object.keys(e.packs), frames: Object.keys(e.frames), frameOn: e.frameOn, vip: e.vip, album: e.album, dons: e.dons };
};
const style = pid => { const e = ent(pid); return { vip: !!e.vip, frame: e.frameOn && e.frames[e.frameOn] ? e.frameOn : null }; };

// ---------- Stripe (sans SDK, simple appel HTTPS) ----------
async function stripe(method, url, form) {
  const body = form ? new URLSearchParams(form).toString() : undefined;
  const r = await fetch('https://api.stripe.com/v1/' + url, {
    method, body,
    headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/x-www-form-urlencoded' }
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error && j.error.message || 'Stripe ' + r.status);
  return j;
}

const demoTokens = new Map();

function routes(app, onChange) {
  const origin = req => process.env.PUBLIC_URL || `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;

  app.get('/api/shop', (req, res) => {
    res.json({ mode: MODE, catalog: CATALOG, packs: Object.fromEntries(Object.entries(PACKS).map(([k, v]) => [k, v.name])), frames: FRAMES, ent: publicEnt(req.query.pid) });
  });

  app.post('/api/checkout', async (req, res) => {
    const pid = cleanId(req.body && req.body.pid), item = ITEM[req.body && req.body.item];
    if (!pid || !item) return res.status(400).json({ error: 'Article inconnu.' });
    if (MODE === 'off') return res.status(503).json({ error: 'La boutique ouvre bientôt !' });
    if (MODE === 'demo') {
      const t = crypto.randomBytes(12).toString('hex');
      demoTokens.set(t, { pid, item: item.id, at: Date.now() });
      return res.json({ url: `/pay-demo.html?t=${t}&n=${encodeURIComponent(item.name)}&p=${item.price}` });
    }
    try {
      const o = origin(req);
      const s = await stripe('POST', 'checkout/sessions', {
        mode: 'payment',
        'line_items[0][quantity]': 1,
        'line_items[0][price_data][currency]': 'eur',
        'line_items[0][price_data][unit_amount]': item.price,
        'line_items[0][price_data][product_data][name]': 'Snapshot · ' + item.name,
        'line_items[0][price_data][product_data][description]': item.desc,
        'metadata[pid]': pid, 'metadata[item]': item.id,
        'payment_intent_data[metadata][pid]': pid, 'payment_intent_data[metadata][item]': item.id,
        success_url: `${o}/?paid={CHECKOUT_SESSION_ID}`,
        cancel_url: `${o}/?shop=1`
      });
      res.json({ url: s.url });
    } catch (e) {
      console.error('Stripe :', e.message);
      res.status(502).json({ error: 'Le paiement ne marche pas pour le moment. Réessaie plus tard.' });
    }
  });

  // Retour après paiement : on vérifie auprès de Stripe que c'est bien payé
  app.get('/api/confirm', async (req, res) => {
    const id = String(req.query.session || '');
    try {
      if (MODE === 'demo' || MODE === 'off' || !/^cs_[\w]+$/.test(id)) return res.status(400).json({ error: 'Paiement introuvable.' });
      const s = await stripe('GET', 'checkout/sessions/' + id);
      if (s.payment_status !== 'paid') return res.json({ error: 'Le paiement n\'est pas terminé.' });
      const { pid, item } = s.metadata || {};
      if (!ITEM[item]) return res.status(400).json({ error: 'Article inconnu.' });
      grant(pid, item, s.payment_intent || s.id, s.created * 1000);
      onChange(pid);
      res.json({ ok: true, item: ITEM[item].name, pid, ent: publicEnt(pid) });
    } catch (e) {
      console.error('Stripe :', e.message);
      res.status(502).json({ error: 'Impossible de vérifier le paiement. Utilise « Restaurer mes achats » dans un moment.' });
    }
  });

  // Mode démo : faux paiement, seulement en local
  app.post('/api/demo-pay', (req, res) => {
    if (MODE !== 'demo') return res.status(403).json({ error: 'Mode démo désactivé.' });
    const d = demoTokens.get(String(req.body && req.body.t));
    if (!d) return res.status(400).json({ error: 'Lien expiré.' });
    demoTokens.delete(req.body.t);
    grant(d.pid, d.item, 'demo-' + req.body.t);
    onChange(d.pid);
    res.json({ ok: true, item: ITEM[d.item].name });
  });

  // Retrouve les achats faits avec ce code joueur (même sur un autre téléphone)
  app.post('/api/restore', async (req, res) => {
    const pid = cleanId(req.body && req.body.pid);
    if (!pid) return res.status(400).json({ error: 'Code joueur invalide.' });
    if (MODE === 'test' || MODE === 'live') {
      try {
        let page = null, n = 0;
        do {
          const q = new URLSearchParams({ query: `metadata['pid']:'${pid}' AND status:'succeeded'`, limit: '100' });
          if (page) q.set('page', page);
          const r = await stripe('GET', 'payment_intents/search?' + q);
          for (const pi of r.data) if (ITEM[pi.metadata.item]) { grant(pid, pi.metadata.item, pi.id, pi.created * 1000); n++; }
          page = r.has_more ? r.next_page : null;
        } while (page);
        onChange(pid);
        return res.json({ ok: true, found: n, ent: publicEnt(pid) });
      } catch (e) {
        console.error('Stripe :', e.message);
        return res.status(502).json({ error: 'Impossible de joindre le service de paiement. Réessaie.' });
      }
    }
    res.json({ ok: true, found: Object.keys(ent(pid).applied).length, ent: publicEnt(pid) });
  });

  // Code cadeau : débloque tout gratuitement (CODE_CADEAU dans Render, plusieurs codes séparés par des virgules)
  const GIFTS = (process.env.CODE_CADEAU || '').split(',').map(s => s.trim().toUpperCase()).filter(s => s.length >= 4);
  const tries = new Map();
  app.post('/api/gift', (req, res) => {
    const pid = cleanId(req.body && req.body.pid), code = String(req.body && req.body.code || '').trim().toUpperCase();
    if (!pid || !code) return res.status(400).json({ error: 'Écris un code.' });
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0];
    const t = tries.get(ip) || { n: 0, at: Date.now() };
    if (Date.now() - t.at > 3600e3) { t.n = 0; t.at = Date.now(); }
    if (t.n >= 10) return res.status(429).json({ error: 'Trop d\'essais. Réessaie dans une heure.' });
    if (!GIFTS.includes(code)) { t.n++; tries.set(ip, t); return res.status(400).json({ error: 'Code invalide.' }); }
    for (const it of ['premium', 'pack_all', 'frame_or', 'frame_neon', 'frame_feu', 'vip', 'album']) grant(pid, it, 'gift-' + it);
    onChange(pid);
    res.json({ ok: true, ent: publicEnt(pid) });
  });

  // Choix du cadre photo
  app.post('/api/frame', (req, res) => {
    const pid = cleanId(req.body && req.body.pid), f = req.body && req.body.frame;
    const e = ent(pid);
    if (f !== null && !e.frames[f]) return res.status(400).json({ error: 'Cadre non acheté.' });
    entRW(pid).frameOn = f; persist(); onChange(pid);
    res.json({ ok: true, ent: publicEnt(pid) });
  });
}

module.exports = { routes, ent, isPremium, publicEnt, style, PACKS, MODE, grant };
