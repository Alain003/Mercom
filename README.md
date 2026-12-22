# Forma3D — Configurateur 3D pour commerçants

Projet de licence : application web permettant à des commerçants / industriels de publier
leurs produits en 3D et à leurs clients de les **personnaliser en temps réel** (couleurs,
finitions, **image importée par le client ou image prédéfinie proposée par le commerçant**
appliquée sur une surface), de **partager** une configuration par lien et d'envoyer une
**demande de devis**.

- **Backend** : Python — FastAPI, SQLite (bibliothèque standard `sqlite3`), PyJWT, Pillow, ReportLab
- **Frontend** : HTML / CSS / JavaScript vanilla + **Three.js** (CDN via importmap)
- **UI** : français, thème sombre, responsive

---

## Fonctionnalités

| Domaine | Détails |
| --- | --- |
| Comptes & rôles | Inscription / connexion (JWT), rôles `commerçant` et `client`. Mots de passe hachés avec `hashlib.scrypt`. Les comptes commerçants sont créés sur demande : l'auto-inscription via l'API est désactivée par défaut (`ALLOW_MERCHANT_SELF_REGISTER=0`). |
| Connexion Google | Bouton « Continuer avec Google » (OAuth 2.0 côté serveur) réservé aux comptes **clients** : création automatique du compte ou liaison avec un compte client existant de même e-mail. Un compte commerçant ne peut pas se connecter via Google. |
| Produits | CRUD côté commerçant, brouillon / publié, prix de base, catégorie, description. Catalogue public avec recherche. |
| Espace commerçant | Deux onglets distincts : **Produits** (liste, création / édition, modèle 3D, surfaces, images prédéfinies en vignettes compactes cliquables pour les voir en grand) et **Demandes de devis** (historique avec badge des demandes en attente calculé sur l'ensemble des demandes, recherche, filtre, export CSV, réponses et PDF). Un lien de notification `dashboard.html#order-…` ouvre automatiquement l'onglet des demandes sur la demande concernée. |
| Modèle 3D | Import de fichiers `.glb` (50 Mo max). Les **matériaux nommés** du fichier sont détectés automatiquement par un parseur GLB maison (`backend/app/glb.py`). |
| Surfaces personnalisables | Pour chaque matériau, le commerçant choisit : **Couleur** (palette + supplément de prix par teinte), **Finition** (mat, satin, brillant, métallique, brossé) ou **Image client** (le visiteur importe son image ou en choisit une parmi celles proposées par le commerçant, appliquée en texture sur la surface, avec supplément éventuel ; des couleurs peuvent aussi être proposées, mais le client choisit alors **une couleur OU une image**, jamais les deux). La projection de l'image est configurable : automatique, UV du modèle, dessus, dôme, face ou côté. |
| Images prédéfinies | Pour chaque surface image, le commerçant ajoute, libelle et supprime des images PNG / JPEG / WebP (5 Mo max) qui apparaissent dans une galerie chez le client (choix en un clic, même supplément que l'image importée). Dans l'éditeur du dashboard, elles sont affichées en vignettes compactes (un clic ouvre l'image en grand). Elles sont rattachées au produit et au matériau, conservées lorsque la personnalisation est réenregistrée et supprimées avec le produit (suppression logique en attendant, pour ne pas casser les partages existants). |
| Configurateur 3D | Scène Three.js (éclairage studio `RoomEnvironment`, ombres, `OrbitControls`), application live des matériaux, prix recalculé en direct. |
| Image client | Upload public PNG / JPEG / WebP (5 Mo, 4096 px max, vérification du contenu avec Pillow), aperçu dans le panneau et application immédiate sur le modèle. L'image est cadrée par défaut en mode « Remplir » avec une rotation de -90° pour couvrir la surface dès l'import, puis le client ajuste librement le placement : zoom, déplacement, rotation, miroir horizontal / vertical, modes « Ajuster » et « Remplir », réinitialisation. Cliquer sur une couleur de la même surface ne fait plus disparaître l'image : elle est **mémorisée** et un bouton « Réappliquer » permet de la remettre en un clic. |
| Brouillon local | La configuration en cours (choix de couleurs / finitions, image importée ou prédéfinie, placement de l'image) est sauvegardée automatiquement dans le navigateur (`localStorage`) et restaurée à la réouverture du produit. Un lien de partage `?share=` reste prioritaire ; le brouillon ne contient que des références serveur (jamais le contenu des images). |
| Partage | Sauvegarde d'une configuration et génération d'un lien `configurator.html?id=…&share=…` qui restaure la configuration (y compris l'image et son placement). |
| Devis / commandes | Formulaire de demande de devis (nom, e-mail, quantité, message) avec aperçu du rendu 3D de la configuration joint automatiquement. Le commerçant visualise cet aperçu, filtre et recherche les demandes (statut, client, e-mail, produit), change leur statut, répond au client et exporte la liste en CSV. |
| Export PDF | Chaque demande peut être téléchargée en PDF (ReportLab) : coordonnées, aperçu 3D, configuration détaillée, supplément par choix, quantité, total et réponse du commerçant. Accès réservé au commerçant propriétaire ou au client propriétaire, ou via un lien de suivi signé. |
| Suivi client | Page « Mes demandes » pour les clients connectés ; un visiteur peut aussi suivre sa demande avec un jeton signé (30 jours par défaut), sans exposer nom, e-mail ni message côté public. Le client voit le statut, la réponse du commerçant et peut télécharger le PDF. |
| Notifications | Cloche in-app avec compteur de non-lus et marquage lu / tout marquer lu lors d'une nouvelle demande, d'un changement de statut ou d'une réponse. E-mails SMTP optionnels au commerçant et au client (désactivés si non configurés). |
| Anti-spam & maintenance | Champ honeypot invisible, limitation de débit par IP sur la création de demandes et l'upload d'images, protection contre l'injection de formules dans le CSV, purge périodique des aperçus 3D et images orphelines. |
| Prix | Toujours **recalculé côté serveur** à partir des options choisies et des suppléments configurés. |

---

## Structure du projet

```
Projet_licence/
├── backend/
│   ├── app/
│   │   ├── main.py              # application FastAPI + service du frontend
│   │   ├── config.py            # chemins, limites, clés (.env)
│   │   ├── database.py          # connexion SQLite + schéma
│   │   ├── security.py          # scrypt, JWT, dépendances de rôles
│   │   ├── google_oauth.py      # OAuth 2.0 Google (state, échange de code, userinfo)
│   │   ├── glb.py               # parseur GLB (matériaux / maillages)
│   │   ├── order_pdf.py         # génération des devis PDF (ReportLab)
│   │   ├── emailer.py           # envoi SMTP optionnel des notifications
│   │   ├── rate_limit.py        # limitation de débit par IP
│   │   ├── maintenance.py       # purge périodique des fichiers orphelins
│   │   ├── schemas.py           # modèles Pydantic
│   │   └── routers/
│   │       ├── auth.py          # /api/auth/*
│   │       ├── products.py      # /api/products/* (CRUD, upload .glb, personnalisation, images prédéfinies)
│   │       ├── uploads.py       # /api/uploads/texture, /api/models/…, /api/uploads/textures/…, /api/uploads/presets/…
│   │       ├── configurations.py# /api/configurations/*
│   │       ├── orders.py        # /api/orders/*
│   │       └── notifications.py # /api/notifications/*
│   ├── scripts/
│   │   ├── sample_glb.py        # génération d'un GLB d'exemple (stdlib uniquement)
│   │   ├── make_sample_glb.py   # écrit le GLB d'exemple sur disque
│   │   └── seed_demo.py         # comptes + 2 produits de démonstration
│   ├── tests/
│   │   ├── conftest.py
│   │   └── test_api.py          # tests de bout en bout de l'API
│   └── requirements.txt
├── frontend/
│   ├── index.html               # accueil + catalogue public
│   ├── login.html / register.html
│   ├── configurator.html        # configurateur 3D (Three.js)
│   ├── mes-demandes.html        # suivi client : demandes, réponses, PDF
│   ├── dashboard.html           # espace commerçant
│   ├── css/style.css
│   └── js/
│       ├── api.js               # wrapper fetch + jeton JWT + téléchargements
│       ├── layout.js            # entête, toasts, formatage, garde d'accès, cloche
│       ├── notifications.js     # notifications in-app (liste, badge, lecture)
│       ├── auth.js              # formulaires connexion / inscription
│       ├── catalog.js           # catalogue + recherche
│       ├── dashboard.js         # produits, upload GLB, surfaces, devis, filtres/CSV/réponses
│       ├── viewer.js            # scène Three.js (chargement GLB, matériaux, image)
│       ├── image-transform.js   # placement d'image (bornage, contain/cover, matrice)
│       ├── configurator.js      # logique du configurateur (prix, image mémorisée, presets, brouillon local, partage, devis, honeypot)
│       └── my-orders.js         # page client (compte ou lien de suivi signé)
├── .env.example
├── .gitignore
└── README.md
```

Les données locales (base `app.db`, modèles, images et aperçus 3D importés) sont créées dans
`backend/data/` et ne sont pas versionnées.

---

## Installation et lancement

Prérequis : Python 3.11+ (testé avec Python 3.14) et un navigateur récent avec WebGL.

```powershell
# 1. Environnement virtuel + dépendances
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt

# 2. (Optionnel) Configuration
Copy-Item .env.example .env
#   → modifier SECRET_KEY dans .env

# 3. (Optionnel) Données de démonstration
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py

# 4. Lancer le serveur (API + frontend sur le même port)
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --reload
```

Ouvrir ensuite :

- Application : <http://127.0.0.1:8000>
- Documentation interactive de l'API : <http://127.0.0.1:8000/api/docs>

### Comptes de démonstration (après `seed_demo.py`)

| Rôle | E-mail | Mot de passe |
| --- | --- | --- |
| Commerçant | `demo@forma3d.fr` | `demo1234` |
| Client | `client@forma3d.fr` | `client1234` |

Deux produits publiés sont fournis : **Console LUMEN** et **Boîtier NOMADE**
(boîtier couleur, plaque recevant une image client, bouton en finition).

### Connexion Google (optionnelle)

Le bouton Google reste désactivé tant que `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` ne sont
pas renseignés dans `.env`. Pour l'activer :

1. Dans la **Google Cloud Console** → *API et services* → *Écran de consentement OAuth*
   (type « Externe », renseigner le nom de l'application et l'e-mail de support).
2. *Identifiants* → *Créer des identifiants* → *ID client OAuth* → type
   **Application Web**.
3. Ajouter l'**URI de redirection autorisée** :
   `http://127.0.0.1:8000/api/auth/google/callback` en local (et
   `https://VOTRE-DOMAINE/api/auth/google/callback` en production).
4. Copier l'ID client et le secret dans `.env` :

   ```dotenv
   GOOGLE_CLIENT_ID=xxxxx.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=xxxxx
   # Optionnel : forcer l'URI de redirection ou l'URL du frontend
   # GOOGLE_REDIRECT_URI=http://127.0.0.1:8000/api/auth/google/callback
   # FRONTEND_URL=http://127.0.0.1:8000
   ```

5. Redémarrer le serveur : la connexion Google crée toujours un compte **client**
   (jamais commerçant). Les comptes Google n'ont pas de mot de passe local ; le formulaire
   classique les invite à utiliser le bouton Google. Retirer l'URI de redirection de
   Google Cloud pour désactiver l'accès.

### Notifications e-mail, suivi et maintenance (optionnels)

Les notifications in-app (cloche) fonctionnent sans configuration. Les e-mails ne sont
envoyés que si `SMTP_HOST` **et** `SMTP_FROM` sont renseignés dans `.env` ; sinon aucune
connexion SMTP n'est tentée et l'application continue normalement. L'envoi est effectué en
arrière-plan et un échec SMTP n'annule jamais une demande ou un changement de statut.

```dotenv
# Exemple SMTP (port 587 avec STARTTLS)
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USERNAME=utilisateur
SMTP_PASSWORD=mot-de-passe
SMTP_FROM=devis@example.com
SMTP_STARTTLS=true
SMTP_SSL=false

# URL publique utilisée dans les liens des e-mails et du suivi
FRONTEND_URL=https://forma3d.example.com

# Jeton de suivi invité (jours), anti-spam et purge des fichiers orphelins
ORDER_TRACK_EXPIRE_DAYS=30
ORDER_RATE_LIMIT=10
ORDER_RATE_WINDOW_SECONDS=600
UPLOAD_RATE_LIMIT=30
UPLOAD_RATE_WINDOW_SECONDS=600
PREVIEW_ORPHAN_GRACE_SECONDS=3600
MAINTENANCE_INTERVAL_SECONDS=21600

# Auto-inscription des comptes commerçants via /api/auth/register (0 = sur demande)
ALLOW_MERCHANT_SELF_REGISTER=0
```

- Un lien de suivi `mes-demandes.html?token=…` est signé (JWT `purpose=order-track`), expire
  après `ORDER_TRACK_EXPIRE_DAYS` jours et ne donne accès qu'au suivi, au statut, à la réponse
  du commerçant et au PDF de la demande concernée (jamais nom, e-mail ou message client).
- La limitation de débit est en mémoire, par IP et par processus : `ORDER_RATE_LIMIT` demandes
  sur `ORDER_RATE_WINDOW_SECONDS` secondes (et `UPLOAD_RATE_LIMIT` images sur
  `UPLOAD_RATE_WINDOW_SECONDS`), avec réponse `429` et en-tête `Retry-After`. Les compteurs
  des IP inactives sont purgés automatiquement.
- La purge supprime les aperçus `*.webp`, images importées et images prédéfinies non référencés
  en base et plus vieux que `PREVIEW_ORPHAN_GRACE_SECONDS`. Elle s'exécute au démarrage puis
  toutes les `MAINTENANCE_INTERVAL_SECONDS` secondes.

---

## Utiliser ses propres modèles 3D

Le point clé : **le nom des matériaux dans le fichier `.glb` sert d'identifiant** pour les
surfaces personnalisables.

1. **Dans Blender**, créez votre produit et donnez un nom explicite à chaque matériau
   (panneau *Material Properties* → champ *Name*), par exemple `Corps`, `Plaque`, `Bouton`.
   Le nom peut contenir des accents, il sera conservé tel quel.
2. **Pour toute surface devant recevoir une image client**, deux approches :
   - **Projection automatique** (par défaut) : Forma3D projette l'image à plat sur la surface
     selon son orientation dominante (dessus, face ou côté), sans UV particulières. Idéal pour
     les surfaces planes.
   - **Dôme (dessus bombé)** : projette l'image depuis le sommet sur les côtés en suivant le
     profil du dôme, pour limiter l'étirement des côtés sur une souris ou un objet arrondi.
   - **UV du modèle** : dépliez les UV de la géométrie concernée (*Edit Mode* → `U` →
     *Smart UV Project* ou dépliage manuel), puis choisissez « UV du modèle » dans le
     dashboard. Recommandé pour les surfaces courbes complexes ou les logos à positionner
     précisément.
   Le maillage peut partager un matériau nommé : tous les maillages qui l'utilisent recevront
   la personnalisation.
3. **Exporter** : *File → Export → glTF 2.0* au format **glTF Binary (`.glb`)**.
   - Décochez *Compression* (Draco) : le chargeur CDN standard ne charge pas Draco.
   - Les textures déjà intégrées au modèle sont conservées telles quelles.
   - Échelle conseillée : n'importe laquelle, le configurateur recadre et cadonne
     automatiquement le modèle (hauteur max ~2,1 unités à l'écran).
4. **Dans Forma3D** (espace commerçant) :
   - créez le produit, importez le `.glb` ;
   - les matériaux détectés s'affichent avec les maillages associés ;
   - cochez *Rendre personnalisable*, choisissez le type (Couleur / Finition / Image client),
     définissez les options et leurs suppléments de prix ; pour une surface image, choisissez
     la projection, ajoutez éventuellement des **images prédéfinies** (fichier + libellé) et, si
     vous le souhaitez, « Proposer aussi des couleurs » (le client choisira alors une couleur
     OU une image), puis enregistrez ;
   - publiez le produit : il apparaît dans le catalogue.

Pour générer un fichier d'exemple sans Blender :

```powershell
.\.venv\Scripts\python.exe backend\scripts\make_sample_glb.py sample_product.glb
```

---

## Parcours d'utilisation

1. **Commerçant** — crée un compte « Commerçant », crée un produit, importe son `.glb`,
   configure les surfaces, publie.
2. **Client** — ouvre le produit dans le catalogue, choisit couleurs / finitions ; sur une
   surface image, il clique sur *Importer une image* (placée en *Remplir* avec une rotation de
   -90° par défaut, puis ajustée librement : glisser dans l'aperçu, molette ou curseurs pour le
   zoom, déplacement et rotation, miroir, *Ajuster* / *Remplir* / *Réinitialiser*) ou choisit
   une image dans la galerie proposée par le commerçant. S'il clique ensuite sur une couleur de
   cette surface, son image est conservée en mémoire : un clic sur *Réappliquer* la remet. Son
   brouillon est sauvegardé automatiquement dans le navigateur.
3. **Partage** — bouton *Partager* : un lien `?id=…&share=…` est copié ; toute personne qui
   l'ouvre retrouve la configuration exacte (image comprise).
4. **Devis** — bouton *Demander un devis* : nom, e-mail, quantité, message ; la demande
   arrive dans l'espace du commerçant avec l'aperçu 3D et génère une notification in-app
   (et un e-mail si SMTP est configuré). Le commerçant peut filtrer/rechercher les demandes,
   changer leur statut, saisir une réponse visible par le client, télécharger le devis en PDF
   ou exporter la liste filtrée en CSV.
5. **Suivi client** — un client connecté retrouve ses demandes dans « Mes demandes » ; un
   visiteur reçoit un lien de suivi signé (valable 30 jours par défaut) après l'envoi. Il y
   voit le statut, la réponse du commerçant, l'aperçu et peut télécharger le devis PDF.
   L'e-mail du client n'est jamais affiché publiquement et aucun e-mail n'est envoyé sans
   configuration SMTP.

---

## API (résumé)

Toutes les routes sont préfixées par `/api` (documentation complète sur `/api/docs`).

| Méthode | Route | Accès | Rôle |
| --- | --- | --- | --- |
| POST | `/auth/register`, `/auth/login` | public | Inscription / connexion → jeton JWT (`role=merchant` refusé en `403` si `ALLOW_MERCHANT_SELF_REGISTER=0`) |
| GET | `/auth/me` | connecté | Profil courant |
| GET | `/auth/providers` | public | Fournisseurs disponibles (`{"google": true/false}`) |
| GET | `/auth/google/login` | public | Redirige vers Google (flux Authorization Code) |
| GET | `/auth/google/callback` | public | Retour Google → crée/lie le compte client et redirige vers le frontend |
| GET | `/products`, `/products/{id}` | public | Catalogue publié / détail + surfaces |
| GET | `/products/mine` | commerçant | Ses produits (brouillons inclus) |
| POST / PATCH / DELETE | `/products`, `/products/{id}` | commerçant (propriétaire) | CRUD + publication |
| POST | `/products/{id}/model` | commerçant | Upload `.glb`, détection des matériaux |
| GET | `/products/{id}/materials` | commerçant | Matériaux détectés + surfaces configurées |
| PUT | `/products/{id}/customization` | commerçant | Définition des surfaces et options |
| GET | `/products/{id}/presets` | public (produit publié) ou propriétaire | Images prédéfinies actives du produit (avec `slot.preset_images` par matériau dans le détail produit) |
| POST | `/products/{id}/presets` | commerçant propriétaire | Ajoute une image prédéfinie (`material_name`, `label`, fichier image ; matériau présent dans le modèle `.glb`) |
| DELETE | `/products/{id}/presets/{preset_id}` | commerçant propriétaire | Supprime logiquement une image prédéfinie (les partages existants continuent de l'afficher) |
| POST | `/uploads/texture` | public (produit publié) ou propriétaire | Upload image client (PNG/JPEG/WebP), rate limit par IP |
| GET | `/uploads/textures/{fichier}` | public | Sert l'image importée |
| GET | `/uploads/presets/{fichier}` | public | Sert une image prédéfinie |
| GET | `/uploads/previews/{fichier}` | public | Sert l'aperçu 3D joint à un devis |
| GET | `/models/{fichier}` | public | Sert le modèle GLB |
| POST | `/configurations` | public (client optionnel) | Calcule le prix serveur et crée un lien de partage |
| GET | `/configurations/{share_code}` | public (produit publié) ou propriétaire | Restaure une configuration partagée (`404` si le produit est dépublié pour un autre visiteur) |
| POST | `/orders` | public (client optionnel) | Demande de devis depuis une configuration : aperçu 3D, honeypot, rate limit, notification commerçant, e-mail éventuel et `tracking_token` signé |
| GET | `/orders?status=&q=` | commerçant | Demandes reçues sur ses produits, filtres statut et recherche (client, e-mail, produit, numéro) |
| GET | `/orders/pending-count` | commerçant | Nombre total de demandes en attente sur ses produits (indépendant des filtres) |
| GET | `/orders/export.csv?status=&q=` | commerçant | Export CSV UTF-8 (BOM, `;`, protection des formules) des demandes filtrées |
| GET | `/orders/mine` | connecté | Demandes envoyées par le client |
| GET | `/orders/track/{token}` | public (jeton signé) | Suivi public minimal : statut, réponse, aperçu, PDF, sans données personnelles client |
| GET | `/orders/track/{token}/pdf` | public (jeton signé) | Téléchargement du devis PDF via le lien de suivi |
| GET | `/orders/{id}/pdf` | commerçant propriétaire ou client propriétaire | Téléchargement du devis PDF (`devis-F3D-{id}.pdf`) |
| PATCH | `/orders/{id}/status` | commerçant propriétaire | `status` et/ou `merchant_reply` ; notification et e-mail uniquement en cas de changement réel |
| GET | `/notifications` | connecté | Liste des 30 dernières notifications et compteur de non-lus |
| PATCH | `/notifications/{id}/read` | connecté (destinataire) | Marque une notification comme lue |
| POST | `/notifications/read-all` | connecté | Marque toutes ses notifications comme lues |

---

## Tests

```powershell
.\.venv\Scripts\python.exe -m pytest backend\tests -q
```

Les tests utilisent une base temporaire (`FORMA_DATA_DIR`) et des variables d'environnement
déterministes (SMTP désactivé, rate limit élevé, URLs de test). Ils couvrent : authentification
et rôles, création produit, upload GLB (valide / invalide), détection des matériaux,
validation de la personnalisation, upload d'image (format, mauvais slot), calcul de prix
serveur, configuration partagée (dont le placement d'image normalisé et borné côté serveur),
aperçu 3D des devis (validation, conversion WebP, service et suppression avec le produit),
devis, statuts et suppression en cascade, notifications in-app et isolation entre comptes,
suivi public par jeton signé (expiration et absence de données personnelles), réponse
commerçant, PDF (accès et contenu), filtres/recherche et export CSV (BOM, séparateur,
neutralisation des formules), honeypot, rate limit (fenêtre et `429`), purge des aperçus
orphelins, e-mails simulés et livraison SMTP mockée. La connexion Google est testée sans appel
réel (échange de code et userinfo simulés) : création de compte, liaison à un compte client
existant, refus d'un compte commerçant, e-mail non vérifié, state invalide et configuration
absente. Sont aussi couverts : compteur global des demandes en attente, partage d'un produit
dépublié (`404` sauf propriétaire), libellé par défaut tronqué des images prédéfinies, upload
d'image (droits brouillon/propriétaire, fichier tronqué, rate limit dédié, purge des fichiers
orphelins), conversion de fuseau des dates PDF, purge des compteurs de rate limit et refus
d'auto-inscription commerçant lorsque le drapeau est désactivé. Les images prédéfinies sont couvertes de bout en bout : droits (public, client,
autre commerçant), validation (matériau du modèle, contenu d'image, taille du libellé),
galerie publique et propriétaire, configuration avec `preset_image_id` (prix, URL, libellé,
projection, placement), conservation après réenregistrement de la personnalisation, refus
d'un preset d'un autre produit ou d'une autre surface, suppression logique, accès à l'ancienne
URL et nettoyage des fichiers avec le produit.

---

## Sécurité et choix techniques

- **Mots de passe** : `hashlib.scrypt` (n=2¹⁴, r=8, p=1), sel aléatoire, comparaison à temps constant.
- **Jetons** : JWT HS256 avec expiration (`JWT_EXPIRE_MINUTES`), clé dans `.env`.
- **Connexion Google** : code d'autorisation échangé côté serveur (le jeton Google ne
  transite jamais par le navigateur), paramètre `state` signé en JWT (anti-CSRF, 10 min),
  e-mail Google vérifié exigé, liaison impossible si l'e-mail appartient à un commerçant
  ou à un autre compte Google. Les comptes Google portent un marqueur de mot de passe
  non utilisable (`!google-oauth`).
- **Uploads** : GLB validé par en-tête magique + chunk JSON (50 Mo max) ; images validées
  avec Pillow (format réel, dimensions, décodage complet, 5 Mo max), noms de fichiers UUID,
  stockage hors dossier statique et servis avec un `Content-Type` explicite. L'upload d'image
  client est limité en débit par IP, refusé sur un produit brouillon pour un visiteur non
  propriétaire, et le fichier est supprimé si l'enregistrement en base échoue. Les images
  prédéfinies ne peuvent être ajoutées ou supprimées que par le commerçant propriétaire du
  produit, pour un matériau réellement présent dans son modèle `.glb`.
- **Comptes commerçants** : `POST /auth/register` refuse `role="merchant"` par défaut (`403`) ;
  l'auto-inscription n'est possible que si `ALLOW_MERCHANT_SELF_REGISTER=1` est explicitement
  activé (les tests l'activent pour leurs fixtures).
- **Prix** : jamais accepté depuis le client ; recalculé à partir des identifiants d'options,
  de textures et d'images prédéfinies vérifiés en base (appartenance au produit et à la surface).
- **Jetons de suivi** : JWT HS256 dédié (`purpose=order-track`) avec identifiant de commande et
  expiration ; un jeton d'accès utilisateur n'est pas accepté comme jeton de suivi. Les routes
  PDF authentifiées vérifient la propriété (commerçant du produit ou client de la demande).
- **Anti-spam** : honeypot `website` rejeté en `400`, limitation de débit par IP en mémoire
  (`429` + `Retry-After`). L'export CSV neutralise les cellules commençant par `=`, `+`, `-`,
  `@`, tabulation ou retour chariot.
- **E-mails** : envoi en tâche de fond (`BackgroundTasks`), timeouts SMTP, erreurs journalisées
  sans fuite de contenu sensible ni échec de la requête ; aucun envoi si `SMTP_HOST` ou
  `SMTP_FROM` est vide.
- **Fichiers** : les aperçus, images importées et images prédéfinies orphelins sont purgés
  périodiquement (nom UUID strict, âge minimal, références vérifiées en base) et les fichiers
  liés à un produit supprimé sont nettoyés. Les dates du PDF sont converties de l'UTC vers le
  fuseau horaire local du serveur, comme dans l'interface.
- **Frontend** : contenu inséré via `textContent` ou échappement HTML systématique ; la page de
  suivi client n'expose jamais les coordonnées client.
- **Parsing GLB sans dépendance** : lecture directe du conteneur binaire glTF 2.0
  (en-tête 12 octets + chunks JSON/BIN), suffisant pour lister matériaux et maillages.
- **Brouillon local** : stocké uniquement dans le navigateur du client (`localStorage`,
  clé `forma3d_draft_v1:<id_produit>`), sans contenu d'image ni jeton ; un lien de partage
  reste prioritaire et le serveur revalide chaque référence à l'enregistrement.

## Limites connues et perspectives

- Une seule image par surface ; couleur et image sont exclusives sur une même surface (côté
  client, l'image est mémorisée lors d'un passage temporaire à une couleur et réapplicable en
  un clic, mais la configuration enregistrée ne contient que le choix actif).
- Les images prédéfinies supprimées restent servies pour les anciens partages qui les
  référencent ; elles ne sont plus proposées ni acceptées dans les nouvelles configurations.
  Un fichier d'image prédéfinie n'est effacé du disque qu'à la suppression du produit.
- Les PNG/WebP transparents sont acceptés : les zones transparentes prennent la couleur de base
  du matériau (et non un fond noir ou blanc). Les fichiers sont conservés tels quels côté serveur.
- Le placement de l'image (zoom 0,5–6×, déplacement, rotation, miroir) est enregistré avec la
  configuration partagée et validé côté serveur. L'image est projetée à échelle uniforme, sans
  étirement : à l'import elle est cadrée en « Remplir » avec une rotation de -90° ; « Ajuster »
  affiche l'image entière centrée dans son orientation courante (zoom 100 % maximum), « Remplir »
  la met à l'échelle pour couvrir la surface ; au-delà de ses bords, la texture est étirée
  (ClampToEdge).
- La projection « Dôme » est une approximation azimutale calée sur la boîte englobante du
  matériau ; elle réduit l'étirement sur les côtés d'un dessus bombé mais ne déplie pas
  parfaitement une surface complexe. Pour un rendu de précision, utiliser « UV du modèle ».
- La projection automatique privilégie les surfaces planes ; pour un dessus bombé, utilisez
  « Dôme » ; pour une surface courbe complexe, utilisez « UV du modèle » avec des UV adaptées.
- Modifier la personnalisation d'un produit recrée les surfaces : les anciennes
  configurations partagées restent consultables (elles conservent leurs libellés et images),
  mais une image liée à une surface supprimée ne peut plus être ré-enregistrée telle quelle.
- Les configurations historiques ne sont pas supprimées lors d'un changement de prix
  (le prix du devis reste celui accepté au moment de la demande).
- Chaque demande de devis peut joindre un aperçu WebP du rendu 3D (960×640), validé et
  ré-encodé côté serveur ; il est servi par une URL à identifiant aléatoire, supprimé avec le
  produit et purgé s'il devient orphelin.
- Les notifications in-app sont actualisées à l'ouverture, au retour sur l'onglet et toutes
  les 60 secondes ; la limitation de débit est locale au processus (à adapter avec un stockage
  partagé en cas de déploiement multi-instances). Les devis PDF sont régénérés à la demande
  et ne sont pas archivés sur disque.
- Perspectives : paiement en ligne, gestion multi-images, notifications en temps réel
  (WebSocket/SSE), modèle de devis avec remises/TVA, stockage distribué du rate limit.
