# Forma3D — Configurateur 3D pour commerçants

Projet de licence : application web permettant à des commerçants / industriels de publier
leurs produits en 3D et à leurs clients de les **personnaliser en temps réel** (couleurs,
finitions, **image importée par le client** appliquée sur une surface), de **partager** une
configuration par lien et d'envoyer une **demande de devis**.

- **Backend** : Python — FastAPI, SQLite (bibliothèque standard `sqlite3`), PyJWT, Pillow
- **Frontend** : HTML / CSS / JavaScript vanilla + **Three.js** (CDN via importmap)
- **UI** : français, thème sombre, responsive

---

## Fonctionnalités

| Domaine | Détails |
| --- | --- |
| Comptes & rôles | Inscription / connexion (JWT), rôles `commerçant` et `client`. Mots de passe hachés avec `hashlib.scrypt`. |
| Connexion Google | Bouton « Continuer avec Google » (OAuth 2.0 côté serveur) réservé aux comptes **clients** : création automatique du compte ou liaison avec un compte client existant de même e-mail. Un compte commerçant ne peut pas se connecter via Google. |
| Produits | CRUD côté commerçant, brouillon / publié, prix de base, catégorie, description. Catalogue public avec recherche. |
| Modèle 3D | Import de fichiers `.glb` (50 Mo max). Les **matériaux nommés** du fichier sont détectés automatiquement par un parseur GLB maison (`backend/app/glb.py`). |
| Surfaces personnalisables | Pour chaque matériau, le commerçant choisit : **Couleur** (palette + supplément de prix par teinte), **Finition** (mat, satin, brillant, métallique, brossé) ou **Image client** (le visiteur importe son image, appliquée en texture sur la surface, avec supplément éventuel ; des couleurs peuvent aussi être proposées en complément, l'image recouvrant alors la teinte choisie). |
| Configurateur 3D | Scène Three.js (éclairage studio `RoomEnvironment`, ombres, `OrbitControls`), application live des matériaux, prix recalculé en direct. |
| Image client | Upload public PNG / JPEG / WebP (5 Mo, 4096 px max, vérification du contenu avec Pillow), aperçu dans le panneau et application immédiate sur le modèle. |
| Partage | Sauvegarde d'une configuration et génération d'un lien `configurator.html?id=…&share=…` qui restaure la configuration (y compris l'image). |
| Devis / commandes | Formulaire de demande de devis (nom, e-mail, quantité, message). Le commerçant suit les demandes dans son espace et change leur statut (en attente, acceptée, refusée, terminée). |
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
│   │   ├── schemas.py           # modèles Pydantic
│   │   └── routers/
│   │       ├── auth.py          # /api/auth/*
│   │       ├── products.py      # /api/products/* (CRUD, upload .glb, personnalisation)
│   │       ├── uploads.py       # /api/uploads/texture, /api/models/…, /api/uploads/textures/…
│   │       ├── configurations.py# /api/configurations/*
│   │       └── orders.py        # /api/orders/*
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
│   ├── dashboard.html           # espace commerçant
│   ├── css/style.css
│   └── js/
│       ├── api.js               # wrapper fetch + jeton JWT
│       ├── layout.js            # entête, toasts, formatage, garde d'accès
│       ├── auth.js              # formulaires connexion / inscription
│       ├── catalog.js           # catalogue + recherche
│       ├── dashboard.js         # produits, upload GLB, éditeur de surfaces, devis
│       ├── viewer.js            # scène Three.js (chargement GLB, matériaux, image)
│       └── configurator.js      # logique du configurateur (prix, partage, devis)
├── .env.example
├── .gitignore
└── README.md
```

Les données locales (base `app.db`, modèles et images importés) sont créées dans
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

---

## Utiliser ses propres modèles 3D

Le point clé : **le nom des matériaux dans le fichier `.glb` sert d'identifiant** pour les
surfaces personnalisables.

1. **Dans Blender**, créez votre produit et donnez un nom explicite à chaque matériau
   (panneau *Material Properties* → champ *Name*), par exemple `Corps`, `Plaque`, `Bouton`.
   Le nom peut contenir des accents, il sera conservé tel quel.
2. **Pour toute surface devant recevoir une image client**, dépliez les UV de la géométrie
   concernée (*Edit Mode* → `U` → *Smart UV Project* ou dépliage manuel). Sans UV correctes,
   la texture ne s'appliquera pas correctement. Le maillage peut partager un matériau
   nommé : tous les maillages qui l'utilisent recevront la personnalisation.
3. **Exporter** : *File → Export → glTF 2.0* au format **glTF Binary (`.glb`)**.
   - Décochez *Compression* (Draco) : le chargeur CDN standard ne charge pas Draco.
   - Les textures déjà intégrées au modèle sont conservées telles quelles.
   - Échelle conseillée : n'importe laquelle, le configurateur recadre et cadonne
     automatiquement le modèle (hauteur max ~2,1 unités à l'écran).
4. **Dans Forma3D** (espace commerçant) :
   - créez le produit, importez le `.glb` ;
   - les matériaux détectés s'affichent avec les maillages associés ;
   - cochez *Rendre personnalisable*, choisissez le type (Couleur / Finition / Image client —
     avec l'option « Proposer aussi des couleurs » pour cumuler teinte et image),
     définissez les options et leurs suppléments de prix, enregistrez ;
   - publiez le produit : il apparaît dans le catalogue.

Pour générer un fichier d'exemple sans Blender :

```powershell
.\.venv\Scripts\python.exe backend\scripts\make_sample_glb.py sample_product.glb
```

---

## Parcours d'utilisation

1. **Commerçant** — crée un compte « Commerçant », crée un produit, importe son `.glb`,
   configure les surfaces, publie.
2. **Client** — ouvre le produit dans le catalogue, choisit couleurs / finitions, clique sur
   *Importer une image* sur une surface image, voit le résultat en 3D et le prix se mettre à
   jour.
3. **Partage** — bouton *Partager* : un lien `?id=…&share=…` est copié ; toute personne qui
   l'ouvre retrouve la configuration exacte (image comprise).
4. **Devis** — bouton *Demander un devis* : nom, e-mail, quantité, message ; la demande
   arrive dans l'espace du commerçant qui peut changer son statut. L'e-mail du client n'est
   jamais affiché publiquement.

---

## API (résumé)

Toutes les routes sont préfixées par `/api` (documentation complète sur `/api/docs`).

| Méthode | Route | Accès | Rôle |
| --- | --- | --- | --- |
| POST | `/auth/register`, `/auth/login` | public | Inscription / connexion → jeton JWT |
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
| POST | `/uploads/texture` | public | Upload image client (PNG/JPEG/WebP) |
| GET | `/uploads/textures/{fichier}` | public | Sert l'image importée |
| GET | `/models/{fichier}` | public | Sert le modèle GLB |
| POST | `/configurations` | public (client optionnel) | Calcule le prix serveur et crée un lien de partage |
| GET | `/configurations/{share_code}` | public | Restaure une configuration partagée |
| POST | `/orders` | public (client optionnel) | Demande de devis depuis une configuration |
| GET | `/orders` | commerçant | Demandes reçues sur ses produits |
| GET | `/orders/mine` | connecté | Demandes envoyées par le client |
| PATCH | `/orders/{id}/status` | commerçant (propriétaire) | `pending` / `accepted` / `refused` / `completed` |

---

## Tests

```powershell
.\.venv\Scripts\python.exe -m pytest backend\tests -q
```

Les tests utilisent une base temporaire (`FORMA_DATA_DIR`) et couvrent : authentification
et rôles, création produit, upload GLB (valide / invalide), détection des matériaux,
validation de la personnalisation, upload d'image (format, mauvais slot), calcul de prix
serveur, configuration partagée, devis, statuts et suppression en cascade. La connexion
Google est testée sans appel réseau réel (échange de code et userinfo simulés) : création
de compte, liaison à un compte client existant, refus d'un compte commerçant, e-mail non
vérifié, state invalide et configuration absente.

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
  avec Pillow (format réel, dimensions, 5 Mo max), noms de fichiers UUID, stockage hors
  dossier statique et servis avec un `Content-Type` explicite.
- **Prix** : jamais accepté depuis le client ; recalculé à partir des identifiants d'options
  et de textures vérifiés en base (appartenance au produit et à la surface).
- **Frontend** : contenu inséré via `textContent` ou échappement HTML systématique.
- **Parsing GLB sans dépendance** : lecture directe du conteneur binaire glTF 2.0
  (en-tête 12 octets + chunks JSON/BIN), suffisant pour lister matériaux et maillages.

## Limites connues et perspectives

- Une seule image par surface ; les UV sont celles définies par l'artisan dans son modèle.
- Modifier la personnalisation d'un produit recrée les surfaces : les anciennes
  configurations partagées restent consultables (elles conservent leurs libellés et images),
  mais une image liée à une surface supprimée ne peut plus être ré-enregistrée telle quelle.
- Les configurations historiques ne sont pas supprimées lors d'un changement de prix
  (le prix du devis reste celui accepté au moment de la demande).
- Perspectives : notifications e-mail des devis, paiement en ligne, génération de visuels
  (captures) par produit, export PDF des devis, gestion multi-images, suppression des
  fichiers orphelins.
