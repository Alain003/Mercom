# Forma3D — Configurateur 3D pour commerçants

Projet de licence : application web permettant à des commerçants / industriels de publier
leurs produits en 3D et à leurs clients de les **personnaliser en temps réel** (couleurs,
finitions, **calques d'images** importés par le client ou prédéfinis par le commerçant),
de **partager** une configuration par lien, de demander un **devis** avec calcul TVA /
remise / acompte et paiement simulé ou en ligne (Stripe), et de suivre leurs demandes.

- **Backend** : Python — FastAPI, SQLite (`sqlite3`), PyJWT, Pillow, ReportLab, httpx, pywebpush, redis
- **Frontend** : HTML / CSS / JavaScript vanilla + **Three.js vendorisé** (`frontend/vendor/`), build **Vite**
- **Temps réel** : Server-Sent Events (SSE) — mémoire locale ou Redis pub/sub multi-instances
- **Paiement & Push** : paiement simulé (démo) ou **Stripe Checkout** + webhooks signés ; **Web Push** VAPID
- **Tests & qualité** : pytest (API/backend, 72 tests) + Ruff + Vitest (48 tests JS) + ESLint + Playwright (E2E, exécuté en CI)
- **Conteneurisation / CI** : Dockerfile, docker-compose (application + Redis), GitHub Actions
- **UI** : français, thème sombre, responsive, devise MGA

---

## Fonctionnalités

| Domaine | Détails |
| --- | --- |
| Comptes & rôles | Inscription / connexion (rôles `commerçant` et `client`), session JWT dans un **cookie `httpOnly`** (`SameSite=Lax`, `Secure` en production). Mots de passe hachés avec `hashlib.scrypt`. Auto-inscription commerçant désactivée par défaut (`ALLOW_MERCHANT_SELF_REGISTER=0`). |
| Mot de passe | Mot de passe oublié par e-mail (jeton aléatoire haché en base, usage unique, expiration 30 min), réinitialisation, changement de mot de passe depuis « Mon compte » ; toute modification invalide les sessions existantes (`token_version`). |
| Connexion Google | OAuth 2.0 côté serveur, réservée aux comptes **clients** : création automatique ou liaison à un compte client de même e-mail. Un compte commerçant ne peut pas se connecter via Google. |
| Sécurité HTTP | Cookies `httpOnly`, vérification d'origine sur les méthodes mutantes lorsque le cookie de session est présent (anti-CSRF), en-têtes `nosniff` / `DENY` / `Referrer-Policy` / `Permissions-Policy`, CORS configurable, limitation de débit par IP (connexion, inscription, reset, uploads, devis). |
| Produits | CRUD côté commerçant, brouillon / publié, prix de base HT, **TVA par produit** (0 % par défaut), **stock nullable** (`NULL` = illimité), catégorie, description. Catalogue public avec recherche. |
| Produits simples | Type `simple` choisi à la création (non modifiable ensuite) pour un produit fixe non personnalisable : galerie de **médias** gérée par le commerçant (jusqu'à 12 images JPG / PNG / WebP 5 Mo max ou vidéos MP4 / WebM 30 Mo max, vignette choisie explicitement, publication refusée sans média, dépublication automatique si le dernier média est supprimé). Côté client, fiche dédiée `produit.html?id=…` (galerie, prix HT / TVA / TTC dynamique, quantité, stock), visionneuse plein écran des images et vidéos (navigation précédent/suivant, clavier, focus) et commande directe `POST /api/orders/simple` sans configurateur 3D ni calques, avec le même suivi, PDF et notifications qu'une demande classique. |
| Espace commerçant | Onglets **Produits** (liste, création / édition, type personnalisable 3D ou simple, modèle 3D, surfaces, éléments 3D, TVA, stock, images prédéfinies en vignettes pour les produits 3D, panneau médias pour les produits simples) et **Demandes de devis** (cartes repliables avec statut, paiement et total TTC en en-tête, recherche, filtre, export CSV, réponse, devis/remise/acompte, statut, paiement simulé/Stripe, PDF ; ouverture directe via `#order-id`). Les surfaces s'éditent en accordéon (accès rapide par puces, tout déplier/replier, résumé par surface) avec copier/coller de palette couleur/finition, duplication d'option et copie de référence hexadécimale ; les enregistrements mettent à jour l'interface sans rechargement et les réponses obsolètes d'une sélection rapide de produit sont ignorées (`AbortController`). Les imports multiples de médias et d'images prédéfinies passent par une file d'attente côté client (validation format / taille / quota, progression, bilan des succès et échecs). |
| Modèle 3D | Import `.glb` (50 Mo max), détection des **matériaux nommés** par parseur GLB maison (`backend/app/glb.py`), cache LRU des matériaux relus depuis le fichier. |
| Éléments 3D du modèle | Sur un produit personnalisable, le commerçant ajoute jusqu'à 12 **éléments 3D** (`MAX_MODEL_SLOTS`) : **Pièce 3D** (variantes `.glb`, jusqu'à 24 options par élément, libellé, supplément, option par défaut) ou **Texte 3D** (texte saisi par le client, longueur maximale, taille / profondeur, couleurs proposées). Chaque élément est ancré à un nœud du modèle, peut remplacer un nœud et applique une transformation position / rotation / échelle bornée. Côté client : choix de la variante, saisie du texte et de sa couleur dans le configurateur, supplément intégré au prix, à la configuration partagée, au devis, au PDF, au suivi et à l'export GLB ; les miniatures générées côté dashboard appliquent les pièces par défaut. |
| Miniatures 3D | Miniature d'un produit personnalisable générée côté client (Three.js) à l'import du `.glb`, à la publication ou via « Recapturer la miniature », stockée dans `backend/data/thumbnails/` et servie par `/api/uploads/thumbnails/{f}` ; les options par défaut des surfaces (couleur, finition, couleur de repli des surfaces image) sont appliquées. Le catalogue affiche la miniature stockée sans charger le GLB ; à défaut il génère une miniature temporaire en `sessionStorage`. |
| Surfaces personnalisables | Par matériau : **Couleur**, **Finition** ou **Image client**. Projection configurable : automatique, UV du modèle, dessus, dôme, face, côté. |
| Calques d'images | Jusqu'à **4 calques superposables** (`MAX_IMAGE_LAYERS`) sur une même surface, prédéfinis ou importés, avec opacité, zoom, déplacement, rotation, miroir, modes Ajuster / Remplir, **modes de fusion avancés** (multiplier, screen, overlay, etc.), réorganisation (dessus / dessous), retrait calque par calque. Le supplément image est facturé **une seule fois par surface**, quel que soit le nombre de calques. |
| Export 3D | Export du produit personnalisé en **GLB** (géométrie + textures / calques composites + éléments 3D sélectionnés) depuis le configurateur, via `GLTFExporter`. |
| Images prédéfinies | Ajout / libellé / suppression par le commerçant (PNG / JPEG / WebP, 5 Mo max). Galerie côté client avec **recherche et tri** (ordre proposé, libellé A→Z / Z→A), bouton « + » pour superposer, clic pour remplacer le calque actif. L'import d'une image personnelle reste toujours possible. |
| Configurateur 3D | Scène Three.js (éclairage studio, ombres, `OrbitControls`), composition des calques sur canvas avant projection texture, prix HT / TVA / TTC recalculé en direct, **annuler / rétablir** (boutons + `Ctrl+Z` / `Ctrl+Maj+Z` / `Ctrl+Y`), glisser-déposer d'images, messages d'erreur explicites si WebGL ou le modèle 3D est indisponible. |
| Image client | Upload public PNG / JPEG / WebP (5 Mo, 4096 px max, validation Pillow), cadrage par défaut « Remplir » à -90°, image mémorisée lors d'un passage temporaire à une couleur et réapplicable en un clic. |
| Brouillon local | Sauvegarde automatique dans `localStorage` des choix, calques, placement et calque actif ; jamais de contenu d'image. Le lien de partage reste prioritaire. |
| Partage | Sauvegarde serveur d'une configuration et lien `configurator.html?id=…&share=…` restituant couleurs, calques, transformations et opacités. |
| Devis / commandes | Formulaire nom, e-mail, quantité, message, aperçu 3D (WebP). Prix serveur : sous-total HT, TVA, remise éventuelle, acompte, total TTC. Honeypot, rate limit, jeton de suivi signé. Stock contrôlé à la création et à l'acceptation. |
| Paiement | Statuts `unpaid`, `deposit_paid`, `paid`, `refunded` ; mode **simulé** par défaut (référence `SIM-…`, aucun débit) ou mode **Stripe Checkout** (`PAYMENT_MODE=stripe`) : sessions acompte/solde, webhooks signés idempotents (`payment_events`), réconciliation montant/devise, remboursement Stripe en cas de refus après paiement. |
| Devis PDF / CSV | PDF ReportLab enrichi (configuration, remise, TVA, acompte, paiement, réponse), accès propriétaire commerçant / client ou lien de suivi signé. **Archivage versionné** des PDF sur disque (`order_pdf_archives`) avec hash SHA-256, en-têtes `X-PDF-Version` / `X-PDF-SHA256`, purge selon rétention. Export CSV UTF-8 sécurisé contre les formules. |
| Notifications | Cloche in-app avec **SSE** (`/api/notifications/stream`) : snapshot initial `sync`, événements `notification` en direct, heartbeat, reconnexion automatique, repli sur polling 60 s. Publication après commit DB. E-mails SMTP optionnels et **Web Push** (service worker + abonnements VAPID). |
| Web Push | Abonnement navigateur par utilisateur (jusqu'à `MAX_PUSH_SUBSCRIPTIONS_PER_USER`), endpoint HTTPS, clés VAPID générées localement en développement ou fournies par `.env` en production, envoi en tâche de fond après notifications (commande, devis, statut, paiement) ; route de test `POST /api/push/test` disponible côté API (aucun bouton dans l'interface). |
| Suivi client | Page « Mes demandes » (compte client) ou lien public signé `mes-demandes.html?token=…` sans données personnelles sensibles ; cartes repliables (total TTC, statut et paiement en en-tête) ; paiement simulé ou redirection Stripe Checkout, retour `payment=success|cancel`, téléchargement PDF. |
| Multi-instances | Optionnel avec `REDIS_URL` : broker SSE Redis pub/sub, rate limits atomiques (script Lua Redis), verrou de maintenance partagé, migrations SQLite `BEGIN IMMEDIATE`. Sans Redis : repli mémoire (mono-processus). |
| Maintenance & sauvegarde | Purge périodique des aperçus, images / presets / médias et miniatures orphelins, PDF orphelins et configurations anonymes orphelines (sans commande, `CONFIG_ORPHAN_RETENTION_DAYS`), rétention des archives PDF, script de sauvegarde SQLite cohérente (`backend/scripts/backup_db.py`). |
| Déploiement | Dockerfile multi-stage (build Vite + runtime Python non-root) avec healthcheck `/api/health`, `docker-compose.yml` avec service Redis et volume de données persistant, workflow GitHub Actions (Ruff + pytest, syntaxe JS, ESLint + Vitest + build Vite, E2E Playwright). |

---

## Structure du projet

```
Projet_licence/
├── backend/
│   ├── app/
│   │   ├── main.py              # FastAPI, sécurité HTTP, SSE broker, healthcheck
│   │   ├── config.py            # configuration .env + validation production
│   │   ├── database.py          # SQLite + migrations de schéma
│   │   ├── security.py          # scrypt, JWT cookie httpOnly, rôles, jetons de suivi
│   │   ├── events.py            # EventBroker SSE (mémoire ou Redis pub/sub)
│   │   ├── redis_client.py      # client Redis optionnel (lazy, timeouts)
│   │   ├── payments.py          # Stripe Checkout, webhooks, remboursements
│   │   ├── push.py              # Web Push VAPID (abonnements, envoi)
│   │   ├── pdf_archive.py       # archivage versionné + purge des PDF
│   │   ├── emailer.py           # e-mails SMTP optionnels (devis, reset, paiements)
│   │   ├── google_oauth.py      # OAuth 2.0 Google
│   │   ├── glb.py               # parseur GLB (matériaux / maillages)
│   │   ├── model_slots.py       # éléments 3D (pièces GLB / texte) : validation + résolution prix
│   │   ├── order_pdf.py         # génération des PDF
│   │   ├── rate_limit.py        # limitation de débit (mémoire ou Redis Lua)
│   │   ├── maintenance.py       # purge des fichiers/configurations orphelins + verrou Redis
│   │   ├── schemas.py           # modèles Pydantic
│   │   └── routers/
│   │       ├── auth.py          # comptes, reset, Google
│   │       ├── products.py      # produits, surfaces, presets, médias, miniatures, éléments 3D
│   │       ├── uploads.py       # images, vidéos médias, modèles, aperçus, miniatures
│   │       ├── configurations.py# configurations partagées + calques
│   │       ├── orders.py        # devis, TVA, remises, stock, paiements simulés/Stripe
│   │       ├── payments.py      # config paiement + webhook Stripe
│   │       ├── push.py          # config push, abonnements, test
│   │       └── notifications.py # notifications + flux SSE
│   ├── scripts/
│   │   ├── sample_glb.py        # GLB d'exemple (stdlib uniquement)
│   │   ├── make_sample_glb.py   # écrit le GLB d'exemple sur disque
│   │   ├── seed_demo.py         # comptes + produits de démonstration
│   │   ├── generate_vapid_keys.py # génère une paire VAPID pour .env
│   │   └── backup_db.py         # sauvegarde SQLite cohérente
│   ├── tests/
│   │   ├── conftest.py
│   │   ├── test_api.py
│   │   ├── test_phase1_security.py
│   │   ├── test_phase2_commerce.py
│   │   ├── test_phase3_layers_sse.py
│   │   ├── test_phase4_push.py
│   │   ├── test_phase5_stripe.py
│   │   ├── test_phase6_redis.py
│   │   ├── test_dashboard_performance.py
│   │   ├── test_model_slots.py
│   │   ├── test_product_thumbnails.py
│   │   └── test_simple_products.py
│   ├── requirements.txt         # dépendances runtime épinglées
│   ├── requirements-dev.txt     # + pytest et ruff
│   ├── pyproject.toml           # configuration Ruff
├── frontend/
│   ├── index.html               # catalogue public
│   ├── login.html / register.html / mot-de-passe-oublie.html / reinitialiser-mot-de-passe.html
│   ├── compte.html              # profil + changement de mot de passe
│   ├── configurator.html        # configurateur 3D
│   ├── produit.html             # fiche et commande d'un produit simple
│   ├── mes-demandes.html        # suivi client / lien signé
│   ├── dashboard.html           # espace commerçant
│   ├── css/style.css
│   ├── public/sw.js             # service worker Web Push
│   ├── assets/fonts/            # police typeface JSON pour le texte 3D
│   ├── vendor/three/            # Three.js r170 + addons vendorisés (dont TextGeometry, FontLoader, GLTFExporter)
│   ├── tests/                   # tests Vitest (image-transform, blend-modes, thumbnail-defaults, customization-palette, model-elements, upload-queue)
│   ├── package.json / vite.config.js
│   ├── eslint.config.js         # configuration ESLint
│   └── js/
│       ├── api.js               # wrapper fetch + session + téléchargements
│       ├── layout.js            # en-tête, navigation, toasts, formatage
│       ├── notifications.js     # SSE + badge + panneau + Web Push + polling de secours
│       ├── auth.js              # connexion / inscription / Google
│       ├── account.js           # compte, reset, mot de passe oublié
│       ├── catalog.js           # catalogue + recherche + miniatures 3D
│       ├── dashboard.js         # produits, surfaces, éléments 3D, presets, devis, paiements
│       ├── viewer.js            # scène Three.js, composition des calques, éléments 3D, export GLB
│       ├── model-elements.js    # transformations, sélections et suppléments des éléments 3D
│       ├── upload-queue.js      # validation locale + file d'import multiple (médias / presets)
│       ├── finish-presets.js    # presets de finition partagés (viewer + miniatures)
│       ├── customization-palette.js # palettes couleur/finition (copier/coller, duplication)
│       ├── blend-modes.js       # modes de fusion canvas des calques
│       ├── image-transform.js   # bornage, contain/cover, matrices UV
│       ├── thumbnail-defaults.js # options par défaut des surfaces pour les miniatures
│       ├── thumbnail.js         # miniatures 3D (catalogue et dashboard, pièces par défaut)
│       ├── configurator.js      # calques, fusion, éléments 3D, prix, undo/redo, brouillon, partage, devis, GLB
│       ├── simple-product.js    # galerie produit simple, visionneuse plein écran, commande
│       └── my-orders.js         # demandes client / suivi public + paiements simulés/Stripe
├── e2e/
│   ├── package.json
│   ├── playwright.config.js
│   └── tests/                   # catalogue/auth, compte, configurateur/devis/SSE, dashboard, éléments 3D, miniatures, produit simple
├── .github/workflows/ci.yml     # Ruff/pytest + syntaxe JS + ESLint/Vitest/build + Playwright
├── Dockerfile
├── docker-compose.yml           # forma3d + redis + volumes persistants
├── .dockerignore
├── .env.example
├── .gitignore
└── README.md
```

Les données locales (base `app.db`, modèles, images, aperçus, sauvegardes) sont créées dans
`backend/data/` (ou `FORMA_DATA_DIR`) et ne sont pas versionnées.

---

## Installation et lancement locaux

Prérequis : Python 3.11+ (testé avec Python 3.14) et un navigateur récent avec WebGL.

```powershell
# 1. Environnement virtuel + dépendances (runtime + outils de test/lint)
#    pour l'exécution seule : -r backend\requirements.txt
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-dev.txt

# 2. Configuration
Copy-Item .env.example .env
#   → adapter SECRET_KEY (et les options utiles)

# 3. Données de démonstration (optionnel)
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py

# 4. Lancer le serveur (API + frontend sur le même port)
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --reload
```

Ouvrir :

- Application : <http://127.0.0.1:8000>
- Documentation interactive de l'API : <http://127.0.0.1:8000/api/docs>
- Santé : <http://127.0.0.1:8000/api/health>

### Comptes de démonstration (après `seed_demo.py`)

| Rôle | E-mail | Mot de passe |
| --- | --- | --- |
| Commerçant | `demo@forma3d.fr` | `demo1234` |
| Client | `client@forma3d.fr` | `client1234` |

Deux produits publiés sont fournis : **Console LUMEN** et **Boîtier NOMADE** (couleurs,
plaque image, finition / bouton).

### Configuration (`.env`)

Toutes les variables sont documentées dans `.env.example`. Les principales :

- `APP_ENV` : `development` (défaut) ou `production`.
- `SECRET_KEY` : clé de signature JWT ; en production, obligatoire, aléatoire, 32+ caractères
  (sinon le démarrage échoue).
- `COOKIE_SECURE` : mettre `true` derrière HTTPS en production.
- `ALLOW_BEARER_AUTH` : `0` par défaut ; `1` réservé aux tests/outils internes et **interdit en
  production** (le démarrage échoue).
- `FORMA_DATA_DIR` : dossier de données (défaut `backend/data`).
- `JWT_EXPIRE_MINUTES`, `AUTH_COOKIE_NAME`, `CORS_ORIGINS`, `FRONTEND_URL`.
- Limites de débit : `LOGIN_*`, `REGISTER_*`, `PASSWORD_RESET_*`, `ORDER_*`, `UPLOAD_*`, `CONFIG_*`.
- `MAX_IMAGE_LAYERS` (défaut 4), `SSE_HEARTBEAT_SECONDS` (défaut 15).
- Google : `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.
- SMTP : `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `SMTP_USERNAME`, `SMTP_PASSWORD`,
  `SMTP_STARTTLS`, `SMTP_SSL` (e-mails désactivés si `SMTP_HOST` ou `SMTP_FROM` vide).
- Web Push : `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`,
  `MAX_PUSH_SUBSCRIPTIONS_PER_USER`, `PUSH_TTL_SECONDS`, `PUSH_TIMEOUT_SECONDS`.
- Paiement : `PAYMENT_MODE` (`simulated` par défaut ou `stripe`), `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, `STRIPE_CURRENCY`, `STRIPE_API_BASE`,
  `STRIPE_WEBHOOK_TOLERANCE_SECONDS`, `STRIPE_TIMEOUT_SECONDS`.
- Archivage PDF : `PDF_ARCHIVE_MAX_VERSIONS`, `PDF_ARCHIVE_RETENTION_DAYS`.
- Multi-instances : `REDIS_URL` (vide = mode mémoire mono-processus), `REDIS_KEY_PREFIX`,
  `REDIS_SOCKET_TIMEOUT_SECONDS`, `MAINTENANCE_LOCK_TTL_SECONDS`.
- Maintenance : `PREVIEW_ORPHAN_GRACE_SECONDS`, `MAINTENANCE_INTERVAL_SECONDS`,
  `CONFIG_ORPHAN_RETENTION_DAYS`.
- Reverse proxy : `FORWARDED_ALLOW_IPS` (IP du proxy de confiance pour `X-Forwarded-For` ;
  `127.0.0.1` par défaut, ne pas utiliser `*` si l'application est exposée directement). Variable
  lue par Uvicorn au démarrage : en local, la définir dans l'environnement du processus (ou via
  `--forwarded-allow-ips`) ; Docker Compose la transmet via `env_file`.

**Réinitialisation de mot de passe** : sans SMTP en développement, le lien est journalisé dans
les logs du serveur ; avec SMTP, il est envoyé par e-mail. La réponse HTTP reste générique.

### Connexion Google (optionnelle)

1. Google Cloud Console → *API et services* → *Écran de consentement OAuth* (type Externe).
2. *Identifiants* → *Créer des identifiants* → *ID client OAuth* → **Application Web**.
3. URI de redirection autorisée :
   `http://127.0.0.1:8000/api/auth/google/callback` en local, et
   `https://VOTRE-DOMAINE/api/auth/google/callback` en production.
4. Renseigner `GOOGLE_CLIENT_ID` et `GOOGLE_CLIENT_SECRET` dans `.env`, puis redémarrer.

Le bouton Google reste désactivé tant que la configuration est absente. Les comptes Google
créés sont toujours des comptes **clients** ; un e-mail de commerçant est refusé.

### Notifications, SMTP et sauvegarde

- Les notifications in-app et SSE fonctionnent sans configuration (Web Push simulé/désactivé sans VAPID).
- Les e-mails ne sont envoyés que si SMTP est configuré ; les échecs SMTP sont journalisés sans
  annuler la demande ou le changement de statut.
- Sauvegarde SQLite cohérente (API backup SQLite, rotation 7 fichiers par défaut) :

```powershell
.\.venv\Scripts\python.exe backend\scripts\backup_db.py
# options : --source chemin\app.db --dest dossier --keep 7
```

### Notifications Web Push (optionnelles)

- **Développement** : laisser `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` vides ; une paire locale est
  générée automatiquement dans `FORMA_DATA_DIR` (`vapid_private_key.pem`, `vapid_public_key.txt`).
- **Production** : générer les clés puis renseigner les deux variables dans `.env` (obligatoires
  ensemble) :

```powershell
.\.venv\Scripts\python.exe backend\scripts\generate_vapid_keys.py
```

Le navigateur demande l'autorisation via le panneau de notifications ; le service worker
`frontend/public/sw.js` est copié dans `frontend/dist/sw.js` au build. Les endpoints d'abonnement
doivent être en HTTPS (hors `localhost`). Sans clés VAPID en production, l'interface indique que le
push n'est pas configuré.

### Paiement Stripe (optionnel)

Le mode **simulé** est le défaut (`PAYMENT_MODE=simulated`) et ne nécessite aucune clé.

Pour activer Stripe Checkout :

1. Renseigner `PAYMENT_MODE=stripe`, `STRIPE_SECRET_KEY` et `STRIPE_WEBHOOK_SECRET` dans `.env`.
2. Déclarer le webhook Stripe vers `https://VOTRE-DOMAINE/api/payments/stripe/webhook` (en local,
   utiliser Stripe CLI pour transférer les événements vers `/api/payments/stripe/webhook`).
3. Événements gérés : `checkout.session.completed`, `checkout.session.expired`,
   `charge.refunded` (mise à jour idempotente via `payment_events` et `payment_sessions`).
4. En production, les deux clés Stripe sont obligatoires lorsque `PAYMENT_MODE=stripe` ; le
   démarrage échoue sinon. La devise par défaut est `mga` (devise zéro-décimale : le montant est
   arrondi à l'unité pour Stripe).

Le retour navigateur (`mes-demandes.html?payment=success&session_id=…`) affiche un message et
recharge le suivi ; la commande n'est créditée qu'après webhook signé valide.

### Multi-instances avec Redis (optionnel)

Sans `REDIS_URL`, l'application fonctionne en mono-processus : broker SSE, rate limits et purge
utilisent la mémoire locale. Avec `REDIS_URL` (par exemple `redis://redis:6379/0` en Docker
Compose) :

- le broker SSE publie et écoute sur un canal Redis `{REDIS_KEY_PREFIX}events` ;
- les rate limits utilisent un script Lua atomique (fenêtre glissante par clé) avec repli mémoire
  si Redis est indisponible ;
- la maintenance prend un verrou distribué `SET NX EX` (`{REDIS_KEY_PREFIX}maintenance:lock`)
  pour éviter les purges concurrentes ;
- les migrations SQLite s'exécutent dans une transaction `BEGIN IMMEDIATE`.

Le service `redis` est fourni dans `docker-compose.yml` (avec volume `forma3d_redis` et healthcheck)
et `forma3d` démarre après son healthcheck. Pour plusieurs workers derrière un reverse proxy,
partager le volume SQLite et définir `REDIS_URL` ; sans Redis, garder un seul worker.

---

## Docker

Le conteneur exécute l'API + le frontend construit par Vite, sous un utilisateur non-root, avec
healthcheck sur `/api/health`. Les données sont conservées dans le volume nommé `forma3d_data`
(`/app/backend/data`) et Redis dans `forma3d_redis`.

`docker-compose.yml` démarre deux services : `redis` (image `redis:7-alpine`, persistance AOF,
healthcheck `redis-cli ping`) et `forma3d` (dépendant de la santé de Redis, `REDIS_URL` par défaut
`redis://redis:6379/0`).

```powershell
Copy-Item .env.example .env
# Éditer .env (au minimum SECRET_KEY ; en production : APP_ENV=production, COOKIE_SECURE=true)
docker compose up --build -d
docker compose ps
docker compose logs -f forma3d
```

Ouvrir <http://127.0.0.1:8000>. Port hôte modifiable avec `FORMA_PORT`. Vérifier Redis :
`docker compose exec redis redis-cli ping`.

Pour la production : placer l'application derrière un reverse proxy HTTPS, définir
`APP_ENV=production`, une `SECRET_KEY` forte (32+ caractères), `COOKIE_SECURE=true`,
`ALLOW_BEARER_AUTH=0`, `FORWARDED_ALLOW_IPS` avec l'IP du proxy (les rate limits par IP en
dépendent), et `FRONTEND_URL` / `CORS_ORIGINS` si nécessaire. Sauvegarde depuis le
conteneur :

```powershell
docker compose exec forma3d python backend/scripts/backup_db.py
```

En mode Compose, Redis est actif : plusieurs workers/instances peuvent partager le broker SSE,
les rate limits et le verrou de maintenance (garder le même volume SQLite partagé et un seul
écrivain logique pour les migrations). En lancement local sans `REDIS_URL`, garder **un seul
worker**.

---

## Utiliser ses propres modèles 3D

Le nom des matériaux dans le fichier `.glb` sert d'identifiant pour les surfaces personnalisables.

1. **Dans Blender**, nommez explicitement chaque matériau (`Corps`, `Plaque`, `Bouton`…).
2. **Pour les surfaces image** :
   - **Projection automatique** (défaut) : projection à plat selon l'orientation dominante.
   - **Dôme** : projection azimutale depuis le sommet pour les dessus bombés.
   - **UV du modèle** : dépliage UV dans Blender pour les surfaces courbes complexes.
   - **Dessus / Face / Côté** : force une direction de projection.
3. **Exporter** en glTF 2.0 binaire (`.glb`), sans compression Draco.
4. **Dans Forma3D** : créer le produit, importer le `.glb`, rendre les matériaux
   personnalisables, configurer les options, la TVA, le stock, les images prédéfinies, publier.

Exemple de GLB sans Blender :

```powershell
.\.venv\Scripts\python.exe backend\scripts\make_sample_glb.py sample_product.glb
```

---

## Parcours d'utilisation

1. **Commerçant** — crée un compte (sur demande / `seed_demo.py`), crée un produit, importe son
   `.glb`, configure les surfaces, la TVA, le stock, les images prédéfinies, publie.
2. **Client** — ouvre le produit, choisit couleurs / finitions, importe une ou plusieurs images
   (ou choisit des images proposées, avec recherche / tri), ajuste chaque calque (opacité,
   zoom, déplacement, rotation, miroir), réorganise les calques, annule / rétablit une action.
   Le total HT / TVA / TTC évolue en direct.
3. **Partage** — bouton *Partager* : lien `?id=…&share=…` restituant la configuration complète.
4. **Devis** — *Demander un devis* : quantité, coordonnées, message, aperçu 3D. Le commerçant
   reçoit une notification (SSE + in-app + e-mail éventuel), peut ajuster remise / acompte,
   répondre, changer le statut et télécharger le PDF. Le client reçoit un lien de suivi signé.
5. **Paiement** — le client règle un acompte ou le solde : en mode simulé (défaut) ou via
   Stripe Checkout en mode `stripe` (redirection, webhook signé, réconciliation). Le commerçant
   peut changer le statut ; un refus après paiement déclenche un remboursement simulé ou Stripe.
6. **Stock** — contrôlé à la création et à l'acceptation de la demande ; décrémenté lors de
   l'acceptation / réalisation, restitué en cas de refus ou sortie d'un statut actif.

---

## API (résumé)

Routes préfixées par `/api` (documentation complète sur `/api/docs`).

| Méthode | Route | Accès | Rôle |
| --- | --- | --- | --- |
| POST | `/auth/register`, `/auth/login`, `/auth/logout` | public | Compte / session cookie httpOnly (`role=merchant` refusé en `403` si auto-inscription désactivée) |
| POST | `/auth/forgot-password`, `/auth/reset-password` | public | Réinitialisation par jeton haché à usage unique |
| POST | `/auth/change-password` | connecté | Changement de mot de passe (invalide les sessions) |
| GET | `/auth/me`, `/auth/providers`, `/auth/google/login`, `/auth/google/callback` | variable | Profil, disponibilité Google, flux OAuth client |
| GET | `/products`, `/products/{id}` | public | Catalogue publié / détail + surfaces + presets + médias + éléments 3D (`product_type`, `thumbnail_url`, `media`, `model_slots`) |
| GET | `/products/mine` | commerçant | Ses produits (brouillons inclus) |
| POST / PATCH / DELETE | `/products`, `/products/{id}` | commerçant propriétaire | CRUD (type `customizable` / `simple`, prix HT, TVA, stock, publication) |
| POST / GET / DELETE | `/products/{id}/media`, `/products/{id}/media/{media_id}/thumbnail`, `/products/{id}/media/{media_id}` | commerçant propriétaire (produit simple) | Ajout d'image (5 Mo) ou vidéo MP4 / WebM (30 Mo), 12 médias max, choix de vignette, suppression (promotion et dépublication automatiques) |
| POST | `/products/{id}/model` | commerçant propriétaire | Upload `.glb` + détection matériaux (produits personnalisables uniquement) |
| POST | `/products/{id}/thumbnail` | commerçant propriétaire | Miniature PNG/WebP (≤ 5 Mo) d'un produit personnalisable, générée depuis le modèle 3D ou recapturée depuis le tableau de bord |
| GET | `/products/{id}/materials` | commerçant propriétaire | Matériaux et nœuds détectés + surfaces + éléments 3D |
| PUT | `/products/{id}/customization` | commerçant propriétaire | Surfaces, options, projections |
| GET / POST | `/products/{id}/model-slots` | public (publié) / commerçant propriétaire | Liste / création d'éléments 3D (`part` ou `text`) ancrés à un nœud du modèle |
| PATCH / DELETE | `/products/{id}/model-slots/{slot_id}` | commerçant propriétaire | Modification (libellé, ancrage, transformation, taille, longueur) / suppression d'un élément 3D |
| POST | `/products/{id}/model-slots/{slot_id}/part-options` | commerçant propriétaire | Ajout d'une variante `.glb` (libellé, supplément, option par défaut) à une pièce 3D |
| POST | `/products/{id}/model-slots/{slot_id}/text-options` | commerçant propriétaire | Ajout d'une couleur de texte 3D (libellé, couleur, supplément, option par défaut) |
| PATCH / DELETE | `/products/{id}/model-slots/{slot_id}/options/{option_id}` | commerçant propriétaire | Modification (libellé, couleur, supplément, défaut) / suppression logique d'une option d'élément 3D |
| GET / POST | `/products/{id}/presets` | public (publié) / propriétaire | Liste / ajout d'images prédéfinies |
| DELETE | `/products/{id}/presets/{preset_id}` | commerçant propriétaire | Suppression logique d'un preset |
| POST | `/uploads/texture` | public (produit publié) ou propriétaire | Upload image client (rate limit) |
| GET | `/uploads/textures/{f}`, `/uploads/presets/{f}`, `/uploads/previews/{f}`, `/uploads/media/{f}`, `/uploads/thumbnails/{f}`, `/models/{f}` | public | Fichiers servis avec `Content-Type` explicite (médias avec support `Range`) |
| POST | `/configurations` | public (client optionnel) | Calcule le prix serveur (calques, max 4, supplément image unique) et crée un partage (refusé pour un produit simple) |
| GET | `/configurations/{share_code}` | public (produit publié) ou propriétaire | Restaure la configuration (couleurs, calques, transforms, opacités) |
| POST | `/orders` | public (client optionnel) | Demande de devis : stock, TVA, aperçu WebP, honeypot, rate limit, notification + jeton de suivi |
| POST | `/orders/simple` | public (client optionnel) | Commande directe d'un produit simple publié : quantité, stock, TVA, honeypot, rate limit, notification + jeton de suivi (sans aperçu 3D) |
| GET | `/orders?status=&q=`, `/orders/pending-count`, `/orders/export.csv?status=&q=` | commerçant | Liste filtrée, compteur global, export CSV sécurisé |
| GET | `/orders/mine` | connecté | Demandes du client |
| GET | `/orders/track/{token}`, `/orders/track/{token}/pdf` | public (jeton signé) | Suivi minimal + PDF |
| POST | `/orders/track/{token}/pay`, `/orders/{id}/pay` | jeton signé / client propriétaire | Paiement acompte ou solde : simulé ou session Stripe Checkout (`checkout_url`) |
| GET | `/orders/{id}/pdf` | commerçant ou client propriétaire | PDF enrichi (archivé, versionné, hash SHA-256) |
| PATCH | `/orders/{id}/quote` | commerçant propriétaire | Remise (`percent` / `amount`) et acompte, tant qu'aucun paiement |
| PATCH | `/orders/{id}/status` | commerçant propriétaire | Statut (`pending`, `accepted`, `refused`, `completed`) + réponse ; stock, notifications, remboursement simulé ou Stripe |
| GET / POST | `/payments/config`, `/payments/stripe/webhook` | public / Stripe signé | Mode de paiement actif / réception idempotente des événements Stripe |
| GET / POST / DELETE | `/push/config` (GET), `/push/subscribe` (POST/DELETE), `/push/test` (POST) | public / connecté | Configuration VAPID, gestion des abonnements Web Push, envoi de test |
| GET | `/notifications`, `/notifications/stream` | connecté | Liste / flux SSE (`sync`, `notification`, heartbeat) ; Redis en multi-instances |
| PATCH / POST | `/notifications/{id}/read`, `/notifications/read-all` | destinataire | Lecture des notifications |
| GET | `/health` | public | Vérification base de données |

---

## Tests

### Tests backend (Ruff + pytest)

```powershell
.\.venv\Scripts\ruff.exe check backend
.\.venv\Scripts\python.exe -m pytest backend\tests -q
```

État actuel : **Ruff OK**, **72 tests passent** (base temporaire `FORMA_DATA_DIR`, SMTP désactivé,
Redis non connecté et testé par adaptateurs simulés, rate limits élevés). Couverture principale :

- authentification, rôles, cookie httpOnly, anti-CSRF, rate limits, reset / changement de mot de
  passe, OAuth Google simulé, configuration de production ;
- produits, upload GLB / images, presets, prix serveur, calques (max 4, validation, prix unique,
  transformations et opacités bornées, modes de fusion, compatibilité ancien format) ;
- miniatures 3D stockées : validation PNG/WebP et taille, remplacement, exposition dans la liste
  et le détail, invalidation au remplacement du modèle, suppression avec le produit, purge des
  fichiers orphelins ; cache LRU des matériaux relus depuis un GLB et agrégats de la liste
  commerçant (`slots_count`, `pending_orders`) ;
- éléments 3D du modèle : création / modification / suppression de pièces GLB et textes 3D, gardes
  de type et de propriété, validation des transformations, upload et résolution des options avec
  suppléments, intégration aux configurations partagées, devis, PDF et nettoyage des fichiers ;
- produits simples : création et type immuable, uploads images / vidéos (validation, limites,
  gardes de rôle et de type), vignette, suppression / promotion / dépublication, commande directe
  (totaux TVA, stock, honeypot, suivi public, PDF sans ligne Configuration), purge des médias
  orphelins ;
- devis, stock (décrément atomique), TVA, remises, acomptes, arrondis monétaires, paiements
  simulés, remboursements, notifications, SSE (snapshot, événement live, heartbeat, broker),
  PDF, CSV, suivi signé, purge des fichiers et des configurations anonymes, sauvegarde ;
- archivage PDF versionné et purge, Web Push (config, validation, dispatch simulé, création de
  commande), Stripe (config, checkout, webhook signé idempotent, réconciliation, remboursement) ;
- adaptateurs Redis : publication/consommation SSE, repli local en erreur, rate limit Lua,
  verrou de maintenance, transaction `BEGIN IMMEDIATE` des migrations.

Tests frontend unitaires (ESLint + Vitest) :

```powershell
Set-Location frontend
npm ci --no-audit --no-fund
npm run lint
npm test
npm run build
```

État actuel : **48 tests Vitest** répartis en 6 fichiers (`image-transform`, `blend-modes`,
`thumbnail-defaults`, `customization-palette`, `model-elements`, `upload-queue`).

### Tests E2E (Playwright)

Les tests E2E sont dans `e2e/tests/` (8 tests) : catalogue et rôles, inscription / changement de
mot de passe / reset, configurateur multi-calques + undo/redo + modes de fusion + export GLB +
devis + SSE notification commerçant + PDF + suivi client + cartes de demandes repliables,
dashboard commerçant (palette copier/coller, duplication d'options, accordéon des surfaces,
sauvegardes sans rechargement, protection contre les réponses obsolètes), éléments 3D (création
de pièce GLB et de texte 3D côté commerçant, choix / saisie et couleur côté client, partage,
export GLB), miniatures 3D stockées (génération, affichage, recapture, invalidation), et produit
simple (création commerçant, upload et choix de vignette, publication, fiche publique, visionneuse
plein écran, commande directe, suivi client / commerçant et PDF).

```powershell
# Terminal 1 : données de démo + serveur (frontend/dist construit)
Set-Location frontend; npm ci --no-audit --no-fund; npm run build; Set-Location ..
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000

# Terminal 2 : dépendances Playwright puis tests
Set-Location e2e
npm install --no-audit --no-fund
npx playwright install chromium
npx playwright test
# Si le téléchargement de Chromium est bloqué, utiliser Edge :
$env:E2E_CHANNEL = "msedge"; npx playwright test
```

### Intégration continue

`.github/workflows/ci.yml` s'exécute sur `push` (`main`, `master`) et `pull_request` :

1. **backend** : installation de `requirements-dev.txt` + `ruff check backend` + `pytest backend/tests -q` ;
2. **js-syntax** : `node --check` sur tous les scripts frontend (modules ESM et `public/sw.js`) ;
3. **frontend** : `npm ci`, `npm run lint` (ESLint), `npm test` (Vitest) et `npm run build` (Vite) ;
4. **e2e** : `seed_demo.py`, démarrage d'uvicorn sur `127.0.0.1:8000`, build Vite, installation de
   Chromium et exécution de Playwright ; le rapport et les captures sont conservés en artefact en
   cas d'échec.

---

## Sécurité et choix techniques

- **Mots de passe** : `hashlib.scrypt` (n=2¹⁴, r=8, p=1), sel aléatoire, comparaison à temps
  constant. Les erreurs de connexion ne révèlent pas l'existence d'un compte (hachage factice).
- **Sessions** : JWT HS256 en cookie `httpOnly`, `SameSite=Lax`, `Secure` si configuré, expiration
  `JWT_EXPIRE_MINUTES`, `token_version` incrémenté lors d'une réinitialisation / changement de
  mot de passe. `ALLOW_BEARER_AUTH=1` est refusé en production.
- **CSRF** : les requêtes mutantes portant le cookie de session vérifient `Origin` et
  `Sec-Fetch-Site` ; les origines autorisées sont la même origine, `CORS_ORIGINS` et
  `FRONTEND_URL`.
- **Mots de passe oubliés** : jeton aléatoire `token_urlsafe(32)` stocké haché, usage unique,
  expiration, invalidation des jetons précédents ; réponse identique que le compte existe ou non.
- **Google** : code échangé côté serveur, jeton Google jamais exposé au navigateur, `state` JWT
  signé (anti-CSRF, 10 min), e-mail vérifié, liaison refusée pour un commerçant ou un autre compte.
- **Uploads** : GLB validé par en-tête magique et chunk JSON ; images validées Pillow (format
  réel, dimensions, décodage complet, 5 Mo max) ; médias vidéo limités à 30 Mo et authentifiés par
  en-tête MP4 (`ftyp`) ou WebM (EBML) puis servis avec `Content-Type` explicite ; noms UUID,
  stockage hors statique, 12 médias max par produit simple. Images prédéfinies réservées au
  propriétaire, matériau vérifié.
- **Prix & calques** : jamais acceptés depuis le client ; recalculés côté serveur, références
  vérifiées en base, bornes de transformation (`zoom` 0,5–6, offsets ±0,5, rotation ±180),
  opacité 0–1, max 4 calques, supplément image facturé une fois par surface.
- **Commandes** : montants HT / TVA / remise / acompte / TTC recalculés en base ; snapshots
  conservés ; stock décrémenté par un `UPDATE` conditionnel atomique (pas de stock négatif en
  cas d'acceptations concurrentes) ; paiements contrôlés en base ; journal de paiements simulés
  et sessions Stripe (`payment_sessions`).
- **Stripe** : signature de webhook vérifiée (HMAC `t/v1`, tolérance configurable), idempotence
  par `payment_events.event_id`, vérification du montant/devise et de la session avant crédit,
  clés secrètes jamais exposées au frontend, remboursements déclenchés côté serveur.
- **Web Push** : clés VAPID privées stockées hors statique (fichier `DATA_DIR` ou `.env`), endpoints
  d'abonnement validés HTTPS, clés `p256dh`/`auth` bornées, abonnements limités par utilisateur,
  payload sans données sensibles.
- **Anti-spam** : honeypot, rate limit par IP (`429` + `Retry-After`) sur la connexion,
  l'inscription, le reset, les demandes, les uploads et les configurations, en mémoire ou Redis
  Lua atomique ; purge des configurations anonymes orphelines ; export CSV protégé contre
  l'injection de formules.
- **Notifications** : diffusion aux seuls destinataires authentifiés ; SSE avec heartbeat,
  publication après commit DB, broker mémoire ou Redis pub/sub ; repli local si Redis tombe.
- **Fichiers** : purge périodique des fichiers orphelins (aperçus, images, presets, médias,
  miniatures, PDF), rétention des archives PDF, nettoyage des fichiers liés à un produit supprimé.
- **Frontend** : contenu inséré via `textContent` ou échappement HTML ; échappement des URL et
  attributs ; page de suivi public sans coordonnées client.
- **Parsing GLB** sans dépendance : lecture directe du conteneur glTF 2.0 binaire.

## Limites connues et perspectives

- **Montants en flottants** : stockés en `REAL` et arrondis à 2 décimales à chaque étape ;
  acceptable pour la devise zéro-décimale MGA et couvert par des tests d'arrondis, mais des
  entiers / `Decimal` seraient plus robustes pour une devise à décimales.
- **Configurations anonymes** : celles sans commande sont purgées après
  `CONFIG_ORPHAN_RETENTION_DAYS` (30 jours par défaut, `0` désactive) ; un ancien lien de partage
  non converti peut donc expirer.
- **Rate limits derrière proxy** : `FORWARDED_ALLOW_IPS` doit contenir l'IP du reverse proxy de
  confiance ; `*` est déconseillé car il permet de falsifier `X-Forwarded-For`.
- Le **mode simulé** reste le défaut de démonstration ; le mode Stripe réel nécessite des clés,
  un webhook accessible publiquement et des montants en devise zéro-décimale (`mga` arrondi à
  l'unité). Les tests locaux Stripe et Web Push sont simulés/mockés.
- **Redis est optionnel** : sans `REDIS_URL`, le broker SSE, les rate limits et la purge restent
  en mémoire et par processus (un seul worker). Avec Redis, le broker, les rate limits et le
  verrou de maintenance sont partagés ; SQLite reste une base unique à partager pour plusieurs
  instances, avec migrations `BEGIN IMMEDIATE`.
- Web Push réel : nécessite HTTPS (hors localhost), un service worker actif et l'acceptation de
  l'utilisateur ; les navigateurs sans Push API ou en mode privé ne s'abonnent pas.
- Les images prédéfinies supprimées restent servies aux anciens partages ; leur fichier n'est
  effacé qu'à la suppression du produit.
- Les calques sont limités à `MAX_IMAGE_LAYERS` (4 par défaut) et l'image est projetée à échelle
  uniforme sans étirement ; la projection Dôme reste une approximation azimutale calée sur la
  boîte englobante.
- Les PNG / WebP transparents laissent apparaître la couleur de base ou le calque inférieur ;
  les fichiers sont conservés tels quels côté serveur.
- Modifier la personnalisation d'un produit recrée les surfaces : les anciens partages restent
  consultables (libellés et images conservés) mais une surface supprimée ne peut pas être
  ré-enregistrée telle quelle.
- Les configurations historiques ne sont pas supprimées lors d'un changement de prix : le prix
  du devis reste celui accepté au moment de la demande.
- Les archives PDF conservent les snapshots par version ; leur purge dépend de
  `PDF_ARCHIVE_MAX_VERSIONS` et `PDF_ARCHIVE_RETENTION_DAYS` (0 = illimité).
- Perspectives : file de messages asynchrone pour les envois push/e-mails à très grande échelle,
  WebSocket temps réel, stockage objet pour les médias.

Voir [ROADMAP.md](ROADMAP.md) pour le plan de reprise des améliorations nécessitant des
téléchargements.
