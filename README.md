# Snapshot

Jeu en plein air sur téléphone : défis photo + contrats secrets.

## Les règles
- **Défis photo** : un défi tombe à intervalle régulier. Le premier qui envoie une photo validée par le vote des autres gagne **3 points** et un bonus (Radar ou Bouclier).
- **Défi éclair** : 1 défi sur 4. Il dure 60 secondes et rapporte **6 points**.
- **Contrat** : chaque joueur a une cible secrète. Si tu la prends en photo et qu'elle confirme, tu lui voles **la moitié de ses points, +2**, puis tu reçois une nouvelle cible. Si elle conteste, les autres votent. Sans réponse au bout de 40 s, la photo est acceptée.
- **Contre-attaque** : tu prends en photo celui que tu soupçonnes d'être ton chasseur. Si c'est bien lui, tu lui voles la moitié de ses points, +2. Si tu te trompes : **−2**.
- **Radar** : ta cible apparaît 10 s sur la carte. **Bouclier** : personne ne peut te contracter pendant 3 min. Chaque joueur commence avec 1 Radar et 1 Bouclier.
- **Alerte chasseur** : ton téléphone vibre quand ton chasseur est à moins de 30 m.
- **Killcam** : chaque contrat réussi s'affiche chez tout le monde.
- **Fin de partie** : classement, titres (Champion, Fantôme, Paparazzi, Tueur à gages, Parano, Proie) et galerie souvenir.

Tous les réglages (points, durées) se trouvent en haut de `server.js`. Les défis se trouvent dans `challenges.js`.

## Tester sur ton ordi
```
npm install
npm start
```
Ensuite, ouvre http://localhost:3000. Pour ajouter 2 faux joueurs à une partie : `node test/bots.js CODE`.
Test automatique complet : `node test/simulate.js`.

## Mettre en ligne (gratuit, avec Render)
Le GPS des téléphones ne fonctionne qu'en **https**. Render le fournit automatiquement.

1. Crée un compte sur **github.com**, puis un nouveau dépôt (repository) nommé `snapshot`.
2. Dans le dépôt, clique sur **Add file → Upload files** et glisse **tout le dossier**, sauf `node_modules`.
3. Crée un compte sur **render.com** (tu peux te connecter avec GitHub).
4. Clique sur **New → Web Service** et choisis le dépôt `snapshot`.
5. Remplis les réglages :
   - Build Command : `npm install`
   - Start Command : `npm start`
   - Instance type : **Free**
6. Clique sur **Deploy**. Au bout de 2 ou 3 minutes, tu obtiens un lien du type `https://snapshot-xxxx.onrender.com`.
7. Envoie ce lien à tes potes. Ils l'ouvrent dans leur navigateur et **acceptent la localisation**.

## Activer Google Maps (facultatif)
Sans clé, le jeu utilise la carte gratuite OpenStreetMap, et tout fonctionne. Pour passer sur Google Maps :
1. Va sur **console.cloud.google.com** et crée un projet. Google demande d'ajouter une carte bancaire, mais un crédit gratuit mensuel couvre largement un usage entre potes.
2. Dans **API et services → Bibliothèque**, active **Maps JavaScript API** et **Geocoding API** (pour la recherche de lieux).
3. Dans **Identifiants**, crée une **clé API**. Limite-la à ton site (`https://ton-lien.onrender.com/*`).
4. Sur Render, ouvre ton service, va dans **Environment**, puis ajoute `GOOGLE_MAPS_KEY` avec la clé comme valeur. Redéploie.

Pour tester sur ton ordi avec la clé :
```
$env:GOOGLE_MAPS_KEY = "ta-clé"; npm start
```

À savoir pour la version gratuite : le serveur s'endort après 15 min sans joueurs. La première ouverture prend alors environ 30 secondes. Les parties sont gardées en mémoire, donc un redémarrage du serveur efface la partie en cours.

## Boutique (paiements)

Le jeu a une boutique : Premium, Pass Soirée 24 h, packs de défis, cadres photo, badge VIP, album souvenir et dons.

- En local, sans réglage : **mode démo** (faux paiement, pour tester).
- En ligne : ajoute la variable `STRIPE_SECRET_KEY` (clé secrète Stripe, `sk_test_...` pour tester, `sk_live_...` pour les vrais paiements).
  Sans cette clé, la boutique en ligne affiche « bientôt ouverte » et rien ne peut être acheté.
- Les achats sont liés au **code joueur** (visible dans la boutique). « Restaurer mes achats » les retrouve chez Stripe, même sur un autre téléphone.
- Les prix et les packs se changent dans `pay.js`.
- Test : `node test/shop.js`
