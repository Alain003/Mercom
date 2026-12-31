# Documentation complète de Forma3D

> **Version documentée** : état de travail sur la base du commit `35df853` (produits simples, miniatures 3D stockées, ergonomie et performance du dashboard, visionneuse du produit simple) complété par les **éléments 3D du modèle** et la **file d'import multiple**, décembre 2026.
> **Public** : auteur du projet (pour tout comprendre) et lecteur du rapport de licence (pour la rédaction).
> **Périmètre** : l'application telle qu'elle existe réellement dans le code. Les idées non implémentées sont regroupées dans la section 13 (limites et perspectives) et ne sont jamais présentées comme des fonctionnalités existantes.

## Comment lire ce document

- Pour **découvrir le projet** : sections 1, 2, 3 puis 10 (scénarios de bout en bout).
- Pour **comprendre le code** : sections 4 (base de données), 5 (backend), 6 (frontend), 7 (règles métier).
- Pour **rédiger le rapport** : section 14 (plan de mémoire suggéré, tableau exigences → implémentation → tests, glossaire, questions de jury).
- Pour **lancer, tester, déployer** : sections 11 et 12.

Deux types de contenus cohabitent dans ce fichier :

1. Des **explications pédagogiques** : un concept est d'abord défini simplement (« qu'est-ce qu'un cookie `httpOnly` ? », « qu'est-ce qu'un webhook ? ») avant de montrer comment Forma3D l'utilise.
2. Des **références techniques exactes** : noms de fichiers, de tables, de routes, de fonctions, valeurs de configuration.

Les diagrammes sont écrits en **Mermaid** : ils s'affichent dans GitHub, GitLab, VS Code (extension Markdown) et beaucoup d'éditeurs Markdown. Pour un mémoire Word/PDF, ils peuvent être exportés en image (Mermaid Live Editor) ou redessinés.

## Fiche d'identité et chiffres clés

| Élément | Valeur |
| --- | --- |
| Nom | **Forma3D** — configurateur 3D pour commerçants |
| Nature | Projet de licence : application web complète (API + interface) |
| Langue de l'interface | Français |
| Devise | **MGA** (ariary malgache, devise zéro-décimale) |
| Backend | Python 3.11+ (testé avec 3.14, CI sur 3.12), FastAPI, SQLite (`sqlite3`), PyJWT, Pillow, ReportLab, httpx, Redis, pywebpush |
| Frontend | HTML / CSS / JavaScript vanilla (ES Modules), Three.js r170 vendorisé, build Vite 7, tests Vitest |
| Temps réel | Server-Sent Events (SSE), mémoire locale ou Redis pub/sub |
| Paiement | Mode simulé (défaut) ou Stripe Checkout + webhooks signés |
| Notifications | In-app + SSE, e-mail SMTP optionnel, Web Push VAPID |
| Conteneurisation / CI | Dockerfile multi-stage, docker-compose (application + Redis), GitHub Actions (4 jobs) |
| Volume de code | 25 modules Python côté application (17 modules transverses + 8 routeurs), 19 modules JS, 10 pages HTML |
| API | 66 routes métier sous `/api` + `GET /api/health` |
| Base de données | 18 tables, 9 migrations versionnées (`schema_migrations`) |
| Tests | **72 tests pytest**, **48 tests Vitest**, **8 tests E2E Playwright** ; Ruff + ESLint |

---

## Sommaire

1. [Présentation du projet](#s1)
2. [Architecture générale](#s2)
3. [Stack technique expliquée](#s3)
4. [Modèle de données](#s4)
5. [Backend : modules et routes](#s5)
6. [Frontend : pages, modules et interactions](#s6)
7. [Fonctionnalités métier approfondies](#s7)
8. [Sécurité](#s8)
9. [Règles de calcul et machines à états](#s9)
10. [Scénarios de bout en bout](#s10)
11. [Tests et qualité](#s11)
12. [Configuration et déploiement](#s12)
13. [Limites connues, dette technique et perspectives](#s13)
14. [Annexes pour la rédaction](#s14)
15. [Index des fichiers](#s15)

---

<a id="s1"></a>
## 1. Présentation du projet

### 1.1 Contexte et problème résolu

Un commerçant ou un industriel qui vend des produits **personnalisables** (objets imprimés en 3D, boîtiers, enseignes, textiles techniques, etc.) a besoin de montrer à ses clients à quoi ressemblera le produit fini, de chiffrer le prix et de recueillir une **demande de devis** sans échanger dix e-mails.

Forma3D répond à ce besoin avec une application web unique :

- le **commerçant** publie ses produits, importe un modèle 3D `.glb`, choisit les surfaces personnalisables (couleur, finition, image), définit ses prix HT, sa TVA et son stock, gère ses images proposées ou sa galerie de médias, puis traite les demandes de devis ;
- le **client** (ou un visiteur sans compte) personnalise le produit en 3D en temps réel, superpose jusqu'à 4 calques d'images, partage sa configuration par lien, demande un devis avec un aperçu 3D, suit sa demande et paie un acompte ou le solde ;
- le **système** recalcule tous les prix côté serveur (le client ne fixe jamais un montant), gère le stock de façon atomique, produit des PDF versionnés, envoie des notifications temps réel (SSE), des e-mails et des notifications push, et sait fonctionner en mode simulé (démonstration) ou connecté à Stripe.

L'application gère aussi un second type de produit, apparu à la dernière itération : le **produit simple** (`product_type = "simple"`), non personnalisable, présenté par une galerie d'images et de vidéos et commandable directement depuis une fiche produit.

### 1.2 Acteurs et rôles

| Acteur | Comment il est représenté | Ce qu'il peut faire |
| --- | --- | --- |
| **Visiteur anonyme** | Aucun compte, cookie de session absent | Consulter le catalogue et les fiches produits, personnaliser en 3D, uploader une image temporaire, enregistrer/partager une configuration, demander un devis (en laissant nom et e-mail), ouvrir un lien de suivi signé, payer via ce lien |
| **Client (`customer`)** | Compte `users.role = 'customer'` | Tout ce que fait le visiteur + retrouver ses demandes (`/orders/mine`), recevoir des notifications in-app/SSE/push/e-mail, payer depuis son espace, changer son mot de passe ; connexion via Google possible |
| **Commerçant (`merchant`)** | Compte `users.role = 'merchant'` | Gérer ses produits (CRUD, modèle `.glb`, surfaces, options, images prédéfinies, médias des produits simples), publier/dépublier, recevoir et traiter les demandes de devis (remise, acompte, réponse, statut, paiement, remboursement, PDF, CSV), voir ses notifications |
| **Stripe (externe)** | Service tiers, mode `PAYMENT_MODE=stripe` | Héberge la page de paiement Checkout, envoie des webhooks signés à `/api/payments/stripe/webhook`, exécute les remboursements demandés par le serveur |
| **Google (externe)** | OAuth 2.0, optionnel | Authentifie les comptes **clients** uniquement (les commerçants ne peuvent pas utiliser Google) |
| **Serveur SMTP (externe)** | Optionnel | Envoie les e-mails transactionnels (nouvelle demande, mise à jour, reçu de paiement, réinitialisation de mot de passe) |
| **Services Web Push (externes)** | Optionnel, via VAPID | Livrent les notifications push aux navigateurs abonnés (FCM, Mozilla autopush, etc.) |

Règles de rôle importantes :

- l'auto-inscription d'un **commerçant** est désactivée par défaut (`ALLOW_MERCHANT_SELF_REGISTER=0`) : l'API renvoie `403`. En pratique les comptes commerçants sont créés par `seed_demo.py` ou sur demande de l'administrateur (ou en passant la variable à `1`) ;
- l'interface `register.html` crée toujours un compte `customer` ;
- un compte commerçant ne peut pas être lié à Google (refus `merchant_account`).

### 1.3 Fonctionnalités par domaine

| Domaine | Fonctionnalités réellement implémentées |
| --- | --- |
| **Comptes** | Inscription, connexion, déconnexion, session JWT en cookie `httpOnly` ; mot de passe oublié par e-mail (jeton haché, usage unique, 30 min), réinitialisation, changement de mot de passe ; invalidation de toutes les sessions par `token_version` ; OAuth Google côté serveur pour les clients |
| **Produits 3D (`customizable`)** | CRUD commerçant, brouillon/publié, prix de base HT, TVA par produit (0–100 %), stock nullable (`NULL` = illimité), import `.glb` ≤ 50 Mo avec détection des matériaux nommés, surfaces personnalisables (couleur / finition / image), options avec supplément de prix, projection d'image configurable (`auto`, `uv`, `top`, `dome`, `front`, `side`), images prédéfinies par surface (upload, libellé, suppression logique), miniature 3D stockée côté serveur (générée à l'import du modèle ou à la publication, recapturable manuellement par le commerçant), galerie publique avec recherche ; éditeur de surfaces en accordéon avec palettes couleur/finition copier/coller, duplication d'options, sauvegardes sans rechargement et protection contre les réponses obsolètes ; **éléments 3D du modèle** (jusqu'à 12 par produit) : **pièces 3D** (variantes `.glb` ≤ 50 Mo, jusqu'à 24 options, libellé, supplément, option par défaut) et **textes 3D** (texte client borné à 60 caractères, taille / profondeur, couleurs avec supplément), ancrage à un nœud du modèle avec remplacement optionnel et transformation position / rotation / échelle |
| **File d'import multiple** | Côté dashboard, sélection multiple de médias de produit simple ou d'images prédéfinies : validation locale (format, taille, quota), envoi séquentiel avec progression, bilan des succès et échecs, sans rechargement de la page |
| **Produits simples (`simple`)** | Type choisi à la création et **immuable** ; jusqu'à 12 médias (images PNG/JPEG/WebP ≤ 5 Mo ou vidéos MP4/WebM ≤ 30 Mo) ; vignette choisie explicitement (premier média par défaut) ; publication refusée sans média ; suppression du dernier média ⇒ dépublication automatique ; fiche publique `produit.html` avec galerie, visionneuse plein écran, prix HT/TVA/TTC et quantité ; commande directe `POST /api/orders/simple` |
| **Configurateur 3D** | Scène Three.js (éclairage studio, ombres, `OrbitControls`), jusqu'à 4 calques d'images superposables par surface, prédéfinis ou importés, avec zoom, position, rotation, miroir, opacité, 8 modes de fusion, réorganisation, mode « Ajuster » / « Remplir » ; supplément image facturé une fois par surface ; **éléments 3D** : choix de la variante de pièce, saisie du texte 3D et de sa couleur, supplément intégré au prix ; annuler/rétablir ; brouillon `localStorage` ; export GLB (éléments 3D inclus) ; partage par lien (sélections d'éléments 3D incluses) |
| **Devis et commandes** | Formulaire nom/e-mail/quantité/message avec honeypot ; aperçu 3D WebP ; prix recalculés côté serveur (sous-total HT, remise en % ou montant, TVA, acompte, total TTC) ; remise/acompte modifiables par le commerçant tant qu'aucun paiement ; réponse et statut ; stock vérifié à la création et décrémenté atomiquement à l'acceptation ; jeton de suivi public signé (30 jours par défaut) |
| **Paiements** | Statuts `unpaid`, `deposit_paid`, `paid`, `refunded` ; mode **simulé** (référence `SIM-…`, aucun débit) ; mode **Stripe Checkout** (sessions acompte/solde, webhooks signés idempotents, réconciliation montant/devise, remboursement Stripe en cas de refus après paiement) ; paiement possible depuis l'espace client ou depuis le lien de suivi |
| **Documents** | Devis PDF ReportLab (aperçu, sélections, totaux, paiement, messages) ; archivage versionné sur disque avec hash SHA-256 et en-têtes `X-PDF-Version`, `X-PDF-SHA256`, `X-PDF-Archived` ; export CSV UTF-8 (séparateur `;`, protection anti-injection de formules) |
| **Notifications** | Cloche in-app + SSE (`/api/notifications/stream`) avec événement initial `sync`, événements `notification`, heartbeat et reconnexion ; repli polling 60 s ; e-mails SMTP optionnels ; Web Push VAPID (service worker, abonnements par utilisateur, envoi en tâche de fond, suppression des abonnements expirés 404/410) |
| **Exploitation** | Purge périodique des fichiers orphelins (aperçus, textures, presets, médias, miniatures, PDF) et des configurations anonymes sans commande ; rétention des archives PDF ; sauvegarde SQLite cohérente (`backup_db.py`) ; Redis optionnel (broker SSE, rate limits Lua, verrou de maintenance, migrations `BEGIN IMMEDIATE`) |
| **Déploiement** | Dockerfile multi-stage (build Vite + runtime Python non-root + healthcheck), `docker-compose.yml` (application + Redis + volumes), workflow GitHub Actions en 4 jobs |

### 1.4 Cycle de vie global d'une demande (résumé)

1. Le commerçant crée un produit, importe un modèle `.glb`, configure les surfaces et publie.
2. Le client ouvre le configurateur, choisit les options, importe éventuellement des images, obtient un prix en direct.
3. S'il le souhaite, il clique sur **Partager** : le serveur enregistre la configuration (`configurations`) et renvoie un code de partage.
4. Il clique sur **Demander un devis** : aperçu 3D + coordonnées ⇒ `POST /api/orders` crée la `configuration` si besoin puis la `order` (`pending`, `unpaid`), notifie le commerçant (in-app, SSE, push, e-mail) et renvoie un **jeton de suivi**.
5. Le commerçant ajuste remise/acompte, accepte (décrément atomique du stock), répond ; le client est notifié.
6. Le client paie un acompte ou le solde (simulé ou Stripe) ; le commerçant est notifié, le client reçoit un reçu par e-mail.
7. Le commerçant peut marquer la demande `completed`, la refuser (⇒ remboursement si déjà payée) ; un PDF versionné est téléchargeable à tout moment par les ayants droit.

Pour un produit simple, les étapes 2–4 sont remplacées par : fiche `produit.html` ⇒ `POST /api/orders/simple` (le serveur crée une configuration vide pour réutiliser le même modèle de données).

### 1.5 Ce que le projet démontre (utile pour le rapport)

- une **architecture web complète** sans framework frontend ni ORM : maîtrise des fondamentaux (HTTP, cookies, REST, SQL, JavaScript modules) ;
- une **logique métier riche** avec des invariants de sécurité (prix serveur, stock atomique, idempotence des paiements, validation des uploads) ;
- une **démarche qualité** : 128 tests automatisés (72 backend, 48 unitaires JS, 8 E2E), linters, intégration continue, conteneurisation ;
- une **conscience des limites** : l'application fonctionne en local/démo ou en petit déploiement mono-instance, et sait le dire (section 13).

---

<a id="s2"></a>
## 2. Architecture générale

### 2.1 Vue de contexte

```mermaid
flowchart LR
    Visiteur["Visiteur / Client"] -->|"HTTPS (navigateur)"| App["Forma3D<br/>Frontend statique + API FastAPI"]
    Commercant["Commerçant"] -->|"HTTPS (navigateur)"| App
    App -->|"SQL + fichiers"| Data[("SQLite app.db<br/>+ dossier DATA_DIR")]
    App -.->|"optionnel : REDIS_URL"| Redis[("Redis<br/>SSE pub/sub, rate limits, verrou")]
    App -.->|"optionnel : SMTP"| SMTP["Serveur SMTP"]
    App -.->|"OAuth 2.0"| Google["Google Identity"]
    App -.->|"API REST + webhooks"| Stripe["Stripe Checkout"]
    App -.->|"Web Push VAPID"| PushSvc["Services push des navigateurs"]
```

**À retenir** : Forma3D est un **monolithe modulaire**. Un seul processus Python sert l'API et les fichiers statiques du frontend. SQLite et le dossier de données sont les seules dépendances obligatoires ; Redis, SMTP, Google, Stripe et Web Push sont **optionnels** et activables par configuration. C'est un choix assumé de simplicité pour un projet de licence : une seule commande lance tout, sans infrastructure lourde.

### 2.2 Vue des conteneurs

```mermaid
flowchart TB
    subgraph Navigateur["Navigateur"]
        Pages["10 pages HTML<br/>catalogue, configurateur, dashboard..."]
        Modules["19 modules JS ES<br/>api.js, layout.js, viewer.js..."]
        SW["Service Worker sw.js"]
        LS[("localStorage<br/>sessionStorage")]
    end

    subgraph Serveur["Processus Uvicorn / FastAPI"]
        MW["Middleware sécurité HTTP<br/>anti-CSRF + en-têtes"]
        Static["StaticFiles<br/>frontend/ ou frontend/dist"]
        Routers["8 routeurs API<br/>auth, products, orders..."]
        Services["Modules métier<br/>security, payments, push, emailer..."]
        Loop["Boucle asynchrone de maintenance"]
    end

    DB[("SQLite WAL<br/>DATA_DIR/app.db")]
    Files[("DATA_DIR/models<br/>textures, presets, previews<br/>media, thumbnails, pdfs")]
    Redis[("Redis optionnel")]
    Externes["Google, Stripe, SMTP,<br/>services Web Push"]

    Pages --> Modules
    Modules --> LS
    Modules -->|"fetch same-origin + cookie"| MW
    Modules -->|"EventSource SSE"| MW
    Modules --> SW
    SW -.-> Externes
    MW --> Static
    MW --> Routers
    Routers --> Services
    Services --> DB
    Services --> Files
    Services -.-> Redis
    Services -.-> Externes
    Loop --> DB
    Loop --> Files
```

### 2.3 Architecture interne du backend

Le backend suit une organisation en **trois couches** simple à expliquer dans un rapport :

1. **Couche transport / HTTP** (`backend/app/main.py` et `routers/*.py`) : création de l'application FastAPI, middleware de sécurité, montage des fichiers statiques, routes REST. Les routeurs valident les entrées (Pydantic + contrôles manuels) et délèguent la logique aux modules métier.
2. **Couche métier / services** (`security.py`, `payments.py`, `push.py`, `emailer.py`, `google_oauth.py`, `order_pdf.py`, `pdf_archive.py`, `events.py`, `rate_limit.py`, `maintenance.py`, `glb.py`, `model_slots.py`, `redis_client.py`) : règles transverses réutilisables et testables isolément.
3. **Couche données** (`database.py`, `config.py`) : connexion SQLite, schéma, migrations, chemins de stockage, lecture de `.env` et garde-fous de configuration de production.

```mermaid
flowchart LR
    HTTP["Requête HTTP"] --> MW["Middleware<br/>CSRF + en-têtes"] --> Router["Routeur<br/>validation Pydantic + auth"]
    Router --> Sec["security.py<br/>JWT, rôles, hachage"]
    Router --> Svc["Services métier<br/>payments, push, emailer, pdf..."]
    Router --> DBMod["database.get_db()"]
    Svc --> DBMod
    Svc --> Rate["rate_limit.py"] -.-> RedisC["redis_client.py<br/>Redis optionnel"]
    Svc --> Ev["events.broker<br/>SSE local ou Redis"]
    DBMod --> SQLite[("SQLite")]
    Svc --> Files[("Fichiers DATA_DIR")]
    Router -->|"BackgroundTasks"| BG["Après réponse :<br/>e-mails, push"]
    Ev -->|"broker.publish"| SSE["Flux SSE clients"]
```

Points structurants :

- **Pas d'ORM** : SQL écrit à la main avec des requêtes paramétrées (`?`), ce qui évite les injections SQL et rend le schéma explicite.
- **Dépendances FastAPI** : `get_current_user_optional`, `get_current_user`, `require_merchant` (dans `security.py`) protègent les routes ; le rôle est relu en base à chaque requête (le rôle contenu dans le JWT n'est pas la source de vérité).
- **Tâches d'arrière-plan** : `BackgroundTasks` de FastAPI pour les e-mails et la diffusion push, afin de ne pas bloquer la réponse HTTP.
- **Publication après commit** : les notifications SSE sont publiées après la sortie du bloc `with get_db()` (donc après le `commit()` SQLite), pour qu'un client qui recharge immédiatement voie la donnée.
- **Erreurs** : `HTTPException` avec messages français ; Pydantic renvoie `422` pour les schémas invalides.

### 2.4 Organisation du frontend

Le frontend est une **application multi-pages** (MPA) servie en statique :

- **10 pages HTML** : `index.html` (catalogue), `login.html`, `register.html`, `mot-de-passe-oublie.html`, `reinitialiser-mot-de-passe.html`, `compte.html`, `configurator.html`, `produit.html`, `mes-demandes.html`, `dashboard.html` ;
- **19 modules JavaScript ES** chargés dans un ordre constant : `api.js` → `notifications.js` → `layout.js` → module propre à la page ;
- **Three.js r170 vendorisé** dans `frontend/vendor/three/` (build + addons, dont `TextGeometry`, `FontLoader` et `GLTFExporter`) et police `frontend/assets/fonts/droid_sans_regular.typeface.json` pour le texte 3D, pour fonctionner **hors ligne** sans CDN ;
- **un build Vite** (`frontend/dist/`) qui regroupe les 10 pages, copie `public/sw.js` et retire les `importmap` de développement ; en développement, le serveur peut aussi servir directement `frontend/` (grâce aux `importmap` vers `vendor/three`).

```mermaid
flowchart LR
    subgraph Pages["Pages HTML (10)"]
        P1["index.html<br/>catalogue"]
        P2["configurator.html"]
        P3["produit.html"]
        P4["mes-demandes.html"]
        P5["dashboard.html"]
        P6["login / register / reset / compte"]
    end
    subgraph Communs["Modules communs"]
        API["api.js<br/>fetch + session + download"]
        LAY["layout.js<br/>header, toasts, formatage, garde d'accès"]
        NOT["notifications.js<br/>SSE, badge, Web Push"]
    end
    subgraph Metier["Modules métier"]
        CAT["catalog.js + thumbnail.js"]
        CFG["configurator.js + model-elements.js"]
        VIEW["viewer.js + blend-modes.js<br/>+ image-transform.js"]
        SIM["simple-product.js"]
        MYO["my-orders.js"]
        DASH["dashboard.js + upload-queue.js"]
        AUTH["auth.js / account.js"]
    end
    P1 --> CAT
    P1 --> Communs
    P2 --> CFG --> VIEW
    P3 --> SIM
    P4 --> MYO
    P5 --> DASH
    P6 --> AUTH
```

Voir la section 6 pour le détail de chaque page et module.

### 2.5 Stockage des données et des fichiers

Tout est stocké dans `DATA_DIR` (par défaut `backend/data/`, surchargeable par `FORMA_DATA_DIR`) :

| Chemin | Contenu | Nom des fichiers |
| --- | --- | --- |
| `app.db` | Base SQLite (mode WAL : fichiers `app.db-wal`, `app.db-shm` possibles) | — |
| `models/` | Modèles 3D `.glb` importés par les commerçants | `<uuid32>.glb` |
| `textures/` | Images importées par les clients pour une surface | `<uuid32>.{png,jpg,webp}` |
| `presets/` | Images prédéfinies ajoutées par le commerçant | `<uuid32>.{png,jpg,webp}` |
| `previews/` | Aperçus 3D des demandes de devis (WebP) | `<uuid32>.webp` |
| `media/` | Galerie des produits simples (images et vidéos) | `<uuid32>.{png,jpg,webp,mp4,webm}` |
| `thumbnails/` | Miniatures 3D des produits personnalisables | `<uuid32>.{png,webp}` |
| `pdfs/` | Archives PDF versionnées des devis | `order-<id>-v<version>.pdf` |
| `backups/` | Sauvegardes SQLite créées par `backup_db.py` | `app-AAAAMMJJ-HHMMSS-microsecondes.db` |
| `vapid_private_key.pem`, `vapid_public_key.txt` | Clés Web Push générées automatiquement en développement uniquement | — |

Règles de sécurité sur les fichiers :

- les noms sont **générés par le serveur** (UUID + extension imposée) ; les noms publics servis par `/api/models/{f}`, `/api/uploads/{textures|presets|media|thumbnails|previews}/{f}` sont validés par des expressions régulières strictes, ce qui empêche toute traversée de chemin (`../`) ;
- les fichiers ne sont **jamais** servis depuis un dossier statique générique : chaque type a sa route et son `Content-Type` explicite ;
- les images sont validées avec **Pillow** (format réel, dimensions ≤ 4096 px, décodage complet) ; les vidéos par leur **signature binaire** (`ftyp` pour MP4, `1A 45 DF A3` pour WebM) ; les variantes de pièces 3D (`.glb` ≤ 50 Mo) sont parsées par `glb.list_materials` avant écriture dans `models/` ;
- toute modification en base est accompagnée d'un nettoyage fichier en cas d'erreur (suppression du fichier écrit si l'insertion échoue), et la maintenance purge périodiquement les fichiers orphelins.

### 2.6 Cycle d'une requête HTTP

```mermaid
sequenceDiagram
    autonumber
    participant N as Navigateur (fetch)
    participant M as Middleware sécurité
    participant R as Routeur FastAPI
    participant D as get_db (SQLite)
    participant S as Service (fichier, Stripe...)
    participant B as BackgroundTasks
    N->>M: Requête /api/... (cookie éventuel)
    M->>M: Si méthode mutante + cookie : vérifie Origin / Sec-Fetch-Site
    M->>R: call_next
    R->>R: Validation Pydantic du corps/query
    R->>R: Dépendance auth (cookie → JWT → user relu en base)
    R->>D: SELECT / INSERT / UPDATE paramétrés
    D-->>R: Résultat (sqlite3.Row)
    R->>S: Opération métier éventuelle (fichier, PDF, Stripe)
    D->>D: commit() automatique en sortie de with get_db()
    R->>B: Ajoute e-mail / push / notification push
    R-->>M: Réponse JSON / fichier / flux SSE
    M->>M: Ajoute les en-têtes de sécurité
    M-->>N: Réponse HTTP
    B-->>N: Plus tard : e-mail, push (hors requête)
```

---

<a id="s3"></a>
## 3. Stack technique expliquée

| Technologie | Rôle dans Forma3D | Pourquoi ce choix | Alternative possible / limite |
| --- | --- | --- | --- |
| **Python 3.11+** | Langage du backend | Un seul langage côté serveur, riche en bibliothèques ; testé jusqu'à Python 3.14, CI sur 3.12 | — |
| **FastAPI** | Framework HTTP, routes, validation, injection de dépendances, docs OpenAPI automatiques (`/api/docs`) | Productivité, typage, async natif pour SSE et OAuth, excellente documentation | Flask/Django : plus verbeux ou plus lourds pour une API JSON |
| **Pydantic v2** (via FastAPI) | Schémas d'entrée (`schemas.py`), bornes de longueur/valeurs | Validation déclarative et messages d'erreur structurés | Validation manuelle : répétitive et source d'oublis |
| **Uvicorn** | Serveur ASGI | Standard FastAPI, `--reload` en dev, `--proxy-headers` en prod | Hypercorn ; limite : sans Redis, garder **un seul worker** |
| **SQLite (`sqlite3`, sans ORM)** | Base de données unique | Zéro installation, fichier unique facile à sauvegarder, adapté à un projet de licence ; requêtes SQL explicites | PostgreSQL pour de la forte concurrence multi-instances ; limite : un seul écrivain logique |
| **SQL — requêtes paramétrées** | Accès aux données dans les routeurs et services | Lisibilité, protection contre les injections SQL, pas de magie | ORM SQLAlchemy : moins de SQL manuel mais couche d'abstraction supplémentaire |
| **HTML5 / CSS3 / JavaScript vanilla (ES Modules)** | Interface complète (10 pages, 19 modules) | Aucune dépendance runtime, apprentissage des fondamentaux (DOM, fetch, EventSource, Canvas, WebGL), contrôle total | React/Vue auraient accéléré l'UI mais masqué le fonctionnement ; limite : fichiers `configurator.js` et `dashboard.js` volumineux |
| **Three.js r170** (vendorisé) | Scène 3D, chargement GLB, matériaux PBR, `OrbitControls`, `GLTFExporter`, `TextGeometry` / `FontLoader` | Standard du WebGL, addons prêts à l'emploi, fonctionne hors ligne sans CDN | Babylon.js ; limite : WebGL requis (message d'erreur explicite si absent) |
| **Vite 7** | Build de production (`frontend/dist`), serveur de développement, entrées multi-pages | Rapide, zéro configuration, copie `public/` (`sw.js`), alias `three` | esbuild seul ; Webpack : plus lourd |
| **Vitest 3** | Tests unitaires JS (`image-transform`, `blend-modes`, `thumbnail-defaults`, `customization-palette`, `model-elements`, `upload-queue`) | Même écosystème que Vite, environnement Node | Jest |
| **ESLint 10** | Analyse statique du JS | Détecte variables inutilisées, erreurs de syntaxe/globals | — |
| **Playwright** | 8 tests E2E navigateur (parcours complets) | API moderne, traces/captures en cas d'échec ; repli Edge (`E2E_CHANNEL=msedge`) | Cypress ; limite : Chromium/Edge nécessaire |
| **Redis (`redis` 8, optionnel)** | Broker SSE multi-instances (pub/sub), rate limiting atomique par script Lua, verrou de maintenance distribué | Permet de dépasser le mono-processus sans modifier le code métier ; repli mémoire automatique si indisponible | Sans Redis : mode mémoire mono-processus (suffisant en local) |
| **PyJWT 2** | Jetons de session (HS256), jetons de suivi de commande, `state` OAuth Google | Standard, compact, signé | Sessions serveur en base ; limite : un JWT reste valide jusqu'à expiration sauf incrément de `token_version` |
| **hashlib.scrypt** | Hachage des mots de passe (`n=2¹⁴, r=8, p=1`, sel 16 octets) | KDF résistant aux attaques GPU, dans la bibliothèque standard | bcrypt/argon2 ; scrypt est ici suffisant et testé |
| **Pillow 13** | Validation/décodage des images, conversion des aperçus 3D en WebP | Mature, gère PNG/JPEG/WebP | — |
| **ReportLab 5** | Génération des devis PDF | Génération programmatique sans navigateur, tableaux et images | WeasyPrint (HTML→PDF) ; limite : mise en page codée à la main |
| **httpx 0.29** | Client HTTP synchrone (Stripe) et asynchrone (Google OAuth) | API unifiée, timeouts, compatible TLS | `requests` ; limite : appels Stripe synchrones dans le worker |
| **pywebpush + py_vapid + cryptography** | Abonnements et envoi Web Push (VAPID) | Protocole standard, clés gérées localement ou via `.env` | Service tiers ; limite : nécessite HTTPS hors localhost |
| **python-multipart** | Parsing des formulaires multipart (uploads) | Requis par FastAPI pour `UploadFile`/`Form` | — |
| **Docker / docker-compose** | Image de production multi-stage, Redis + volumes persistants | Reproductibilité, build frontend + runtime Python, utilisateur non-root, healthcheck | Déploiement manuel ; limite : SQLite dans un volume unique à ne pas partager entre machines |
| **GitHub Actions** | CI : Ruff/pytest, syntaxe JS, ESLint/Vitest/build, E2E | Détecte les régressions avant fusion | — |

### 3.1 Choix d'architecture à retenir pour le rapport

- **Monolithe modulaire** plutôt que microservices : un seul déploiement, moins de latence et de complexité opérationnelle ; les services optionnels (Redis, Stripe, Google, SMTP) sont des intégrations externes, pas des services internes.
- **API REST JSON + SSE** plutôt que WebSocket : les besoins temps réel sont unidirectionnels (serveur → client pour les notifications) ; SSE passe par HTTP standard, se reconnecte automatiquement et reste simple derrière un reverse proxy (`X-Accel-Buffering: no`).
- **Frontend sans framework** : cohérent avec un objectif pédagogique de licence ; le prix à payer est une certaine verbosité (manipulation DOM par chaînes HTML) et deux fichiers JS monolithiques à refactorer plus tard.
- **SQLite sans ORM** : simplicité de déploiement et de sauvegarde, SQL visible et maîtrisé ; le prix est l'absence de pool de connexions et un écrivain unique.
- **Sécurité par défaut** : cookie `httpOnly`, vérification d'origine, prix calculés serveur, uploads validés, secrets uniquement en variables d'environnement, garde-fous bloquant le démarrage si la configuration de production est dangereuse.

---

<a id="s4"></a>
## 4. Modèle de données

### 4.1 Principes généraux

- **SGBD** : SQLite, base `app.db` dans `DATA_DIR`. À la connexion : `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `timeout=10` ; en initialisation : `PRAGMA journal_mode = WAL`.
- **Accès** : `database.connect()` + contexte `get_db()` (commit automatique si succès, rollback si exception, fermeture systématique). La connexion est créée par requête (pas de pool).
- **Types** : montants en `REAL` (flottants) arrondis à 2 décimales à chaque étape ; booléens en `INTEGER` 0/1 ; dates en `TEXT` au format UTC `YYYY-MM-DD HH:MM:SS` (`datetime('now')`) ; structures complexes (sélections d'une configuration) en JSON texte.
- **Clés** : `INTEGER PRIMARY KEY AUTOINCREMENT` ; relations avec `ON DELETE CASCADE` ou `SET NULL` ; index explicites sur les colonnes de jointure et de filtre.
- **Migrations** : le schéma de base est créé par `SCHEMA` (`CREATE TABLE IF NOT EXISTS`), puis 9 migrations idempotentes sont appliquées dans une transaction `BEGIN IMMEDIATE` et enregistrées dans `schema_migrations`. Cela permet de faire évoluer une base existante sans la recréer.
- **Pas de table d'audit** pour les paiements simulés : seule la dernière référence est conservée dans `orders.payment_reference` ; les paiements Stripe ont, eux, `payment_sessions` + `payment_events`.

### 4.2 Diagramme entité-association

```mermaid
erDiagram
    USERS ||--o{ PRODUCTS : "possede"
    USERS ||--o{ CONFIGURATIONS : "cree"
    USERS ||--o{ ORDERS : "passe"
    USERS ||--o{ NOTIFICATIONS : "recoit"
    USERS ||--o{ PUSH_SUBSCRIPTIONS : "abonne"
    USERS ||--o{ PASSWORD_RESET_TOKENS : "demande"
    PRODUCTS ||--o{ PRODUCT_MEDIA : "galerie simple"
    PRODUCTS ||--o{ CUSTOMIZATION_SLOTS : "surfaces 3D"
    PRODUCTS ||--o{ MODEL_SLOTS : "elements 3D"
    PRODUCTS ||--o{ TEXTURE_UPLOADS : "images client"
    PRODUCTS ||--o{ PRESET_IMAGES : "images proposees"
    PRODUCTS ||--o{ CONFIGURATIONS : "configurations"
    CUSTOMIZATION_SLOTS ||--o{ SLOT_OPTIONS : "options"
    MODEL_SLOTS ||--o{ MODEL_SLOT_OPTIONS : "options"
    CONFIGURATIONS ||--o{ ORDERS : "donne lieu a"
    ORDERS ||--o{ NOTIFICATIONS : "concerne"
    ORDERS ||--o{ ORDER_PDF_ARCHIVES : "versions PDF"
    ORDERS ||--o{ PAYMENT_SESSIONS : "sessions Stripe"
    ORDERS ||--o{ PAYMENT_EVENTS : "evenements webhook"

    USERS {
      int id PK
      string nom
      string email UK
      string role
      int token_version
    }
    PRODUCTS {
      int id PK
      int merchant_id FK
      string nom
      string product_type
      string thumbnail_filename
      real base_price
      real tva_rate
      int stock_quantity
      int is_published
    }
    CONFIGURATIONS {
      int id PK
      string share_code UK
      int product_id FK
      int user_id FK
      string selections_json
      real total_price
    }
    ORDERS {
      int id PK
      int configuration_id FK
      int customer_id FK
      string status
      string payment_status
      real total_price
      real amount_paid
    }
    PAYMENT_SESSIONS {
      int id PK
      int order_id FK
      string kind
      real amount
      string session_id UK
      string status
    }
    PRODUCT_MEDIA {
      int id PK
      int product_id FK
      string kind
      string filename
      int is_thumbnail
    }
```

Remarques sur les relations non évidentes :

- `orders.configuration_id` est **obligatoire** : même une commande de produit simple crée une `configuration` vide (`selections_json = '[]'`, `total_price = prix de base`). Cela unifie le traitement des devis, du PDF, du paiement et du suivi ;
- `texture_uploads.slot_id` est un simple entier **sans clé étrangère** (la suppression d'une surface ne supprime pas les images déjà envoyées ; elles restent référencées pour les configurations passées et purgées plus tard si orphelines) ;
- `payment_events.session_id` n'est pas une clé étrangère : un événement Stripe peut arriver pour une session inconnue et est alors marqué `ignored` ;
- `payment_events.order_id` est en `ON DELETE SET NULL` pour conserver l'historique d'événements même si la commande est supprimée (suppression en cascade d'un produit).

### 4.3 Détail des 18 tables

#### `users` — comptes

| Colonne | Type / contrainte | Rôle |
| --- | --- | --- |
| `id` | INTEGER PK AUTOINCREMENT | Identifiant |
| `nom` | TEXT NOT NULL | Nom affiché |
| `email` | TEXT NOT NULL UNIQUE | Identifiant de connexion (normalisé en minuscules par l'API) |
| `password_hash` | TEXT NOT NULL | Hash scrypt `scrypt$n$r$p$sel$hash` ou marqueur `!google-oauth` pour un compte Google |
| `role` | TEXT NOT NULL DEFAULT `'customer'` CHECK (`merchant`, `customer`) | Rôle |
| `google_sub` | TEXT (migration 1) | Identifiant Google (`sub`), index unique `idx_users_google_sub` |
| `token_version` | INTEGER NOT NULL DEFAULT 0 (migration 2) | Incrémenté à chaque changement/reset de mot de passe pour invalider les JWT existants |
| `created_at` | TEXT DEFAULT `datetime('now')` | Date de création |

#### `products` — produits

| Colonne | Type / contrainte | Rôle |
| --- | --- | --- |
| `id` | INTEGER PK | Identifiant |
| `merchant_id` | INTEGER NOT NULL FK `users(id)` ON DELETE CASCADE | Propriétaire commerçant |
| `nom`, `description`, `categorie` | TEXT | Nom (obligatoire), description (2000 car. max), catégorie (60 car. max) |
| `glb_filename` | TEXT | Nom du fichier modèle dans `models/` (produits personnalisables) |
| `thumbnail_filename` | TEXT NOT NULL DEFAULT `''` (migration 8) | Nom de la miniature dans `thumbnails/` (produits personnalisables) ; vide si aucune miniature stockée |
| `product_type` | TEXT NOT NULL DEFAULT `'customizable'` (migration 7) | `customizable` ou `simple`, **non modifiable après création** |
| `base_price` | REAL NOT NULL DEFAULT 0 | Prix de base HT |
| `is_published` | INTEGER NOT NULL DEFAULT 0 | 0 brouillon / 1 publié |
| `tva_rate` | REAL NOT NULL DEFAULT 0 (migration 3) | Taux de TVA 0–100 |
| `stock_quantity` | INTEGER (migration 3) | Stock ; `NULL` = illimité |
| `created_at` | TEXT | Date de création |

#### `product_media` — médias des produits simples (migration 7)

| Colonne | Type / contrainte | Rôle |
| --- | --- | --- |
| `id` | INTEGER PK | Identifiant |
| `product_id` | INTEGER NOT NULL FK `products(id)` ON DELETE CASCADE | Produit simple |
| `kind` | TEXT CHECK (`image`, `video`) | Type de média |
| `filename`, `original_name`, `content_type`, `size` | TEXT / INTEGER | Fichier stocké dans `media/` et métadonnées |
| `position` | INTEGER NOT NULL DEFAULT 0 | Ordre dans la galerie |
| `is_thumbnail` | INTEGER NOT NULL DEFAULT 0 | Vignette choisie ; index unique partiel `idx_product_media_thumbnail` garantissant **au plus une vignette par produit** |
| `created_at` | TEXT | Date d'ajout |

#### `customization_slots` — surfaces personnalisables (produits 3D)

| Colonne | Type / contrainte | Rôle |
| --- | --- | --- |
| `id` | INTEGER PK | Identifiant |
| `product_id` | INTEGER NOT NULL FK `products(id)` ON DELETE CASCADE | Produit |
| `material_name` | TEXT NOT NULL | Nom du matériau dans le `.glb` ; `UNIQUE(product_id, material_name)` |
| `label` | TEXT NOT NULL | Libellé affiché (« Corps », « Plaque »…) |
| `slot_type` | TEXT CHECK (`color`, `finish`, `image`) | Type de personnalisation |
| `default_value` | TEXT | Valeur par défaut (couleur hex ou finition) |
| `allow_image` | INTEGER NOT NULL DEFAULT 0 | 1 si une image est acceptée (dérivé de `slot_type = 'image'`) |
| `image_price_delta` | REAL NOT NULL DEFAULT 0 | Supplément image facturé **une fois** par surface |
| `image_projection` | TEXT NOT NULL DEFAULT `'auto'` (migration 1) | Projection : `auto`, `uv`, `top`, `dome`, `front`, `side` |
| `position` | INTEGER NOT NULL DEFAULT 0 | Ordre d'affichage |

#### `slot_options` — options de couleur/finition d'une surface

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `slot_id` | FK `customization_slots(id)` ON DELETE CASCADE |
| `label` | Libellé (« Rouge brique ») |
| `value` | Valeur (`#RRGGBB` pour une couleur ; `mat`, `satin`, `brillant`, `metallique`, `brose` pour une finition) |
| `price_delta` | Supplément de prix ≥ 0 |
| `is_default` | Option par défaut (une seule retenue par le serveur) |

#### `model_slots` — éléments 3D du modèle (migration 9)

| Colonne | Type / contrainte | Rôle |
| --- | --- | --- |
| `id` | INTEGER PK | Identifiant |
| `product_id` | INTEGER NOT NULL FK `products(id)` ON DELETE CASCADE | Produit personnalisable |
| `slot_type` | TEXT CHECK (`part`, `text`) | Pièce 3D (variantes GLB) ou texte 3D |
| `label` | TEXT NOT NULL | Libellé affiché au commerçant et au client (1–80 car.) |
| `anchor_name` | TEXT NOT NULL | Nœud du modèle `.glb` sur lequel l'élément est monté (doit exister dans le modèle) |
| `replace_node_name` | TEXT NOT NULL DEFAULT `''` | Nœud à masquer / remplacer (optionnel) |
| `transform_json` | TEXT NOT NULL | Transformation `{position, rotation, scale}` (rotation en degrés), bornée : position ±100, rotation ±360°, échelle 0,001–100 |
| `max_length` | INTEGER NOT NULL DEFAULT 12 | Longueur maximale du texte (1–60) |
| `text_size`, `text_depth` | REAL NOT NULL | Taille (0,05–2) et profondeur (0,005–0,5) de l'extrusion du texte |
| `position` | INTEGER NOT NULL DEFAULT 0 | Ordre d'affichage |
| `created_at`, `updated_at` | TEXT | Dates |

#### `model_slot_options` — variantes et couleurs des éléments 3D (migration 9)

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `slot_id` | FK `model_slots(id)` ON DELETE CASCADE |
| `label` | Libellé (« Rouge », « Grand logo ») |
| `value` | Couleur `#RRGGBB` pour un texte 3D ; vide pour une pièce |
| `glb_filename` | Nom du fichier variante dans `models/` (pièce 3D uniquement) |
| `original_name`, `size` | Nom d'origine (≤ 120 car.) et taille du fichier |
| `price_delta` | Supplément de prix ≥ 0 |
| `is_default` | Option par défaut (une seule active par élément, gérée par le serveur) |
| `is_active` | 1 actif / 0 supprimé logiquement (les configurations passées restent lisibles) |
| `position`, `created_at` | Ordre d'affichage et date d'ajout |

Les configurations partagent la même table `configurations` : les sélections d'éléments 3D (option, texte, couleur, transformation, supplément) sont résolues côté serveur et ajoutées à `selections_json` avec `slot_kind = "model"`.

#### `texture_uploads` — images client envoyées pour une surface

| Colonne | Rôle |
| --- | --- |
| `id` | PK — identifiant référencé par les calques de configuration (`texture_upload_id`) |
| `product_id` | FK `products(id)` ON DELETE CASCADE |
| `slot_id` | Identifiant de la surface (sans FK) |
| `filename`, `original_name`, `content_type`, `size`, `created_at` | Métadonnées du fichier dans `textures/` |

#### `preset_images` — images prédéfinies par le commerçant

| Colonne | Rôle |
| --- | --- |
| `id` | PK — référencé par `preset_image_id` dans les configurations |
| `product_id` | FK `products(id)` ON DELETE CASCADE |
| `material_name` | Surface cible (doit correspondre à un slot `image` du modèle) |
| `label`, `filename`, `original_name`, `content_type`, `size` | Libellé et fichier dans `presets/` |
| `is_active` | 1 actif / 0 supprimé logiquement (les anciens partages restent lisibles) |
| `created_at` | Date d'ajout |

#### `configurations` — configurations sauvegardées / partagées

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `share_code` | TEXT NOT NULL UNIQUE — code court aléatoire (`secrets.token_urlsafe(8)`) |
| `product_id` | FK `products(id)` ON DELETE CASCADE |
| `user_id` | FK `users(id)` ON DELETE SET NULL — auteur si connecté, sinon `NULL` (anonyme) |
| `nom` | Nom libre éventuel (0–120 car.) |
| `selections_json` | JSON des sélections normalisées côté serveur (options, calques, transformations, prix) |
| `total_price` | Prix unitaire HT recalculé par le serveur |
| `created_at` | Date de création |

#### `orders` — demandes de devis / commandes

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `configuration_id` | NOT NULL FK `configurations(id)` ON DELETE CASCADE |
| `customer_id` | FK `users(id)` ON DELETE SET NULL — client connecté au moment de la demande |
| `customer_name`, `customer_email` | Coordonnées saisies (obligatoires) |
| `quantity` | Quantité 1–1000 |
| `message` | Message du client (2000 car. max) |
| `unit_price` | Prix unitaire HT (celui de la configuration, ou `base_price` pour un produit simple) |
| `subtotal` | Sous-total HT = `unit_price × quantity` (arrondi 2 déc.) |
| `discount_type` | `''`, `'percent'` ou `'amount'` |
| `discount_value`, `discount_amount` | Valeur demandée et montant calculé |
| `tva_rate`, `tva_amount` | Taux (recopié du produit à la création) et montant de TVA |
| `total_price` | Total TTC après remise et TVA |
| `deposit_percent`, `deposit_amount` | Acompte demandé (%) et montant calculé sur le TTC |
| `payment_status` | `unpaid`, `deposit_paid`, `paid`, `refunded` |
| `amount_paid` | Cumul réellement payé |
| `payment_reference` | Référence du dernier paiement (`SIM-…` ou identifiant Stripe) |
| `paid_at` | Date du dernier paiement |
| `preview_filename` | Aperçu WebP dans `previews/` (NULL pour un produit simple) |
| `merchant_reply` | Réponse libre du commerçant (2000 car. max) |
| `status` | `pending`, `accepted`, `refused`, `completed` (CHECK) |
| `created_at`, `updated_at` | Dates |

#### `notifications` — notifications in-app

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `user_id` | FK `users(id)` ON DELETE CASCADE — destinataire |
| `order_id` | FK `orders(id)` ON DELETE CASCADE — commande concernée (optionnel) |
| `type` | `new_order`, `status_changed`, `reply_added`, `quote_updated`, `payment_received`, `payment_refunded` |
| `title`, `body` | Contenu affiché |
| `read_at` | Date de lecture (NULL = non lue) |
| `created_at` | Date de création |

#### `order_pdf_archives` — archives PDF versionnées (migration 4)

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `order_id` | FK `orders(id)` ON DELETE CASCADE |
| `version` | Numéro de version croissant par commande ; `UNIQUE(order_id, version)` |
| `filename` | Nom du fichier dans `pdfs/` (`order-<id>-v<version>.pdf`), UNIQUE |
| `sha256` | Empreinte SHA-256 du PDF stocké |
| `size_bytes` | Taille du PDF |
| `snapshot_hash` | Empreinte SHA-256 du snapshot logique (ligne `orders` + aperçu) permettant de réutiliser l'archive tant que rien n'a changé |
| `created_at` | Date de création |

#### `push_subscriptions` — abonnements Web Push (migration 5)

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `user_id` | FK `users(id)` ON DELETE CASCADE |
| `endpoint` | URL HTTPS fournie par le navigateur, UNIQUE (un endpoint réassocié au dernier utilisateur abonné) |
| `p256dh`, `auth` | Clés cryptographiques de l'abonnement (validées par expression régulière) |
| `user_agent` | Tronqué à 300 caractères |
| `created_at`, `updated_at` | Dates |

#### `payment_sessions` — sessions Stripe Checkout (migration 6)

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `order_id` | FK `orders(id)` ON DELETE CASCADE |
| `kind` | `deposit` ou `balance` |
| `amount`, `currency` | Montant dû au moment de l'ouverture (devise par défaut `mga`) |
| `session_id` | Identifiant de session Stripe Checkout, UNIQUE |
| `payment_intent` | Identifiant Stripe `payment_intent` (rempli au paiement ou à la création) |
| `status` | `pending`, `paid`, `expired`, `refunded` |
| `created_at`, `completed_at`, `refunded_at` | Dates |

#### `payment_events` — journal des webhooks Stripe (migration 6)

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `provider` | `'stripe'` |
| `event_id` | Identifiant d'événement Stripe, UNIQUE (clé d'idempotence) |
| `event_type` | Type d'événement reçu |
| `order_id` | FK `orders(id)` ON DELETE SET NULL |
| `session_id` | Identifiant de session Stripe concerné |
| `status` | `received`, `processed`, `ignored`, `error` |
| `payload_hash` | SHA-256 du corps brut reçu |
| `created_at`, `processed_at` | Dates de réception et de traitement |

#### `password_reset_tokens` — jetons de réinitialisation (migration 2)

| Colonne | Rôle |
| --- | --- |
| `id` | PK |
| `user_id` | FK `users(id)` ON DELETE CASCADE |
| `token_hash` | SHA-256 du jeton brut (le jeton brut n'est jamais stocké), UNIQUE |
| `expires_at` | Expiration (par défaut maintenant + 30 min) |
| `used_at` | Date d'utilisation (usage unique) |
| `created_at` | Date de création |

#### `schema_migrations` — versions de schéma appliquées

| Colonne | Rôle |
| --- | --- |
| `version` | INTEGER PRIMARY KEY (1 à 9) |
| `applied_at` | Date d'application |

### 4.4 Index

| Index | Table / colonnes | Utilité |
| --- | --- | --- |
| `idx_products_merchant` | `products(merchant_id)` | Liste des produits d'un commerçant |
| `idx_product_media_product` | `product_media(product_id)` | Galerie d'un produit |
| `idx_product_media_thumbnail` | `product_media(product_id) WHERE is_thumbnail = 1` (unique) | Au plus une vignette par produit |
| `idx_slots_product` | `customization_slots(product_id)` | Surfaces d'un produit |
| `idx_options_slot` | `slot_options(slot_id)` | Options d'une surface |
| `idx_model_slots_product` | `model_slots(product_id, position)` (migration 9) | Éléments 3D d'un produit dans l'ordre |
| `idx_model_options_slot` | `model_slot_options(slot_id, is_active)` (migration 9) | Options actives d'un élément 3D |
| `idx_presets_product` | `preset_images(product_id, material_name)` | Presets par surface |
| `idx_configs_product` | `configurations(product_id)` | Configurations d'un produit |
| `idx_orders_config` | `orders(configuration_id)` | Jointure configuration → commande |
| `idx_orders_payment` | `orders(payment_status)` (migration 3) | Filtres paiement |
| `idx_notifications_user` | `notifications(user_id, read_at, created_at)` | Liste et compteur non lus |
| `idx_pdf_archives_order` | `order_pdf_archives(order_id, version)` | Dernière version PDF |
| `idx_push_subscriptions_user` | `push_subscriptions(user_id)` | Abonnements d'un utilisateur |
| `idx_payment_sessions_order` | `payment_sessions(order_id)` | Sessions d'une commande |
| `idx_payment_sessions_intent` | `payment_sessions(payment_intent)` | Réconciliation `charge.refunded` |
| `idx_payment_events_order` | `payment_events(order_id)` | Historique par commande |
| `idx_users_google_sub` | `users(google_sub)` unique (migration 1) | Retrouver un compte Google |
| `idx_password_reset_user` | `password_reset_tokens(user_id, used_at)` (migration 2) | Invalider les jetons d'un utilisateur |

### 4.5 Migrations (1 → 9)

Les migrations sont dans `backend/app/database.py` (`MIGRATIONS`), exécutées dans l'ordre croissant par `apply_migrations` sous `BEGIN IMMEDIATE`, après création de `schema_migrations`. Chaque migration est **idempotente** (vérifie les colonnes existantes via `PRAGMA table_info` ou utilise `CREATE TABLE IF NOT EXISTS`), ce qui permet de rejouer `init_db()` sans erreur.

| Version | Fonction | Contenu |
| --- | --- | --- |
| 1 | `_migrate_users_google`, `_migrate_slots_projection`, `_migrate_orders_preview` | Ajoute `users.google_sub` (+ index unique), `customization_slots.image_projection` (défaut `auto`), `orders.preview_filename`, `orders.merchant_reply`, `orders.updated_at` |
| 2 | `_migrate_auth_tokens` | Ajoute `users.token_version`, crée `password_reset_tokens` + index |
| 3 | `_migrate_commerce_fields` | Ajoute `products.tva_rate`, `products.stock_quantity` et les champs financiers de `orders` (`subtotal`, remise, TVA, paiement, acompte…), backfill `subtotal`, index `idx_orders_payment` |
| 4 | `_migrate_pdf_archives` | Crée `order_pdf_archives` + index |
| 5 | `_migrate_push_subscriptions` | Crée `push_subscriptions` + index |
| 6 | `_migrate_payments` | Crée `payment_sessions` et `payment_events` + index |
| 7 | `_migrate_simple_products` | Ajoute `products.product_type`, crée `product_media` + index dont l'index unique de vignette |
| 8 | `_migrate_product_thumbnail` | Ajoute `products.thumbnail_filename` (`TEXT NOT NULL DEFAULT ''`) pour les miniatures 3D stockées |
| 9 | `_migrate_model_slots` | Crée `model_slots` et `model_slot_options` + index (`idx_model_slots_product`, `idx_model_options_slot`) pour les éléments 3D du modèle |

### 4.6 Ce qui n'est pas en base

- Les fichiers binaires (modèles, images, vidéos, aperçus, PDF) sont sur disque dans `DATA_DIR` ; la base ne stocke que leur nom UUID et leurs métadonnées.
- Les brouillons du configurateur sont uniquement dans le `localStorage` du navigateur (`forma3d_draft_v1:<productId>`) ; ils ne sont jamais envoyés au serveur tant que l'utilisateur ne partage pas ou ne demande pas de devis.
- Les sessions utilisateur ne sont pas stockées en base : le JWT signé contient `sub`, `role`, `ver` (version de jeton), `iat`, `exp`, et le serveur relit l'utilisateur à chaque requête.

<a id="s5"></a>
## 5. Backend : modules et routes

Le backend est le dossier `backend/app/` : **25 modules Python** — 17 modules transverses (application, configuration, base de données, sécurité, services, logique des éléments 3D…) et 8 routeurs (un par domaine fonctionnel). Le point d'entrée ASGI est `app.main:app`, lancé par Uvicorn (`uvicorn app.main:app --app-dir backend`). L'API JSON est montée sous `/api` ; le frontend est servi sur `/` par FastAPI quand le dossier `FRONTEND_DIR` existe.

La documentation interactive est générée automatiquement par FastAPI : Swagger UI sur `/api/docs`, schéma OpenAPI sur `/api/openapi.json` (`redoc_url=None`). Elle liste les 66 routes métier et `/api/health`, avec les schémas Pydantic.

### 5.1 Anatomie d'une route FastAPI (lecture guidée)

Un framework web comme FastAPI associe une **méthode HTTP + un chemin** à une **fonction Python** (le *handler*). FastAPI lit la requête (paramètres d'URL, query string, corps JSON ou formulaire multipart), la valide grâce aux annotations Python/Pydantic, appelle la fonction et convertit le dictionnaire retourné en JSON.

Dans Forma3D, chaque routeur déclare `router = APIRouter(prefix="/<domaine>", tags=["<domaine>"])`, puis `main.py` l'inclut avec `prefix="/api"` : `@router.post("")` dans `orders.py` devient donc `POST /api/orders`.

Déroulement d'une requête, de bout en bout :

1. **Uvicorn** reçoit la requête HTTP et la transmet à l'application ASGI.
2. Le **middleware `security_middleware`** (`main.py`) s'exécute en premier. Pour les méthodes mutantes (`POST`, `PUT`, `PATCH`, `DELETE`) accompagnées du cookie de session, il vérifie l'en-tête `Origin` (doit figurer dans `CORS_ORIGINS`, l'hôte courant ou `FRONTEND_URL`) et `Sec-Fetch-Site` (refusé si `cross-site`) : c'est la protection CSRF (`403 « Origine de la requête non autorisée »`). En sortie, il ajoute `Cache-Control: no-cache`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` et `Permissions-Policy` (caméra, micro, géolocalisation désactivés).
3. **Routage** : FastAPI cherche la route correspondante. Les chemins fixes sont déclarés avant les chemins dynamiques pour ne pas être capturés par eux (`/products/mine` avant `/{product_id}`, `/orders/simple`, `/orders/pending-count`, `/orders/export.csv`, `/orders/track/{token}` avant `/{order_id}/...`).
4. **Validation** : query params, paramètres de chemin, corps Pydantic (`schemas.py`) et champs `Form`/`File` sont validés. En cas d'échec, FastAPI répond `422` sans exécuter la fonction ; le frontend transforme cette erreur en message lisible (`extractDetail` dans `api.js`).
5. **Dépendances** (`Depends(...)`) : `get_current_user_optional` renvoie l'utilisateur ou `None` ; `get_current_user` lève `401 « Authentification requise »` ; `require_merchant` lève `403 « Espace réservé aux commerçants »` ; `get_db` fournit une connexion (voir ci-dessous).
6. **Exécution** : la fonction ouvre `with get_db() as db:` — commit si tout se passe bien, rollback sur exception, fermeture systématique. Les routes déclarées `def` (synchrones) sont exécutées par FastAPI dans un pool de threads : SQLite et `httpx` synchrones ne bloquent donc pas la boucle d'événements. Les routes `async def` concernent le SSE, les uploads multipart et le webhook Stripe.
7. **Effets de bord** : les notifications in-app sont publiées sur le broker SSE **après le commit** (`broker.publish`), les e-mails et le push sont planifiés dans `BackgroundTasks`, les écritures de fichiers suivent le schéma « fichier d'abord, base ensuite, nettoyage en cas d'échec ».
8. **Réponse** : dict/list → JSON ; sinon `FileResponse` (modèles, images, médias), `Response` (PDF, CSV), `StreamingResponse` (SSE) ou `RedirectResponse` (OAuth). Les refus métier sont des `HTTPException(status_code, detail="message en français")` ; le frontend affiche ce `detail`.

| Élément | Emplacement | Règle |
| --- | --- | --- |
| Déclaration de route | `@router.<verbe>("<chemin>", status_code=...)` dans `backend/app/routers/*.py` | Chemin final = préfixe du routeur + chemin de la route, le tout sous `/api` |
| Public / connecté / commerçant | Signature via `Depends(...)` | Aucune dépendance = public ; `get_current_user_optional` = public enrichi ; `get_current_user` = `401` ; `require_merchant` = `401`/`403` |
| Entrées | Classes de `schemas.py`, query params et `Form`/`File` | Bornes déclaratives (`Field(ge=..., le=..., max_length=...)`) validées avant le code |
| Erreurs | `HTTPException` et validation Pydantic | `400` requête invalide, `401` non authentifié, `403` interdit, `404` introuvable (ou masqué), `409` conflit, `413` trop volumineux, `415` format refusé, `422` validation, `429` limitation (`Retry-After`), `502`/`503` dépendance externe |
| Réponses non JSON | `FileResponse`, `Response`, `StreamingResponse`, `RedirectResponse` | Fichiers binaires, PDF/CSV, flux SSE, redirections OAuth |

### 5.2 Les 17 modules transverses

| Module | Rôle | Éléments clés |
| --- | --- | --- |
| `main.py` | Assemblage de l'application | `lifespan` : `validate_production_config()` → `init_db()` → `broker.bind_loop` / `start` → tâche `maintenance_loop` ; arrêt propre (annulation de la tâche, `broker.stop`). Middleware CSRF + en-têtes de sécurité ; CORS si `CORS_ORIGINS` ; 8 routeurs sous `/api` ; `GET /api/health` (`SELECT 1`) ; `StaticFiles(html=True)` sur `/` si `FRONTEND_DIR` existe |
| `config.py` | Toute la configuration | `.env` de la racine chargé avec `os.environ.setdefault` (les variables déjà définies priment) ; `APP_ENV`, `DATA_DIR` et les 7 sous-dossiers (`models`, `textures`, `presets`, `previews`, `pdfs`, `media`, `thumbnails`) ; `FRONTEND_DIR` ; secret/JWT/cookie/CORS ; limites anti-abus ; Redis ; Google ; SMTP ; VAPID ; Stripe ; rétention ; constantes d'upload (GLB 50 Mo, image 5 Mo, vidéo 30 Mo, 12 médias max, 4096 px, aperçu 1,5 Mo / 1600 px, `MAX_IMAGE_LAYERS=4`, `MAX_MODEL_SLOTS=12`, `MAX_MODEL_OPTIONS=24`, `MAX_MODEL_TEXT_LENGTH=60`, `FINISH_PRESETS`) ; `validate_production_config()` |
| `database.py` | SQLite, schéma, migrations | `SCHEMA` (18 tables), `connect()` (`timeout=10`, `check_same_thread=False`, `sqlite3.Row`, `PRAGMA foreign_keys=ON`, `PRAGMA busy_timeout=5000`), `get_db()` (commit/rollback/close), `MIGRATIONS` (9 versions), `apply_migrations` sous `BEGIN IMMEDIATE`, `init_db()` |
| `schemas.py` | Contrats d'entrée Pydantic | 23 modèles : `RegisterIn`, `LoginIn`, `ForgotPasswordIn`, `ResetPasswordIn`, `ChangePasswordIn`, `ProductIn`, `ProductUpdate`, `OptionIn`, `SlotIn`, `CustomizationIn`, `ModelTransformIn`, `ModelSlotIn`, `ModelSlotUpdate`, `TextOptionIn`, `ModelOptionUpdate`, `ConfigIn`, `OrderIn`, `SimpleOrderIn`, `OrderStatusIn`, `OrderQuoteIn`, `PaymentIn`, `PushSubscriptionIn`, `PushUnsubscribeIn` |
| `security.py` | Mots de passe, jetons, dépendances d'auth | `hash_password` (scrypt `n=2^14, r=8, p=1`, sel de 16 octets, clé de 64 octets, format `scrypt$n$r$p$sel$clé`), `verify_password` (`hmac.compare_digest`), JWT HS256 (`sub`, `role`, `ver`, `iat`, `exp`), cookie `httpOnly` `SameSite=Lax`, jeton de suivi `purpose="order-track"`, `get_current_user_optional`, `get_current_user`, `require_merchant`, `public_user` |
| `rate_limit.py` | Limitation de débit (fenêtre glissante) | 6 compteurs : commande (IP), upload image (IP), configuration (IP), connexion (IP + e-mail), inscription (IP), réinitialisation/changement de mot de passe (IP + clé) ; Redis via script Lua (`ZSET` : `ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, `PEXPIRE`) sinon `deque` en mémoire verrouillée par `threading.Lock` ; réponse `429` avec `Retry-After` ; fonctions `reset_*` pour les tests |
| `redis_client.py` | Client Redis optionnel | `is_configured()` (URL non vide), `get_client()` (client synchrone avec timeouts), `reset_clients()` ; toute défaillance Redis est rattrapée par les appelants (repli local) |
| `events.py` | Bus temps réel SSE | `EventBroker` : `subscribe(user_id)` (file `asyncio.Queue(maxsize=50)`), `unsubscribe`, `publish` (canal Redis `<préfixe>events` si configuré, sinon distribution locale `call_soon_threadsafe`), `start`/`stop`, `_listen_redis` (reconnexion toutes les 2 s) ; instance globale `broker` |
| `payments.py` | Intégration Stripe | `PaymentError`, `WebhookSignatureError`, `is_stripe_mode`, `can_checkout`, `is_configured`, `public_config`, `amount_to_minor` (devises zéro-décimale dont `mga`), `create_checkout_session`, `save_payment_session`, `create_refund` (clé d'idempotence), `verify_webhook_signature` (HMAC-SHA-256, tolérance 300 s) ; appels HTTP via `httpx` vers `STRIPE_API_BASE` |
| `push.py` | Web Push VAPID | `public_config` (clé publique, état, mode simulé), `save_subscription` (plafond `MAX_PUSH_SUBSCRIPTIONS_PER_USER`, 10), `delete_subscription`, `count_subscriptions`, `dispatch_notification` (supprime les abonnements expirés 404/410), `send_test` |
| `emailer.py` | E-mails SMTP | Actif lorsque `SMTP_HOST` et `SMTP_FROM` sont renseignés (`is_configured()`) ; `send_order_created`, `send_order_updated`, `send_payment_receipt`, `send_password_reset` ; échec journalisé, jamais propagé à la requête |
| `google_oauth.py` | OAuth 2.0 Google | `is_configured`, `create_state` (JWT `purpose="google_oauth"`, nonce, 10 min), `verify_state`, `build_auth_url` (`scope=openid email profile`, `prompt=select_account`), `exchange_code`, `fetch_userinfo` (`httpx.AsyncClient`, timeout 10 s) |
| `glb.py` | Lecture d'un conteneur GLB | `read_glb_json` (en-tête magie `glTF`, version 2, longueur, chunks, chunk JSON `0x4E4F534A`), `list_materials` (matériaux index → nom → maillages qui les utilisent), `list_materials_from_file` (lecture mise en cache LRU `maxsize=64`, clé chemin résolu + `mtime_ns` + taille, copie défensive des résultats), `GLBError` |
| `model_slots.py` | Éléments 3D du modèle | `normalize_transform` / `load_transform` / `transform_to_json` (bornes position ±100, rotation ±360°, échelle 0,001–100), `serialize_option`, `get_model_slots` (éléments actifs + options actives), `resolve_model_selections` (validation des options, du texte et de la longueur, calcul du supplément total des éléments 3D) |
| `order_pdf.py` | Devis PDF | `build_order_pdf(order_row, preview_path)` avec ReportLab ; constantes `STATUS_LABELS` et `PAYMENT_STATUS_LABELS` partagées avec les routeurs ; coordonnées, aperçu, tableau des sélections, totaux, paiement, réponse du commerçant |
| `pdf_archive.py` | Archivage versionné des PDF | `snapshot_hash` (SHA-256 du JSON trié de la ligne `orders` + hash de l'aperçu), `get_or_create_archive` (réutilise la dernière version si hash et fichier intacts, sinon crée `order-<id>-v<n>.pdf` par écriture atomique `os.replace`), `prune_pdf_archives`, `PDF_NAME_RE` |
| `maintenance.py` | Purges périodiques | `purge_orphan_previews`, `purge_orphan_uploads`, `purge_orphan_thumbnails`, `purge_orphan_pdfs`, `purge_orphan_configurations` (configurations anonymes sans commande de plus de 30 jours), `run_maintenance_once`, `maintenance_loop` (verrou Redis `SET NX` libéré par script Lua, intervalle par défaut 21 600 s = 6 h) |

### 5.3 Mécanismes transverses en détail

#### 5.3.1 Authentification : scrypt, JWT, cookie et jeton de suivi

**Le mot de passe n'est jamais stocké en clair.** `hash_password` génère un sel aléatoire de 16 octets et dérive une clé de 64 octets avec **scrypt** (`n=2^14, r=8, p=1`), une fonction volontairement coûteuse en mémoire et en temps (elle ralentit les attaques par force brute). Le hash stocké contient les paramètres, le sel et la clé : `scrypt$n$r$p$sel$clé`. La vérification recalcule la clé et la compare en temps constant (`hmac.compare_digest`). À la connexion, un e-mail inconnu déclenche quand même une vérification scrypt sur un hash factice (`_DUMMY_PASSWORD_HASH`), pour que le temps de réponse ne révèle pas l'existence d'un compte.

**Un JWT est un jeton signé, pas chiffré.** Le serveur émet un JWT HS256 dont la charge utile contient `sub` (id utilisateur), `role`, `ver` (version de jeton), `iat` et `exp`. N'importe qui peut lire le contenu, mais personne sans `SECRET_KEY` ne peut le fabriquer. Le serveur relit l'utilisateur en base à chaque requête et compare `token_version` à `ver` : incrémenter `token_version` (changement ou réinitialisation de mot de passe) invalide donc toutes les sessions existantes.

Le cookie de session `forma3d_session` est `httpOnly` (inaccessible au JavaScript, donc protégé d'un vol par XSS), `SameSite=Lax` (protège contre le CSRF), `Secure` si `COOKIE_SECURE` (activé par défaut en production) et `path=/`. Le mode `Authorization: Bearer` n'est disponible que si `ALLOW_BEARER_AUTH=1` (tests) ; il est **interdit en production** par `validate_production_config()`.

| Jeton | Charge utile | Durée | Où il circule | Vérification |
| --- | --- | --- | --- | --- |
| Session (`create_access_token`) | `sub`, `role`, `ver`, `iat`, `exp` | `JWT_EXPIRE_MINUTES` (10 080 min = 7 jours) | Cookie `forma3d_session` (ou `Authorization: Bearer` en mode test) | Signature HS256 + relecture de l'utilisateur + `token_version` identique |
| Suivi de commande (`create_order_track_token`) | `purpose="order-track"`, `order_id`, `iat`, `exp` | `ORDER_TRACK_EXPIRE_DAYS` (30 jours) | Query `?token=` de `mes-demandes.html` et chemins `/api/orders/track/{token}...` | Signature HS256 + `purpose` + existence de la commande |

Les deux jetons sont volontairement étanches : un jeton de suivi ne possède ni `sub` ni `ver` et ne peut pas ouvrir une session ; un jeton de session n'a pas `purpose="order-track"` et ne donne aucun accès au suivi public. Nuance à connaître : `POST /api/auth/logout` efface le cookie côté navigateur mais ne révoque pas un JWT copié ailleurs ; seule l'incrémentation de `token_version` le fait.

#### 5.3.2 Temps réel : du `broker.publish` au navigateur

Les **Server-Sent Events (SSE)** sont un flux HTTP unidirectionnel serveur → navigateur : la réponse reste ouverte et le serveur y écrit des blocs `event: <nom>\ndata: <json>\n\n`. Le navigateur les consomme avec `EventSource`, qui se reconnecte automatiquement (délai `retry: 5000`).

Fonctionnement dans Forma3D :

- `EventBroker.subscribe(user_id)` crée une file `asyncio.Queue(maxsize=50)` par onglet connecté. Si une file est pleine, la plus ancienne entrée est sacrifiée (`_put`) : un client trop lent ne bloque jamais le serveur.
- `publish(user_id, "notification", data)` est appelé par les routeurs après le commit. Si Redis est configuré, le message est publié sur le canal `<REDIS_KEY_PREFIX>events` (`{"user_id", "event", "data"}`) et toutes les instances abonnées le redistribuent à leurs files locales ; sinon (ou en cas d'erreur Redis, avec un log d'avertissement), la distribution est locale. Le changement de boucle ou de thread est géré par `loop.call_soon_threadsafe`.
- `GET /api/notifications/stream` envoie d'abord `retry: 5000`, puis un événement **`sync`** contenant la liste des 30 dernières notifications et le compteur non lus (pour rattraper ce qui a été manqué), puis chaque événement poussé par le broker. Toutes les `SSE_HEARTBEAT_SECONDS` (15 s par défaut), un commentaire `: ping` maintient la connexion ouverte à travers les proxys.
- En-têtes spécifiques : `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no` (pour Nginx) et `Connection: keep-alive`.

En multi-instances (plusieurs processus Uvicorn derrière un répartiteur), `broker.publish` sur Redis est le seul moyen d'atteindre un utilisateur dont l'onglet est connecté à une autre instance ; en mono-instance (mode local), le broker mémoire suffit.

#### 5.3.3 Paiements : mode simulé, Stripe Checkout, webhooks et remboursements

Un **webhook** est un appel HTTP que Stripe fait à notre serveur pour signaler un événement (paiement réussi, remboursement…). Comme cet appel vient d'Internet, il est authentifié par une **signature HMAC** calculée avec un secret partagé (`STRIPE_WEBHOOK_SECRET`).

- **Mode simulé** (`PAYMENT_MODE=simulated`, défaut) : aucun appel réseau. `_apply_payment` calcule le montant dû via `_payment_due`, génère une référence `SIM-<order_id>-<8 hex>`, met à jour `payment_status`, `amount_paid`, `payment_reference` et `paid_at`, crée une notification commerçant `payment_received`, puis la requête publie le SSE, planifie le push et l'e-mail de reçu. Aucune ligne `payment_sessions` n'est créée.
- **Mode Stripe** (`PAYMENT_MODE=stripe`) : `_start_stripe_checkout` appelle `POST /v1/checkout/sessions` (`mode=payment`, un article `Forma3D — Demande n°<id> (Acompte|Solde)`, `client_reference_id=order-<id>-<kind>`, `metadata[order_id]`, `metadata[kind]`, `customer_email`) et retourne l'URL de paiement dans `payment.checkout_url`. Les URL de retour pointent sur `mes-demandes.html` avec `payment=success` / `payment=cancel` (et `token=...` en suivi public). La session est enregistrée en statut `pending` dans `payment_sessions` après avoir revérifié que le montant dû n'a pas changé (`409` sinon).
- **Point crucial** : en mode Stripe, une redirection de succès ne prouve rien. La commande n'est marquée payée que lorsque le **webhook signé** est traité. `POST /api/payments/stripe/webhook` vérifie la signature (`t=...,v1=...`, HMAC-SHA-256 sur `<timestamp>.<corps>`, tolérance 300 s, comparaison en temps constant), refuse l'événement si nécessaire (`400`, ou `503` si le secret manque), puis insère l'événement dans `payment_events` avec `INSERT OR IGNORE` sur `event_id` : un doublon renvoie `{duplicate: true}` sans rien refaire (**idempotence**).
- Traitement des événements :
  - `checkout.session.completed` et `checkout.session.async_payment_succeeded` : session inconnue → `ignored` ; `payment_status` différent de `paid` → `ignored` ; session déjà `paid`/`refunded` → `ignored` ; devise ou `amount_total` différent du montant stocké (`amount_to_minor`) → `error` ; métadonnées incohérentes → `error` ; sinon `_apply_payment(..., provider="stripe", reference=payment_intent ou session_id, expected_amount=session.amount)` (qui revérifie le montant dû, `409` → `error`), session marquée `paid`, notification commerçant, reçu e-mail préparé. Le résultat est résumé dans `payment_events` (`processed`, `ignored` ou `error`, avec `processed_at`), et la réponse HTTP reste `200` : Stripe n'a pas à réessayer pour une erreur métier.
  - `charge.refunded` : seuls les remboursements **totaux** (`refunded == true`) sont traités (un remboursement partiel est `ignored`, raison `remboursement_partiel`) ; les sessions liées au `payment_intent` passent à `refunded` ; s'il ne reste aucune session payée pour la commande, `orders.payment_status` passe à `refunded` et le client reçoit une notification `payment_refunded`.
  - `checkout.session.expired` : une session `pending` devient `expired`.
  - Tout autre type d'événement est enregistré `ignored` (`type_evenement_ignore`).
- **Remboursement à l'initiative du commerçant** : en mode Stripe, `PATCH /api/orders/{id}/status` vers `refused` sur une commande `deposit_paid` ou `paid` appelle d'abord `payments.create_refund` (`POST /v1/refunds` avec `payment_intent` et `amount`, clé d'idempotence `refund-<session_id>`). Si Stripe échoue, la réponse est `502` et **rien n'est modifié en base** ; sinon les sessions deviennent `refunded`, la commande aussi. Dans tous les modes, refuser une commande payée la passe en `refunded` ; si le commerçant la rouvre ensuite (`accepted`, `completed`…), elle repasse `unpaid` avec `amount_paid=0`, référence effacée et `paid_at=NULL` (nouveau règlement requis).
- `GET /api/payments/config` expose `{mode, provider, configured, checkout_available, currency}` : le frontend adapte ses libellés (paiement simulé ou redirection Stripe) sans exposer de secret.

#### 5.3.4 Intégrations externes optionnelles

- **SMTP (`emailer.py`)** : quatre e-mails transactionnels — nouvelle demande au commerçant (lien vers `dashboard.html#order-<id>`), mise à jour de demande au client (changement de statut, réponse, devis modifié, remboursement), reçu de paiement au client (avec liens de suivi et PDF), réinitialisation de mot de passe. Si le SMTP n'est pas configuré, rien n'est envoyé et la requête n'échoue pas ; en développement uniquement, le lien de réinitialisation est écrit dans les logs.
- **Google (`routers/auth.py` + `google_oauth.py`)** : le `state` est un JWT court (10 min) qui porte un nonce et `purpose="google_oauth"`. Au retour de Google, le backend échange le `code` côté serveur (le `client_secret` ne va jamais dans le navigateur), lit le profil (`sub`, `email`, `email_verified`, `name`), exige un e-mail vérifié, refuse les comptes commerçants (`merchant_account`), retrouve l'utilisateur par `google_sub` ou par e-mail, et lie le compte existant si aucun autre `google_sub` n'y est déjà associé. Un compte créé par Google reçoit le mot de passe marqueur `!google-oauth` : la connexion par mot de passe est alors refusée avec un message dédié et le changement de mot de passe est bloqué. Les erreurs sont renvoyées au frontend par redirection `/login.html?google_error=<code>` (`access_denied`, `config`, `google`, `state`, `exchange`, `email`, `merchant_account`). En mode `ALLOW_BEARER_AUTH` (tests), le jeton est passé dans le fragment `#google_token=...` pour que le test E2E puisse s'authentifier ; partout ailleurs, seul le cookie `httpOnly` est posé.
- **Web Push (`push.py` + `frontend/public/sw.js`)** : les clés VAPID publiques et privées doivent être définies ensemble (sinon `config.py` lève une erreur au démarrage) ; sans elles, le service annonce un mode simulé. Chaque abonnement d'un navigateur est stocké dans `push_subscriptions` (endpoint, clés `p256dh` et `auth`, user-agent), dans la limite de 10 par utilisateur. `dispatch_notification` envoie la charge utile à tous les abonnements et supprime ceux que le service push déclare expirés (404/410). `POST /api/push/test` existe côté API mais n'est utilisé par aucun bouton de l'interface.

#### 5.3.5 PDF, GLB, CSV et maintenance

- **GLB (`glb.py`)** : un fichier `.glb` est un conteneur binaire glTF 2.0 : un en-tête (`magic "glTF"`, version, longueur), puis des *chunks* (longueur, type, données). Seul le chunk JSON (`0x4E4F534A`) est lu, pour en extraire les matériaux (`name`), les maillages qui les utilisent et les noms de nœuds (ancrages et pièces remplaçables des éléments 3D) ; la lecture des matériaux depuis un fichier est mise en cache LRU (`list_materials_from_file`, clé chemin + `mtime` + taille). Aucune bibliothèque 3D n'est nécessaire côté serveur ; un fichier mal formé lève `GLBError` (`400` côté upload).
- **Éléments 3D (`model_slots.py` + `routers/products.py`)** : un élément `part` référence des variantes `.glb` stockées dans `models/` (≤ 50 Mo, validées par `list_materials`, 24 options actives maximum) ; un élément `text` référence des couleurs `#RRGGBB` (24 maximum) et un texte client borné par `max_length` (≤ 60 caractères, taille et profondeur d'extrusion bornées). L'ancrage et le nœud remplacé doivent exister dans le GLB du produit. À la création d'une configuration, `resolve_model_selections` vérifie chaque choix, applique l'option par défaut en l'absence de choix, ignore un texte vide, rejette un texte trop long et ajoute les suppléments au prix total ; les entrées résolues (`slot_kind = "model"`) sont enregistrées dans `selections_json` avec les sélections de surfaces. La suppression d'un élément ou d'un produit supprime les fichiers de variantes ; la suppression d'une option est logique (`is_active = 0`) et promeut une nouvelle option par défaut si besoin.
- **PDF versionné (`order_pdf.py`, `pdf_archive.py`)** : à chaque téléchargement, `snapshot_hash` calcule l'empreinte de la ligne `orders` (JSON trié) et de l'aperçu. Si la dernière archive a le même hash et que son fichier est intact (SHA-256 vérifié), elle est réutilisée (`reused=True`) ; sinon une nouvelle version `order-<id>-v<version>.pdf` est générée, écrite dans un fichier temporaire puis publiée par `os.replace`, enregistrée dans `order_pdf_archives`, et les versions excédant `PDF_ARCHIVE_MAX_VERSIONS` (10) sont supprimées. La réponse porte le nom `devis-F3D-<id>.pdf` et les en-têtes `X-PDF-Version`, `X-PDF-SHA256`, `X-PDF-Archived` (`new` ou `reuse`), avec `Cache-Control: private, no-store`. `prune_pdf_archives` applique aussi la rétention `PDF_ARCHIVE_RETENTION_DAYS` (désactivée par défaut, `0`) tout en conservant toujours la dernière version.
- **CSV (`orders.py`)** : export UTF-8 avec BOM (pour Excel), séparateur `;`, fins de ligne CRLF, 25 colonnes (identité, montants, remise, TVA, acompte, paiement…), dates et champs texte protégés contre l'injection de formules (`_csv_safe` préfixe une apostrophe si la valeur commence par `=`, `+`, `-`, `@`, tabulation ou retour chariot) et nombres au format français (`_csv_number` remplace le point par une virgule).
- **Maintenance (`maintenance.py`)** : `maintenance_loop` s'exécute au démarrage puis toutes les `MAINTENANCE_INTERVAL_SECONDS` (6 h par défaut, minimum 60 s). Un verrou Redis (`SET NX` avec TTL 900 s, libéré par script Lua comparant le jeton) évite que deux instances purgent en même temps. Sont supprimés : les fichiers orphelins (aperçus, textures, presets, médias, miniatures, PDF) non référencés en base et plus vieux que `PREVIEW_ORPHAN_GRACE_SECONDS` (1 h), les PDF excédentaires/expirés, et les configurations anonymes (`user_id IS NULL`) sans commande de plus de `CONFIG_ORPHAN_RETENTION_DAYS` (30 jours).

### 5.4 Les 8 routeurs et leurs 66 routes

Les tableaux ci-dessous listent toutes les routes avec leur niveau d'accès, leurs entrées et leur comportement. Sauf mention contraire, une route « Connecté » exige une session valide (`401` sinon) et une route « Commerçant » exige le rôle `merchant` (`403` sinon). Les chemins sont donnés en entier (préfixe `/api` inclus).

#### 5.4.1 Authentification — `routers/auth.py` (10 routes, préfixe `/api/auth`)

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `POST /api/auth/register` | Public (rate limit inscription) | `RegisterIn` | `201` `{user}` + cookie de session. `403` si `role="merchant"` et `ALLOW_MERCHANT_SELF_REGISTER=0` ; `400` nom vide ou e-mail invalide ; `409` e-mail déjà utilisé ; `429` trop de créations. L'interface n'envoie que `customer` |
| `POST /api/auth/login` | Public (rate limit IP + e-mail) | `LoginIn` | `200` `{user}` + cookie. `401` « E-mail ou mot de passe incorrect » (même message et coût scrypt comparable pour un e-mail inconnu) ; `401` message spécifique « Ce compte utilise la connexion Google… » pour un compte Google ; `429` |
| `POST /api/auth/logout` | Public | — | Efface le cookie de session ; `{ok: true}` |
| `POST /api/auth/forgot-password` | Public (rate limit) | `ForgotPasswordIn` | `200` avec un message **toujours identique** (anti-énumération de comptes). Si un compte local existe : invalide ses anciens jetons non utilisés, crée un jeton aléatoire dont seul le SHA-256 est stocké (`password_reset_tokens`), expiration `PASSWORD_RESET_EXPIRE_MINUTES` (30 min), planifie l'e-mail. En dev sans SMTP, le lien est journalisé ; `400` e-mail invalide |
| `POST /api/auth/reset-password` | Public (rate limit) | `ResetPasswordIn` | `200` si le jeton est valide, non utilisé et non expiré : nouveau hash, `token_version + 1`, tous les jetons de l'utilisateur marqués utilisés. `400` « Lien de réinitialisation invalide ou expiré » |
| `POST /api/auth/change-password` | Connecté | `ChangePasswordIn` | `200` `{ok, user}` + nouveau cookie. `400` si compte Google ou mot de passe actuel incorrect ; incrémente `token_version` (les autres sessions sont invalidées) puis réémet un cookie valide ; `429` |
| `GET /api/auth/providers` | Public | — | `{google: bool}` : le bouton Google n'est affiché que si `true` |
| `GET /api/auth/google/login` | Public | — | `302` vers Google avec `state` signé ; `302 /login.html?google_error=config` si Google n'est pas configuré |
| `GET /api/auth/google/callback` | Public | query `code`, `state`, `error` | Succès : `302 /login.html?google=1` + cookie. Erreurs : `302 /login.html?google_error=<access_denied / config / google / state / exchange / email / merchant_account>`. En mode `ALLOW_BEARER_AUTH` : `302 /login.html#google_token=<jwt>` |
| `GET /api/auth/me` | Connecté | — | `public_user` : `{id, nom, email, role}` ; `401` |

#### 5.4.2 Produits — `routers/products.py` (24 routes, préfixe `/api/products`)

La requête `PRODUCT_SELECT` calcule pour chaque produit sa vignette média (`media_thumbnail_filename`, `media_thumbnail_kind`), `media_count`, `slots_count` et `pending_orders` (demandes de devis `pending` rattachées aux configurations du produit) en une seule requête, sans interrogation par produit. `_product_base` expose `id, merchant_id, nom, description, categorie, product_type, base_price, tva_rate, stock_quantity, is_published, has_model, model_url, has_media, media_count, thumbnail_url, thumbnail_kind, merchant_nom, created_at`. Pour un produit `simple`, `thumbnail_url` pointe vers `/api/uploads/media/{media_thumbnail_filename}` avec le `thumbnail_kind` du média ; pour un produit `customizable`, elle pointe vers `/api/uploads/thumbnails/{products.thumbnail_filename}` (`thumbnail_kind = "image"`) si une miniature est stockée, sinon `null`. Les surfaces sont renvoyées avec leurs `options` et `preset_images` actifs ; le détail, les matériaux et la liste des éléments 3D renvoient aussi `model_slots` avec leurs options actives.

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `GET /api/products` | Public | query `q`, `categorie` | Liste des produits **publiés** (tri `created_at DESC, id DESC`) ; recherche insensible à la casse sur nom + description + catégorie (en Python) ; filtre catégorie exact insensible à la casse ; chaque élément = fiche de base + `has_slots` (calculé depuis l'agrégat `slots_count`) |
| `GET /api/products/mine` | Commerçant | — | Tous ses produits (brouillons inclus) + `slots_count`, `has_slots`, `pending_orders` (demandes de devis `pending` liées aux configurations du produit) issus des agrégats de `PRODUCT_SELECT` |
| `POST /api/products` | Commerçant | `ProductIn` | `201` fiche + `slots: []`, `media: []` et `model_slots: []` ; `400` nom vide. Le type `customizable` / `simple` est choisi ici et devient immuable |
| `GET /api/products/{product_id}` | Public (le propriétaire voit ses brouillons) | — | Fiche de base + `slots` (options, presets) + `media` + `model_slots` ; `404` si inexistant ou brouillon d'un autre commerçant |
| `GET /api/products/{product_id}/presets` | Public (idem brouillon) | — | Images prédéfinies actives de toutes les surfaces ; `404` idem |
| `POST /api/products/{product_id}/presets` | Commerçant propriétaire | multipart `material_name`, `label` (≤ 80), `file` | `201` preset. Exige un produit `customizable`, un modèle lisible, un matériau présent dans le GLB et une surface de type `image` ; image ≤ 5 Mo, PNG/JPEG/WebP, ≤ 4096 px. `400`, `404`, `413`, `415` |
| `DELETE /api/products/{product_id}/presets/{preset_id}` | Commerçant propriétaire | — | Suppression **logique** (`is_active=0`) ; le fichier reste sur disque (purgé plus tard) ; `{ok: true}` ; `404` |
| `POST /api/products/{product_id}/media` | Commerçant propriétaire | multipart `file` | `201` média ; produit `simple` uniquement ; 12 médias maximum ; type détecté par signature binaire (image PNG/JPEG/WebP ≤ 5 Mo ou vidéo MP4/WebM ≤ 30 Mo) ; `position = max + 1` ; le premier média devient vignette. `400` (max atteint, type de produit), `413`, `415`, `404` |
| `POST /api/products/{product_id}/media/{media_id}/thumbnail` | Commerçant propriétaire | — | Définit ce média comme vignette (les autres sont remises à `is_thumbnail=0`) ; renvoie le média ; `404` |
| `DELETE /api/products/{product_id}/media/{media_id}` | Commerçant propriétaire | — | Supprime le média et son fichier ; si c'était la vignette, le premier média restant la remplace ; s'il ne reste aucun média et que le produit était publié, il est **dépublié automatiquement** ; `{ok, unpublished}` |
| `POST /api/products/{product_id}/thumbnail` | Commerçant propriétaire | multipart `file` | Produit `customizable` ; miniature PNG ou WebP ≤ 5 Mo et ≤ 4096 px (Pillow) ; écrite dans `thumbnails/` sous `<uuid32>.<png|webp>` ; remplace `products.thumbnail_filename` et supprime l'ancien fichier après commit ; renvoie `200` `{thumbnail_url, thumbnail_kind: "image"}`. `400` (produit simple, fichier vide), `403`, `404`, `413`, `415` |
| `PATCH /api/products/{product_id}` | Commerçant propriétaire | `ProductUpdate` (champs optionnels, sans `product_type`) | Met à jour nom, description, catégorie, prix, TVA, stock, `is_published` ; publication refusée (`400`) si produit simple sans média ou personnalisable sans GLB ; renvoie la fiche + `slots` + `media` + `model_slots` |
| `DELETE /api/products/{product_id}` | Commerçant propriétaire | — | Supprime le produit (cascade sur `configurations` puis `orders`, archives, notifications…, `model_slots` et `model_slot_options`) puis les fichiers associés (GLB, textures, presets, aperçus, médias, miniatures, variantes `.glb` des pièces 3D) ; `{ok: true}` |
| `POST /api/products/{product_id}/model` | Commerçant propriétaire | multipart `file` | Produit `customizable` ; extension `.glb` exigée ; ≤ 50 Mo ; `list_materials` et `list_nodes` valident le binaire ; enregistre le nouveau fichier, met à jour `glb_filename`, efface l'ancienne miniature (`thumbnail_filename` + fichier) et supprime l'ancien modèle ; renvoie `{model_url, materials, nodes}`. `400`, `413` |
| `GET /api/products/{product_id}/materials` | Commerçant propriétaire | — | Relit le GLB via `list_materials_from_file` (cache LRU par chemin + mtime + taille) et `list_nodes_from_file`, puis renvoie `{materials, nodes, slots, model_slots}` ; `400` produit simple ; `404` aucun modèle ou fichier illisible |
| `PUT /api/products/{product_id}/customization` | Commerçant propriétaire | `CustomizationIn` (`slots: [SlotIn]`) | Remplace la configuration des surfaces : matériaux présents dans le GLB, libellés, `slot_type` `color`/`finish`/`image`, couleurs `#RRGGBB`, finitions dans `FINISH_PRESETS`, au moins une option pour `color`/`finish`, `image_projection` dans `auto`/`uv`/`top`/`dome`/`front`/`side` ; refuse de passer en non-image une surface ayant des presets actifs ; met à jour/insère/supprime surfaces et options, force une option par défaut ; renvoie `{slots}`. `400` si produit simple |
| `GET /api/products/{product_id}/model-slots` | Public (propriétaire pour un brouillon) | — | Liste des éléments 3D du produit avec options actives ; `404` produit inconnu ou brouillon d'autrui |
| `POST /api/products/{product_id}/model-slots` | Commerçant propriétaire | `ModelSlotIn` (`slot_type` `part`/`text`, `label`, `anchor_name`, `replace_node_name`, `transform`, `max_length`, `text_size`, `text_depth`, `position`) | `201` élément. Produit `customizable` avec modèle ; 12 éléments maximum (`MAX_MODEL_SLOTS`) ; ancre existante dans le GLB, nœud remplacé optionnel existant, transformation bornée ; `400` sinon |
| `PATCH /api/products/{product_id}/model-slots/{slot_id}` | Commerçant propriétaire | `ModelSlotUpdate` (champs optionnels) | Met à jour libellé, ancrage, nœud remplacé, transformation, longueur, taille / profondeur du texte ou position ; revalide les nœuds dans le GLB et les bornes ; `404` élément inconnu |
| `DELETE /api/products/{product_id}/model-slots/{slot_id}` | Commerçant propriétaire | — | Supprime l'élément (cascade sur ses options) puis les fichiers `.glb` de ses variantes ; `{ok: true}` ; `404` |
| `POST /api/products/{product_id}/model-slots/{slot_id}/part-options` | Commerçant propriétaire | multipart `file` (`.glb`), `label`, `price_delta`, `is_default` | `201` variante. Élément `part` uniquement ; `.glb` non vide ≤ 50 Mo validé par `list_materials` ; 24 options actives maximum ; supplément ≥ 0 ; premier ou `is_default` devient l'option par défaut ; fichier dans `models/` ; `400`, `404`, `413` |
| `POST /api/products/{product_id}/model-slots/{slot_id}/text-options` | Commerçant propriétaire | `TextOptionIn` (`label`, `value` `#RRGGBB`, `price_delta`, `is_default`) | `201` couleur de texte. Élément `text` uniquement ; couleur hexadécimale valide ; 24 options actives maximum ; premier ou `is_default` devient la couleur par défaut ; `400`, `404` |
| `PATCH /api/products/{product_id}/model-slots/{slot_id}/options/{option_id}` | Commerçant propriétaire | `ModelOptionUpdate` (`label`, `value`, `price_delta`, `is_default`) | Met à jour une option active ; `value` accepté seulement pour un élément `text` (couleur `#RRGGBB`) ; si `is_default` est vrai, les autres options de l'élément sont démarquées ; `400`, `404` |
| `DELETE /api/products/{product_id}/model-slots/{slot_id}/options/{option_id}` | Commerçant propriétaire | — | Suppression **logique** (`is_active = 0`, `is_default = 0`) ; si l'option supprimée était par défaut, une autre option active est promue ; `{ok: true}` ; `404` |

#### 5.4.3 Fichiers et uploads — `routers/uploads.py` (7 routes, sans préfixe de domaine)

Les noms de fichiers servis sont validés par des expressions régulières strictes (`^[0-9a-f]{32}\.(png|jpg|webp)$`, `.glb` pour les modèles, `.webp` pour les aperçus, `.png`/`.webp` pour les miniatures, mp4/webm pour les médias) : impossible de remonter l'arborescence (`../`) ou de lire un fichier arbitraire.

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `GET /api/models/{filename}` | Public | — | `FileResponse` `model/gltf-binary` ; `404` si nom non conforme ou fichier absent |
| `GET /api/uploads/textures/{filename}` | Public | — | Image PNG/JPEG/WebP ; `404` |
| `GET /api/uploads/presets/{filename}` | Public | — | Image PNG/JPEG/WebP ; `404` |
| `GET /api/uploads/media/{filename}` | Public | — | Image ou vidéo avec le type MIME `MEDIA_TYPES` ; `404` |
| `GET /api/uploads/previews/{filename}` | Public | — | Aperçu WebP ; `404` |
| `GET /api/uploads/thumbnails/{filename}` | Public | — | Miniature PNG ou WebP d'un produit personnalisable ; nom strict `^[0-9a-f]{32}\.(png\|webp)$` ; `404` |
| `POST /api/uploads/texture` | Public (connecté ou anonyme, rate limit upload) | multipart `product_id`, `slot_id`, `file` | `201` `{id, url, filename, content_type, size}`. Produit publié (ou appartenant au commerçant connecté), surface existante de type `image` ; fichier ≤ 5 Mo (`413`), non vide (`400`), image PNG/JPEG/WebP ≤ 4096 px (`415`/`400`) ; nom UUID aléatoire, fichier écrit puis ligne `texture_uploads` insérée (fichier supprimé si l'insertion échoue). `404` produit/surface |

#### 5.4.4 Configurations — `routers/configurations.py` (2 routes, préfixe `/api/configurations`)

Une configuration est une **photographie normalisée par le serveur** des choix du client : chaque option est revérifiée (elle doit appartenir à la surface), chaque calque image doit être un preset actif ou un upload temporaire du bon produit et de la bonne surface (4 calques maximum), les transformations sont bornées (`zoom` 0,5–6, `offset_x`/`offset_y` ±0,5, `rotation` ±180°, arrondi 4 décimales), l'opacité est bornée à 0–1, le mode de fusion est ramené à `normal` s'il est inconnu. Le supplément image (`image_price_delta`) est facturé **une seule fois par surface** dès qu'au moins un calque est présent. Sans calque, la surface retombe sur son option de couleur par défaut. Les **éléments 3D** (`model_selections`) sont résolus par `resolve_model_selections` : variante ou couleur active de l'élément, texte borné à `max_length` (un texte vide est ignoré), option par défaut sinon, supplément de chaque élément retenu ajouté au prix. Le prix total = `base_price` + suppléments des surfaces + suppléments des éléments 3D, arrondi à 2 décimales.

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `POST /api/configurations` | Public (rate limit configuration) | `ConfigIn` (`product_id`, `nom` ≤ 120, `selections`, `model_selections`) | `201` `{id, share_code, product_id, nom, selections, total_price}`. `share_code` aléatoire unique (`token_urlsafe(8)`). `404` produit inexistant ou non publié (sauf propriétaire) ; `400` produit simple, option/image/calque invalide, liste de calques invalide, plus de 4 calques, option ou texte 3D invalide |
| `GET /api/configurations/{share_code}` | Public | — | Configuration normalisée + `created_at` + résumé `product` (nom, description, catégorie, `product_type`, `base_price`, `tva_rate`, `stock_quantity`, `in_stock`, `merchant_nom`, `model_url`) ; `404` si inconnue ou si le produit a été dépublié et que le demandeur n'est pas le propriétaire |

#### 5.4.5 Commandes et devis — `routers/orders.py` (13 routes, préfixe `/api/orders`)

Deux sérialisations coexistent : `_serialize_order` (commande complète : coordonnées, montants, champs financiers, `selections`, `preview_url`, `pdf_url`) et `_serialize_public_order` (sans nom, e-mail ni identifiant client, avec `pdf_url` portant le jeton de suivi). Les champs financiers calculés (`_financial_fields`) incluent `subtotal`, `discount_amount`, `tva_amount`, `total_price`, `deposit_amount`, `amount_paid`, `amount_due`, `payment_status_label`, etc.

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `POST /api/orders` | Public (rate limit commande) | `OrderIn` (`share_code`, nom, e-mail, `quantity` 1–1000, `message` ≤ 2000, `preview_image` base64 ≤ 2,2 Mo, honeypot `website`) | `201` commande complète + `tracking_token`. Honeypot rempli → `400` « Demande invalide » ; config introuvable → `404` ; produit dépublié → `400` ; stock insuffisant → `400` ; prix unitaire HT = `configurations.total_price` (jamais envoyé par le client), TVA recopiée du produit, sous-total et TTC calculés par `_compute_totals` ; aperçu normalisé en WebP ≤ 1600 px et ≤ 1,5 Mo (`400`/`413`/`415`) et écrit dans `previews/` ; notification commerçant `new_order`, SSE + push + e-mail commerçant (lien `dashboard.html#order-<id>`) ; `429` |
| `POST /api/orders/simple` | Public (rate limit commande) | `SimpleOrderIn` (`product_id`, nom, e-mail, `quantity`, `message`, `website`) | `201` commande + `tracking_token`. Exige un produit `simple` publié ; stock vérifié ; crée une configuration vide (`nom=''`, `selections_json='[]'`, `total_price=base_price`) pour réutiliser le même modèle, `unit_price=base_price`, pas d'aperçu ; même flux de notifications et d'e-mail. `400` si le produit n'est pas simple, dépublié, stock insuffisant ou honeypot ; `404` produit |
| `GET /api/orders` | Commerçant | query `status`, `q` | Liste de **ses** commandes ; `400` si `status` n'est pas dans `pending`, `accepted`, `refused`, `completed` ; recherche `LIKE` échappée (`%`, `_`, `\`) sur nom, e-mail, produit et numéro ; tri décroissant |
| `GET /api/orders/pending-count` | Commerçant | — | `{pending: n}` : nombre de demandes en attente chez ce commerçant |
| `GET /api/orders/mine` | Connecté | — | Commandes du client connecté, triées de la plus récente à la plus ancienne |
| `GET /api/orders/export.csv` | Commerçant | query `status`, `q` | Même filtre que la liste ; CSV UTF-8 BOM, séparateur `;`, 25 colonnes, `_csv_safe` et `_csv_number` ; `Content-Disposition: attachment; filename="demandes-devis-AAAA-MM-JJ.csv"` ; `X-Content-Type-Options: nosniff` |
| `GET /api/orders/track/{token}` | Public (jeton de suivi) | — | Commande publique (sans données personnelles) ; `pdf_url = /api/orders/track/{token}/pdf` ; `404` jeton invalide, expiré ou commande supprimée |
| `GET /api/orders/track/{token}/pdf` | Public (jeton de suivi) | — | PDF versionné (voir 5.3.5) ; en-têtes `X-PDF-Version`, `X-PDF-SHA256`, `X-PDF-Archived`, `Cache-Control: private, no-store` ; `404` jeton invalide |
| `POST /api/orders/track/{token}/pay` | Public (jeton de suivi) | `PaymentIn` (`kind`: `deposit` ou `balance`) | Mode simulé : encaisse, notifie le commerçant (SSE + push), planifie le reçu e-mail au client, renvoie la commande publique + `payment` (`simulated: true`). Mode Stripe : crée la session Checkout et renvoie la commande + `payment.checkout_url` sans marquer payé. `400` non acceptée, acompte/solde non dû, déjà payée ou remboursée ; `409` montant modifié entre-temps ; `502`/`503` erreur Stripe ; `404` jeton invalide |
| `GET /api/orders/{order_id}/pdf` | Connecté (client de la commande ou commerçant du produit) | — | Même PDF versionné ; `404` si la commande n'appartient ni au client ni à un commerçant propriétaire (volontairement identique à une commande inexistante) |
| `PATCH /api/orders/{order_id}/quote` | Commerçant propriétaire | `OrderQuoteIn` (`discount_type` `''`, `percent` ou `amount`, `discount_value`, `deposit_percent` 0–100) | `200` commande mise à jour. Refusé (`400`) si statut clôturé (`refused`/`completed`), si un paiement existe (`payment_status != unpaid` ou `amount_paid > 0`), si une remise en montant est demandée sans type, ou remise > 100 %. Recalcule remise, TVA, TTC et acompte ; repasse `payment_status='unpaid'` (cohérent avec l'absence de paiement) ; si les montants changent : notification `quote_updated` au client s'il est connecté (`customer_id`) et e-mail de mise à jour |
| `POST /api/orders/{order_id}/pay` | Connecté (client propriétaire de la commande) | `PaymentIn` | Même paiement que par jeton, pour un client connecté ; `404` si la commande n'est pas la sienne ; mêmes erreurs |
| `PATCH /api/orders/{order_id}/status` | Commerçant propriétaire | `OrderStatusIn` (`status` optionnel, `merchant_reply` optionnel ≤ 2000) | `200` commande. `400` si aucune modification ; stock décrémenté **atomiquement** (`UPDATE … WHERE stock_quantity >= ?`) quand la commande entre dans `accepted`/`completed`, restitué quand elle en sort (`400` si stock insuffisant à l'acceptation) ; passage à `refused` avec paiement → `refunded` (remboursement Stripe réel préalable, `502` si échec ; en simulé, simple passage à `refunded`) ; réouverture après remboursement → `unpaid`, `amount_paid=0`, référence effacée, `paid_at=NULL` ; notification client `status_changed` ou `reply_added` (+ SSE/push) et e-mail de mise à jour ; `404` si commande inconnue ou d'un autre commerçant |

#### 5.4.6 Notifications — `routers/notifications.py` (4 routes, préfixe `/api/notifications`)

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `GET /api/notifications` | Connecté | — | `{unread_count, items}` : 30 dernières notifications de l'utilisateur, triées de la plus récente à la plus ancienne |
| `GET /api/notifications/stream` | Connecté | — | Flux SSE `text/event-stream` : `retry: 5000`, événement `sync` (liste + compteur), puis événements poussés (`notification`…), heartbeat `: ping` toutes les `SSE_HEARTBEAT_SECONDS` ; en-têtes `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no` ; la file est libérée à la déconnexion (`finally`) |
| `PATCH /api/notifications/{notification_id}/read` | Connecté (destinataire) | — | Marque la notification lue (si elle ne l'était pas) et renvoie `{item, unread_count}` ; `404` si inexistante ou appartenant à un autre utilisateur |
| `POST /api/notifications/read-all` | Connecté | — | Marque toutes les notifications de l'utilisateur comme lues ; `{ok: true, updated, unread_count: 0}` |

Les notifications sont créées par `create_notification(db, user_id, order_id, type, title, body)` dans la transaction des routeurs concernés (`new_order`, `status_changed`, `reply_added`, `quote_updated`, `payment_received`, `payment_refunded`), publiées sur le broker après le commit, puis relayées en push/e-mail en tâche de fond.

#### 5.4.7 Push — `routers/push.py` (4 routes, préfixe `/api/push`)

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `GET /api/push/config` | Public | — | `push.public_config()` : disponibilité, clé publique VAPID, mode simulé |
| `POST /api/push/subscribe` | Connecté | `PushSubscriptionIn` (`endpoint`, `keys: {p256dh, auth}`) | Enregistre ou met à jour l'abonnement du navigateur pour cet utilisateur (user-agent conservé) ; `{ok: true, subscription, count}` ; `400` si l'abonnement est invalide |
| `DELETE /api/push/subscribe` | Connecté | corps optionnel `PushUnsubscribeIn` ou query `endpoint` | Supprime l'abonnement correspondant ; `{ok: true, removed, count}` ; `400` si l'endpoint est invalide |
| `POST /api/push/test` | Connecté | — | Envoie une notification de test aux abonnements de l'utilisateur : `{ok: true, ...}`. **Route utilitaire non branchée dans l'interface** |

#### 5.4.8 Paiements — `routers/payments.py` (2 routes, préfixe `/api/payments`)

| Méthode et chemin | Accès | Entrées | Comportement, réponses et erreurs |
| --- | --- | --- | --- |
| `GET /api/payments/config` | Public | — | `{mode: simulated ou stripe, provider, configured, checkout_available, currency}` |
| `POST /api/payments/stripe/webhook` | Public mais **signature HMAC obligatoire** (`Stripe-Signature`) | événement Stripe JSON | `400` signature manquante/invalide/expirée, JSON invalide ou événement incomplet ; `503` si `STRIPE_WEBHOOK_SECRET` manque ; `200` `{received: true, duplicate, event_id, type, ...}`. `duplicate: true` si `event_id` a déjà été traité ; traite `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `charge.refunded` (total seulement) et `checkout.session.expired` ; les autres types sont `ignored`. Les erreurs métier (montant incohérent, session inconnue…) sont enregistrées dans `payment_events` et renvoyées avec `result: error` / `ignored` et `reason`, sans code HTTP d'erreur. Les notifications résultantes sont publiées en SSE, le push et le reçu e-mail planifiés en arrière-plan |

### 5.5 Ce qu'il faut retenir du backend

- **Le serveur est seul juge** : prix, TVA, remise, acompte, stock, propriété des ressources et formats de fichiers sont recalculés ou revérifiés côté serveur ; le frontend n'est qu'une aide à la saisie.
- **Pas d'ORM** : requêtes SQL paramétrées (`?`), lignes `sqlite3.Row` converties en dictionnaires, transactions via `get_db()` (commit/rollback/close) ; migrations versionnées et idempotentes.
- **Trois niveaux d'accès** : public, connecté, commerçant propriétaire. Les ressources non autorisées renvoient souvent `404` pour ne rien divulguer (brouillons, commandes d'autrui).
- **Asynchronisme maîtrisé** : les opérations lentes (e-mail, push) partent en `BackgroundTasks`, les notifications temps réel passent par le broker SSE, Redis n'est nécessaire qu'en multi-instances.
- **Paiement** : le mode simulé est synchrone et sans appel réseau ; le mode Stripe est asynchrone et ne crédite une commande que sur webhook signé, idempotent et réconcilié (montant + devise).
- **Erreurs** : messages français dans `detail`, récupérés tels quels par le frontend (`ApiError.status` et `ApiError.message`).

<a id="s6"></a>
## 6. Frontend : pages, modules et interactions

Le frontend occupe le dossier `frontend/` : **10 pages HTML**, une feuille de style unique `css/style.css`, **19 modules JavaScript** (ES Modules natifs, environ 370 Ko de code non minifié), un service worker `public/sw.js`, la police `assets/fonts/droid_sans_regular.typeface.json` pour le texte 3D et **Three.js r170** vendorisé dans `frontend/vendor/three/` (dont `TextGeometry`, `FontLoader` et `GLTFExporter` ; aucun CDN : l'application fonctionne sans accès Internet). Il n'y a **aucun framework** : HTML, CSS et JavaScript standard.

Chaque page charge des scripts `<script type="module">` séparés, toujours dans le même ordre : `api.js`, `notifications.js`, `layout.js`, puis le script propre à la page. Comme chaque fichier module possède sa propre portée, les briques communes s'exposent explicitement sur `window` : `window.API` (`api.js`), `window.Layout` (`layout.js`) et `window.Notifications` (`notifications.js`). `layout.js` reconstruit l'en-tête (`#app-header`) au `DOMContentLoaded` selon l'utilisateur mémorisé, puis monte la cloche de notifications (`Notifications.mount()`).

### 6.1 Pages et modules

| Page (taille) | `data-page` | Script principal | Rôle |
| --- | --- | --- | --- |
| `index.html` (3,8 Ko) | `catalog` | `catalog.js` | Catalogue public : grille, recherche, compteur, accès au configurateur ou à la fiche simple |
| `login.html` (3,4 Ko) | `login` | `auth.js` | Connexion e-mail/mot de passe, bouton Google, gestion de `next`, `google=1`, `google_error` |
| `register.html` (3,4 Ko) | `register` | `auth.js` | Inscription d'un compte client (le rôle `customer` est forcé) |
| `mot-de-passe-oublie.html` (1,4 Ko) | `forgot` | `account.js` | Demande de lien de réinitialisation |
| `reinitialiser-mot-de-passe.html` (1,8 Ko) | `reset` | `account.js` | Saisie du nouveau mot de passe avec `?token=` |
| `compte.html` (2,6 Ko) | `account` | `account.js` | Informations du compte, changement de mot de passe, déconnexion |
| `configurator.html` (2,9 Ko) | `configurator` | `configurator.js` | Configurateur 3D : scène, panneau de contrôles, total, actions |
| `dashboard.html` (3,2 Ko) | `dashboard` | `dashboard.js` | Espace commerçant : onglets Produits et Demandes de devis |
| `mes-demandes.html` (0,9 Ko) | `my-orders` | `my-orders.js` | Suivi des demandes (client connecté ou lien public `?token=`) et paiement |
| `produit.html` (0,9 Ko) | `product` | `simple-product.js` | Fiche publique d'un produit simple : galerie, visionneuse plein écran, prix, commande directe |

| Module (taille) | Rôle |
| --- | --- |
| `api.js` (3,4 Ko) | Enveloppe `fetch` : `api(path, options)` (avec `signal` pour annuler une requête), `download(path, fallbackName)`, `getUser`/`setUser`/`clearAuth`, `isAuthenticated`, `ApiError` ; expose `window.API` |
| `layout.js` (6,4 Ko) | En-tête et navigation selon le rôle, `toast`, formatage (`formatPrice`, `formatDelta`, `formatRate`, `formatDate`), `escapeHtml`, `requireAuth(roles)`, `sanitizeNextUrl`/`safeNextUrl`, libellés et badges de paiement, `CONTACT_EMAIL` ; expose `window.Layout` |
| `notifications.js` (14,2 Ko) | Cloche, badge, panneau, flux SSE avec repli polling, abonnement Web Push ; expose `window.Notifications` |
| `auth.js` (6,7 Ko) | Logique de `login.html` et `register.html`, bouton Google, redirections |
| `account.js` (6,3 Ko) | Logique des pages mot de passe oublié, réinitialisation et compte |
| `catalog.js` (8,0 Ko) | Catalogue public, recherche, cartes, miniature stockée ou calculée à la demande avec les options par défaut |
| `thumbnail.js` (6,7 Ko) | Génère une miniature d'un GLB dans un petit moteur Three.js hors écran (`renderTopThumbnail(url, slots, modelSlots = [])`), en appliquant les options par défaut du commerçant (couleurs, finitions, couleur de repli des surfaces image) et, quand `modelSlots` est fourni, les pièces 3D par défaut à leur ancre ; utilisé par le catalogue et le tableau de bord |
| `thumbnail-defaults.js` (1,0 Ko) | Résolution pure des options par défaut des surfaces (`defaultSlotOption`, `resolveThumbnailDefaults`) pour les miniatures ; testé par Vitest |
| `finish-presets.js` (0,3 Ko) | Presets de finition partagés (`mat`, `satin`, `brillant`, `metallique`, `brose`), importés par `viewer.js`, `thumbnail.js` et `customization-palette.js` |
| `customization-palette.js` (3,1 Ko) | Palettes couleur/finition sérialisables : `PALETTE_STORAGE_KEY`, `buildPalette`, `parsePalette`, `canPastePalette`, `duplicateOption`, `sanitizeOptions`, `ensureSingleDefault` ; testé par Vitest |
| `image-transform.js` (5,1 Ko) | Mathématiques pures des transformations d'image : `DEFAULT_IMAGE_TRANSFORM`, `normalizeImageTransform`, `imageFitZoom`, `imageContainSize`, `imageAspectOf`, `imageTextureMatrix`, `domeUvPoint` ; testé par Vitest |
| `blend-modes.js` (1,3 Ko) | Catalogue des 8 modes de fusion : `BLEND_MODES`, `cssBlendMode`, `canvasBlendOperation`, `normalizeBlendMode` ; testé par Vitest |
| `model-elements.js` (4,8 Ko) | Logique pure des éléments 3D : `DEFAULT_MODEL_TRANSFORM`, `normalizeModelTransform`, `modelTransformMatrix`, `defaultModelOption`, `normalizeModelText`, `modelEntriesFromSelections`, `modelSelectionsPayload`, `modelSelectionDelta` ; testé par Vitest |
| `upload-queue.js` (3,6 Ko) | File d'import multiple : `validateUploadFile`, `mediaFileKind`, `buildUploadQueue` (filtrage local, quota de 12 médias), `runUploadQueue` (envoi séquentiel, progression, arrêt sur `401`), `labelFromFilename`, `summarizeUploadResult` ; testé par Vitest |
| `viewer.js` (38,0 Ko) | Classe `ProductViewer` (scène Three.js, matériaux, calques d'images, chargement des pièces 3D et génération des textes 3D, export GLB, capture d'aperçu) ; réexporte `FINISH_PRESETS` depuis `finish-presets.js` |
| `configurator.js` (93,5 Ko) | Contrôleur complet du configurateur (voir 6.4) |
| `dashboard.js` (127,4 Ko) | Contrôleur de l'espace commerçant : accordéon des surfaces, palettes, éléments 3D, file d'import multiple, sauvegardes sans rechargement, génération/upload des miniatures (voir 6.5) |
| `my-orders.js` (17,8 Ko) | Suivi client ou public et paiement (voir 6.6) |
| `simple-product.js` (21,2 Ko) | Fiche produit simple, visionneuse plein écran et commande directe (voir 6.7) |

**Chargement en développement et build de production.** En développement, les pages sont utilisables telles quelles lorsqu'elles sont servies par FastAPI : elles contiennent un `<script type="importmap">` qui associe les noms nus `three` et `three/addons/...` aux fichiers vendorisés (le serveur `npm run dev` de Vite, sans proxy API configuré dans `vite.config.js`, ne sert que le frontend statique et n'est pas le mode d'exécution documenté). En production, `npm run build` (Vite 7, configuration `frontend/vite.config.js`) produit `frontend/dist/` : les 10 pages sont déclarées comme entrées Rollup, les modules sont regroupés dans des fichiers hachés, le dossier public (`sw.js`) est copié, et le plugin local `stripImportMap` retire l'importmap des pages construites (Vite ayant déjà résolu `three` grâce à ses alias). L'image Docker pointe `FORMA_FRONTEND_DIR` sur `frontend/dist`. Les tests JS (`npm test` → `vitest run`, environnement `node`) portent sur les modules purs `image-transform.js`, `blend-modes.js`, `thumbnail-defaults.js`, `customization-palette.js`, `model-elements.js` et `upload-queue.js` (48 tests) ; le lint (`npm run lint`) vérifie `js/`, `tests/` et `public/sw.js` avec ESLint.

### 6.2 Couche commune : API, en-tête, notifications, service worker

**`api.js` — tous les appels passent par ici.** `API.api(path, {method, body, formData, auth, signal})` préfixe le chemin par `/api`, envoie toujours `credentials: "same-origin"` (le cookie `httpOnly` accompagne donc chaque requête) et sérialise `body` en JSON ou transmet `formData` tel quel. L'option `auth` (défaut `true`) ne conditionne pas les cookies : elle indique qu'un `401` doit effacer l'utilisateur mémorisé (`clearAuth()`). L'option `signal` transmet un `AbortSignal` à `fetch` : une requête annulée rejette une `AbortError` relayée telle quelle (le dashboard s'en sert pour ignorer une sélection de produit devenue obsolète). La réponse est lue comme texte puis tentée en JSON, dans le même bloc protégé ; une réponse non `2xx` lève une `ApiError(message, status)` dont le message est extrait de `detail` — y compris la liste d'erreurs Pydantic (`champ : message`) — et une panne réseau (ou pendant la lecture) donne `ApiError("Impossible de joindre le serveur", 0)`. `API.download(path, fallbackName)` télécharge un blob (PDF, CSV) et lit le nom de fichier dans `Content-Disposition` (encodage `filename*=UTF-8''…` géré).

L'utilisateur est mémorisé en `localStorage` sous la clé `forma3d_user` (`{id, nom, email, role}`) uniquement pour l'affichage : c'est un cache de confort que le client peut modifier sans aucun effet sur les contrôles serveur. Le jeton de session, lui, reste dans le cookie `httpOnly`.

**`layout.js` — en-tête, garde client et formats.** `renderHeader()` lit `API.getUser()` et `document.body.dataset.page` pour construire `#app-header` : marque, lien Catalogue, lien « Espace commerçant » (rôle `merchant`) ou « Mes demandes » (rôle `customer`), cloche de notifications, « Mon compte », nom + badge de rôle, bouton Contact (`mailto:CONTACT_EMAIL`) pour les clients, bouton Déconnexion (appelle `/api/auth/logout`, efface l'état local et revient au catalogue). Sans utilisateur : boutons Connexion et Inscription. Le bouton héros commerçant de l'accueil est adapté (masqué aux clients, redirigé vers `login.html?business=1&next=dashboard.html` pour les visiteurs). `requireAuth(roles)` redirige vers `login.html?next=…` si aucun utilisateur n'est mémorisé, ou vers `index.html` si le rôle ne correspond pas ; c'est une garde d'expérience utilisateur, doublée côté serveur par `get_current_user`/`require_merchant`. `sanitizeNextUrl` refuse les valeurs de `next` dangereuses (caractères de contrôle, antislash, valeur commençant par `/` ou par un schéma, ou d'une autre origine) pour empêcher les redirections ouvertes. Les montants sont formatés en `MGA` avec `Intl.NumberFormat("fr-FR")` ; `escapeHtml` est utilisé avant toute insertion dans `innerHTML`.

**`notifications.js` — cloche, SSE, repli et push.** `Notifications.mount()` (appelé par `layout.js` uniquement si un utilisateur est connecté) remplit `#notif-root` et le panneau `#notif-panel`. Au chargement : `GET /api/notifications` (30 dernières, compteur non lus, badge plafonné à « 9+ »), puis ouverture d'un `EventSource` sur `/api/notifications/stream`. L'événement `sync` remplace la liste ; chaque événement `notification` est dédupliqué, ajouté au panneau, affiché en toast, et un événement `window` `notifications:new` est émis. Si `EventSource` échoue ou n'existe pas, un polling toutes les 60 s prend le relais ; une reconnexion SSE est retentée toutes les 15 s ; un retour d'onglet visible (`visibilitychange`) rafraîchit la liste. Un clic sur une notification la marque lue (`PATCH /api/notifications/{id}/read`) puis ouvre le lien associé (tableau de bord commerçant ou demandes client, avec `#order-<id>`). « Tout marquer lu » appelle `POST /api/notifications/read-all`.

La partie **Web Push** vérifie la disponibilité (`serviceWorker`, `PushManager`, `Notification`) puis interroge `GET /api/push/config`. L'activation demande la permission, enregistre le service worker (`/sw.js`, avec repli `/public/sw.js` pour le service en développement sans build), s'abonne avec la clé VAPID publique (convertie par `urlBase64ToUint8Array`) et envoie l'abonnement à `POST /api/push/subscribe`. La désactivation se fait par `DELETE /api/push/subscribe` puis `subscription.unsubscribe()`. En mode simulé (sans VAPID), le panneau l'indique et l'activation n'aboutit pas à un vrai push.

**`public/sw.js` — service worker minimal.** Il ne gère que deux événements : `push` (lit la charge utile JSON, avec repli texte ; affiche `showNotification` avec `body`, `icon`/`badge` par défaut `/favicon.svg`, `tag: "forma3d"`, `renotify: true`, `data.url`) et `notificationclick` (ferme la notification, focalise un onglet déjà ouvert sur l'URL cible ou ouvre une nouvelle fenêtre). Il ne fait **aucun cache d'actifs** : l'application n'a pas de mode hors-ligne.

### 6.3 Catalogue et comptes

- **Catalogue (`catalog.js`)** : `GET /api/products` (sans auth), rendu des cartes dans `#catalog-grid`, filtrage en direct côté client à partir de `#catalog-search`, compteur `#catalog-count`. Les cartes affichent catégorie, nom, commerçant, prix de base HT et le badge de type. Un produit `customizable` mène au configurateur (`configurator.html?id=…`) ; un produit `simple` mène à `produit.html?id=…`. Si un produit possède une `thumbnail_url`, la carte affiche directement cette image (miniature stockée pour un produit personnalisable, vignette média pour un produit simple) sans importer Three.js ni charger le GLB. Pour les produits personnalisables sans miniature stockée, `catalog.js` importe dynamiquement `thumbnail.js` (donc Three.js seulement si nécessaire), charge le détail du produit (`GET /api/products/{id}`) pour récupérer ses surfaces et appliquer les options par défaut, génère la miniature et la met en `sessionStorage` sous `forma3d:thumb:<url du modèle>` pour éviter de la recalculer pendant la session ; en cas d'échec, la carte retombe sur le cube décoratif.
- **Connexion et inscription (`auth.js`)** : `login.html` poste `/api/auth/login`, `register.html` poste `/api/auth/register` avec `role: "customer"` imposé. Après succès, `redirectAfterAuth` applique le `next` sécurisé s'il existe, sinon redirige les commerçants vers `dashboard.html` et les clients vers `index.html`. Le bouton Google n'est affiché/activé que si `GET /api/auth/providers` renvoie `google: true` ; au clic, le `next` est mémorisé en `sessionStorage` (`forma3d_google_next`) car la redirection passe par Google ; au retour (`?google=1`), `GET /api/auth/me` récupère l'utilisateur puis la redirection reprend. Les erreurs `google_error` sont traduites en messages français et retirées de l'URL. En mode test (`ALLOW_BEARER_AUTH`), le fragment `#google_token=…` est consommé par `auth.js`. Les paramètres `business=1` ou `next=…dashboard.html` affichent un message indiquant que la connexion Google crée un compte client.
- **Compte (`account.js`)** : trois écrans dans un seul fichier. `mot-de-passe-oublie.html` (`#forgot-form`) poste `/api/auth/forgot-password` et affiche le message générique. `reinitialiser-mot-de-passe.html` (`#reset-form`) lit le jeton dans l'URL, poste `/api/auth/reset-password` puis redirige vers `login.html?reset=1`. `compte.html` exige un utilisateur connecté (sinon redirection `login.html?next=compte.html`), affiche les informations du compte, gère le changement de mot de passe (`POST /api/auth/change-password`, puis remplace l'utilisateur mémorisé par celui renvoyé) et la déconnexion.

### 6.4 Le configurateur 3D (`configurator.html`, `configurator.js`, `viewer.js`)

C'est la page la plus riche du projet : elle combine une scène Three.js, un panneau de contrôles généré dynamiquement, un aperçu 2D des calques, un historique annuler/rétablir, un brouillon local, le partage, l'export GLB et le formulaire de devis.

#### 6.4.1 Initialisation et données

1. L'URL est `configurator.html?id=<productId>` ; elle peut porter aussi `&share=<code>`. Si un code de partage est présent, le script charge `GET /api/configurations/{code}` (qui fournit `product_id` et les `selections` enregistrées) ; sinon il charge `GET /api/products/{id}`. Si le produit est `simple`, la page redirige immédiatement vers `produit.html?id=…` (`window.location.replace`).
2. Les sélections sont stockées dans une `Map` (`slotId → sélection`). Pour chaque surface, une sélection est soit une couleur (`{mode: "color", option_id, images: [], activeLayer: 0}`), soit une surface image avec une liste de calques (`images`) et un index de calque actif. Les helpers `layersOf`, `activeLayerOf`, `normalizeLayer`, `cloneLayer`, `rememberedImageOf` normalisent et copient ces structures.
3. Ordre de priorité des données : configuration partagée (`share`) > brouillon local > valeurs par défaut du produit (option `is_default`, sinon première option disponible).
4. La scène est créée par `new ProductViewer(document.getElementById("viewer"))`. Si WebGL est indisponible, le constructeur lève une erreur explicite ; le configurateur affiche alors l'information dans `#viewer-status` et laisser les contrôles et le devis utilisables sans aperçu 3D. Le chargement du modèle remplit la scène et active les actions.
5. `renderControls()` construit `#config-controls` : résumé du produit (catégorie, nom, commerçant, description), puis un groupe par surface, puis les **éléments 3D** du modèle (`slot.model_slots`). Le pied de panneau affiche le détail (`#total-breakdown`) et le total TTC (`#total-price`), les boutons Annuler/Rétablir (`#undo-btn`, `#redo-btn`), Partager (`#share-btn`), Demander un devis (`#quote-btn`), Exporter le modèle 3D (`#export-btn`), une zone de partage (`#share-box`) et une modale injectée dans `#modal-root`. Les sélections d'éléments 3D vivent dans une `Map` séparée (`modelSelections`, `slotId → {option_id, text}`), initialisée avec les options par défaut, restaurée depuis un brouillon ou un partage, et incluse dans les instantanés d'historique (`{slots, model}`).

#### 6.4.2 La scène 3D (`viewer.js`)

`ProductViewer` encapsule toute la logique Three.js :

- **Moteur** : `WebGLRenderer` avec antialiasing, canvas transparent (`alpha: true`), `preserveDrawingBuffer: true` (nécessaire pour `captureImage()`), `pixelRatio` plafonné à 2, espace colorimétrique sRGB, `NeutralToneMapping` (repli `ACESFilmicToneMapping`), exposition 1, ombres `PCFSoftShadowMap`.
- **Ambiance** : environnement `RoomEnvironment` traité par `PMREMGenerator` (intensité 0,65) ; lumière hémisphérique, lumière directionnelle principale avec ombres 2048×2048, contre-jour (`rim`) et lumière d'appoint (`fill`).
- **Caméra et contrôles** : caméra perspective 38°, position (2,7 ; 2,15 ; 3,6), cible (0 ; 1,05 ; 0) ; `OrbitControls` avec amortissement, sans panoramique, distance 1,6–9, angle polaire limité pour rester au-dessus du sol ; rotation automatique (vitesse 1,1) désactivée au premier contact de l'utilisateur.
- **Chargement du GLB** : `GLTFLoader` lit `/api/models/<fichier>.glb`, calcule le centre et le rayon du modèle, recadre la caméra, indexe les matériaux par nom (`materialsByName`, `meshesByName`), mémorise l'état d'origine de chaque matériau (`baseState` : couleur, textures, rugosité, métallicité) et les UV d'origine (`originalUv`) pour pouvoir restaurer une projection.
- **Couleur et finition** : `setColor(materialName, hex)` applique une couleur ; `setFinish(materialName, preset)` applique les couples `{roughness, metalness}` de `FINISH_PRESETS` : `mat` (0,92 / 0,00), `satin` (0,55 / 0,08), `brillant` (0,12 / 0,00), `metallique` (0,28 / 0,88), `brose` (0,45 / 0,80). `resetAll()` restaure l'état d'origine.
- **Images** : `setImageLayers(materialName, layers)` compose les calques de la surface dans un canvas 2D de **1024 × 1024 px** (`compositionSize`) puis convertit le résultat en `THREE.CanvasTexture` appliquée au matériau. Les calques sont peints dans l'ordre du tableau (le dernier indice est au-dessus), chacun avec sa matrice de transformation (`imageTextureMatrix` : zoom, décalage, rotation, miroirs), son opacité (`globalAlpha`) et son mode de fusion (`canvasBlendOperation`). Un jeton de chargement par surface (`imageLoadTokens`) empêche qu'un chargement d'image obsolète écrase un état plus récent, et un cache (`imageCache`) évite de relire une même image.
- **Projections** : chaque surface image possède une `image_projection` parmi `auto`, `uv`, `top`, `dome`, `front`, `side`. Le mode `uv` applique la composition via les coordonnées de texture d'origine ; les autres projettent le motif sur la géométrie (projection planaire par le haut, dôme via `domeUvPoint`, face ou côté) en recalculant les UV des maillages, puis restaurent les UV d'origine quand on revient à `uv`. `getSurfaceAspect()` et `getFitTransform()` permettent d'ajuster l'image à la surface.
- **Éléments 3D** : `applyModelSelections(entries)` nettoie les groupes précédents et restaure les nœuds remplacés, puis place chaque pièce (`GLTFLoader` sur l'URL de la variante) ou chaque texte (`TextGeometry` avec la police `Droid Sans`, couleur de l'option, taille et profondeur) dans un `Group` dont la matrice est `matrice du nœud d'ancrage × transformation de l'élément`. Un jeton de chargement (`modelElementToken`) écarte les résultats obsolètes ; un nœud `replace_node_name` est détaché tant que la pièce est montée ; `modelElementPromise` mémorise la tâche en cours pour que l'export l'attende.
- **Aperçu et export** : `captureImage()` renvoie une image (data URL WebP) de la scène courante, envoyée avec la demande de devis ; `exportGLB()` attend `modelElementPromise` puis utilise `GLTFExporter` pour produire un `.glb` de la configuration courante (éléments 3D inclus) ; `dispose()` libère géométries, matériaux, textures et renderer.

```mermaid
flowchart LR
  A["Calque (preset ou upload)"] --> B["Chargement Image (cache par URL)"]
  B --> C["Canvas 2D 1024×1024"]
  T["Transformation zoom / position / rotation / miroir"] --> C
  O["Opacité 0–1"] --> C
  F["Mode de fusion (8 modes)"] --> C
  C --> D["THREE.CanvasTexture"]
  D --> E["Matériau de la surface (projection uv, top, dome, front ou side)"]
```

#### 6.4.3 Contrôles par surface et calques d'images

Chaque surface est rendue selon son `slot_type` :

- **Couleur** : pastilles colorées avec libellé et supplément (`+ prix` ou « Inclus ») ; la pastille sélectionnée est mise en évidence.
- **Finition** : mêmes pastilles, valeurs issues de `FINISH_PRESETS`.
- **Image** : pastilles de couleur de base + bloc image. Une surface image peut être laissée en couleur (aucun calque, sa tarification retombe sur l'option choisie) ou recevoir **jusqu'à 4 calques** (`MAX_IMAGE_LAYERS`). Elle propose :
  - l'ajout d'une image prédéfinie depuis la galerie des `preset_images` de la surface (avec filtres de recherche et de tri) ;
  - l'import d'une image locale (PNG, JPEG ou WebP, **5 Mo maximum**, `MAX_IMAGE_SIZE`), contrôlée côté client puis envoyée en multipart à `POST /api/uploads/texture` (`product_id`, `slot_id`, `file`) ; l'URL renvoyée (`/api/uploads/textures/…`) sert de source au calque ;
  - un **aperçu 2D** (CSS) de la surface : les calques y sont dessinés avec `transform`, `opacity` et `mix-blend-mode` (`cssBlendMode`), ce qui donne un retour visuel immédiat sans attendre le rendu 3D ;
  - la **liste des calques**, affichée « Du dessus vers le fond » (l'ordre inverse du tableau de composition), chaque ligne permettant de sélectionner le calque actif, de le déplacer vers le haut ou le bas, de le supprimer ;
  - pour le calque actif : opacité (curseur 0–100 %), mode de fusion (liste des 8 modes : `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `soft-light`, `difference`), zoom (50–600 %), position X et Y (±50 %), rotation (±180° avec boutons ±90°), miroirs horizontal et vertical, boutons « Ajuster », « Remplir » et « Réinitialiser » ;
  - la manipulation directe dans l'aperçu : glisser pour déplacer, molette pour zoomer. Toutes ces actions mettent à jour la sélection, l'aperçu 2D et la scène 3D (`setImageLayers`).

Limites et valeurs par défaut sont alignées sur le serveur (`configurations.py`) : une transformation absente vaut `{zoom: 1, offset_x: 0, offset_y: 0, rotation: -90, flip_x: false, flip_y: false}` ; le serveur rebornne et revalide tout ce que le client envoie.

**Prix affiché.** `computeSubtotal()` additionne `base_price`, les suppléments des options choisies, les suppléments des éléments 3D retenus (`modelSelectionDelta`) et, pour chaque surface portant au moins un calque, `image_price_delta` **une seule fois** (quel que soit le nombre de calques). `updatePrice()` met à jour `#total-price` et le détail (sous-total HT, TVA, TTC) ; ce calcul est une prévisualisation, le serveur restant l'autorité au moment d'enregistrer la configuration ou de créer la commande.

**Éléments 3D dans le configurateur.** Chaque élément est rendu dans un groupe `.model-control` avec son libellé et un badge « Pièce 3D » ou « Texte 3D ». Une **pièce 3D** affiche ses variantes en boutons (libellé + supplément, variante sélectionnée en évidence) ou un message s'il n'y en a aucune. Un **texte 3D** affiche un champ de saisie borné à `max_length` (compteur `n / max`), des pastilles de couleur avec libellé / supplément et la couleur sélectionnée ; un texte vide n'ajoute ni géométrie ni supplément. Les contrôles mettent à jour `modelSelections`, l'historique (clé de coalescence `model-text:<slotId>` pour la saisie), le brouillon, le prix et la scène 3D (`applyModelSelections`).

#### 6.4.4 Historique, brouillon, partage et export

- **Annuler / rétablir** : `history = {undo: [], redo: [], lastKey: null, lastAt: 0}`. Avant chaque modification, `recordHistory(before, coalesceKey)` empile une photographie des sélections (profondeur maximale **60**). Les actions continues (curseurs, glisser, molette) partagent une clé de coalescence : une nouvelle photographie n'est ajoutée que si la même action ne s'est pas produite depuis moins de **700 ms**, ce qui évite de saturer l'historique. Toute nouvelle action vide la pile `redo`. Les boutons `#undo-btn`/`#redo-btn` sont désactivés quand la pile correspondante est vide ; les raccourcis clavier `Ctrl/Cmd+Z` (annuler) et `Ctrl/Cmd+Maj+Z` ou `Ctrl+Y` (rétablir) sont ignorés dans les champs de saisie et les modales. La restauration (`restoreHistorySnapshot`) réapplique les sélections à la scène 3D de façon asynchrone (rechargement des images si besoin).
- **Brouillon local** : à chaque modification, `saveDraftSoon()` programme un enregistrement différé dans `localStorage` sous la clé `forma3d_draft_v1:<productId>` (`DRAFT_PREFIX`), avec un vidage forcé sur `pagehide` et `beforeunload` (`flushDraft`). Le contenu est un instantané versionné des sélections (produit, date, sélections). Si l'URL contient un code de partage, la configuration serveur est prioritaire sur le brouillon. Le brouillon ne quitte jamais le navigateur tant que l'utilisateur ne partage pas ou ne demande pas de devis.
- **Partage** : `saveConfiguration()` construit la charge utile des sélections (option choisie ou liste de calques `{preset_image_id | texture_upload_id, transform, opacity, blend}`) et des éléments 3D (`modelSelectionsPayload` : `{option_id}` pour une pièce, `{option_id, text}` pour un texte), puis compare une clé de contenu à `lastSavedConfig` : si le produit et les sélections n'ont pas changé depuis le dernier enregistrement, le `share_code` déjà connu est réutilisé sans nouvel appel ; sinon `POST /api/configurations` est appelé et le couple `{productId, key, shareCode}` est mémorisé. L'URL est mise à jour avec `history.replaceState` en `?id=<id>&share=<code>`, puis le lien complet est affiché dans `#share-box` avec un bouton « Copier » (`navigator.clipboard.writeText`, avec repli sur un `textarea` et `document.execCommand("copy")`).
- **Export GLB** : `exportModel()` vide le timer de débounce des éléments 3D, attend `applyModelSelectionsToViewer()`, puis appelle `viewer.exportGLB()` (qui attend aussi `modelElementPromise`) et déclenche le téléchargement d'un fichier portant le nom du produit (`exportFilename()`), avec un toast de confirmation ou d'erreur ; le bouton reste désactivé tant que la scène n'est pas prête.

#### 6.4.5 Demander un devis depuis le configurateur

Le bouton `#quote-btn` ouvre une modale (injectée dans `#modal-root`) qui présente un récapitulatif de la configuration et un formulaire : nom, e-mail (préremplis si l'utilisateur est connecté), quantité (maximum = stock restant, borné à 1000), message (2000 caractères max), et un **honeypot** `website` masqué (`#quote-website`). Le bouton de validation est désactivé si le stock est à zéro.

À la soumission :

1. `saveConfiguration()` est appelé pour obtenir un `share_code` (en réutilisant le dernier si rien n'a changé) ;
2. si la scène 3D est disponible, `viewer.captureImage()` produit l'aperçu WebP ; sinon `preview_image` vaut `null` ;
3. `POST /api/orders` est envoyé avec `share_code`, `customer_name`, `customer_email`, `quantity`, `message`, `preview_image` (data URL acceptée, le serveur retire le préfixe et renormalise en WebP) et `website` ;
4. en cas de succès, la modale affiche la confirmation (numéro de demande, récapitulatif, lien de suivi `mes-demandes.html?token=…` et lien PDF), l'URL du configurateur est mise à jour avec le code de partage, et un toast confirme l'envoi ; en cas d'erreur (`400`, `404`, `413`, `415`, `422`, `429`…), le message du serveur est affiché dans la modale et le bouton est réactivé.

### 6.5 L'espace commerçant (`dashboard.html`, `dashboard.js`)

L'accès est réservé au rôle `merchant` (`Layout.requireAuth(["merchant"])` côté client, `require_merchant` côté serveur). La page comporte deux onglets (`role="tablist"`) : **Produits** et **Demandes de devis**.

**Onglet Produits.** La colonne de gauche (`#product-list`) est alimentée par `GET /api/products/mine` : nom, prix, statut publié/brouillon, nombre de demandes de devis en attente par produit (`pending_orders`). Sélectionner un produit lance un `AbortController` (la sélection précédente est annulée), charge `GET /api/products/{id}` puis, pour un produit personnalisable, `GET /api/products/{id}/materials` et `GET /api/products/{id}/presets` en parallèle ; toute réponse d'une sélection devenue obsolète est ignorée. L'espace de travail (`#workspace`) affiche alors :

- **Informations générales** : nom, catégorie, description, prix de base HT, TVA, stock (vide = illimité), avec enregistrement (`PATCH /api/products/{id}`), publication/dépublication (même route, champ `is_published`) et suppression (`DELETE /api/products/{id}`, avec confirmation). Les enregistrements mettent à jour le produit et la liste latérale sans recharger la fiche ni perdre le compteur `pending_orders`.
- **Produit personnalisable** : import du modèle `.glb` (`POST /api/products/{id}/model` en `FormData`), affichage des matériaux détectés et des surfaces avec leurs options. L'éditeur de surfaces est un **accordéon** : une carte par matériau (cases « Rendre personnalisable », résumé libellé/type/nombre d'options), la première surface configurée étant dépliée à l'ouverture ; des puces d'accès rapide déplient et font défiler jusqu'à une surface, et les boutons « Tout déplier » / « Tout replier » agissent sur les surfaces activées. Chaque surface propose son libellé, son type `color`/`finish`/`image`, ses options (libellé, valeur, supplément, option par défaut, supplément image, projection) et des actions d'édition : **copier/coller de palette** pour les options couleur ou finition (palette versionnée conservée dans `localStorage` sous `forma3d:customization-palette`, compatible uniquement avec le même type de surface, confirmation avant remplacement des options existantes), **duplication d'option** et **copie de la référence hexadécimale**. L'ensemble est envoyé par `PUT /api/products/{id}/customization`. Après succès, le produit et la liste sont synchronisés, seuls les panneaux modèle et personnalisation sont re-rendus (cartes dépliées conservées, défilement restauré), sans nouveau `GET` du produit. Les images prédéfinies s'ajoutent (`POST /api/products/{id}/presets`, `FormData`) et se suppriment logiquement (`DELETE /api/products/{id}/presets/{preset_id}`). À l'import du modèle, le frontend importe dynamiquement `thumbnail.js`, génère une miniature 3D (data URL) et l'envoie via `POST /api/products/{id}/thumbnail` (`FormData`, champ `file`) ; si la génération ou l'upload échoue, l'import reste valide et un message d'avertissement est affiché. Lors de la publication (`PATCH` avec `is_published`), une miniature stockée unique est générée au mieux avant l'enregistrement uniquement si le produit n'en a pas encore ; un échec n'empêche pas la publication. Remplacer le modèle efface l'ancienne miniature côté serveur, et le dashboard la régénère automatiquement. Pour un produit personnalisable disposant d'un modèle, le panneau « Modèle 3D » affiche la miniature du catalogue courante et un bouton « Recapturer la miniature » (`#regenerate-thumbnail-btn`) qui relance le rendu Three.js et l'upload `POST /api/products/{id}/thumbnail` ; l'ancienne miniature est alors supprimée côté serveur et le catalogue affiche la nouvelle. Toutes les générations (import du modèle, publication, recapture, repli du catalogue) appliquent les options par défaut configurées dans l'éditeur de surfaces : couleur par défaut des surfaces `color`, finition par défaut des surfaces `finish`, et couleur par défaut des surfaces `image` lorsqu'elles proposent des couleurs (sinon texture d'origine du GLB).
- **Éléments 3D** : pour un produit personnalisable doté d'un modèle, un panneau « Éléments 3D (pièces et texte) » (`#model-elements-panel`) affiche les nœuds nommés du GLB (lus via `GET /api/products/{id}/materials`), un formulaire repliable de création (type `part`/`text`, libellé, ancre, nœud à remplacer optionnel, transformation position / rotation en degrés / échelle, longueur maximale, taille et épaisseur pour un texte, première variante `.glb` ou première couleur) et une carte repliable par élément existant. Chaque carte permet de modifier libellé, ancre, nœud remplacé, transformation et réglages du texte (`PATCH`), de supprimer l'élément (`DELETE`), et de gérer ses options : ajout d'une variante `.glb` (`POST …/part-options`, `FormData`) ou d'une couleur (`POST …/text-options`), édition du libellé / de la couleur / du supplément / du défaut (`PATCH …/options/{option_id}`) et suppression logique (`DELETE …/options/{option_id}`). Après chaque opération, le produit et l'espace de travail sont rechargés sans perdre la sélection.
- **File d'import multiple** : les imports de médias de produit simple et d'images prédéfinies acceptent plusieurs fichiers (sélection multiple ou glisser-déposer). `upload-queue.js` valide localement chaque fichier (format, taille image ≤ 5 Mo / vidéo ≤ 30 Mo, quota restant de 12 médias), ignore les fichiers refusés avec leur motif, puis envoie les fichiers acceptés **séquentiellement** via `POST /api/products/{id}/media` ou `POST /api/products/{id}/presets`. La progression est affichée (statut ou texte du bouton), un `401` interrompt la file, et un bilan indique le nombre d'imports réussis, les fichiers ignorés et les échecs. Pour les presets, le libellé saisi ne s'applique qu'à un fichier unique ; en import multiple, chaque libellé provient du nom du fichier (`labelFromFilename`, 80 caractères max.).
- **Produit simple** : import de médias (`POST /api/products/{id}/media`, `FormData`), liste avec type image/vidéo, aperçu et compteur (12 maximum), définition de la vignette (`POST /api/products/{id}/media/{media_id}/thumbnail`), suppression (`DELETE /api/products/{id}/media/{media_id}`, avec message si le produit a été dépublié faute de médias).
- **Création** : `#new-product-btn` ouvre une modale de création (type `customizable` ou `simple`, nom, catégorie, prix HT, TVA, stock, description) qui appelle `POST /api/products` puis sélectionne le produit créé. Le type n'est pas modifiable après création.

**Onglet Demandes de devis.** Le badge de l'onglet (`#orders-tab-badge`) est mis à jour par `GET /api/orders/pending-count` (affiché « 99+ » au-delà). La liste est chargée par `GET /api/orders?status=…&q=…` ; la recherche est temporisée (debounce) et le filtre de statut (`#orders-status-filter`) et le bouton Actualiser (`#refresh-orders-btn`) relancent la requête. Le bouton Exporter CSV utilise `API.download("/api/orders/export.csv" + query)`.

Chaque commande est une carte repliable dont l'état d'ouverture est mémorisé dans `state.expandedOrderIds` / `state.collapsedOrderIds` ; par défaut une demande `pending` est ouverte, les autres sont repliées, et une cible `#order-<id>` dans l'URL (par exemple le lien d'une notification ou d'un e-mail) force l'ouverture de l'onglet Demandes, déplie la carte et fait défiler jusqu'à elle (`hashchange` écouté). Une carte ouverte affiche l'aperçu 3D, le récapitulatif des sélections, le détail financier (sous-total, remise, TVA, TTC, acompte, payé, reste dû), le message du client et la réponse du commerçant, avec les actions :

- **Devis PDF** : `API.download("/api/orders/{id}/pdf", "devis.pdf")` ;
- **Modifier le devis** (si la demande est `pending` ou `accepted` et non payée) : type de remise (`percent` ou montant), valeur, pourcentage d'acompte ⇒ `PATCH /api/orders/{id}/quote` ;
- **Statut et réponse** : sélection du statut (`pending`, `accepted`, `refused`, `completed`) et texte de réponse ⇒ `PATCH /api/orders/{id}/status` ; en mode Stripe, un refus sur une commande payée déclenche le remboursement (message d'avertissement/confirmation adapté) ;
- **Contact** : lien `mailto:` vers l'e-mail du client.

### 6.6 Suivi client et paiement (`mes-demandes.html`, `my-orders.js`)

La page fonctionne dans deux modes exclusifs :

- **Mode public** : l'URL contient `?token=<jeton de suivi>` ; `GET /api/orders/track/{token}` (sans authentification) renvoie la commande *publique* (sans coordonnées personnelles) et le titre précise le mode suivi. Toutes les cartes sont ouvertes par défaut.
- **Mode client connecté** : sans jeton, le script exige un utilisateur connecté (sinon redirection vers `login.html?next=…`) et charge `GET /api/orders/mine`. Le `next` conservé permet de revenir sur `mes-demandes.html` après connexion.

Dans les deux cas, `GET /api/payments/config` (sans auth) renseigne `state.paymentMode` (`simulated` ou `stripe`) et donc les libellés et notes de paiement. Les états sont traduits par `STATUS_LABELS` et `STATUS_BADGES` : `pending` « En attente », `accepted` « Acceptée », `refused` « Refusée », `completed` « Terminée » ; les statuts de paiement utilisent `Layout.PAYMENT_STATUS_LABELS`/`PAYMENT_STATUS_BADGES` (`unpaid`, `deposit_paid`, `paid`, `refunded`).

L'ouverture des cartes suit la même logique que côté commerçant (ensembles `expandedIds`/`collapsedIds`, cible `#order-<id>`) ; par défaut une carte est ouverte si le mode est public, si un paiement est possible (`paymentInfo(o)`) ou si le hash la désigne. Un clic sur une carte togglee `aria-expanded` ; `#order-<id>` et `hashchange` déclenchent le défilement.

**Paiement.** `paymentInfo(o)` détermine s'il reste quelque chose à payer et de quel type : commande `accepted` ou `completed`, non remboursée et non payée, montant dû `amount_due` (acompte demandé ou solde). Le bouton appelle une confirmation adaptée au mode (en simulé : rappel qu'aucun débit réel n'a lieu ; en Stripe : montant et redirection), puis :

- `POST /api/orders/{id}/pay` (mode connecté) ou `POST /api/orders/track/{token}/pay` (mode public) avec `{kind: "deposit" | "balance"}` ;
- si la réponse contient `payment.checkout_url`, le navigateur est redirigé vers Stripe ;
- sinon (paiement simulé), un toast de succès s'affiche et la liste est rechargée.

Au retour de Stripe, l'URL contient `payment=success` ou `payment=cancel` (ainsi que `session_id` en cas de succès) : le script affiche le message correspondant — en succès, « Paiement confirmé. La commande sera mise à jour dès la validation par Stripe. » — puis nettoie l'URL avec `history.replaceState`. Comme le paiement Stripe dépend du webhook, une commande peut rester quelques instants `unpaid`/`deposit_paid` à l'écran si l'événement n'est pas encore arrivé ; un rechargement ultérieur affiche l'état à jour. Le devis PDF est téléchargé via `API.download` en mode connecté, ou via le lien `pdf_url` du jeton en mode public.

### 6.7 La fiche produit simple (`produit.html`, `simple-product.js`)

Le script lit `?id=` et charge `GET /api/products/{id}`. Il affiche une galerie (média principal image ou vidéo dans `#simple-stage`, vignettes cliquables), les informations du produit (catégorie, nom, commerçant, description), le stock disponible et le prix. Le bloc de commande contient un champ quantité `#simple-qty` (minimum 1, maximum = stock restant ou 1000), un rappel de la quantité (`#simple-qty-echo`) et le détail du prix (sous-total HT, TVA, total TTC) recalculé côté client à chaque changement de quantité (`refreshTotals`, avec un arrondi local à deux décimales via `roundMoney`) ; ce total est une prévisualisation, le serveur refaisant le calcul au moment de la commande.

**Visionneuse plein écran (lightbox).** Le bouton de zoom de la scène (`data-zoom`) ou un clic sur l'image principale ouvre une boîte de dialogue modale (`role="dialog"`, `aria-modal="true"`, créée à la demande et réutilisée) affichant l'image ou la vidéo en grand, le nom du produit et, lorsqu'il y a plusieurs médias, un compteur « n / total ». Des boutons précédent/suivant (masqués s'il n'y a qu'un média) et les flèches gauche/droite du clavier parcourant la galerie en boucle ; chaque changement synchronise aussi la scène et la vignette active. `Échap`, le bouton de fermeture ou un clic sur le fond ferment la visionneuse ; le focus est piégé sur les contrôles par `Tab`/`Maj+Tab`, la lecture de la vidéo de la scène est mise en pause à l'ouverture, et le focus revient à l'élément déclencheur à la fermeture.

Le formulaire (`#simple-order-form`) demande nom, e-mail, quantité, message (2000 caractères) et comporte un honeypot `website` (`#simple-website`, masqué, `tabindex="-1"`). À l'envoi, le script valide la quantité, construit la charge utile et appelle `POST /api/orders/simple`. En cas de succès, `renderConfirmation(order)` remplace le formulaire par un écran de confirmation : numéro de demande, quantité, montants, lien de suivi `mes-demandes.html?token=<tracking_token>` et lien PDF `/api/orders/track/<tracking_token>/pdf` ; en cas d'erreur, `detail` est affiché dans `#simple-error`.

### 6.8 Ce que le frontend ne fait pas (à ne pas confondre avec des fonctionnalités)

- Pas de framework, pas de routeur client, pas de rendu côté serveur : chaque page est un document HTML autonome hydraté par son module.
- Pas de cache hors-ligne ni de PWA installable : `public/sw.js` ne gère que la réception des notifications push et l'ouverture au clic.
- Pas de bouton pour `POST /api/push/test`, pas de page d'administration des comptes commerçants, pas d'internationalisation (interface entièrement en français, devise `MGA`).
- L'événement `notifications:new` est émis par `notifications.js` mais n'est écouté par aucun autre module actuellement ; le badge de l'onglet « Demandes de devis » du tableau de bord a son propre rafraîchissement via `/api/orders/pending-count`.
- Le brouillon du configurateur, la palette de personnalisation (`forma3d:customization-palette`) et la miniature de catalogue vivent respectivement dans `localStorage` et `sessionStorage` ; aucune donnée sensible n'y est stockée (jamais le JWT, qui reste dans le cookie `httpOnly`), la palette ne contient que des libellés, valeurs et suppléments d'options.

<a id="s7"></a>
## 7. Fonctionnalités métier approfondies

Cette section complète la vue d'ensemble de la section 1 : elle explique, fonction par fonction, **ce qui est autorisé, ce qui est refusé et ce qui se passe automatiquement**. C'est le matériau le plus utile pour répondre aux questions du type « comment empêchez-vous un client de modifier un prix ? » ou « que se passe-t-il si un commerçant refuse une commande déjà payée ? ».

### 7.1 Comptes, rôles et sessions

- **Deux rôles seulement** : `customer` (client) et `merchant` (commerçant). Il n'existe pas de rôle administrateur dans l'application : la création d'un compte commerçant se fait par script de démonstration (`seed_demo.py`), par promotion manuelle en base, ou via `POST /api/auth/register` avec `role: "merchant"` **uniquement si `ALLOW_MERCHANT_SELF_REGISTER=1`** (valeur par défaut : désactivé ⇒ `403`, message « Les comptes commerçants sont créés sur demande »). Le frontend force de toute façon `role: "customer"` à l'inscription.
- **Inscription** : nom obligatoire (espaces retirés), e-mail normalisé en minuscules, validé par une expression régulière simple (`^[^@\s]+@[^@\s]+\.[^@\s]+$`), unique (sinon `409`), mot de passe de 8 à 128 caractères (aucune règle de complexité au-delà de la longueur). Le mot de passe n'est jamais stocké en clair (voir 8.1).
- **Session** : jeton JWT signé HMAC-SHA256, valable **7 jours par défaut** (`JWT_EXPIRE_MINUTES=10080`), déposé dans un cookie `httpOnly` `SameSite=Lax` (voir 5.3.1). Chaque jeton porte le numéro de version `ver` du compte ; à chaque requête, `security.py` relit l'utilisateur en base et compare `ver` à `token_version`. Toute modification du mot de passe (réinitialisation ou changement) incrémente `token_version`, ce qui **invalide immédiatement toutes les sessions existantes**. La déconnexion supprime le cookie.
- **Mot de passe oublié** : réponse générique identique que l'adresse existe ou non (« Si un compte existe avec cette adresse, un e-mail de réinitialisation a été envoyé »). Si le compte existe et n'est pas un compte Google : jeton aléatoire `secrets.token_urlsafe(32)`, **seul son SHA-256 est stocké**, les jetons précédents non utilisés sont invalidés, durée de vie **30 minutes** (`PASSWORD_RESET_EXPIRE_MINUTES`), usage unique (`used_at`). En développement sans SMTP configuré, le lien est tracé dans les logs. La réinitialisation exige un jeton valide, non utilisé et non expiré (sinon `400`), enregistre le nouveau mot de passe et incrémente `token_version`.
- **Changement de mot de passe** (connecté) : exige le mot de passe actuel (sinon `400`), incrémente `token_version` puis **réémet un cookie neuf** pour ne pas déconnecter l'utilisateur courant. Un compte créé via Google (pseudo-mot de passe `!google-oauth`, voir ci-dessous) ne peut ni se connecter par mot de passe, ni en définir un par ce biais.
- **Connexion Google** : `GET /api/auth/google/login` redirige vers Google avec un `state` JWT de 10 minutes ; le callback vérifie le `state`, échange le code, récupère le profil et exige un e-mail vérifié (`email_verified`). Si le compte existe (par `google_sub` puis par e-mail), il est relié au `sub` Google ; les comptes **commerçants sont refusés** (`merchant_account`) et Google ne crée que des comptes `customer`. Les erreurs sont redirigées vers `login.html?google_error=…` avec les codes `access_denied`, `config`, `google`, `state`, `exchange`, `email`, `merchant_account`.

### 7.2 Produits : types, publication et invariants

Un produit appartient à un seul commerçant. Toutes les routes de gestion vérifient d'abord l'appartenance (`_get_owned_product` : `404` si le produit n'existe pas, `403` « Ce produit ne vous appartient pas » s'il appartient à un autre commerçant). Un produit non publié n'est visible que de son propriétaire ; pour tout autre appelant, les routes publiques répondent `404` (et non `403`) pour ne pas révéler son existence.

| Règle | Produit `customizable` | Produit `simple` |
| --- | --- | --- |
| Type | Choisi à la création, **immuable** (`ProductUpdate` n'accepte pas `product_type`) | Idem |
| Valeurs par défaut | `base_price = 0`, `tva_rate = 0`, `stock_quantity = NULL` (illimité), `description = ""`, `categorie = ""` | Idem |
| Condition pour publier | Avoir importé un modèle `.glb` | Avoir au moins un média (image ou vidéo) |
| Médias | Sans objet | 12 au maximum ; premier média = vignette par défaut, vignette modifiable ; suppression du dernier média ⇒ **dépublication automatique** |
| Données propres | Modèle GLB, miniature 3D stockée (`thumbnail_filename`), surfaces (`customization_slots`), options, images prédéfinies, éléments 3D (`model_slots` / `model_slot_options`) | Galerie `product_media` (images et vidéos) |
| Miniature | Image PNG/WebP persistée dans `thumbnails/` via `POST /api/products/{id}/thumbnail` ; affichée par le catalogue sans chargement du GLB ; générée côté dashboard avec les options de surface par défaut et les pièces 3D par défaut ; effacée si le modèle est remplacé | Vignette média (`is_thumbnail`) servie depuis `media/` |
| Routes spécifiques refusées | — | `/model`, `/thumbnail`, `/materials`, `/customization`, `/presets`, `/model-slots`, `/uploads/texture`, `POST /api/configurations` ⇒ `400` |
| Commande | Via configuration partagée (`POST /api/orders`) | Via `POST /api/orders/simple` |

**Import du modèle `.glb`** (`POST /api/products/{id}/model`) : réservé aux produits `customizable` possédant le produit ; extension `.glb` exigée, taille ≤ 50 Mo, contenu non vide, en-tête GLB et bloc JSON valides (sinon `400` « Modèle GLB invalide »). Les noms des matériaux déclarés dans le bloc JSON sont extraits (`list_materials`) et renvoyés. L'ancien fichier est supprimé après remplacement, et l'éventuelle miniature stockée du produit est effacée (colonne `thumbnail_filename` remise à vide + suppression du fichier dans `thumbnails/`) car elle représenterait un modèle obsolète.

**Miniature 3D d'un produit personnalisable** (`POST /api/products/{id}/thumbnail`) : réservée au commerçant propriétaire d'un produit `customizable` ; le fichier multipart `file` doit être un PNG ou WebP non vide, ≤ 5 Mo (`413`) et ≤ 4096 px par côté (décodage Pillow, `415` ou `400`), sinon `400`/`415` ; un produit `simple` est refusé en `400`. Le nom est généré par le serveur (`uuid4().hex` + extension `png` ou `webp`), le fichier est écrit dans `thumbnails/`, `products.thumbnail_filename` est mis à jour et l'ancien fichier est supprimé après commit. La réponse `200` contient `{thumbnail_url, thumbnail_kind: "image"}`. La miniature est **générée côté client** (rendu Three.js de `thumbnail.js`) à l'import du modèle, à la publication s'il n'en existe pas encore, ou manuellement par le commerçant depuis le tableau de bord (« Recapturer la miniature ») ; le rendu applique les options par défaut des surfaces (`resolveThumbnailDefaults`) : couleur par défaut, finition par défaut, ou couleur par défaut d'une surface image si elle propose des couleurs. Elle est ensuite servie telle quelle par le catalogue. Le fichier orphelin (ligne absente ou `thumbnail_filename` vide) est nettoyé par `purge_orphan_thumbnails()` avec le même délai de grâce que les autres uploads.

**Surfaces personnalisables** (`PUT /api/products/{id}/customization`) : le commerçant envoie la liste complète des surfaces. Règles :

- chaque surface cible un matériau **présent dans le GLB** et un seul (pas de doublon) ; un libellé est requis ; l'ordre du tableau devient la position d'affichage ;
- type `color` : au moins une option, couleur au format `#RRGGBB` ; type `finish` : au moins une option, valeur limitée à `mat`, `satin`, `brillant`, `metallique`, `brose` (`FINISH_PRESETS`) ; type `image` : options de couleur `#RRGGBB` facultatives, supplément image `image_price_delta ≥ 0`, projection parmi `auto`, `uv`, `top`, `dome`, `front`, `side` ;
- une option par défaut est garantie : la première marquée `is_default` est retenue, sinon la première option ;
- une surface existante est mise à jour **en conservant son `id`** (les commandes et configurations s'y réfèrent par identifiant d'option) mais ses options sont remplacées ; une surface absente de l'envoi est supprimée ; `allow_image` vaut `1` pour le type `image` et `0` sinon ;
- une surface qui possède encore des images prédéfinies actives **doit rester de type `image`** (sinon `400` : supprimer d'abord les images ou garder le type « Image client »).

**Images prédéfinies** (`POST /api/products/{id}/presets`, `DELETE …/presets/{preset_id}`) : le produit doit avoir un modèle, le matériau doit exister dans le GLB et correspondre à une surface de type `image` (sinon `400`), l'image est validée (PNG, JPEG ou WebP, ≤ 5 Mo, ≤ 4096 px par côté, en-tête et corps décodés par Pillow), son libellé vient du champ `label` ou du nom de fichier sans extension (tronqué à 80 caractères). La suppression est **logique** (`is_active = 0`) : une image supprimée ne peut plus être référencée par une nouvelle configuration, mais les anciennes configurations restent lisibles.

**Éléments 3D du modèle** (`/api/products/{id}/model-slots…`) : un produit `customizable` doté d'un modèle peut porter jusqu'à **12 éléments 3D** (`MAX_MODEL_SLOTS`), chacun ancré à un nœud nommé du GLB et pouvant remplacer un autre nœud. Deux types :

- **Pièce 3D (`part`)** : variantes `.glb` (≤ 50 Mo, validées par `list_materials`, stockées dans `models/`, 24 options actives maximum par élément), chacune avec libellé, supplément ≥ 0 et éventuel défaut ; le nœud remplacé est masqué tant que la pièce est montée.
- **Texte 3D (`text`)** : texte saisi par le client (longueur maximale 1–60, `MAX_MODEL_TEXT_LENGTH`), taille (0,05–2) et profondeur d'extrusion (0,005–0,5), couleurs `#RRGGBB` proposées (24 maximum) avec libellé, supplément et couleur par défaut.

Chaque élément applique une transformation relative à l'ancre (`position` ±100, `rotation` en degrés ±360, `scale` 0,001–100). L'ancre et le nœud remplacé doivent exister dans le GLB. Les options sont supprimées **logiquement** (`is_active = 0`) et une option par défaut est toujours garantie (la première ajoutée ou la première marquée `is_default` par le serveur). Supprimer un élément (ou le produit) efface les fichiers de ses variantes ; la suppression d'une option ne supprime pas immédiatement son fichier. Les sélections d'éléments 3D sont validées et tarifées par le serveur lors de la configuration (section 7.3).

**Médias d'un produit simple** : images PNG/JPEG/WebP ≤ 5 Mo (validées par Pillow, ≤ 4096 px) ; vidéos MP4 (signature `ftyp` en octets 4–7) ou WebM (signature EBML `1A 45 DF A3`) ≤ 30 Mo ; 12 médias maximum ; nom de fichier aléatoire `uuid4().hex` + extension déduite du contenu ; la vignette est le premier média tant qu'aucune vignette explicite n'est choisie, ou le média désigné par `POST …/media/{media_id}/thumbnail` ; la suppression retire le fichier et, s'il ne reste aucun média sur un produit publié, dépublie le produit.

**Suppression d'un produit** (`DELETE /api/products/{id}`) : supprime le produit et, par cascade SQL, ses surfaces, options, images prédéfinies, éléments 3D et leurs options, médias, configurations **et les commandes rattachées** ; les fichiers du produit (modèle, variantes de pièces, textures, presets, aperçus, médias, miniatures) sont supprimés du disque. C'est une opération destructrice et irréversible : le frontend demande confirmation.

### 7.3 Configurations partagées : normalisation et partage

`POST /api/configurations` enregistre une configuration et renvoie un code de partage court (`secrets.token_urlsafe(8)`, boucle de collision). Aucun compte n'est requis (l'utilisateur connecté, s'il existe, est simplement associé par `user_id`). Le produit doit exister, être **publié** (sauf si l'appelant en est le commerçant) et être de type `customizable` (`400` pour un produit simple). La route est limitée en débit (30 par 10 min et par IP).

Le serveur **ne fait jamais confiance au prix ni aux identifiants envoyés par le client** : il renormalise chaque surface à partir des tables `customization_slots`, `slot_options`, `preset_images` et `texture_uploads`, et chaque élément 3D à partir de `model_slots` et `model_slot_options` :

- **Couleur / finition** : l'`option_id` doit appartenir à la surface (sinon `400`) ; s'il est absent, l'option par défaut est prise (`is_default DESC, id ASC`). La valeur, le libellé et le supplément sont relus en base.
- **Surface image** : chaque calque doit référencer soit une image prédéfinie `is_active = 1` du même produit et du même matériau, soit un `texture_upload_id` du même produit et de la même surface (sinon `400`) ; **4 calques maximum** ; un calque sans image valide est refusé. Le format historique à une seule image (`preset_image_id` ou `texture_upload_id` à la racine) est encore accepté et converti en liste d'un calque.
- **Bornes des transformations** : `zoom` 0,5–6,0 ; `offset_x` / `offset_y` −0,5 à 0,5 ; `rotation` −180 à 180 ; valeurs non finies remplacées par défaut ; arrondi à 4 décimales. Transformation par défaut : `{zoom: 1, offset_x: 0, offset_y: 0, rotation: -90, flip_x: false, flip_y: false}`. `opacity` bornée 0–1 (défaut 1) ; `blend` limité aux 8 modes connus, repli `normal`.
- **Élément 3D `part`** : l'`option_id` doit désigner une option active de l'élément (sinon `400`) ; sans choix, l'option par défaut (ou la première active) est prise. La variante, son libellé et son supplément sont relus en base.
- **Élément 3D `text`** : le texte est débarrassé des espaces de bord ; un texte vide est ignoré (aucune entrée ni supplément) ; un texte dont la longueur (en caractères Unicode) dépasse `max_length` est refusé (`400`). La couleur doit être une option active de l'élément (défaut sinon), et son supplément s'applique dès que le texte est non vide.
- **Prix** : `total = base_price + Σ suppléments d'options + Σ image_price_delta des surfaces portant au moins un calque + Σ suppléments des éléments 3D retenus`. Le supplément image est compté **une seule fois par surface**, quel que soit le nombre de calques. Une surface image vide retombe sur l'option de couleur choisie (ou une entrée à `0` s'il n'y a aucune option).
- **Traçabilité** : la configuration stocke la liste normalisée (`selections_json`) avec, pour chaque surface, `slot_id`, `material_name`, `slot_label`, `slot_type`, l'option ou les calques (`url`, `label`, `transform`, `opacity`, `blend`), la projection et `price_delta` ; pour chaque élément 3D, une entrée `slot_kind = "model"` porte `slot_id`, `slot_type`, `slot_label`, `anchor_name`, `replace_node_name`, `transform`, `option_id`, `label`, `price_delta`, et pour une pièce `url`, pour un texte `text`, `value`/`color`, `max_length`, `text_size`, `text_depth`. `total_price` est figé à cet instant.

`GET /api/configurations/{share_code}` est **public** : il renvoie la configuration normalisée, le produit (nom, description, catégorie, prix de base, TVA, stock, `in_stock`, `model_url`) et le prix enregistré. Une configuration dont le produit a été dépublié répond `404` sauf pour son commerçant. Le code de partage sert donc de capacité : toute personne qui le possède peut relire la configuration. Les configurations anonymes sans commande sont éliminées par la maintenance (section 5.3.5).

### 7.4 Créer une demande de devis

Deux routes créent une commande, avec les mêmes notifications et le même format de réponse :

| Étape | `POST /api/orders` (configurateur) | `POST /api/orders/simple` (fiche simple) |
| --- | --- | --- |
| Corps | `share_code`, `customer_name`, `customer_email`, `quantity`, `message`, `preview_image`, `website` (honeypot) | `product_id`, `customer_name`, `customer_email`, `quantity`, `message`, `website` |
| Anti-robot | `website` non vide ⇒ `400` « Demande invalide » | Idem |
| Contrôles | Nom non vide, e-mail valide, quantité 1–1000, message ≤ 2000 ; configuration existante ; produit publié | Produit existant, de type `simple`, publié, quantité 1–1000 |
| Stock | Refusé si `stock_quantity` non nul et `quantity > stock` (message « Stock insuffisant : N unité(s) disponible(s) ») | Idem |
| Prix | `unit_price = configuration.total_price` ; TVA = `products.tva_rate` actuelle ; sous-total, TVA, total recalculés | `unit_price = products.base_price` ; mêmes calculs |
| Ligne `configuration` | Celle du `share_code` | Une configuration vide est créée (`share_code` aléatoire, `nom = ''`, `selections_json = '[]'`, `total_price = base_price`) pour réutiliser le schéma |
| Aperçu | `preview_image` normalisée en WebP (voir 8.6) | Aucun aperçu |
| Auteur | `customer_id` = utilisateur connecté s'il y en a un, sinon `NULL` (commande anonyme) | Idem |
| Effets | Notifications commerçant : in-app + SSE + push + e-mail (si SMTP configuré) ; statut `pending`, paiement `unpaid` | Idem |
| Réponse `201` | Commande sérialisée + `tracking_token` (JWT « order-track ») | Idem |

Points importants :

- Une même configuration partagée peut servir à plusieurs demandes ; chaque demande reçoit son propre identifiant et son propre jeton de suivi.
- Le tarif et la TVA sont **figés dans la commande** à la création : une modification ultérieure du produit (prix, TVA) n'altère pas les demandes existantes. Le commerçant peut ensuite ajuster la demande via la remise.
- Le `tracking_token` n'est renvoyé qu'à la création (la commande stockée en base n'est liée qu'à son `id` ; le jeton est un JWT signé contenant `order_id`, durée 30 jours par défaut, `ORDER_TRACK_EXPIRE_DAYS`). Il permet de consulter la demande sans compte via `mes-demandes.html?token=…`, de télécharger son PDF et de payer l'acompte ou le solde.
- Un utilisateur connecté retrouve en plus ses commandes dans « Mes demandes » (`GET /api/orders/mine`) ; une commande anonyme n'apparaît dans aucun compte, même si le client saisit ensuite son e-mail.

### 7.5 Traiter une demande côté commerçant

Le commerçant ne voit que les demandes liées à ses produits (`JOIN products p ON … WHERE p.merchant_id = ?`). Les listes sont triées de la plus récente à la plus ancienne ; le filtre `status` est validé (`pending`, `accepted`, `refused`, `completed`) et la recherche `q` (≤ 100 caractères) porte sur le nom du client, son e-mail, le nom du produit et le numéro de demande (jokers SQL échappés).

**Modifier le devis** (`PATCH /api/orders/{id}/quote`) — conditions cumulatives :

- demande appartenant au commerçant, statut `pending` ou `accepted` (une demande clôturée est figée : `400` « Une demande clôturée ne peut plus être modifiée ») ;
- paiement `unpaid` et **aucun montant encaissé** (`amount_paid == 0`) ;
- `discount_type` ∈ `""`, `percent`, `amount` ; `discount_value` ≥ 0 ; impossible de donner une valeur sans type (`400`), remise en pourcentage plafonnée à 100 % ; `deposit_percent` entre 0 et 100.

Le serveur recalcule la remise, la base imposable, la TVA, le total TTC et l'acompte (formules en 9.4). Si **rien n'a changé** (comparaison à 0,001 près), aucune notification ni e-mail n'est envoyé. Si le devis change : la demande est mise à jour, le client reçoit une notification `quote_updated` (+ push) et, s'il a un e-mail, un e-mail avec le nouveau récapitulatif, le lien de suivi et le PDF.

**Changer le statut ou répondre** (`PATCH /api/orders/{id}/status`) : au moins un des deux champs (`status`, `merchant_reply`) doit être fourni. Le serveur n'impose pas de matrice stricte entre les quatre statuts : chaque transition est acceptée, mais elle déclenche des effets automatiques.

| Transition | Effet sur le stock | Effet sur le paiement | Notification / e-mail |
| --- | --- | --- | --- |
| `pending` → `accepted` ou `completed` | **Décrément atomique** de la quantité | — | — |
| `refused` → `accepted` ou `completed` | Décrément atomique | — | `status_changed` au client + e-mail |
| `accepted` ↔ `completed` | Aucun (le stock est déjà retenu) | — | `status_changed` au client + e-mail |
| `pending` ↔ `refused` | Aucun | — | `status_changed` au client + e-mail |
| `accepted` ou `completed` → `pending` ou `refused` | **Restitution** du stock si `stock_quantity` n'est pas `NULL` | Si passage à `refused` avec paiement `deposit_paid` ou `paid`, le paiement devient `refunded` (remboursement Stripe si mode Stripe) | `status_changed` au client + e-mail |
| Changement de statut d'une demande au paiement `refunded` vers un statut autre que `refused` (cas typique : `refused` → `accepted`, `pending` ou `completed`) | Selon la règle d'entrée/sortie ci-dessus | **Réouverture** : `payment_status = unpaid`, `amount_paid = 0`, référence et date de paiement effacées ; un nouveau règlement est exigé | `status_changed` avec la mention « Paiement remboursé : un nouveau règlement est requis » |
| Statut inchangé, réponse modifiée | — | — | `reply_added` (corps = extrait de la réponse, 500 caractères) + e-mail |
| Statut changé et réponse modifiée | Selon transition | Selon transition | `status_changed` incluant la réponse (500 caractères) + e-mail |

Précisions :

- **Décrément atomique** : `UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ? AND stock_quantity IS NOT NULL AND stock_quantity >= ?`. Si aucune ligne n'est modifiée (stock devenu insuffisant entre-temps), la transaction est annulée et la réponse est `400` « Stock insuffisant pour accepter cette demande : N unité(s) disponible(s) », avec le stock restant réel. Deux acceptations simultanées ne peuvent donc pas vendre plus que le stock.
- **Refus après paiement en mode simulé** : la demande passe `payment_status = refunded` sans mouvement d'argent (aucun débit n'avait eu lieu).
- **Refus après paiement en mode Stripe** : le serveur appelle d'abord le remboursement Stripe de chaque session `payment_sessions` au statut `paid` de la demande ; en cas d'échec Stripe, la réponse est `502` (ou le code d'erreur du service) et **rien n'est modifié en base**. En cas de succès, les sessions passent `refunded` et la demande `refunded`. Un remboursement effectué directement dans Stripe (`charge.refunded`, remboursement total) produit le même effet via le webhook.
- **`completed` ne signifie pas « payé »** : le commerçant peut clôturer une demande non réglée (il s'agit d'un choix de gestion, pas d'un contrôle bloquant). Le paiement reste possible sur une demande `completed` tant qu'elle n'est pas payée ou remboursée.
- **Commission / historique** : aucune trace d'audit des modifications (qui a changé quoi et quand) n'est conservée au-delà de `updated_at` et du journal des événements de paiement ; c'est une limite assumée (section 13).

**Documents** : le PDF est généré par `order_pdf.py` à partir d'un instantané de la demande, archivé sous `pdfs/` avec un hash SHA-256 et un numéro de version (réutilisé si l'instantané est inchangé, nouvelle version sinon, 10 versions maximum). Réponse avec `Content-Disposition: attachment; filename="devis-F3D-<id>.pdf"` et en-têtes `X-PDF-Version`, `X-PDF-SHA256`, `X-PDF-Archived` (`new` ou `reuse`). Il est accessible au commerçant propriétaire et au client lié (`customer_id`) via `GET /api/orders/{id}/pdf` ; pour une commande anonyme, seul le PDF par jeton (`GET /api/orders/track/{token}/pdf`) est disponible. L'export CSV (`GET /api/orders/export.csv`) reprend les mêmes filtres que la liste et produit un fichier UTF-8 avec BOM, séparateur `;`, 25 colonnes (dont remise, TVA, acompte, payé, reste à payer) et protection contre l'injection de formules.

### 7.6 Paiement des demandes

Le paiement se fait soit depuis « Mes demandes » (`POST /api/orders/{id}/pay`, réservé au client propriétaire de la commande), soit depuis le lien de suivi (`POST /api/orders/track/{token}/pay`, sans compte). Les deux routes acceptent `{kind: "deposit" | "balance"}` et s'appuient sur les mêmes règles `_payment_due`.

| Statut de paiement | `kind` | Conditions | Montant dû | Nouveau statut |
| --- | --- | --- | --- | --- |
| `unpaid` | `deposit` | Acompte demandé (`deposit_amount > 0`) et non déjà réglé | `deposit_amount − amount_paid` | `paid` si le total est atteint, sinon `deposit_paid` |
| `unpaid` | `balance` | Acompte nul, ou acompte déjà entièrement réglé | `total_price − amount_paid` | `paid` |
| `unpaid` | `balance` | Acompte demandé mais non réglé | — (`400` « Réglez d'abord l'acompte demandé ») | — |
| `deposit_paid` | `balance` | — | `total_price − amount_paid` | `paid` |
| `deposit_paid` | `deposit` | — | — (`400` « L'acompte est déjà réglé ») | — |
| `paid` | tous | — | — (`400` « Cette demande est déjà payée ») | — |
| `refunded` | tous | — | — (`400` « Cette demande a été remboursée ») | — |

Autres gardes : la demande doit être au statut `accepted` ou `completed` (`400` « Cette demande doit être acceptée avant de pouvoir être payée ») ; pour un solde sans acompte dû, un montant nul donne `400` « Le solde est déjà réglé ».

**Mode simulé** (défaut, `PAYMENT_MODE=simulated`) : aucun prestataire externe. Le serveur applique immédiatement le paiement, génère une référence `SIM-<id>-<8 hex>` et renvoie `payment = {simulated: true, provider: "simulated", kind, amount, reference, status}`, avec mise à jour de `payment_status`, `amount_paid`, `payment_reference`, `paid_at`.

**Mode Stripe** (`PAYMENT_MODE=stripe`) : si `payments.is_stripe_mode()` est vrai mais que la configuration Stripe est incomplète, la création de session échoue en `PaymentError` (repli `502`). Sinon :

1. `_start_stripe_checkout` calcule le montant dû, construit les URL de retour (`mes-demandes.html?…payment=success&session_id={CHECKOUT_SESSION_ID}` et `…payment=cancel`, en conservant `token=…` si on vient du lien public), crée une session Stripe Checkout (ligne « Forma3D — Demande n°<id> (Acompte ou Solde) ») et **revérifie le montant dû** juste après : s'il a changé (`409` « Le montant dû a changé, relancez le paiement »), la session n'est pas enregistrée ;
2. une ligne `payment_sessions` est créée (`pending`, montant, devise, `session_id`, `payment_intent`) ; la réponse contient `checkout_url` et `status: "requires_payment"` ; le frontend redirige le navigateur vers Stripe ;
3. le webhook (`POST /api/payments/stripe/webhook`, `payments.py` côté routeur) vérifie la signature, enregistre l'événement dans `payment_events` (idempotence par `event_id`), puis traite `checkout.session.completed` (et `checkout.session.async_payment_succeeded`) : session connue, métadonnées cohérentes, `payment_status == "paid"`, montant et devise identiques à ceux de la session (tolérance de conversion via `amount_to_minor`), session non déjà `paid`/`refunded`, puis applique `_apply_payment(provider="stripe")` avec vérification du montant dû. La référence est l'identifiant du `payment_intent` (ou de la session). Un écart (montant, devise, métadonnées) marque l'événement `error` sans modifier la commande ; un doublon ou une session inconnue est marqué `ignored`. `checkout.session.expired` marque la session `expired` ; `charge.refunded` (remboursement total uniquement) passe les sessions concernées `refunded`, et la commande `refunded` si plus aucune session payée ne subsiste, avec notification `payment_refunded` au client éventuellement lié.

Dans les deux modes, un paiement réussi notifie le commerçant (`payment_received` : titre « Paiement reçu — demande n°… » en Stripe, « Paiement simulé reçu — demande n°… » en simulé, corps « Acompte/Solde de X MGA réglé (référence …) ») via in-app, SSE et push, et envoie un reçu par e-mail au client (si SMTP configuré). La réponse du webhook vers Stripe est toujours `200` (pour que Stripe ne réessaie pas indéfiniment) ; les erreurs internes sont consignées dans `payment_events` (`status = "error"`). Voir aussi 5.3.3.

### 7.7 Notifications, e-mails et Web Push

Toute notification est d'abord **insérée en base** (`notifications`) dans la même transaction que l'action métier, puis publiée sur le broker SSE (`broker.publish`) et poussée en tâche de fond (`BackgroundTasks`) vers le Web Push. Un e-mail est ajouté en tâche de fond quand la situation le prévoit.

| Type de notification | Destinataire | Déclencheur |
| --- | --- | --- |
| `new_order` | Commerçant | Création d'une demande (configurateur ou produit simple) |
| `quote_updated` | Client lié | Modification effective de la remise ou de l'acompte |
| `status_changed` | Client lié | Changement de statut, refus/remboursement, réouverture ; contient la réponse éventuelle |
| `reply_added` | Client lié | Réponse du commerçant modifiée sans changement de statut |
| `payment_received` | Commerçant | Paiement simulé immédiat ou webhook Stripe réussi |
| `payment_refunded` | Client lié | Remboursement total constaté via le webhook `charge.refunded` |

Les documents PDF et CSV ne passent pas par les notifications. Les e-mails disponibles (`emailer.py`) sont :

| Fonction | Destinataire | Moment |
| --- | --- | --- |
| `send_password_reset` | Utilisateur qui a demandé | Mot de passe oublié (lien + durée de validité) |
| `send_order_created` | Commerçant | Nouvelle demande (récapitulatif + lien `dashboard.html#order-<id>`) |
| `send_order_updated` | Client | Devis modifié, statut/réponse changés, remboursement (récapitulatif + lien de suivi + PDF) |
| `send_payment_receipt` | Client | Paiement réussi (simulé ou confirmé par Stripe) |

L'envoi SMTP est silencieusement ignoré si `SMTP_HOST` ou `SMTP_FROM` n'est pas configuré (`is_configured()`), avec STARTTLS par défaut, SSL optionnel, délai 10 s, connexion authentifiée si un utilisateur est fourni ; une erreur d'envoi est journalisée en avertissement sans faire échouer la requête.

Côté **Web Push**, chaque notification créée déclenche `push.dispatch_notification(user_id, notification)` en tâche de fond. Les clés VAPID proviennent de l'environnement (`VAPID_PUBLIC_KEY` et `VAPID_PRIVATE_KEY`, obligatoires ensemble) ou, en développement uniquement, d'une paire générée automatiquement et stockée dans `DATA_DIR` (`vapid_private_key.pem`, `vapid_public_key.txt`). Si aucune clé n'est disponible — cas d'une production sans clés —, l'envoi est simulé et journalisé (`simulated: true`), et l'interface indique que le push n'est pas configuré ; sinon la notification est poussée vers les abonnements de l'utilisateur (10 par utilisateur au maximum, `PUSH_TTL_SECONDS=3600`, `PUSH_TIMEOUT_SECONDS=10`), et les abonnements devenus invalides (`404`/`410`) sont supprimés. La charge utile contient `title`, `body`, `url` (`/dashboard.html#order-<id>` pour un commerçant, `/mes-demandes.html#order-<id>` pour un client, `/` sinon), `type`, `order_id`, `notification_id`, `tag` et `icon` (`/favicon.svg`). Le service worker n'affiche que le titre et le corps et ouvre l'URL rattachée au clic (voir 6.2). Les notifications ne partent que vers le **propriétaire de la notification** : une commande anonyme ne notifie jamais le client (pas de compte), d'où l'importance du lien de suivi.

### 7.8 Ce qui est public, ce qui ne l'est pas

| Catégorie | Accès | Exemples |
| --- | --- | --- |
| Public sans compte | Lecture et création | Catalogue (`GET /products`, `GET /products/{id}` s'il est publié), presets d'un produit publié, `GET /configurations/{share_code}`, `POST /configurations`, `POST /orders`, `POST /orders/simple`, `GET /orders/track/{token}`, `GET /orders/track/{token}/pdf`, `POST /orders/track/{token}/pay`, `GET /payments/config`, `GET /auth/providers`, routes Google, `POST /auth/register`, `POST /auth/login`, `POST /auth/forgot-password`, `POST /auth/reset-password`, `GET /health`, fichiers statiques (`/models`, `/uploads/...`) |
| Client connecté | Ses données | `GET /auth/me`, `POST /auth/change-password`, `GET /orders/mine`, `GET /orders/{id}/pdf` (sa commande), `POST /orders/{id}/pay` (sa commande), notifications et push |
| Commerçant connecté | Ses produits et demandes | `/products/mine`, CRUD produits, médias, modèles, personnalisation, presets, `GET /orders`, `GET /orders/pending-count`, `GET /orders/export.csv`, `PATCH /orders/{id}/quote`, `PATCH /orders/{id}/status`, `GET /orders/{id}/pdf` (ses demandes) |
| Fichiers | Par URL non devinable | Modèles, textures, presets, aperçus et médias sont servis sans contrôle d'accès, à condition de connaître le nom de fichier (UUID 32 caractères + extension) ; les préfixes sont vérifiés par expression régulière |
| Webhook Stripe | Signature HMAC | `POST /payments/stripe/webhook` |

La **commande publique** (`_serialize_public_order`) omet volontairement `customer_name`, `customer_email`, `message` et l'adresse e-mail ; elle conserve le numéro, les statuts, les montants, les sélections, l'aperçu, la réponse du commerçant, le produit et les liens publics. Le jeton de suivi est donc une **capacité** : quiconque possède le lien voit la commande (sans l'identité du client) pendant la durée de validité du jeton.

### 7.9 Ce qu'il faut retenir du métier

- Toutes les décisions sensibles (prix, stock, remise, acompte, droits d'accès) sont prises **côté serveur** ; le frontend ne fait que prévisualiser.
- Le stock n'est jamais décrémenté à la création (sauf vérification), mais seulement au passage dans `accepted` ou `completed`, de façon atomique, et restitué en sortant de ces statuts.
- Un paiement encaissé puis refusé est remboursé (Stripe) ou marqué remboursé (simulé) ; une réouverture remet le paiement à zéro.
- Le devis est modifiable tant que la demande est `pending`/`accepted` et qu'aucun euro n'a été encaissé ; les modifications notifient le client.
- Les liens publics (code de partage, jeton de suivi, URL de fichiers) sont des capacités à protéger ; les comptes ne sont pas requis pour commander.

<a id="s8"></a>
## 8. Sécurité

La sécurité du projet est volontairement **défense en profondeur** : contrôle des origines et des rôles côté serveur, validation systématique des entrées, prix recalculés côté serveur, fichiers vérifiés par leur contenu, secrets séparés de l'environnement de développement. Cette section décrit ce qui est réellement en place — et ce qui ne l'est pas.

### 8.1 Mots de passe et sessions

- **Hachage** : `hash_password` utilise `hashlib.scrypt` avec `n = 2^14`, `r = 8`, `p = 1`, un sel aléatoire de 16 octets (`secrets.token_bytes`) et une clé dérivée de 64 octets. Format stocké : `scrypt$16384$8$1$<sel hex>$<dérivé hex>`. La vérification se fait avec `hmac.compare_digest` (temps constant) et relit les paramètres stockés. Aucun mot de passe en clair n'est stocké ni journalisé.
- **Comptes inexistants** : la connexion calcule quand même un scrypt factice (`_DUMMY_PASSWORD_HASH`) avant de répondre `401` « E-mail ou mot de passe incorrect », afin de réduire les écarts de temps exploitables pour énumérer les comptes.
- **Comptes Google** : `password_hash = "!google-oauth"`. Toute valeur commençant par `!` n'est jamais acceptée par `verify_password` et déclenche le message invitant à utiliser le bouton Google ; la réinitialisation de mot de passe ignore ces comptes.
- **Jeton de session** : JWT `HS256` signé avec `SECRET_KEY` (clé symétrique lue dans l'environnement), charge utile `{sub, role, ver, iat, exp}`, durée 7 jours par défaut. Le rôle stocké dans le jeton n'est **pas** utilisé pour décider des droits : `_user_from_token` relit l'utilisateur en base et `require_merchant` lit `user["role"]` relu en base. Un jeton révoqué (version différente) est refusé.
- **Cookie** : `forma3d_session`, `HttpOnly` (inaccessible au JavaScript), `SameSite=Lax`, `Path=/`, `Secure` si `COOKIE_SECURE` (valeur par défaut : `APP_ENV=production`), `Max-Age` = durée du jeton. À la déconnexion, le cookie est supprimé avec les mêmes attributs.
- **Mode Bearer** : `ALLOW_BEARER_AUTH=true` accepte aussi `Authorization: Bearer …` (pratique pour les tests et scripts) ; il est **interdit en production** par `validate_production_config()`.
- **Jeton de suivi** : JWT distinct avec `purpose = "order-track"`, `order_id`, `exp` (30 jours par défaut). `verify_order_track_token` vérifie signature, expiration et `purpose` : un jeton de session ne peut pas être utilisé comme jeton de suivi, ni l'inverse.

### 8.2 Réinitialisation et connexion Google

- **Réinitialisation** : jeton aléatoire 256 bits (`token_urlsafe(32)`), stocké uniquement sous forme de SHA-256, à usage unique, expiration 30 minutes, invalidation des jetons antérieurs. La réponse à `forgot-password` est générique (pas d'énumération par cette route) ; le lien envoyé contient le jeton en clair une seule fois. La réinitialisation incrémente `token_version` (toutes les sessions tombent).
- **Google OAuth** : flux côté serveur avec code d'autorisation, `state` JWT signé (10 min), vérification de `email_verified`, refus des comptes commerçants, liaison par `sub` puis par e-mail, aucun mot de passe stocké. Les erreurs ne fuient pas de détail technique (codes génériques redirigés). `GOOGLE_REDIRECT_URI` peut être fixé explicitement pour éviter les redirections déduites de l'en-tête `Host`.

### 8.3 Autorisations et cloisonnement des données

L'autorisation repose sur trois dépendances FastAPI (`security.py`) :

1. `get_current_user_optional` : renvoie l'utilisateur si le cookie (ou le Bearer en mode test) est valide, sinon `None` — utilisé par les routes publiques qui s'enrichissent pour un utilisateur connu (création de commande, configuration, upload).
2. `get_current_user` : `401` « Authentification requise » si aucun utilisateur.
3. `require_merchant` : `403` « Espace réservé aux commerçants » si le rôle relu en base n'est pas `merchant`.

Chaque route sensible vérifie **en plus** la propriété :

- produits : `_get_owned_product` (`403` si autre commerçant) ;
- commandes commerçant : `row["merchant_id"] != user["id"]` ⇒ `404` « Demande introuvable » (ne révèle pas l'existence) ;
- paiement client : `row["customer_id"] != user["id"]` ⇒ `404` ;
- PDF : commerçant propriétaire **ou** client `customer_id` ; sinon `404` ;
- notifications : toujours filtrées `user_id = ?`, marquage lu limité au propriétaire (`404` sinon) ; SSE abonné à la file de l'utilisateur authentifié ;
- push : abonnement et désabonnement filtrent par `user_id` (un utilisateur ne peut pas supprimer l'abonnement d'un autre).

La garde `Layout.requireAuth` côté frontend **n'est pas une sécurité** : elle améliore seulement l'expérience ; toutes les règles ci-dessus sont appliquées par l'API.

### 8.4 Protections HTTP

**CSRF.** Le cookie de session étant `SameSite=Lax`, un formulaire ou une requête `fetch` POST depuis un autre site n'envoie déjà pas le cookie dans les navigateurs modernes. En complément, le middleware de `main.py` s'applique à toute méthode mutante (`POST`, `PUT`, `PATCH`, `DELETE`) **accompagnée du cookie de session** : si l'en-tête `Origin` est présent et n'appartient pas aux origines autorisées (`CORS_ORIGINS`, `http(s)://<Host>`, `FRONTEND_URL`), réponse `403` « Origine de la requête non autorisée » ; si `Sec-Fetch-Site` vaut `cross-site`, même refus. Il n'y a pas de jeton CSRF synchronisé ; ce contrôle par origine + `SameSite=Lax` couvre les navigateurs actuels.

**CORS.** Le middleware CORS n'est ajouté que si `CORS_ORIGINS` est configuré (liste séparée par des virgules), avec `allow_credentials=True` et méthodes/`headers` limités. Sans configuration, le navigateur est en même origine (frontend servi par FastAPI ou via le proxy du serveur de développement Vite).

**En-têtes de sécurité** ajoutés à chaque réponse par le middleware :

| En-tête | Valeur | Effet |
| --- | --- | --- |
| `Cache-Control` | `no-cache` (défaut) | Les réponses API peuvent être revalidées mais pas servies d'un cache obsolète ; le PDF force `private, no-store`, le SSE `no-cache, no-transform` |
| `X-Content-Type-Options` | `nosniff` | Empêche le reniflage MIME (utile pour les fichiers uploadés et le CSV) |
| `X-Frame-Options` | `DENY` | Interdit l'intégration dans une iframe (clickjacking) |
| `Referrer-Policy` | `no-referrer` | Ne fuit pas l'URL complète (jetons de suivi dans l'URL) vers d'autres sites |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Désactive ces capteurs |

Ces en-têtes utilisent `setdefault` : une route peut fixer une valeur plus stricte sans être écrasée. **Absents à ce jour** : `Content-Security-Policy`, `Strict-Transport-Security` (HSTS, à gérer au niveau du proxy HTTPS en production) et `X-XSS-Protection` (obsolète). Les fichiers statiques servis par le montage `StaticFiles` passent aussi par ce middleware (enregistré avant le montage) et reçoivent donc ces en-têtes.

### 8.5 Limitation de débit

Le module `rate_limit.py` implémente une fenêtre glissante : en mémoire (dictionnaire de `deque` protégé par un verrou, en repli), ou via un script Lua Redis atomique (`ZSET` + `PEXPIRE`) si `REDIS_URL` est configuré. En cas d'échec Redis, on retombe sur la mémoire locale avec un avertissement. Le dépassement renvoie `429` avec l'en-tête `Retry-After` et le message adapté. La clé client est `request.client.host` (adresse du pair TCP) ; derrière un reverse proxy, il faut que celui-ci fournisse l'adresse réelle pour ne pas partager le même quota.

| Bucket | Clé | Valeur par défaut | Routes |
| --- | --- | --- | --- |
| `login` | IP + e-mail | 10 tentatives / 15 min | `POST /auth/login` |
| `register` | IP | 5 créations / 1 h | `POST /auth/register` |
| `password_reset` | IP + e-mail (demande) ; IP + `reset` (réinitialisation) ; IP + `change:<id>` (changement) | 5 / 1 h | `POST /auth/forgot-password`, `POST /auth/reset-password`, `POST /auth/change-password` |
| `order` | IP | 10 demandes / 10 min | `POST /orders`, `POST /orders/simple` |
| `upload` | IP | 30 images / 10 min | `POST /uploads/texture` |
| `configuration` | IP | 30 configurations / 10 min | `POST /configurations` |

Les limites sont réglables par variables d'environnement (`*_RATE_LIMIT`, `*_RATE_WINDOW_SECONDS`). Les routes de gestion commerçant (imports de médias, de modèles, de presets, de commandes) ne sont pas limitées en débit au-delà de l'authentification du commerçant ; c'est un choix acceptable en mono-commerçant de démonstration, mais une limite par compte serait préférable en production multi-utilisateurs.

### 8.6 Validation des entrées et des fichiers

- **Schémas Pydantic** (`schemas.py`) : longueurs maximales sur tous les textes (nom 80, e-mail 120, message 2000, réponse 2000, recherche 100…), bornes numériques (`quantity` 1–1000, `tva_rate` 0–100, `stock_quantity` 0–1 000 000, `base_price` ≥ 0, `discount_value` ≤ 1e9, `deposit_percent` 0–100), types énumérés (`Literal`) pour les statuts, rôles, types de produit, modes de paiement, projections, types de surface et types d'élément 3D (`part`/`text`), bornes des éléments 3D (`max_length` 1–60, `text_size` 0,05–2, `text_depth` 0,005–0,5, `position` 0–1000). Les champs inconnus sont ignorés et les champs interdits (ex. `product_type` en mise à jour) ne sont pas exposés.
- **SQL** : toutes les requêtes passent par `sqlite3` avec paramètres liés (`?`), jamais par interpolation de valeurs ; la recherche `LIKE` échappe `%`, `_` et `\` ; les noms de colonnes mis à jour proviennent de listes fermées.
- **Prix** : jamais lus depuis le client ; relus en base (options, suppléments, configuration, produit) et recalculés à chaque étape (voir section 9).
- **Uploads d'images** : limite de taille lue avant stockage (`MAX_IMAGE_SIZE = 5 Mo`), vérification par Pillow (`Image.open().verify()` puis `load()`), formats autorisés PNG/JPEG/WebP uniquement, dimensions ≤ 4096 px, nom aléatoire `uuid4().hex` + extension **déduite du format détecté** (pas du nom fourni), stockage hors du répertoire statique, service par une route qui valide le nom contre `^[0-9a-f]{32}\.(png|jpg|webp)$` et fixe le `Content-Type` d'après l'extension. Aucun SVG n'est accepté (pas de risque de script embarqué).
- **Vidéos** : limite 30 Mo, vérification des octets magiques (`ftyp` ou signature EBML), extension déduite, même schéma de nom et de service.
- **GLB** : 50 Mo maximum, extension `.glb`, validation de l'en-tête binaire (magie, version 2) et du bloc JSON (`glb.py`), extraction des seuls noms de matériaux et des nœuds ; le fichier n'est jamais exécuté côté serveur, il est seulement servi puis interprété par Three.js dans le navigateur. Les variantes de pièces 3D suivent les mêmes contrôles (`.glb`, ≤ 50 Mo, `list_materials`), avec un nom UUID dans `models/`.
- **Éléments 3D** : toutes les routes de gestion vérifient le produit et l'élément (`_get_owned_product`, `_get_owned_model_slot`) ; le type de l'élément est contrôlé avant d'accepter une variante (pièce) ou une couleur (texte) ; l'ancre et le nœud remplacé doivent exister dans le GLB ; les transformations, longueurs de texte, tailles et suppléments sont bornés côté schéma et renormalisés côté serveur ; les textes sont limités à 60 caractères (`MAX_MODEL_TEXT_LENGTH`) et les listes à 12 éléments / 24 options ; couleur de texte validée par `^#[0-9a-fA-F]{6}$`. Les sélections client sont resolues en base, jamais prises pour argent comptant.
- **Aperçu de commande** : chaîne base64 limitée à 2,2 M caractères (Pydantic), décodage strict, rejet si > 1,5 Mo, `verify()`/`load()` Pillow, formats PNG/JPEG/WebP, dimensions ≤ 4096 px, redimensionnement à 1600 px maximum puis **ré-encodage complet en WebP** (qualité 85, `method=4`), nouveau nom aléatoire. Un fichier corrompu ou d'un autre type est refusé (`415`).
- **Honeypot** : champ `website` caché dans les formulaires de commande ; s'il est rempli, la réponse est `400` « Demande invalide » sans autre traitement (les robots simples sont écartés, pas les attaques ciblées).
- **CSV** : toute cellule texte commençant par `=`, `+`, `-`, `@`, tabulation ou retour chariot est préfixée d'une apostrophe (`_csv_safe`) pour neutraliser l'injection de formules dans Excel/LibreOffice ; les nombres utilisent la virgule décimale et le BOM UTF-8 est ajouté ; l'en-tête `nosniff` est repris.
- **XSS** : aucune donnée utilisateur n'est injectée sans échappement dans le frontend (`escapeHtml` avant `innerHTML`, ou `textContent`) ; les aperçus et images sont servis avec un type sûr ; l'absence de CSP reste une faiblesse de défense en profondeur, pas une faille exploitable directement si l'échappement est respecté.
- **JSON / pagination / taille** : aucune pagination n'existe sur les listes (volumes attendus faibles en démo) ; les réponses sont proportionnées aux données de l'utilisateur.

### 8.7 Secrets et garde-fous de production

- **Secrets hors du code** : `SECRET_KEY`, identifiants SMTP, clés Stripe, clés VAPID, google client secret, etc. sont lus dans l'environnement (ou un fichier `.env` local chargé par `config._load_dotenv` avec `os.environ.setdefault`). `.env` et `backend/data/` sont exclus de Git (`.gitignore`) et de l'image Docker (`.dockerignore`), avec les `node_modules/`.
- **Validation au démarrage** (`validate_production_config()`, appelée dans `lifespan` avant `init_db`) : si `APP_ENV=production`, l'application refuse de démarrer lorsque `SECRET_KEY` vaut la valeur de développement ou fait moins de 32 caractères, lorsque `ALLOW_BEARER_AUTH` est actif, ou lorsque `PAYMENT_MODE=stripe` sans `STRIPE_SECRET_KEY` et `STRIPE_WEBHOOK_SECRET`. Par ailleurs, une paire VAPID incomplète ou un `PAYMENT_MODE` inconnu lèvent une erreur au chargement de la configuration (dans tous les environnements).
- **Paiements** : en mode simulé, aucun appel Stripe n'est effectué ; en mode Stripe, la signature du webhook est vérifiée (HMAC, tolérance 300 s), les montants et devises sont réconciliés, et les événements sont idempotents.
- **Défauts de développement** : `DEMO_MERCHANT`/`DEMO_CUSTOMER` sont créés par `seed_demo.py` ; leurs identifiants sont publics dans le README et les tests E2E, et ne doivent pas être utilisés en production.

### 8.8 Couverture par les tests et limites connues

| Domaine | Tests représentatifs |
| --- | --- |
| Cookie, déconnexion, CSRF | `test_phase1_security.py::test_cookie_auth_logout_and_csrf` |
| Réinitialisation, invalidation des sessions | `test_phase1_security.py::test_password_reset_flow_and_session_invalidation`, `test_change_password_rotates_session`, `test_google_only_account_cannot_change_password` |
| Limites de débit, en-têtes, garde prod | `test_auth_rate_limits`, `test_security_headers_and_health`, `test_production_config_guard` (même fichier) ; `test_api.py::test_honeypot_and_order_rate_limit`, `test_upload_texture_permissions_rate_limit_and_orphan_purge` ; `test_phase6_redis.py::test_rate_limit_uses_redis_script_and_retry_after` |
| Validation des calques, fusion, prix | `test_phase3_layers_sse.py::test_image_layers_validation_max_and_single_price`, `test_image_layer_blend_modes_whitelist` |
| Cloisonnement des rôles / produits | `test_phase2_commerce.py::test_stock_lifecycle_and_refund_on_refusal`, `test_stock_decrement_guard_is_atomic`, `test_phase3_layers_sse.py::test_sse_stream_sync_live_and_heartbeat` |
| Éléments 3D (pièces et texte) | `test_model_slots.py::test_glb_node_listing`, `test_model_slots_flow_configurations_and_cleanup`, `test_model_slot_requires_customizable_product`, `test_pdf_displays_model_selections` ; E2E `model-elements.spec.js` |
| Stripe | `test_phase5_stripe.py::test_stripe_checkout_webhook_idempotence_refund`, `test_stripe_webhook_reconciles_external_refund_and_tracked_checkout`, `test_payment_config_modes` |
| Push | `test_phase4_push.py::test_push_config_and_subscription_validation`, `test_push_dispatch_simulated_real_and_route` |
| Fichiers orphelins / PDF | `test_api.py::test_purge_orphan_previews`, `test_phase2_commerce.py::test_pdf_archive_versions_hash_and_purge` |

**Limites de sécurité assumées** (à citer honnêtement dans le rapport, et reprises en section 13) :

- pas de vérification d'adresse e-mail à l'inscription, pas de 2FA, pas de verrouillage de compte au-delà du rate limit ;
- `POST /auth/logout` et la suppression du cookie n'invalident pas un jeton déjà dérobé tant que `token_version` ne change pas (JWT sans liste de révocation) ; la durée de vie est de 7 jours par défaut ;
- `/api/docs` et `/api/openapi.json` sont exposés sans authentification, y compris en production (la documentation Swagger peut faciliter la reconnaissance) ;
- pas de CSP ni de HSTS émis par l'application ; pas de journal d'audit des actions commerçant ;
- rate limits en mémoire non partagés entre plusieurs processus si Redis n'est pas configuré ; `client_ip` dépend de la configuration du proxy pour l'adresse réelle ;
- les URL de fichiers sont des capacités non devinables (UUID) mais ne sont pas vérifiées par session ; un lien de suivi ou un code de partage fuité reste utilisable jusqu'à expiration (30 jours pour le suivi) ;
- anti-robot par honeypot seulement (pas de CAPTCHA).
- la réponse `409` « Un compte existe déjà avec cet e-mail » à l'inscription révèle l'existence d'un compte (assumé pour l'ergonomie).

### 8.9 Ce qu'il faut retenir de la sécurité

- Mots de passe scrypt salés, jetons JWT signés en cookie `HttpOnly`/`SameSite=Lax`, révocation par `token_version`, autorisations revérifiées en base à chaque requête.
- CSRF par `SameSite=Lax` + contrôle d'origine, en-têtes de sécurité de base, rate limits ciblés avec repli mémoire/Redis.
- Aucune confiance dans les données client : prix, stocks, appartenance des fichiers et des surfaces sont toujours relus côté serveur.
- Les limites (pas de vérification e-mail, pas de CSP/HSTS, docs publics, pas de révocation immédiate des JWT, liens-capacités) sont identifiées et documentées ; elles ne remettent pas en cause les invariants protégés (paiement, prix, rôles).

<a id="s9"></a>
## 9. Règles de calcul et machines à états

Cette section rassemble les formules appliquées par le code et les états possibles d'une demande. Tous les montants sont en **ariary malgache (MGA)** dans l'interface ; le code est agnostique de la devise (la TVA et les prix sont des nombres, la devise d'affichage est `MGA`).

### 9.1 Monnaie, arrondis et tolérances

- En base, les montants sont des `REAL` SQLite ; en Python, `_round_money(value)` fait `round(float(value or 0), 2)` (arrondi au plus proche à deux décimales) et est appliqué **après chaque opération** (remise, TVA, total, acompte, cumul payé). L'arithmétique flottante peut produire des artefacts (par exemple `0.1 + 0.2`), d'où l'arrondi systématique et le test `test_money_totals_rounding_stability`.
- Les comparaisons de montants utilisent une **tolérance de 0,005** : par exemple `amount_paid >= total_price - 0.005` déclenche `paid`, et un montant attendu de Stripe est comparé à `abs(attendu - dû) > 0.005` près. C'est la moitié de la plus petite unité manipulée (0,01) arrondie, ce qui absorbe les résidus flottants sans masquer un vrai écart d'arrondi.
- Côté navigateur, `roundMoney(v) = Math.round(v * 100) / 100` (fiche simple) et `Math.round` dans le configurateur servent uniquement à l'**affichage** ; le serveur recalcule tout au moment d'enregistrer la configuration ou la commande. En cas d'écart d'arrondi sur un demi-centime exact (rare), la valeur serveur fait foi.
- Pour Stripe, `amount_to_minor(montant, devise)` convertit le montant en unité mineure entière (× 100 pour une devise à deux décimales, × 1 pour une devise sans décimale, liste `ZERO_DECIMAL_CURRENCIES` qui inclut `mga`). La devise est envoyée en minuscules et comparée en minuscules dans le webhook.

### 9.2 Prix d'une configuration

Lors de `POST /api/configurations`, le serveur calcule :

```
total = base_price
      + Σ (price_delta de l'option choisie pour chaque surface color/finish)
      + Σ (image_price_delta de chaque surface image portant au moins un calque)
      + Σ (price_delta de l'option retenue pour chaque élément 3D)
```

Règles associées :

- une surface `color` ou `finish` sans option envoyée utilise l'option par défaut de la surface (`is_default` sinon la première par `id`) ;
- une surface `image` avec **au moins un calque** ajoute `image_price_delta` une seule fois, que la surface porte 1 ou 4 calques ; les calques supplémentaires ne coûtent rien de plus ;
- une surface `image` sans calque est traitée comme une surface de couleur : l'option éventuellement choisie ajoute son `price_delta`, ou 0 s'il n'y a pas d'option ;
- un élément 3D `part` sans choix utilise la variante par défaut et ajoute son supplément ; un élément 3D `text` sans texte n'ajoute rien, et avec texte ajoute le supplément de la couleur retenue (défaut si absente) ;
- les suppléments négatifs sont refusés à la configuration des surfaces et des éléments 3D (`price_delta ≥ 0`, `image_price_delta ≥ 0`) ; la TVA n'est **pas** incluse dans le total de la configuration, qui est un prix HT ;
- le total est arrondi une fois à 2 décimales (`round(total + model_total, 2)`).

Exemple : produit à `base_price = 120 000 MGA`, surface « Corps » en couleur avec option `Rouge` à `+15 000`, surface « Motif » de type image avec `image_price_delta = 8 000` et deux calques, pièce « Logo » par défaut à `+5 000` et texte « Gravure » avec couleur `Or` à `+3 000`. Total configuration = `120 000 + 15 000 + 8 000 + 5 000 + 3 000 = 151 000 MGA HT`.

### 9.3 Prix d'une demande (devis)

À la création d'une commande, le serveur part du prix unitaire figé (`unit_price = configuration.total_price`, ou `product.base_price` pour un produit simple), de la quantité (1 à 1000) et du taux de TVA **actuel** du produit (`products.tva_rate`, 0 à 100) :

```
sous_total_ht  = arrondi(unit_price × quantité)
remise         = 0                                (à la création)
base_imposable = arrondi(sous_total_ht - remise)
tva            = arrondi(base_imposable × tva_rate / 100)
total_ttc      = arrondi(base_imposable + tva)
acompte        = 0                                (à la création)
```

Le sous-total et la TVA sont stockés dans `orders` (`subtotal`, `tva_rate`, `tva_amount`, `total_price`) et ne sont plus recalculés à partir du produit. Le prix unitaire, le taux de TVA et le total sont donc **figés** dans la demande ; seule la remise (et l'acompte qui en découle) peut être ajustée ensuite par le commerçant. Les modifications ultérieures du produit (prix de base, TVA) n'affectent que les nouvelles demandes.

### 9.4 Remise et acompte

Lors de `PATCH /api/orders/{id}/quote`, le serveur recalcule, à partir du `subtotal` et du `tva_rate` figés de la demande :

```
si discount_type == "percent" :
    remise = arrondi(sous_total_ht × min(max(discount_value, 0), 100) / 100)
si discount_type == "amount" :
    remise = arrondi(min(max(discount_value, 0), sous_total_ht))
sinon :
    remise = 0

base_imposable = arrondi(sous_total_ht - remise)
tva            = arrondi(base_imposable × tva_rate / 100)
total_ttc      = arrondi(base_imposable + tva)

acompte = arrondi(total_ttc × deposit_percent / 100)      (0 ≤ deposit_percent ≤ 100)
```

La remise en montant est donc **plafonnée automatiquement au sous-total** (jamais de base imposable négative) ; une remise en pourcentage est bornée à 100 % (et refusée au-delà). La TVA est calculée sur le montant **après remise**. L'acompte est un pourcentage du **total TTC** (pas du HT).

**Exemple chiffré complet.** Produit à 135 000 MGA HT l'unité, quantité 2, remise 10 %, TVA 20 %, acompte 30 % :

| Grandeur | Calcul | Résultat (MGA) |
| --- | --- | --- |
| Prix unitaire HT | — | 135 000,00 |
| Sous-total HT | 135 000 × 2 | 270 000,00 |
| Remise (10 %) | 270 000 × 10 / 100 | 27 000,00 |
| Base imposable | 270 000 − 27 000 | 243 000,00 |
| TVA (20 %) | 243 000 × 20 / 100 | 48 600,00 |
| **Total TTC** | 243 000 + 48 600 | **291 600,00** |
| Acompte (30 %) | 291 600 × 30 / 100 | 87 480,00 |
| Solde attendu | 291 600 − 87 480 | 204 120,00 |

### 9.5 Montant dû et règlements

Le montant affiché comme dû (`amount_due`) est recalculé à la lecture à partir du statut et des montants enregistrés :

```
si payment_status ∈ {paid, refunded} : amount_due = 0
si payment_status == deposit_paid    : amount_due = max(0, arrondi(total_ttc − amount_paid))
si payment_status == unpaid et acompte > 0 : amount_due = max(0, arrondi(acompte − amount_paid))
sinon                                : amount_due = max(0, arrondi(total_ttc − amount_paid))
```

Lors d'un paiement (`_payment_due` puis `_apply_payment`) :

- un paiement `deposit` exige que `payment_status` soit `unpaid` (ou `deposit_paid` sans acompte entier réglé), que l'acompte soit strictement positif et non déjà réglé ; le montant dû est le reste d'acompte. Après paiement, `amount_paid` est augmenté du montant dû et le statut devient `paid` si `amount_paid ≥ total_ttc − 0.005`, sinon `deposit_paid` (cas d'un acompte strictement inférieur au total) ;
- un paiement `balance` exige que l'acompte soit réglé si un acompte est demandé (ou qu'il n'y en ait pas) ; le montant dû est `total_ttc − amount_paid` ; le statut devient `paid` ;
- un paiement n'est possible que sur une demande `accepted` ou `completed` non remboursée et non déjà payée ; sinon `400` ;
- en mode Stripe, le montant dû est aussi vérifié à la création de la session puis à la réception du webhook (`409` ou événement `error` si écart), ce qui évite qu'un devis modifié entre-temps permette de payer l'ancien montant.

Suite de l'exemple (total 291 600, acompte 87 480) :

1. Le client paie l'acompte ⇒ `amount_paid = 87 480`, `payment_status = deposit_paid`, `amount_due = 291 600 − 87 480 = 204 120`.
2. Le client paie le solde ⇒ `due = 204 120`, `amount_paid = 291 600`, `payment_status = paid`, `amount_due = 0`.
3. Si le commerçant refuse ensuite la demande ⇒ `payment_status = refunded` (remboursement Stripe de 291 600 via `payment_sessions` ou simple marquage en simulé), `amount_due = 0` ; la demande refuse. S'il la rouvre (`accepted`, `completed`, `pending`), `payment_status = unpaid`, `amount_paid = 0`, références/date effacées : le client doit régler à nouveau (acompte puis solde selon le devis courant).

### 9.6 Machines à états

**Statut de la demande (`orders.status`)** — le serveur n'interdit aucune transition, mais le stock et le paiement réagissent automatiquement. Les flèches ci-dessous couvrent les 12 transitions possibles entre états distincts.

```mermaid
stateDiagram-v2
    state "En attente (pending)" as pending
    state "Acceptée (accepted)" as accepted
    state "Refusée (refused)" as refused
    state "Terminée (completed)" as completed

    [*] --> pending: création (configurateur ou fiche simple)
    pending --> accepted: décrément du stock si défini
    pending --> completed: décrément du stock si défini
    pending --> refused: aucun effet stock
    refused --> accepted: nouveau décrément du stock
    refused --> completed: nouveau décrément du stock
    refused --> pending: aucun effet stock
    accepted --> pending: restitution du stock
    accepted --> refused: restitution du stock et remboursement si payé
    accepted --> completed: aucun effet stock
    completed --> accepted: aucun effet stock
    completed --> pending: restitution du stock
    completed --> refused: restitution du stock et remboursement si payé

    note right of refused
      Passage à refused avec paiement deposit_paid ou paid :
      payment_status devient refunded (refund Stripe en mode stripe).
      Tout changement de statut d'une demande dont le paiement est refunded
      vers un statut autre que refused réinitialise le paiement à unpaid.
    end note
```

**Statut de paiement (`orders.payment_status`)** :

```mermaid
stateDiagram-v2
    state "Non payé (unpaid)" as unpaid
    state "Acompte réglé (deposit_paid)" as deposit_paid
    state "Payé (paid)" as paid
    state "Remboursé (refunded)" as refunded

    [*] --> unpaid: création de la demande
    unpaid --> paid: solde intégral sans acompte dû
    unpaid --> deposit_paid: acompte réglé (amount_paid < total)
    deposit_paid --> paid: solde réglé
    deposit_paid --> refunded: refus du commerçant ou remboursement Stripe
    paid --> refunded: refus du commerçant ou remboursement Stripe total
    refunded --> unpaid: réouverture de la demande (amount_paid remis à 0)

    note right of paid
      Un acompte égal à 100 % du total passe directement de unpaid à paid.
      Le webhook charge.refunded (remboursement total) et le refus
      côté commerçant sont les deux chemins vers refunded.
    end note
```

**Stock (`products.stock_quantity`)** :

```mermaid
stateDiagram-v2
    state "Stock disponible" as free
    state "Stock retenu (accepted ou completed)" as held

    [*] --> free
    free --> held: entrée dans accepted ou completed (UPDATE conditionnel)
    held --> free: sortie vers pending ou refused (stock += quantité)

    note right of held
      Uniquement si stock_quantity est non NULL (NULL = illimité).
      Le décrément échoue si stock_quantity < quantité : la transition
      est refusée en 400 et la transaction est annulée.
    end note
```

**Cycle de vie d'une configuration** : une configuration est créée anonymement ou par un client (`POST /configurations`), devient éventuellement la pièce jointe d'une ou plusieurs commandes via son `share_code`, puis est conservée tant que le produit existe (suppression en cascade avec le produit) ; les configurations anonymes sans commande sont purgées par la maintenance, et les fichiers de textures non référencés le sont aussi (avec un délai de grâce).

### 9.7 Ce qu'il faut retenir des calculs

- Les formules sont **courtes et centralisées** dans `orders.py` (`_compute_totals`, `_financial_fields`, `_payment_due`) et `configurations.py` (`_normalize_selection`), ce qui facilite les tests unitaires et la vérification manuelle.
- La TVA est calculée après remise, l'acompte sur le TTC, et les montants sont arrondis à chaque étape avec une tolérance de 0,005 pour les comparaisons.
- Les prix sont figés dans la configuration puis dans la commande ; seule la remise (et l'acompte) reste modifiable, uniquement avant tout encaissement.
- Le stock suit un cycle disponible ⇄ retenu (accepted/completed) avec mise à jour atomique conditionnelle.
- Le paiement suit un cycle `unpaid → deposit_paid → paid` avec remboursement (`refunded`) et réouverture éventuelle (`unpaid`) ; Stripe et le mode simulé partagent exactement les mêmes règles de montant dû.

---

<a id="s10"></a>
## 10. Scénarios de bout en bout

Cette section relie tout ce qui précède en suivant **six parcours réels** de l'interface jusqu'à la base de données et aux effets de bord. Les diagrammes de séquence sont volontairement au niveau des routes HTTP et des fonctions clés : ils servent de fil conducteur pour expliquer le projet à l'oral ou pour retrouver un comportement dans le code. Conventions : `->>` appel ou action, `-->>` réponse, `--)` tâche asynchrone (SSE, `BackgroundTasks`), les numéros sont générés par `autonumber`.

### 10.1 Parcours compte : inscription, réinitialisation, changement de mot de passe

**Inscription et ouverture de session.**

```mermaid
sequenceDiagram
    autonumber
    participant U as Utilisateur
    participant F as auth.js
    participant A as API auth
    participant DB as SQLite
    U->>F: soumet le formulaire d'inscription
    F->>A: POST /api/auth/register
    A->>A: validation Pydantic, force du mot de passe, rate limit IP
    A->>DB: vérifie l'unicité de l'e-mail, INSERT users (rôle customer par défaut, hash scrypt, token_version = 1)
    DB-->>A: utilisateur créé
    A-->>F: 201 + cookie httpOnly forma3d_session (JWT HS256)
    F-->>U: redirection vers la page demandée (paramètre next)
```

**Mot de passe oublié puis réinitialisation.** Le flux est identique pour tous les comptes locaux ; un compte créé via Google (marqueur `!google-oauth`) n'a pas de mot de passe local à réinitialiser.

```mermaid
sequenceDiagram
    autonumber
    participant U as Utilisateur
    participant F as Frontend
    participant A as API auth
    participant DB as SQLite
    participant BG as Tâche de fond
    U->>F: demande « mot de passe oublié »
    F->>A: POST /api/auth/forgot-password {email}
    A->>A: rate limit IP + e-mail
    alt compte local existant
        A->>DB: invalide les anciens jetons, INSERT password_reset_tokens (hash SHA-256 du jeton, expiration 30 min)
        A--)BG: send_password_reset (lien /reinitialiser-mot-de-passe.html?token=...)
        Note over A,DB: en développement sans SMTP configuré, le lien est écrit dans les journaux (niveau INFO)
    end
    A-->>F: 200 générique, que le compte existe ou non (anti-énumération)
    U->>F: ouvre le lien et saisit le nouveau mot de passe
    F->>A: POST /api/auth/reset-password {token, password}
    A->>DB: cherche le hash non utilisé et non expiré, UPDATE password_hash et token_version = token_version + 1, marque le jeton utilisé
    A-->>F: succès — toutes les sessions précédentes sont invalidées
```

**Changement de mot de passe depuis « Mon compte »** (`POST /api/auth/change-password`, authentifié) : le mot de passe actuel est vérifié, le hash est remplacé, `token_version` est incrémenté **et** un nouveau cookie est émis dans la même réponse pour ne pas déconnecter l'utilisateur courant. Toutes les autres sessions deviennent invalides. Un compte Google ne peut pas utiliser cette route (pas de mot de passe local). Les détails de sécurité (scrypt, cookie, CSRF, `token_version`) sont en 7.1 et 8.1.

### 10.2 Du configurateur 3D à la demande de devis partagée

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant CV as Configurateur 3D (configurator.js, viewer.js)
    participant A as API FastAPI
    participant DB as SQLite
    participant B as Broker SSE
    participant BG as Tâches de fond
    participant M as Commerçant (dashboard)
    C->>CV: choisit un produit publié
    CV->>A: GET /api/products/{id}
    A-->>CV: produit + modèle GLB + surfaces/options + images prédéfinies + éléments 3D
    C->>CV: options couleur/finition, calques d'images (4 maximum), variantes de pièces, texte et couleur 3D
    opt Texture personnalisée
        CV->>A: POST /api/uploads/texture (multipart)
        A-->>CV: texture validée + identifiant
    end
    CV->>A: POST /api/configurations {product_id, selections, model_selections}
    A->>DB: renormalise surfaces et éléments 3D, recalcule le prix depuis les tables
    A->>DB: INSERT configurations (share_code, total_price figé)
    A-->>CV: share_code + configuration normalisée + total_price
    opt Plus tard : ouverture du lien de partage
        CV->>A: GET /api/configurations/{share_code}
        A-->>CV: configuration + produit, sur un autre poste ou sans localStorage
    end
    C->>CV: clique « Demander un devis »
    CV->>CV: capture l'aperçu WebGL (data URL)
    CV->>A: POST /api/orders {share_code, client, quantité, message, preview_image, website}
    A->>A: rate limit, honeypot, validation nom/e-mail, normalisation WebP de l'aperçu
    A->>DB: contrôle configuration, produit publié et stock ; calcule les totaux
    A->>DB: INSERT orders (pending/unpaid) + notification new_order pour le commerçant
    A--)B: publish(user_id commerçant, "notification", notification)
    A--)BG: dispatch push + e-mail commerçant
    A-->>CV: 201 commande sérialisée + tracking_token (JWT 30 jours)
    CV-->>C: confirmation et lien mes-demandes.html?token=...
    B-->>M: événement SSE "notification"
    M->>M: badge, toast et compteur des demandes en attente
```

À noter : la configuration partagée est enregistrée **avant** la demande de devis ; le devis référence cette configuration par son `share_code`. Le serveur ne reçoit jamais de prix du navigateur : il relit la configuration, le produit et la TVA en base (voir 7.3 et 7.4). Les tâches de fond (push, e-mail) s'exécutent après la réponse HTTP ; un échec d'envoi n'annule jamais la commande.

### 10.3 Traitement commerçant : devis, acceptation, stock et temps réel

```mermaid
sequenceDiagram
    autonumber
    participant M as Commerçant (dashboard.js)
    participant A as API orders
    participant DB as SQLite
    participant B as Broker SSE
    participant BG as Tâches de fond
    participant C as Client (mes-demandes ou lien de suivi)
    M->>A: GET /api/notifications/stream (SSE)
    M->>A: PATCH /api/orders/{id}/quote {discount_type, discount_value, deposit_percent}
    A->>DB: vérifie statut pending/accepted, paiement unpaid, amount_paid = 0
    A->>DB: recalcule remise, TVA, total et acompte ; UPDATE orders
    opt Le devis a réellement changé et la demande est liée à un compte
        A->>DB: INSERT notifications (client, quote_updated)
        A--)B: publish(...)
        A--)BG: dispatch push
    end
    opt Le devis a changé et une adresse e-mail est renseignée
        A--)BG: send_order_updated (nouveau récapitulatif, lien de suivi, PDF)
    end
    A-->>M: commande mise à jour
    B-->>C: événement SSE si le client est connecté sur son compte
    Note over C: un client anonyme n'a pas de SSE : il consulte le devis actualisé via son lien de suivi ou son e-mail
    M->>A: PATCH /api/orders/{id}/status {status: "accepted", merchant_reply}
    A->>DB: _decrement_stock atomique (stock insuffisant ⇒ 400 et rollback complet)
    A->>DB: UPDATE orders + INSERT notification client (status_changed ou reply_added)
    A--)B: publish(...)
    A--)BG: dispatch push + send_order_updated
    A-->>M: commande mise à jour (statut accepted, stock décrémenté)
    B-->>C: événement SSE
```

Points d'attention : la mise à jour du devis n'envoie **rien** si les montants n'ont pas changé (comparaison à 0,001 près) ; l'acceptation est le moment où le stock est réellement réservé (décrément atomique dans la même transaction que le changement de statut) ; un refus après encaissement rembourse et libère le stock (voir machine à états en 9.6).

### 10.4 Paiement : acompte, solde et remboursement en mode simulé

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (mes-demandes.js)
    participant A as API orders
    participant DB as SQLite
    participant B as Broker SSE
    participant BG as Tâches de fond
    participant M as Commerçant
    C->>A: GET /api/payments/config
    A-->>C: {mode: "simulated", provider: "simulated", ...}
    C->>A: POST /api/orders/track/{token}/pay {kind: "deposit"}
    Note over C,A: ou POST /api/orders/{id}/pay {kind} pour une demande rattachée à un compte client
    A->>A: _payment_due : vérifie le statut, l'acompte exigé et calcule le montant dû
    A->>DB: UPDATE orders (payment_status = deposit_paid, amount_paid, référence SIM-<id>-<8 hex>, paid_at)
    A->>DB: INSERT notification payment_received pour le commerçant
    A--)B: publish(...)
    A--)BG: dispatch push commerçant + send_payment_receipt au client
    A-->>C: commande publique + bloc payment (simulated: true, statut deposit_paid)
    B-->>M: notification SSE
    Note over C,M: Plus tard — solde (kind: "balance") : amount_paid atteint total_price, payment_status = paid
    opt Refus après encaissement
        M->>A: PATCH /api/orders/{id}/status {status: "refused"}
        A->>DB: payment_status = refunded + notification status_changed au client lié
        A--)BG: push + e-mail
        Note over A,DB: si la demande est ensuite rouverte (statut ≠ refused), payment_status repasse unpaid et amount_paid est remis à 0
    end
```

En mode simulé, aucun appel réseau n'est effectué : la référence `SIM-…` est générée par `_apply_payment`, et le bloc `payment` de la réponse indique `simulated: true`. Le client anonyme (jeton de suivi) et le client connecté (propriétaire de la commande) suivent exactement les mêmes règles de montant dû ; le commerçant reçoit une notification `payment_received` à chaque règlement.

### 10.5 Paiement Stripe Checkout et webhook signé

```mermaid
sequenceDiagram
    autonumber
    participant C as Client (mes-demandes.js)
    participant A as API orders
    participant P as Module payments
    participant S as API Stripe
    participant W as Stripe (webhooks)
    participant DB as SQLite
    participant B as Broker SSE
    participant BG as Tâches de fond
    participant M as Commerçant
    C->>A: GET /api/payments/config
    A-->>C: {mode: "stripe", configured: true, ...}
    C->>A: POST /api/orders/track/{token}/pay {kind}
    A->>P: _start_stripe_checkout : calcule le montant dû, construit success_url et cancel_url
    P->>S: POST /v1/checkout/sessions (clé secrète, line_items, metadata order_id/kind, mode=payment)
    S-->>P: session id + url
    P-->>A: session
    A->>DB: revérifie que le montant dû n'a pas changé (sinon 409), INSERT payment_sessions (status pending)
    A-->>C: payment.checkout_url
    C->>S: redirection vers Stripe Checkout et paiement
    S->>W: événement de paiement
    W->>A: POST /api/payments/stripe/webhook (en-tête Stripe-Signature)
    A->>P: verify_webhook_signature (HMAC, tolérance 300 s)
    A->>DB: INSERT OR IGNORE payment_events (event_id unique) — doublon ⇒ réponse immédiate
    alt checkout.session.completed ou checkout.session.async_payment_succeeded
        A->>DB: session connue, metadata et montant/devise conformes, session non déjà payée
        A->>DB: _apply_payment(provider="stripe", expected_amount=session.amount) puis payment_sessions paid
        A--)B: publish notification payment_received au commerçant
        A--)BG: dispatch push commerçant + e-mail de reçu au client
    else checkout.session.expired
        A->>DB: payment_sessions pending ⇒ expired
    else charge.refunded (remboursement total)
        A->>DB: sessions refunded ; commande refunded si plus aucune session payée ; notification payment_refunded
    end
    A-->>W: 200 {received: true, result: ...}
    W-->>S: accusé de réception
    S-->>C: retour vers mes-demandes.html?payment=success&session_id=...
    C->>C: message « Paiement confirmé... » et rechargement de l'état
    Note over C,A: le webhook peut arriver avant ou après le retour du navigateur ; seule sa réception fait passer la commande à jour
    Note over A,M: en mode stripe, un refus après paiement appelle create_refund avant la mise à jour en base ; en cas d'échec, la base n'est pas modifiée et un remboursement déjà émis reste réconcilié par le webhook charge.refunded
```

Les trois garanties importantes de ce scénario : **idempotence** (contrainte unique sur `payment_events.event_id`), **réconciliation** (montant et devise de la session comparés à ceux enregistrés dans `payment_sessions`, montant dû revérifié dans `_apply_payment`) et **signature** (toute requête non signée ou altérée est refusée en `400`). Un écart métier (montant, métadonnées, session inconnue) est journalisé dans `payment_events` avec le statut `error` ou `ignored` et le webhook répond `200` avec `result: "error"` ou `"ignored"` : Stripe n'a pas à réessayer indéfiniment un événement qu'aucune correction automatique ne peut sauver. Les détails complets sont en 7.6.

### 10.6 Commande directe d'un produit simple

```mermaid
sequenceDiagram
    autonumber
    participant M as Commerçant
    participant A as API
    participant DB as SQLite
    participant C as Client
    participant BG as Tâches de fond
    M->>A: POST /api/products {product_type: "simple", nom, base_price, tva_rate, stock_quantity}
    A-->>M: produit créé (non publié par défaut)
    M->>A: POST /api/products/{id}/media (images ou vidéos, 12 au maximum)
    M->>A: PATCH /api/products/{id} {is_published: true}
    A->>A: vérifie qu'au moins un média existe
    A-->>M: produit publié
    C->>A: GET /api/products/{id} et médias
    C->>A: POST /api/orders/simple {product_id, client, quantité, message, website}
    A->>DB: contrôle produit simple publié et stock ; crée une configuration vide (share_code)
    A->>DB: INSERT orders (pending/unpaid) + notification new_order commerçant
    A--)BG: push + e-mail commerçant
    A-->>C: 201 commande + tracking_token
    C->>A: GET /api/orders/track/{token} ou /api/orders/track/{token}/pdf
```

Le produit simple réutilise volontairement les mêmes tables `configurations` et `orders` qu'un produit configurable : la configuration est vide (`selections_json = '[]'`), le prix unitaire vaut `base_price`, et le PDF omet simplement la ligne de configuration (voir 7.2, 9.3 et 9.6).

### 10.7 Ce qu'il faut retenir des scénarios

- **Le serveur est la seule source de vérité** : prix, remise, TVA, acompte, stock et état de paiement sont toujours recalculés ou vérifiés côté API ; le frontend n'envoie que des identifiants de choix et des données de formulaire.
- **Les effets temps réel sont asynchrones et non critiques** : la transaction métier est validée avant la publication SSE, le push et l'e-mail ; un client déconnecté retrouve l'état exact en rechargeant la page.
- **Le suivi sans compte passe par un jeton signé** : `tracking_token` (création) puis `GET /track/{token}` ; c'est une capacité, à traiter comme un secret.
- **Stripe ne modifie l'état que par webhook signé** : la page de retour `?payment=success` n'est qu'un confort d'affichage.
- **Le stock n'est retenu qu'à l'acceptation** : entre la création et l'acceptation, une demande ne bloque aucune unité ; la réservation est atomique au moment où le commerçant s'engage.

---

<a id="s11"></a>
## 11. Tests et qualité

### 11.1 Stratégie de test

Le projet combine quatre niveaux de vérification, tous reproductibles localement et rejoués en intégration continue :

| Niveau | Outil | Volume | Ce qui est vérifié |
| --- | --- | --- | --- |
| Backend (intégration API) | pytest + FastAPI `TestClient` | **72 tests** répartis en 11 fichiers | Routes, autorisations, validation, calculs, migrations, scripts, performances du dashboard, éléments 3D, avec une vraie base SQLite temporaire |
| Logique frontend | Vitest | **48 tests** (6 fichiers) | Fonctions pures de transformation d'image, de modes de fusion, de résolution des options par défaut des miniatures, de palettes de personnalisation, d'éléments 3D et de file d'import multiple |
| Parcours navigateur | Playwright | **8 tests** E2E | Pages réelles servies par un vrai serveur Uvicorn, build Vite, comptes de démonstration |
| Qualité statique | Ruff, ESLint, `node --check`, build Vite | — | Style/imports Python, règles JS, syntaxe des modules, build de production |

Principe directeur : **aucun test ne dépend d'un service externe réel**. Stripe, Web Push, SMTP et Google OAuth sont simulés ou mockés ; les tests Redis utilisent des doublures ; les E2E tournent en paiement simulé avec SMTP désactivé (le flux de réinitialisation complet avec jeton est couvert par pytest, les E2E s'arrêtant au message de confirmation de la demande).

### 11.2 Tests backend (pytest)

**Configuration des tests (`backend/tests/conftest.py`, 58 lignes).** Les variables d'environnement sont définies **avant** le premier import de l'application, car `config.py` lit l'environnement au moment de l'import. Elles isolent les tests du poste et de la production :

- `FORMA_DATA_DIR` = répertoire temporaire préfixé `forma3d_test_` (base `app.db`, aperçus, PDF, médias, clés VAPID dev) ;
- `APP_ENV=test`, `SECRET_KEY` de test (≥ 32 caractères), `ALLOW_BEARER_AUTH=1` (le client de test peut utiliser un en-tête Bearer), `COOKIE_SECURE=0`, `CORS_ORIGINS=""`, `FRONTEND_URL=http://testserver` ;
- identifiants Google factices, `SMTP_*` et `VAPID_*` vides, `MAX_PUSH_SUBSCRIPTIONS_PER_USER=3` ;
- `PAYMENT_MODE=simulated`, `STRIPE_CURRENCY=mga`, `REDIS_URL=""`, `REDIS_KEY_PREFIX=forma3d:test:`, `MAINTENANCE_LOCK_TTL_SECONDS=900`, `LOGIN_RATE_LIMIT=1000` (pour que les tests fonctionnels n'atteignent pas les limites ; les tests dédiés les surchargent).

Chaque test crée ses données via l'API ou directement en base selon le besoin ; les migrations sont appliquées au démarrage du `TestClient` par `init_db()`.

| Fichier | Tests | Couverture principale |
| --- | --- | --- |
| `test_api.py` | 20 | Parcours API historique : auth, frontend statique + `/api/health`, onboarding produit et personnalisation, configurations/uploads/commandes, surface image et couleurs, projection dôme, Google OAuth, suivi/réponse/PDF/notifications, export CSV et assainissement des cellules, honeypot et rate limit des commandes, purge des aperçus orphelins, e-mails de création/mise à jour, envoi SMTP simulé, presets commerçant, inscription commerçant soumise au drapeau, `pending-count` et produit dépublié, libellé de preset tronqué, uploads texture (permissions, rate limit, purge), conversion de date PDF en UTC, purge des IP obsolètes du limiteur |
| `test_phase1_security.py` | 9 | Cookie d'authentification, déconnexion et CSRF ; réinitialisation de mot de passe et invalidation des sessions ; changement de mot de passe et rotation de session ; compte Google sans mot de passe local ; rate limits d'authentification ; en-têtes de sécurité et santé ; garde-fou de configuration de production ; migrations idempotentes ; script de sauvegarde |
| `test_phase2_commerce.py` | 10 | Champs TVA et stock ; devis complet TVA/remise/paiements/PDF/CSV/e-mails ; plafond de remise et paiement public par jeton ; cycle de vie du stock et remboursement au refus ; atomicité du décrément de stock ; rate limit des configurations ; purge des configurations orphelines ; stabilité des arrondis monétaires ; e-mail de devis avec détail ; archivage PDF (versions, hash, purge) |
| `test_phase3_layers_sse.py` | 4 | Validation des calques d'images (maximum, supplément unique par surface) ; liste blanche des modes de fusion ; broker d'événements (limite de file, désabonnement) ; flux SSE (synchronisation, événement live, heartbeat) |
| `test_phase4_push.py` | 3 | Configuration push et validation des abonnements ; dispatch simulé/réel et URL de clic ; planification du dispatch à la création d'une commande |
| `test_phase5_stripe.py` | 3 | Configuration des paiements selon le mode ; Checkout, webhook, idempotence et remboursement ; réconciliation d'un remboursement externe et paiement d'une commande suivie par jeton |
| `test_phase6_redis.py` | 8 | Broker Redis (publication et distribution distante) ; repli local si Redis est indisponible ou sans récepteur ; rate limit via script Redis et `Retry-After` ; repli mémoire ; verrou de maintenance partagé/libéré et repli ; migrations avec `BEGIN IMMEDIATE` |
| `test_simple_products.py` | 5 | Création d'un produit simple (défauts, type immuable) ; médias, vignette, suppression et garde-fous ; commande simple (totaux, stock, suivi, configuration, PDF) ; PDF sans ligne de configuration ; purge des médias orphelins |
| `test_product_thumbnails.py` | 4 | Miniature 3D d'un produit personnalisable : autorisations/produit simple/validation PNG-WebP et taille ; upload, remplacement, URL publique, exposition dans liste/détail ; invalidation au remplacement du modèle et suppression avec le produit ; purge des miniatures orphelines |
| `test_dashboard_performance.py` | 2 | Cache LRU de `glb.list_materials_from_file` (réutilisation, copie défensive, invalidation après modification du fichier) ; expositions agrégées `slots_count` et `pending_orders` dans `GET /api/products/mine` sans requête par produit |
| `test_model_slots.py` | 4 | Lecture des nœuds d'un GLB et des variantes ; parcours complet des éléments 3D (création pièce/texte, variantes `.glb`, couleurs, limites et défauts, transformations, résolution des sélections et suppléments dans une configuration, nettoyage des fichiers à la suppression) ; refus sur produit simple ; rendu des sélections d'éléments 3D dans le PDF |
| **Total** | **72** | |

**Commandes utiles** (depuis la racine, environnement virtuel activé ou chemins complets) :

```powershell
# Suite complète
.\.venv\Scripts\python.exe -m pytest backend\tests -q

# Un fichier ou un test précis
.\.venv\Scripts\python.exe -m pytest backend\tests\test_phase2_commerce.py -q
.\.venv\Scripts\python.exe -m pytest backend\tests\test_phase2_commerce.py::test_money_totals_rounding_stability -q

# Lint Python
.\.venv\Scripts\ruff.exe check backend
```

**Configuration Ruff** (`backend/pyproject.toml`, découvert automatiquement par Ruff à partir des fichiers analysés sous `backend/`) : `target-version = "py311"` (compatibilité Python 3.11+), `line-length = 100`, `extend-exclude = ["data"]`, règles sélectionnées `E4` (imports), `E7` (erreurs pycodestyle), `E9` (erreurs de syntaxe), `F` (pyflakes), `I` (tri des imports). Le tri des imports est donc **imposé** par le lint, ce qui explique l'ordre systématique des `import` dans les modules.

### 11.3 Tests frontend : Vitest, ESLint et build

Les tests unitaires Vitest couvrent les modules de logique pure du configurateur, des miniatures, des palettes de personnalisation, des éléments 3D et de la file d'import multiple, ceux qui ne dépendent ni du DOM ni de WebGL :

- `frontend/tests/blend-modes.test.js` (4 tests) : normalisation des valeurs connues, repli sur `normal` pour les valeurs invalides, correspondance entre opérations Canvas (`globalCompositeOperation`) et CSS (`mix-blend-mode`), garantie d'un mode par entrée ;
- `frontend/tests/image-transform.test.js` (11 tests) : valeurs par défaut d'une entrée vide, bornage de `zoom`/`offset_x`/`offset_y`/`rotation`, rejet des valeurs non finies, calcul du ratio d'une image, ajustement « contain », calculs de zoom « ajuster » et « remplir », projection d'un sommet et du centre de l'image sur une surface (plan, dôme), cas de la frame invalide et de la surface inexploitable (identité), application des offsets ;
- `frontend/tests/thumbnail-defaults.test.js` (6 tests) : option par défaut de couleur, repli sur la première option sans `is_default`, finition par défaut, couleur par défaut d'une surface image lorsqu'elle propose des couleurs, ignorance des surfaces image sans couleur, des valeurs invalides et des entrées vides ;
- `frontend/tests/customization-palette.test.js` (7 tests) : normalisation des couleurs et finitions, assainissement des options (valeurs invalides, suppléments négatifs, option par défaut unique), construction et lecture versionnée d'une palette, compatibilité avec le type de surface cible, duplication d'option, rejet des palettes de version ou de type incorrects ;
- `frontend/tests/model-elements.test.js` (13 tests) : valeurs par défaut et bornage d'une transformation 3D, matrice translation / échelle / rotation en degrés, choix de l'option par défaut ou de la première option, nettoyage et troncature d'un texte par points de code, construction des entrées par défaut ou choisies (texte vide ignoré, emplacement sans option ou sans ancre ignoré, identifiant d'option inconnu remplacé par le défaut), charge utile de partage conservant un texte vide pour permettre son effacement, somme des suppléments des entrées réellement affichées ;
- `frontend/tests/upload-queue.test.js` (7 tests) : classification image/vidéo et validation des formats, tailles et fichiers en surplus avec motif de rejet, limite de 12 médias et signalement des fichiers excédentaires, refus des vidéos pour les images prédéfinies, envoi séquentiel avec progression et poursuite après une erreur, arrêt immédiat sur une erreur d'authentification (`401`), dérivation d'un libellé propre depuis le nom de fichier.

```powershell
cd frontend
npm ci --no-audit --no-fund
npm run lint    # eslint js tests public/sw.js
npm test        # vitest run (48 tests)
npm run build   # vite build -> dist/
```

ESLint 10 avec la configuration plate (`frontend/eslint.config.js`) et globals navigateur ; Vitest 3 avec `environment: "node"` (les fonctions testées sont pures) ; Vite 7 construit les 10 pages et retire l'`importmap` des HTML générés (le plugin `stripImportMap` de `vite.config.js`, car Vite résout lui-même les imports).

### 11.4 Tests E2E (Playwright)

**Configuration (`e2e/playwright.config.js`).** `testDir: "./tests"`, timeout 60 s par test, 10 s par assertion, exécution non parallèle (`fullyParallel: false`, `workers: 1`) car les tests partagent la même base de démonstration, `retries: 1` uniquement en CI, reporter `list` (plus rapport HTML sans ouverture automatique en CI), `trace: "retain-on-failure"`, `screenshot: "only-on-failure"`. L'URL de base vient de `E2E_BASE_URL` (défaut `http://127.0.0.1:8000`). Le projet Playwright s'appelle `chromium` par défaut, ou la valeur de `E2E_CHANNEL` (par exemple `msedge` sur le poste local, utilisé lorsque le téléchargement de Chromium a échoué).

**Prérequis d'exécution.** Serveur lancé sur une base de démonstration fraîche ou isolée, frontend construit (`FORMA_FRONTEND_DIR=../frontend/dist` en CI), comptes `demo@forma3d.fr` / `demo1234` et `client@forma3d.fr` / `client1234` créés par `seed_demo.py` :

```powershell
# Terminal 1 — base de démonstration + serveur
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py
$env:FORMA_FRONTEND_DIR = "..\frontend\dist"
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000

# Terminal 2 — tests (build frontend au préalable)
cd e2e
npm install
$env:E2E_CHANNEL = "msedge"   # fallback local si Chromium n'est pas installé
npx playwright test
```

> Attention : les E2E écrivent dans la base servie (création de produits, demandes, messages). Utiliser une base dédiée ou relancer le seed sur une base nettoyée. En pratique, définir `FORMA_DATA_DIR` vers un dossier temporaire vide avant de lancer `seed_demo.py` **et** Uvicorn, puis supprimer ce dossier après les tests : les scénarios de catalogue supposent une base sans produit résiduel.

| Spécification | Parcours testé |
| --- | --- |
| `auth-account.spec.js` | Inscription d'un client, changement de mot de passe et demande de réinitialisation (jusqu'au message de confirmation) |
| `catalogue-auth.spec.js` | Catalogue public, recherche, et accès aux pages selon le rôle : redirection d'un visiteur vers `login.html?next=…` pour `dashboard.html`, menus du commerçant, accès aux demandes |
| `configurator-quote.spec.js` | Configurateur multi-calques (ajout/suppression/réordonnancement, opacité, fusion, upload d'image), annuler/rétablir, export GLB, envoi du devis, suivi client, PDF (`%PDF`), notification commerçant et apparition de la demande côté commerçant après connexion SSE, accordéon des cartes |
| `dashboard-customization.spec.js` | Espace commerçant : copier/coller de palette couleur (remplacement avec confirmation, persistance dans `localStorage`), duplication d'option, accordéon des surfaces (déplier tout, puces d'accès rapide), enregistrement de la personnalisation sans rechargement ni perte de la carte ouverte et du défilement, protection contre les réponses obsolètes lors d'une sélection rapide de produit |
| `model-elements.spec.js` | Éléments 3D : création d'un texte 3D (longueur max, taille, épaisseur, couleur, supplément) et d'une pièce 3D (ancre, nœud remplacé, transformation, variante `.glb` par défaut) dans le dashboard, publication, affichage des contrôles et du supplément côté client, saisie d'un texte, partage de la configuration (entrées `slot_kind = "model"` avec texte, couleur, variante et suppléments), export GLB contenant les groupes `forma3d-part-` et `forma3d-text-` |
| `product-thumbnail.spec.js` | Miniature 3D d'un produit personnalisable : import GLB, génération/upload automatique à la publication, affichage du catalogue sans chargement du modèle ni `sessionStorage`, régénération au remplacement du modèle et invalidation de l'ancienne URL, personnalisation des options par défaut puis recapture manuelle depuis le tableau de bord (aperçu mis à jour, couleur par défaut visible sur la miniature, ancienne miniature supprimée, catalogue actualisé), suppression du produit |
| `simple-product.spec.js` | Création d'un produit simple côté commerçant, upload d'image et vignette, publication, fiche publique, visionneuse plein écran (ouverture par le bouton ou l'image, navigation synchronisée avec la scène, compteur, fermeture par `Échap` ou clic sur le fond), commande directe, suivi côté commerçant et client, PDF |

### 11.5 Intégration continue (GitHub Actions)

`.github/workflows/ci.yml` déclenche la CI sur `push` vers `main`/`master` et sur toute `pull_request`. Quatre jobs sur `ubuntu-latest`, tous avec les versions alignées sur la production (Python 3.12, Node 22) :

| Job | Dépendances | Étapes |
| --- | --- | --- |
| `backend` | Python 3.12, cache pip sur les deux fichiers de requirements | `pip install -r backend/requirements-dev.txt` → `ruff check backend` → `pytest backend/tests -q` |
| `js-syntax` | Node 22 | Vérifie chaque `frontend/js/*.js` et `frontend/public/sw.js` : `node --input-type=module --check` si le fichier commence par `import`/`export`, `node --check` sinon |
| `frontend` | Node 22, cache npm sur `frontend/package-lock.json` | Dans `frontend/` : `npm ci --no-audit --no-fund` → `npm run lint` → `npm test` → `npm run build` |
| `e2e` | `needs: [backend, js-syntax, frontend]`, Python 3.12, Node 22 | Installe `backend/requirements.txt`, construit `frontend/dist`, installe les dépendances `e2e/` et Chromium (`npx playwright install --with-deps chromium`), exécute `seed_demo.py`, démarre Uvicorn en arrière-plan avec `FORMA_FRONTEND_DIR=../frontend/dist`, attend `/api/health`, lance `npx playwright test` ; en cas d'échec, publie `e2e/playwright-report` et `e2e/test-results` comme artefact 7 jours |

Le job `e2e` s'exécute avec `CI=true` : Playwright active alors `retries: 1` et le rapport HTML. Le workflow est prêt pour un dépôt GitHub ; tant que le dépôt n'est pas poussé, il n'a pas été exécuté à distance — les mêmes étapes sont reproduites localement (sous Windows, avec Edge à la place de Chromium pour les E2E). À noter : le `package-lock.json` de `e2e/` n'est pas utilisé en CI (`npm install` et non `npm ci`), contrairement au frontend.

### 11.6 Ce qui n'est pas couvert par les tests

Pour être honnête dans le rapport, les éléments suivants reposent sur des mocks, des tests manuels ou des vérifications hors suite :

- **Réseaux externes réels** : aucune requête réelle vers Stripe (client `httpx` simulé), vers Google (échange de code et userinfo simulés), vers un serveur SMTP (le test `test_emailer_smtp_delivery` mocke `smtplib`) ni vers les serveurs de push (librairie `pywebpush` simulée) ;
- **Rendu WebGL fin** : pas de comparaison pixel à pixel/captures ; les E2E vérifient que le configurateur fonctionne et que l'export GLB produit un fichier valide, pas l'exactitude visuelle du rendu ; pour les éléments 3D, l'E2E vérifie les contrôles, les sélections, les suppléments et la présence des groupes `forma3d-part-` / `forma3d-text-` dans le GLB exporté, pas la position visuelle exacte de l'ancre ;
- **Bases et files réelles** : Redis est testé via des doublures, pas contre un serveur Redis réellement lancé ; le build Docker a été validé manuellement (ROADMAP) mais n'est pas un job CI ;
- **Charge et concurrence** : pas de test de charge ; l'atomicité du stock est testée unitairement, pas par des dizaines de requêtes simultanées ;
- **Navigateurs et mobiles** : E2E sur Chromium/Edge bureau uniquement, pas de matrice Firefox/WebKit ni de viewport mobile ;
- **Exploitation** : pas de tests de restauration de sauvegarde, de saturation disque ou de rotation de journaux.

Les limites de sécurité connues sont listées en 8.8 et les limites fonctionnelles en 13.

### 11.7 Ce qu'il faut retenir des tests

- **72 tests pytest** couvrent toute la logique serveur, y compris sécurité, calculs, stock, PDF/CSV, SSE, push, Stripe, Redis, cache GLB, agrégats de la liste commerçant et éléments 3D ; **48 tests Vitest** couvrent la logique pure du configurateur, des miniatures, des palettes de personnalisation, des éléments 3D et de la file d'import multiple ; **8 parcours E2E** rejouent les usages clés dans un vrai navigateur.
- Les tests sont **isolés** (base temporaire, pas de réseau) et **rapides**, ce qui permet de les lancer à chaque modification.
- La CI rejoue tout (lint, tests, build) ; Ruff et ESLint font partie des critères de qualité, pas seulement les tests.
- Ce qui n'est pas automatisé est **explicitement identifié** : intégrations externes réelles, rendu visuel, charge.

---

<a id="s12"></a>
## 12. Configuration et déploiement

### 12.1 Démarrage local pas à pas

**Prérequis.** Python **3.11 ou plus** (la CI utilise 3.12 ; le poste de développement a été validé avec une version plus récente), et Node **22** uniquement pour les outils frontend (build Vite, ESLint, Vitest, Playwright). L'application elle-même n'a **pas besoin de Node** pour tourner : en développement, FastAPI sert le dossier `frontend/` tel quel (les HTML contiennent l'`importmap` et les fichiers Three.js sont vendorisés). Docker Desktop est optionnel (section 12.5).

```powershell
# 1. Environnement virtuel et dépendances (développement : pytest + ruff inclus)
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend\requirements-dev.txt

# 2. Configuration locale (facultatif : les valeurs par défaut suffisent en développement)
Copy-Item .env.example .env

# 3. Base de démonstration : 2 comptes + 2 produits publiés (idempotent)
.\.venv\Scripts\python.exe backend\scripts\seed_demo.py

# 4. Serveur de développement (rechargement automatique)
.\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --reload --host 127.0.0.1 --port 8000
```

| URL | Contenu |
| --- | --- |
| `http://127.0.0.1:8000/` | Catalogue public (`index.html`) |
| `http://127.0.0.1:8000/api/docs` | Documentation interactive OpenAPI (Swagger UI) |
| `http://127.0.0.1:8000/api/health` | Sonde de santé (utilisée par Docker et la CI) |
| `http://127.0.0.1:8000/dashboard.html` | Espace commerçant (connexion requise) |
| `http://127.0.0.1:8000/mes-demandes.html` | Demandes du client connecté ou suivi par jeton `?token=…` |

**Comptes de démonstration créés par `seed_demo.py`** :

| Rôle | E-mail | Mot de passe | Nom |
| --- | --- | --- | --- |
| Commerçant | `demo@forma3d.fr` | `demo1234` | Atelier Démo |
| Client | `client@forma3d.fr` | `client1234` | Client Démo |

Le script crée aussi deux produits publiés (modèle GLB d'exemple généré par `sample_glb.py`, surfaces et presets) : **Console LUMEN** (configurable) et **Boîtier NOMADE** (configurable). Relancé sur une base déjà initialisée, il s'arrête sans rien modifier (« Démo déjà installée… Rien à faire. »). Un compte commerçant supplémentaire peut être créé via `POST /api/auth/register` avec `role: "merchant"` **uniquement si** `ALLOW_MERCHANT_SELF_REGISTER=1` ; sinon, le seed ou une insertion en base fait foi.

**Données locales.** Par défaut `FORMA_DATA_DIR` vaut `backend/data` (créé par `init_db()` et les modules d'upload) : `app.db` (SQLite), `models/`, `textures/`, `presets/`, `previews/`, `pdfs/`, `media/`, `thumbnails/`, `backups/` (sauvegardes du script) et, en développement, la paire de clés VAPID générée automatiquement (`vapid_private_key.pem`, `vapid_public_key.txt`). Ce dossier est ignoré par Git et exclu de l'image Docker (volume dédié).

### 12.2 Variables d'environnement

Toutes les variables sont lues **au démarrage** par `backend/app/config.py` (redémarrage nécessaire pour les changer). Le fichier `.env` à la racine est chargé par `_load_dotenv()` avec `os.environ.setdefault` : une variable réellement présente dans l'environnement du processus a priorité sur le `.env` (comportement utilisé par docker-compose et la CI). Le modèle commenté complet est `.env.example` ; les défauts ci-dessous sont ceux du code.

**Application, données et sessions**

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `APP_ENV` | `development` | `production` active les garde-fous (`IS_PRODUCTION`, cookie `Secure` par défaut, validation au démarrage) |
| `SECRET_KEY` | clé de dev connue (interdit en production) | Signature des JWT (sessions, jetons de suivi, réinitialisation, état OAuth). En production : ≥ 32 caractères, différente du défaut, sinon `RuntimeError` au démarrage |
| `JWT_EXPIRE_MINUTES` | `10080` (7 jours) | Durée de vie des sessions |
| `AUTH_COOKIE_NAME` | `forma3d_session` | Nom du cookie de session |
| `COOKIE_SECURE` | `true` si `APP_ENV=production`, sinon `false` | Attribut `Secure` du cookie (HTTPS obligatoire) |
| `ALLOW_BEARER_AUTH` | `0` | Autorise l'en-tête `Authorization: Bearer` pour tests/outils ; **interdit en production** |
| `CORS_ORIGINS` | vide | Origines autorisées séparées par des virgules ; vide = même origine uniquement |
| `FORMA_DATA_DIR` | `backend/data` | Répertoire des données (base, uploads, PDF, sauvegardes, clés VAPID dev) |
| `FORMA_FRONTEND_DIR` | `frontend/` | Répertoire statique servi par FastAPI (`frontend/dist` dans l'image Docker) |
| `FORMA_PORT` | `8000` | Port hôte publié par `docker-compose.yml` (variable compose, pas lue par l'application) |

**Authentification et anti-abus**

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `LOGIN_RATE_LIMIT` / `LOGIN_RATE_WINDOW_SECONDS` | `10` / `900` | Tentatives de connexion par IP+e-mail |
| `REGISTER_RATE_LIMIT` / `REGISTER_RATE_WINDOW_SECONDS` | `5` / `3600` | Inscriptions par IP |
| `PASSWORD_RESET_RATE_LIMIT` / `PASSWORD_RESET_RATE_WINDOW_SECONDS` | `5` / `3600` | Demandes de réinitialisation par IP+e-mail (et jeton « reset ») |
| `PASSWORD_RESET_EXPIRE_MINUTES` | `30` | Durée de validité du lien de réinitialisation |
| `ORDER_RATE_LIMIT` / `ORDER_RATE_WINDOW_SECONDS` | `10` / `600` | Création de demandes par IP |
| `UPLOAD_RATE_LIMIT` / `UPLOAD_RATE_WINDOW_SECONDS` | `30` / `600` | Uploads de textures par IP |
| `CONFIG_RATE_LIMIT` / `CONFIG_RATE_WINDOW_SECONDS` | `30` / `600` | Création de configurations par IP |
| `ORDER_TRACK_EXPIRE_DAYS` | `30` | Validité du jeton de suivi `tracking_token` |
| `ALLOW_MERCHANT_SELF_REGISTER` | `0` | `1` autorise `POST /api/auth/register` avec `role: "merchant"` |

**Google, URL publique, e-mail**

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | vides | Client OAuth 2.0 « application Web » ; bouton Google masqué si absents |
| `GOOGLE_REDIRECT_URI` | vide | Force l'URI de callback (sinon déduite de la requête : `…/api/auth/google/callback`) |
| `FRONTEND_URL` | vide | URL publique utilisée dans les e-mails et liens de suivi (sinon déduite de la requête) |
| `SMTP_HOST` / `SMTP_FROM` | vides | Si l'un des deux est vide, tous les e-mails sont désactivés (`emailer.is_configured()` faux) |
| `SMTP_PORT` | `587` | Port SMTP |
| `SMTP_USERNAME` / `SMTP_PASSWORD` | vides | Identifiants SMTP (connexion effectuée seulement si un nom d'utilisateur est fourni) |
| `SMTP_STARTTLS` | `true` | Négociation STARTTLS (port 587) |
| `SMTP_SSL` | `false` | Connexion SSL directe (port 465), exclusive de STARTTLS |

**Notifications Web Push**

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | vides | Clés VAPID ; définies **ensemble** (sinon `RuntimeError` à l'import). En développement, si vides, une paire est générée automatiquement dans `FORMA_DATA_DIR` ; en production, vides ⇒ push non configuré (envoi simulé/journalisé) |
| `VAPID_SUBJECT` | `mailto:contact@forma3d.local` | Contact VAPID (`sub`) |
| `MAX_PUSH_SUBSCRIPTIONS_PER_USER` | `10` | Abonnements conservés par utilisateur (les plus anciens sont purgés) |
| `PUSH_TTL_SECONDS` | `3600` | Durée de vie d'un message push côté service de push |
| `PUSH_TIMEOUT_SECONDS` | `10` | Délai réseau par envoi push |

**Paiement**

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `PAYMENT_MODE` | `simulated` | `simulated` (aucun débit, référence `SIM-…`) ou `stripe` (Checkout + webhooks). Toute autre valeur ⇒ `RuntimeError` |
| `STRIPE_SECRET_KEY` | vide | Clé secrète Stripe ; requise en production si `PAYMENT_MODE=stripe` |
| `STRIPE_WEBHOOK_SECRET` | vide | Secret de signature `whsec_…` ; requis en production si `PAYMENT_MODE=stripe` |
| `STRIPE_API_BASE` | `https://api.stripe.com` | Base de l'API Stripe (surchargeable pour les tests) |
| `STRIPE_CURRENCY` | `mga` | Devise des sessions Checkout (doit correspondre aux montants ; `amount_to_minor` gère les devises sans décimale) |
| `STRIPE_WEBHOOK_TOLERANCE_SECONDS` | `300` | Tolérance d'horodatage de la signature |
| `STRIPE_TIMEOUT_SECONDS` | `15` | Délai des appels HTTP à Stripe |

**Maintenance, configurateur, Redis et proxy**

| Variable | Défaut | Rôle |
| --- | --- | --- |
| `MAX_IMAGE_LAYERS` | `4` | Calques d'images maximum par surface (1 à 8 selon le schéma) |
| `SSE_HEARTBEAT_SECONDS` | `15` | Battement de cœur des flux SSE |
| `PREVIEW_ORPHAN_GRACE_SECONDS` | `3600` | Âge minimal avant purge d'un aperçu ou d'une texture orpheline |
| `MAINTENANCE_INTERVAL_SECONDS` | `21600` (6 h) | Fréquence de la boucle de maintenance |
| `PDF_ARCHIVE_MAX_VERSIONS` | `10` | Versions PDF conservées par commande (`0` = illimité) |
| `PDF_ARCHIVE_RETENTION_DAYS` | `0` | Rétention des archives PDF en jours (`0` = illimitée) |
| `CONFIG_ORPHAN_RETENTION_DAYS` | `30` | Suppression des configurations anonymes sans commande (`0` = jamais) |
| `REDIS_URL` | vide | Vide = mono-processus (broker SSE, rate limits, verrou de maintenance en mémoire) ; sinon Redis partagé |
| `REDIS_KEY_PREFIX` | `forma3d:` | Préfixe des clés Redis |
| `REDIS_SOCKET_TIMEOUT_SECONDS` | `3` | Délai des opérations Redis avant repli |
| `MAINTENANCE_LOCK_TTL_SECONDS` | `900` | Durée de vie du verrou de maintenance partagé |
| `FORWARDED_ALLOW_IPS` | `127.0.0.1` | **Lue par Uvicorn**, pas par l'application : IP(s) de reverse proxy dont `X-Forwarded-For` est digne de confiance (rate limits par IP). Le Dockerfile lance Uvicorn avec `--proxy-headers` |

Limites non configurables : `MAX_MODEL_SLOTS = 12`, `MAX_MODEL_OPTIONS = 24` et `MAX_MODEL_TEXT_LENGTH = 60` sont des constantes de `config.py`, pas des variables d'environnement ; les modifier demande une modification du code et un redéploiement.

### 12.3 Scripts d'exploitation (`backend/scripts/`)

| Script | Rôle | Détails |
| --- | --- | --- |
| `seed_demo.py` | Base de démonstration | Comptes `demo@forma3d.fr` / `client@forma3d.fr`, 2 produits publiés (Console LUMEN, Boîtier NOMADE) avec GLB généré et presets ; idempotent si le commerçant existe déjà |
| `backup_db.py` | Sauvegarde cohérente SQLite | Utilise l'API `sqlite3.Connection.backup` (pas une copie de fichier) ; options `--source` (défaut `FORMA_DATA_DIR/app.db`), `--dest` (défaut `FORMA_DATA_DIR/backups`), `--keep` (défaut 7) ; nomme les fichiers `app-AAAAMMJJ-HHMMSS-ffffff.db` et supprime les plus anciens au-delà de `keep` |
| `generate_vapid_keys.py` | Génération de clés Web Push | Nécessite `cryptography` et `py_vapid` (tirés par `pywebpush`) ; affiche trois lignes à recopier dans `.env` : `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (PEM échappé sur une ligne) et `VAPID_SUBJECT` ; ne stocke rien sur disque |
| `make_sample_glb.py` | Modèle GLB d'exemple | `python backend/scripts/make_sample_glb.py [sortie.glb]` (défaut `sample_product.glb`) ; écrit le GLB minimal généré par `sample_glb.py` (bibliothèque standard uniquement) |
| `sample_glb.py` | Générateur GLB | 181 lignes, sans dépendance externe : maillages, matériaux et scène encodés au format GLB ; utilisé par le seed et `make_sample_glb.py` |

Exemples :

```powershell
.\.venv\Scripts\python.exe backend\scripts\generate_vapid_keys.py
.\.venv\Scripts\python.exe backend\scripts\backup_db.py --keep 14
```

### 12.4 Frontend : build, lint et tests

```powershell
cd frontend
npm ci --no-audit --no-fund    # installe Vite 7, Vitest 3, ESLint 10 (devDependencies)
npm run lint                    # eslint js tests public/sw.js
npm test                        # vitest run (48 tests)
npm run build                   # vite build -> frontend/dist/ (10 pages + JS/CSS + assets)
```

Le build Vite est **multi-pages** (`vite.config.js` déclare les 10 entrées HTML) et un plugin maison retire le `<script type="importmap">` des pages produites, puisque le bundler a résolu les imports `three` et `three/addons/…` vers le paquet local. C'est ce dossier `dist/` qui est servi en production (Docker : `FORMA_FRONTEND_DIR=/app/frontend/dist` ; CI E2E : `FORMA_FRONTEND_DIR=../frontend/dist`). En développement, on peut servir directement les sources via FastAPI sans builder ; `npm run dev` (serveur Vite seul, sans proxy `/api`) n'est pas le mode d'exécution documenté ici.

### 12.5 Conteneurs : Dockerfile et docker-compose

**`Dockerfile` (build multi-étapes).**

| Étape | Image | Actions |
| --- | --- | --- |
| `frontend-build` | `node:22-slim` | `npm ci --no-audit --no-fund` puis `npm run build` dans `/app/frontend` |
| finale | `python:3.12-slim` | Variables `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUNBUFFERED=1`, `PIP_NO_CACHE_DIR=1`, `FORMA_FRONTEND_DIR=/app/frontend/dist` ; installation de `backend/requirements.txt` ; copie de `backend/` et de `frontend/dist` ; création de l'utilisateur non privilégié `forma3d` (uid 10001) propriétaire de `/app/backend/data` ; `USER forma3d` ; `EXPOSE 8000` ; `HEALTHCHECK` toutes les 30 s (délai 5 s, démarrage 15 s, 3 essais) via `urllib.request.urlopen('http://127.0.0.1:8000/api/health')` ; `CMD ["uvicorn","app.main:app","--app-dir","backend","--host","0.0.0.0","--port","8000","--proxy-headers"]` |

Choix notables : pas de `.env` ni de données dans l'image (`.dockerignore` exclut `.env`, `backend/data`, `node_modules`, `frontend/dist`, caches, base `*.db`), processus non root, healthcheck intégré, `--proxy-headers` pour que les rate limits voient la vraie IP client derrière un reverse proxy. L'image copie tout `backend/` (y compris `tests/` et `scripts/`, ce qui permet de lancer `seed_demo.py` ou `backup_db.py` avec `docker compose exec`).

**`docker-compose.yml`.** Deux services et deux volumes nommés :

- `redis` : image `redis:7-alpine`, `restart: unless-stopped`, persistance AOF (`redis-server --appendonly yes`), volume `forma3d_redis:/data`, healthcheck `redis-cli ping` (10 s / 3 s / 5 essais) ;
- `forma3d` : `build: .`, image `forma3d:latest`, `restart: unless-stopped`, `depends_on: redis (condition: service_healthy)`, port `${FORMA_PORT:-8000}:8000`, `env_file: .env` (le fichier doit exister), variables imposées `FORMA_DATA_DIR=/app/backend/data` et `REDIS_URL=${REDIS_URL:-redis://redis:6379/0}` (donc Redis est utilisé par défaut même si `REDIS_URL` est vide dans `.env`), volume `forma3d_data:/app/backend/data`, healthcheck identique à celui de l'image ; volumes `forma3d_data` et `forma3d_redis`.

```powershell
Copy-Item .env.example .env          # adapter au minimum SECRET_KEY en production
docker compose up --build -d
docker compose ps                    # vérifier l'état healthy des deux services
docker compose logs -f forma3d
docker compose exec forma3d python backend/scripts/seed_demo.py    # si base neuve
docker compose exec forma3d python backend/scripts/backup_db.py    # sauvegarde dans le volume
docker compose down                  # arrêt sans perte (volumes conservés)
# docker compose down -v            # DESTRUCTIF : supprime aussi les volumes (base, Redis)
```

Le ROADMAP indique que le build de l'image et `docker compose up` ont été validés localement (healthcheck, Redis, volume persistant après redémarrage). Les sauvegardes écrites dans `FORMA_DATA_DIR/backups` vivent dans le volume `forma3d_data` : elles survivent aux redémarrages mais pas à `docker compose down -v` ; pour une vraie sauvegarde, copier les fichiers hors du volume (autre volume, hôte, stockage distant).

### 12.6 Mise en production : liste de contrôle

1. **HTTPS et reverse proxy** : terminer TLS devant Uvicorn (ou publier le port Docker derrière un proxy), transmettre `X-Forwarded-For`/`X-Forwarded-Proto` ; l'image lance déjà Uvicorn avec `--proxy-headers`. Renseigner `FORWARDED_ALLOW_IPS` avec l'IP du proxy (jamais `*` si l'application est exposée directement).
2. **Environnement** : `APP_ENV=production`, `SECRET_KEY` aléatoire d'au moins 32 caractères (par exemple `python -c "import secrets; print(secrets.token_urlsafe(48))"`), `COOKIE_SECURE=true` (défaut en production), `ALLOW_BEARER_AUTH=0`, `ALLOW_MERCHANT_SELF_REGISTER=0`, `FRONTEND_URL=https://votre-domaine`, `CORS_ORIGINS` vide sauf frontend sur une autre origine. Le démarrage échoue explicitement si `SECRET_KEY` est le défaut/trop courte, si `ALLOW_BEARER_AUTH` est actif ou si `PAYMENT_MODE=stripe` sans clés Stripe.
3. **Paiement** : `PAYMENT_MODE=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_CURRENCY` cohérente avec la devise facturée ; déclarer le webhook `https://votre-domaine/api/payments/stripe/webhook` (section 12.7). Vérifier `GET /api/payments/config`.
4. **E-mails** : `SMTP_HOST`, `SMTP_FROM` (et identifiants) ; sans cela, réinitialisation de mot de passe et notifications par e-mail sont silencieusement désactivées (le lien de réinitialisation n'est journalisé qu'en développement).
5. **Web Push** : générer les clés VAPID (`generate_vapid_keys.py`), renseigner les deux variables et `VAPID_SUBJECT` ; sans clés en production, le push reste « non configuré » (pas de génération automatique hors développement).
6. **Google OAuth** (optionnel) : client Web avec URI de redirection `https://votre-domaine/api/auth/google/callback`, puis `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` (et éventuellement `GOOGLE_REDIRECT_URI`).
7. **Base et sauvegardes** : conserver `FORMA_DATA_DIR` sur un volume persistant ; planifier `backup_db.py` (cron/Tâche planifiée) et **tester la restauration** (arrêter le service, remettre le fichier sauvegardé en `app.db`, redémarrer). Les sauvegardes doivent être copiées hors du serveur.
8. **Multi-instances** : garder `REDIS_URL` vide pour un seul processus ; pour plusieurs workers/instances derrière un proxy, fournir un Redis partagé (broker SSE, rate limits atomiques, verrou de maintenance) et vérifier que toutes les instances partagent le même `FORMA_DATA_DIR` (stockage disque local). SQLite reste un fichier unique avec writers sérialisés : ce n'est pas une architecture pour très forte charge (voir 13).
9. **Surface exposée** : `/api/docs` et `/api/openapi.json` sont publics par défaut ; les restreindre au reverse proxy si l'API ne doit pas être documentée publiquement. Ajouter au proxy les en-têtes non gérés par l'application (HSTS, CSP) — voir 8.4.
10. **Démarrage** : lancer, vérifier `GET /api/health`, les journaux (aucune erreur de garde-fou), puis exécuter un parcours de recette (seed sur base de test, commande, PDF, notification).

### 12.7 Configurer Google OAuth, Stripe et Web Push

**Google OAuth.** Dans la console Google Cloud : créer un ID client OAuth « application Web », ajouter l'URI de redirection autorisée `https://votre-domaine/api/auth/google/callback` (ou `http://127.0.0.1:8000/api/auth/google/callback` en local), puis renseigner `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` et éventuellement `GOOGLE_REDIRECT_URI`. Le bouton Google n'apparaît que si `GET /api/auth/providers` signale Google configuré ; seuls des comptes clients sont créés (un compte commerçant existant est refusé avec `google_error=merchant_account`). En développement, le fragment `#google_token` peut être utilisé par les tests ; en production, seule la session par cookie compte.

**Stripe.** Dans le tableau de bord Stripe (mode test puis live) : récupérer la clé secrète (`STRIPE_SECRET_KEY`), créer un endpoint webhook vers `https://votre-domaine/api/payments/stripe/webhook` avec les événements `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired` et `charge.refunded`, puis copier le secret de signature (`STRIPE_WEBHOOK_SECRET`). `STRIPE_CURRENCY` doit correspondre à la devise des montants (par défaut `mga`, devise sans décimale). En local, l'outil Stripe CLI peut transférer les événements : `stripe listen --forward-to http://127.0.0.1:8000/api/payments/stripe/webhook` (il fournit le `whsec_…` de test à mettre dans `.env`). Un écart de montant/devise ou une session inconnue est tracé dans `payment_events` et ne modifie pas la commande.

**Web Push.** Exécuter `backend/scripts/generate_vapid_keys.py` et recopier les trois lignes affichées dans `.env` (en production), ou laisser vide en développement pour que l'application crée une paire locale dans `FORMA_DATA_DIR`. Le navigateur ne s'abonne que sur un contexte sécurisé (HTTPS, ou `localhost`/`127.0.0.1` en développement) et si `GET /api/push/config` indique `enabled: true`. La clé privée ne doit jamais être commitée.

### 12.8 Redis optionnel et comportement multi-instances

Sans `REDIS_URL`, tout fonctionne en **mono-processus** : le broker SSE (`events.py`) diffuse en mémoire aux connexions du processus, le limiteur de débit tient ses comptes en mémoire, le verrou de maintenance est local. C'est le mode par défaut en développement et avec un seul worker.

Avec `REDIS_URL` (par exemple `redis://redis:6379/0` fourni par docker-compose) : le broker publie sur des canaux Redis et chaque instance reçoit les événements pour ses propres clients SSE ; le rate limit s'appuie sur un script Lua atomique (fenêtre glissante partagée) ; la maintenance utilise un verrou avec TTL (`MAINTENANCE_LOCK_TTL_SECONDS`) pour qu'une seule instance exécute la purge à la fois. En cas d'indisponibilité de Redis, le code retombe sur les implémentations locales (broker mémoire, compteurs mémoire, verrou local) après le délai `REDIS_SOCKET_TIMEOUT_SECONDS`, de sorte que l'application continue de fonctionner en mode dégradé. Les choix détaillés et leurs tests sont en 5.3 et 11.2 (`test_phase6_redis.py`).

### 12.9 Dépannage rapide

| Symptôme | Piste |
| --- | --- |
| `RuntimeError` au démarrage : VAPID | Une seule des deux variables `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` est définie : les définir ensemble ou laisser les deux vides (dev) |
| `RuntimeError` au démarrage en production | Lire le message : `SECRET_KEY` par défaut/trop courte, `ALLOW_BEARER_AUTH` actif ou `PAYMENT_MODE=stripe` sans clés Stripe |
| `429 Too Many Requests` | Limite de débit atteinte ; respecter `Retry-After` ; en développement, ajuster les variables de rate limit dans `.env` puis redémarrer |
| `400` sur le webhook Stripe | Mauvais `STRIPE_WEBHOOK_SECRET`, corps modifié par un proxy, horodatage hors tolérance (300 s) ; vérifier l'événement dans `payment_events` |
| `403` CSRF ou cookie non conservé | Requête `Origin`/`Sec-Fetch-Site` incohérente (proxy mal configuré, `FRONTEND_URL` erroné) ; en HTTP local, `COOKIE_SECURE` doit être `false` |
| Bouton Google absent | `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` non renseignés (ou redémarrage non effectué) |
| Push « non configuré » en production | Clés VAPID absentes ou invalides ; en développement, vérifier que `FORMA_DATA_DIR` est accessible en écriture pour la génération locale |
| E-mails non envoyés | `SMTP_HOST` ou `SMTP_FROM` vide, ou erreur SMTP dans les journaux ; le lien de réinitialisation n'est journalisé qu'en développement |
| `ModuleNotFoundError: app` | Lancer Uvicorn avec `--app-dir backend` (ou depuis `backend/`) et exécuter les scripts avec le Python du venv |
| Base verrouillée / lente | Éviter plusieurs writers concurrents sur SQLite ; un seul conteneur applicatif ou accepter la sérialisation des écritures ; vérifier la taille des données et les transactions longues |

### 12.10 Ce qu'il faut retenir du déploiement

- **Local** : venv + requirements, `.env` facultatif (défauts sûrs en développement), `seed_demo.py`, Uvicorn ; aucune installation Node n'est nécessaire pour exécuter l'application.
- **Docker** : image multi-étapes reproductible (frontend construit avec Node 22, runtime Python 3.12 non root avec healthcheck), compose avec Redis persistant et volume de données.
- **Configuration** : tout passe par l'environnement, lu au démarrage ; les garde-fous de production refusent les configurations dangereuses plutôt que de démarrer en mode dégradé silencieux.
- **Services externes** : Stripe, Google, SMTP et Web Push sont optionnels et se configurent uniquement par variables ; le mode simulé reste le défaut de démonstration.
- **Limite structurante** : mono-instance SQLite + disque local ; Redis améliore le multi-instances pour le temps réel et les limites, mais pas la capacité d'écriture de SQLite.

---

<a id="s13"></a>
## 13. Limites connues, dette technique et perspectives

Cette section rassemble ce qu'un jury ou un lecteur technique doit savoir pour évaluer le projet honnêtement : ce qui est volontairement hors périmètre, ce qui est perfectible, et ce qui pourrait être repris après la soutenance.

### 13.1 Limites de périmètre (choix assumés)

- **Paiement** : mode simulé par défaut ; en mode Stripe, seuls Checkout Session et les remboursements **totaux** sont gérés (pas de remboursement partiel, pas de paiement hors ligne, pas de prélèvement récurrent, pas de multi-prestataire). Le paiement hors ligne est un extra identifié pour plus tard (`PAYMENT_MODE=offline`).
- **Un seul commerçant par produit, pas de rôle administrateur** : deux rôles (`customer`, `merchant`) ; pas de back-office global de modération, de statistiques ou de gestion des comptes.
- **Pas de vérification d'e-mail ni de double authentification** ; la récupération de compte repose sur l'e-mail SMTP, désactivée si SMTP n'est pas configuré (le lien n'est alors journalisé qu'en développement). Pas de suppression ni d'export de compte en libre-service (extras prévus : pages légales, suppression/export de compte).
- **Catalogue sans pagination ni facettes avancées** : listes renvoyées en entier, recherche simple (`q`, `categorie`), tri et recherche d'images prédéfinies côté configurateur ; convient à un catalogue de démonstration.
- **Produits simples sans variantes** (pas de déclinaisons taille/couleur), sans transcodage vidéo (les vidéos doivent déjà être lisibles par le navigateur : MP4/WebM), sans gestion de stock par variante.
- **Pas de logistique** : ni frais de port, ni adresses de livraison structurées, ni transporteurs, ni facturation comptable ; le PDF est un **devis / récapitulatif de demande**, pas une facture fiscale.
- **Devise unique** (`mga` par défaut) et TVA par produit uniquement (pas de multi-taux par ligne).
- **Configurateur** : personnalisation par **couleur, finition et calques d'images projetés** sur les surfaces du GLB, complétée par des **éléments 3D** (variantes de pièces `.glb` et textes extrudés) ancrés à des nœuds existants du modèle avec une transformation bornée ; pas de modification de géométrie, pas d'export STL/OBJ (seul l'export GLB du modèle/aperçu est proposé), pas de placement libre d'objets 3D ni de création de nouveaux nœuds d'ancrage.
- **Une seule langue** (français) et une interface conçue pour bureau (pas d'audit d'accessibilité formel ni de version mobile dédiée).

### 13.2 Limites techniques et dette

**Base de données et transactions**

- **SQLite** : fichier unique, writers sérialisés ; robuste pour une démo et une petite production mono-serveur, mais pas pour une charge élevée ou plusieurs instances réellement concurrentes. Les migrations sont maison (9 migrations idempotentes avec `BEGIN IMMEDIATE`), sans outil externe type Alembic.
- **Montants en `REAL`** : les prix sont stockés en nombres flottants (SQLite `REAL`), arrondis à deux décimales à chaque étape et comparés avec une tolérance de 0,005. C'est cohérent et testé (`test_money_totals_rounding_stability`), mais une comptabilité stricte préférerait des **entiers en unités mineures** ou `Decimal` ; le risque augmente avec le volume de calculs et les devises à 3 décimales. `amount_to_minor` gère déjà la conversion pour Stripe.
- **Opérations multi-étapes** : en mode Stripe, un remboursement (appel réseau `create_refund` puis mise à jour locale) ou un changement de statut peut échouer entre deux étapes ; le webhook `charge.refunded` sert de filet de réconciliation, et un paiement dont le montant dû a changé est refusé en `409`. Il n'y a pas de saga/outbox formelle ni de file de messages durable.

**Effets asynchrones et exploitation**

- **`BackgroundTasks` en processus** : push, e-mails et rédaction de reçus s'exécutent après la réponse HTTP, dans le même processus ; un crash ou un redémarrage juste après la réponse peut perdre un envoi. Pas de file durable (Celery/RQ), pas de nouvelle tentative automatique des e-mails ou push échoués.
- **Fichiers sur disque local** : uploads, aperçus, PDF, médias et base partagent `FORMA_DATA_DIR` ; pas de stockage objet, pas de déduplication, pas de quota par commerçant, pas d'analyse antivirus (validation par type MIME, taille, signatures et Pillow uniquement).
- **Maintenance in-process** : boucle toutes les 6 h par défaut (verrou Redis si multi-instances), pas de tâche planifiée système ; `PDF_ARCHIVE_RETENTION_DAYS=0` et la purge des commandes ne sont pas activés par défaut.
- **Configuration figée au démarrage** : toute variable d'environnement nécessite un redémarrage ; pas de rechargement à chaud.
- **Observabilité** : journaux applicatifs standard (pas d'agrégation, pas de métriques Prometheus, pas de tracing distribué, pas de tableau de bord d'alertes).

**Sécurité (renvoi 8.8)**

- Révocation de session uniquement par `token_version` (pas de liste de révocation par jeton), documents OpenAPI publics par défaut, pas d'en-têtes CSP/HSTS émis par l'application (à ajouter au reverse proxy), rate limiting dépendant de la configuration du proxy (`FORWARDED_ALLOW_IPS`) et local par worker sans Redis, honeypot sans captcha, jetons de partage/suivi/réinitialisation = secrets porteurs (leur fuite donne accès), l'inscription renvoie déjà `409` sur un e-mail existant (énumération possible à l'inscription, contrairement au flux « mot de passe oublié » qui reste générique).

**Frontend**

- **Vanilla JS sans framework** : peu de dépendances et chargement direct, mais duplication ponctuelle de motifs (formulaires, cartes, messages), état global `window.API`/`window.Layout`/`window.Notifications`, et absence de rendu déclaratif/testabilité de composants.
- **WebGL obligatoire** : pas de repli 2D si le contexte WebGL échoue (message d'erreur explicite seulement) ; Three.js vendorisé représente un poids non négligeable dans le dépôt et le bundle ; pas de tests de régression visuelle.
- **Notifications** : l'événement `notifications:new` est émis mais non écouté par les pages ; le service worker ne gère que push et clic (pas de cache hors-ligne).

### 13.3 Perspectives d'amélioration

| Priorité | Sujet | Piste |
| --- | --- | --- |
| Court terme (extras identifiés) | Paiement hors ligne | Ajouter `PAYMENT_MODE=offline` : règlement constaté par le commerçant (espèces, virement, mobile money) avec référence saisie, mêmes transitions et mêmes notifications que le mode simulé, sans appel Stripe |
| Court terme (extras identifiés) | Conformité et compte | Pages légales (mentions légales, politique de confidentialité, CGV), suppression et export des données de compte (API + interface), mention dans le pied de page |
| Court terme | Documentation développeur | `AGENTS.md` (commandes, conventions, pièges), guide de contribution, captures d'écran pour le rapport |
| Moyen terme | Robustesse paiement | Remboursements partiels, journal d'audit des actions commerçant, nouvelle tentative/e-mail différé, vérification d'e-mail à l'inscription, 2FA |
| Moyen terme | Données | Migration des montants vers entiers en unités mineures ou `Decimal`, passage à PostgreSQL pour la concurrence, Alembic pour les migrations, outbox/queue durable pour notifications |
| Moyen terme | Produit | Pagination et filtres avancés du catalogue, variantes de produits simples, gestion des frais de port, export/import de produits, antivirus/quota fichiers |
| Moyen terme | Sécurité et exploitation | CSP/HSTS au proxy (ou middleware), métriques et journaux structurés, sauvegardes automatisées testées, limitation des docs en production, tests E2E multi-navigateurs et mobiles |
| Long terme | Rendu | Placement libre d'objets (au-delà des ancrages existants), édition de géométrie, export STL, aperçu temps réel avec ombres avancées, CDN/cache pour les assets 3D |

Le plan initial (4 phases) et les améliorations lourdes déjà réalisées (Playwright, Docker, Three.js local, Stripe, Redis, Vite, push, archivage PDF, export GLB) sont tracés dans `ROADMAP.md` ; ce qui reste relève surtout de la mise en production réelle (clés et comptes externes, hébergement, conformité) et des chantiers ci-dessus.

### 13.4 Ce qu'il faut retenir des limites

- Le projet est **complet fonctionnellement pour une démonstration locale et une soutenance**, et **prêt pour un petit déploiement HTTPS mono-instance** correctement configuré.
- Ses limites principales sont **assumées et documentées** : SQLite mono-serveur, montants flottants arrondis, effets asynchrones best-effort, sécurité perfectible sur des points identifiés, frontend vanilla/WebGL sans repli.
- Les perspectives sont classées : extras convenus (paiement hors ligne, pages légales + compte, `AGENTS.md`), durcissement production, puis évolutions d'architecture (PostgreSQL, file durable, montants entiers).

---

<a id="s14"></a>
## 14. Annexes pour la rédaction

### 14.1 Glossaire

| Terme | Définition dans le projet |
| --- | --- |
| **Acompte** | Part du total TTC payable avant exécution (`deposit_amount`), fixée en pourcentage par le commerçant ; le solde est ensuite réglé en une fois |
| **API REST** | Interface HTTP JSON exposée sous `/api`, documentée par OpenAPI (`/api/docs`) |
| **Arbitrage client/serveur** | Principe : le navigateur propose, le serveur renormalise et recalcule (prix, stock, remises, fichiers) |
| **Capacité (jeton porteur)** | Lien dont la possession suffit à autoriser une action : `share_code`, `tracking_token`, jeton de réinitialisation |
| **Calque** | Image (prédéfinie ou uploadée) appliquée sur une surface de type `image`, avec transformation, opacité et mode de fusion ; 4 maximum par surface |
| **Élément 3D** | Emplacement configurable d'un produit personnalisable (`model_slots`) de type `part` (variantes `.glb` du commerce) ou `text` (texte saisi par le client et couleur), ancré à un nœud du modèle avec transformation ; 12 maximum par produit, 24 options par élément |
| **Variante de pièce** | Fichier `.glb` alternatif proposé par le commerçant pour un élément `part` (remplacement d'un nœud ou pièce ajoutée à l'ancre), avec libellé et supplément |
| **Texte 3D** | Élément `text` rendu dans la scène par une géométrie extrudée (`TextGeometry`) à partir d'une police locale et des paramètres taille / profondeur / couleur ; longueur maximale 60 caractères |
| **CSRF** | Cross-Site Request Forgery ; défense par vérification d'`Origin`/`Sec-Fetch-Site` et cookie `SameSite` |
| **Devis** | Demande de fabrication chiffrée (configuration ou produit simple + quantité + remise + TVA + acompte) ; téléchargeable en PDF |
| **GLB / glTF** | Format binaire de scène 3D (modèle, matériaux, maillages) importé par le commerçant et affiché par Three.js |
| **Honeypot** | Champ caché `website` des formulaires : rempli par un robot ⇒ requête rejetée sans captcha |
| **Idempotence** | Propriété d'un traitement rejoué sans double effet ; ici : webhooks Stripe via `payment_events.event_id` unique |
| **JWT** | JSON Web Token signé en HS256 : session (cookie), jeton de suivi de commande, jeton de réinitialisation (haché en base), état OAuth |
| **MGA** | Ariary malgache, devise par défaut du projet (`STRIPE_CURRENCY=mga`), sans décimale pour Stripe |
| **Middleware** | Couche HTTP exécutée avant/après les routes (CSRF, en-têtes de sécurité, CORS) |
| **Migration** | Étape de schéma SQLite numérotée (1 à 9), appliquée automatiquement et de façon idempotente au démarrage |
| **Mode de fusion** | Façon de combiner un calque avec les calques inférieurs : `normal`, `multiply`, `screen`, `overlay`, `darken`, `lighten`, `soft-light`, `difference` |
| **Palette de personnalisation** | Ensemble versionné d'options couleur ou finition copié depuis une surface et collable sur une surface compatible (`forma3d:customization-palette` dans `localStorage`) |
| **PBR** | Physically Based Rendering : matériaux Three.js définis par couleur, rugosité (`roughness`) et métallicité (`metalness`), utilisés par les finitions |
| **Projeté (projection)** | Façon d'appliquer une image sur une surface : `auto`, `uv`, `top`, `dome`, `front`, `side` |
| **Rate limit** | Limitation du nombre de requêtes par fenêtre glissante (par IP, IP+e-mail ou utilisateur) ; mémoire ou Redis |
| **Remboursement** | En mode simulé, simple changement d'état ; en mode Stripe, appel `create_refund` puis statut `refunded` ; total uniquement |
| **Scrypt** | Fonction de dérivation de clé à coût mémoire utilisée pour hacher les mots de passe (`n=2^14, r=8, p=1`, sel 16 octets) |
| **Sémantique de statut** | `pending`, `accepted`, `refused`, `completed` pour la demande ; `unpaid`, `deposit_paid`, `paid`, `refunded` pour le paiement |
| **Service worker** | `public/sw.js` : récepteur Web Push et gestion du clic ; pas de cache hors-ligne |
| **SSE** | Server-Sent Events : flux unidirectionnel serveur→navigateur (`/api/notifications/stream`) avec heartbeat et reconnexion |
| **Stock retenu** | Unité décrémentée dès que la demande entre dans `accepted` ou `completed`, restituée si elle en sort |
| **Stripe Checkout** | Page hébergée Stripe créée côté serveur ; le client y est redirigé, aucun numéro de carte ne transite par l'application |
| **Stripe webhook** | Appel serveur→serveur signé (HMAC SHA-256, en-tête `Stripe-Signature`) qui confirme les paiements et remboursements |
| **Token_version** | Compteur par utilisateur inclus dans le JWT ; l'incrément invalide toutes les sessions existantes |
| **TVA** | Taxe sur la valeur ajoutée, taux par produit, appliquée après remise (`tva_amount = (sous_total − remise) × taux / 100`) |
| **VAPID / Web Push** | Protocole d'envoi de notifications push sans compte via un service worker, authentifié par une paire de clés VAPID |
| **Visionneuse plein écran (lightbox)** | Boîte de dialogue modale de `simple-product.js` affichant image ou vidéo en grand, avec navigation, compteur, clavier et gestion du focus |
| **WebGL** | API de rendu 3D du navigateur, utilisée par Three.js pour afficher le modèle et composer les calques |
| **XSS** | Cross-Site Scripting ; défense par échappement/`textContent` côté frontend, en-têtes `nosniff`/`DENY`, validation des contenus |

### 14.2 Matrice exigences → implémentation → preuves

| Exigence | Implémentation principale | Preuves (tests, fichiers) |
| --- | --- | --- |
| **Comptes, rôles, sessions sécurisées** | `security.py`, `routers/auth.py`, pages `login`/`register`/`compte`, cookie httpOnly + CSRF + `token_version` | `test_phase1_security.py` (9 tests), `test_api.py::test_auth`, `test_api.py::test_google_oauth` ; E2E `auth-account.spec.js` |
| **Catalogue public et espace commerçant** | `routers/products.py` (24 routes), `catalog.js`, `dashboard.js`, pages `index`/`produit` | `test_api.py::test_product_onboarding_and_customization`, `test_register_merchant_requires_flag` ; E2E `catalogue-auth.spec.js` |
| **Ergonomie et performance de l'espace commerçant** | `dashboard.js` (accordéon des surfaces, palette copier/coller, duplication d'options, sauvegardes sans rechargement, `AbortController`), `customization-palette.js`, `upload-queue.js` (file d'import multiple des médias et presets), `products.py` (agrégats `slots_count`/`pending_orders`), `glb.py` (`list_materials_from_file` avec cache LRU) | `test_dashboard_performance.py` (2 tests), `customization-palette.test.js` (7 tests), `upload-queue.test.js` (7 tests) ; E2E `dashboard-customization.spec.js` (2 tests) |
| **Miniature 3D persistée des produits personnalisables** | `products.thumbnail_filename` (migration 8), `thumbnails/`, `POST /api/products/{id}/thumbnail`, `GET /api/uploads/thumbnails/{filename}`, `thumbnail.js` (`renderTopThumbnail(url, slots, modelSlots)` : options par défaut et pièces 3D par défaut transmises par le dashboard), `thumbnail-defaults.js`, `finish-presets.js`, `dashboard.js` (bouton « Recapturer la miniature »), `catalog.js` | `test_product_thumbnails.py` (4 tests), `thumbnail-defaults.test.js` (6 tests) ; E2E `product-thumbnail.spec.js`, `model-elements.spec.js` |
| **Configurateur 3D (couleurs, finitions, images, multi-calques)** | `configurator.js`, `viewer.js`, `finish-presets.js`, `image-transform.js`, `blend-modes.js`, `routers/configurations.py` | `test_api.py::test_configurations_uploads_and_orders`, `test_image_surface_with_colors`, `test_dome_image_projection` ; `test_phase3_layers_sse.py` (2 tests de calques) ; `blend-modes.test.js` (4 tests), `image-transform.test.js` (11 tests) ; E2E `configurator-quote.spec.js` |
| **Éléments 3D du modèle (pièces et texte)** | `model_slots.py` (`normalize_transform`, `get_model_slots`, `resolve_model_selections`), tables `model_slots`/`model_slot_options` (migration 9), 8 routes `model-slots` dans `products.py`, `model-elements.js`, `viewer.js` (`applyModelSelections`, `exportGLB`), `configurator.js` (contrôles, prix, partage), `dashboard.js` (panneau « Éléments 3D »), `assets/fonts/` | `test_model_slots.py` (4 tests), `test_glb_node_listing`, `test_pdf_displays_model_selections`, `model-elements.test.js` (13 tests) ; E2E `model-elements.spec.js` |
| **Partage d'une configuration** | `POST/GET /api/configurations`, `share_code`, rechargement par module JS | `test_api.py::test_pending_count_and_unpublished_share`, `test_phase2_commerce.py::test_configuration_rate_limit` |
| **Demande de devis et suivi client** | `routers/orders.py`, `dashboard.js`, `my-orders.js`, `emailer.py`, `order_pdf.py` | `test_api.py::test_order_tracking_reply_pdf_and_notifications`, `test_emails_for_created_and_updated_orders` ; `test_phase2_commerce.py` (devis complet, e-mail de devis) ; E2E configurator-quote et simple-product |
| **Remise, acompte, TVA, arrondis** | `_compute_totals`, `_financial_fields`, `_payment_due` dans `orders.py` ; `_normalize_selection` dans `configurations.py` | `test_phase2_commerce.py::test_tva_quote_discount_payments_pdf_csv_and_emails`, `test_quote_amount_discount_cap_and_public_payment`, `test_money_totals_rounding_stability` |
| **Paiement (simulé et Stripe) et remboursement** | `payments.py`, `routers/payments.py`, `_apply_payment`, `_start_stripe_checkout`, `payment_sessions`, `payment_events` | `test_phase2_commerce.py::test_quote_amount_discount_cap_and_public_payment`, `test_stock_lifecycle_and_refund_on_refusal` ; `test_phase5_stripe.py` (3 tests) |
| **Stock fiable en concurrence** | `_decrement_stock` conditionnel dans une transaction, `STOCK_HOLD_STATUSES` | `test_phase2_commerce.py::test_stock_decrement_guard_is_atomic`, `test_simple_products.py::test_simple_order_totals_stock_guards_tracking_configuration_and_pdf` |
| **Notifications in-app, SSE, push, e-mails** | `routers/notifications.py`, `events.py`, `push.py`, `emailer.py`, `notifications.js`, `sw.js` | `test_phase3_layers_sse.py::test_event_broker_queue_limit_and_unsubscribe`, `test_sse_stream_sync_live_and_heartbeat` ; `test_phase4_push.py` (3 tests) ; `test_api.py::test_emailer_smtp_delivery` ; E2E `configurator-quote.spec.js` (badge SSE) |
| **Produits simples (galerie, visionneuse, commande directe)** | `routers/products.py` (médias), `routers/orders.py::create_simple_order`, `simple-product.js` (galerie et visionneuse plein écran), `produit.html` | `test_simple_products.py` (5 tests) ; E2E `simple-product.spec.js` |
| **Documents (PDF versionné, CSV)** | `order_pdf.py`, `pdf_archive.py`, `export_orders_csv` | `test_api.py::test_order_csv_filters_and_sanitization`, `test_pdf_format_date_converts_utc` ; `test_phase2_commerce.py::test_pdf_archive_versions_hash_and_purge` ; `test_simple_products.py::test_pdf_omits_configuration_line_for_simple_products` |
| **Sécurité applicative et garde-fous** | `security.py`, `rate_limit.py`, `redis_client.py`, `main.py` (CSRF, en-têtes), `validate_production_config`, validation des uploads | `test_phase1_security.py` (garde-fou production, en-têtes, rate limits, CSRF), `test_api.py` (honeypot, rate limits, uploads), `test_phase6_redis.py` |
| **Exploitation : migrations, sauvegarde, Redis, Docker, CI** | `database.py`, `backup_db.py`, `maintenance.py`, `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml`, `seed_demo.py` | `test_phase1_security.py::test_migrations_are_idempotent`, `test_backup_script` ; `test_phase6_redis.py` (verrou, `BEGIN IMMEDIATE`) ; build Docker validé manuellement (ROADMAP) ; 4 jobs CI |

### 14.3 Plan de mémoire indicatif

| Chapitre | Contenu | Où puiser dans ce document |
| --- | --- | --- |
| 1. Introduction | Contexte (personnalisation 3D pour un atelier), problème, objectifs, périmètre, méthodologie | §1, §10 |
| 2. État de l'art et choix techniques | Personnalisation 3D sur le Web, FastAPI/SQLite/Three.js, Stripe Checkout, SSE/Web Push, Docker ; justification des choix | §3, §13 |
| 3. Conception | Acteurs, cas d'utilisation (les 7 scénarios), architecture, modèle de données (MCD), règles métier et machines à états | §2, §4, §7, §9, §10 |
| 4. Réalisation | Backend (modules, routes, mécanismes), frontend (pages, configurateur 3D, espace commerçant), sécurité, paiements, notifications | §5, §6, §7, §8 |
| 5. Validation et déploiement | Stratégie de tests, résultats (72 pytest, 48 Vitest, 8 E2E, CI), Docker, configuration, limites | §11, §12, §13 |
| 6. Conclusion et perspectives | Bilan par rapport aux objectifs, difficultés rencontrées (WebGL, Stripe, concurrence stock), perspectives | §1.5, §13.3 |
| Annexes | Glossaire, matrice exigences, arborescence, index des routes, extraits de code commentés | §14, §15 |

### 14.4 Questions fréquentes du jury (et réponses courtes)

1. **Pourquoi FastAPI plutôt que Django ou Node.js ?** Typage Pydantic, validation intégrée, génération OpenAPI automatique et performances ; le frontend vanilla avec WebGL reste indépendant, et SQLite évite toute administration de base pour un projet de licence.
2. **Pourquoi SQLite et pas PostgreSQL ?** Fichier unique, zéro serveur, sauvegarde par API `backup`, suffisant pour la démo et une petite production mono-instance. Les migrations sont explicites et idempotentes ; le passage à PostgreSQL est identifié comme évolution (13.3).
3. **Pourquoi ne pas utiliser React/Vue ?** 10 pages seulement, modules ES natifs et importmap en développement, build Vite optionnel ; cela garde le code lisible et met l'accent sur Three.js. Contrepartie : pas de composants réutilisables ni de rendu déclaratif (13.2).
4. **Comment empêchez-vous un client de falsifier un prix ?** Le navigateur n'envoie que des identifiants de choix (options de surface, variantes et couleurs des éléments 3D) et le texte saisi. `configurations.py` et `resolve_model_selections` renormalisent les choix et calculent le prix depuis la base ; `orders.py` recalcule sous-total, remise, TVA, acompte et montant dû ; `_apply_payment` revérifie le montant attendu.
5. **Comment gérez-vous deux acceptations concurrentes qui écraseraient le stock ?** Le décrément est un `UPDATE` conditionnel (`stock_quantity >= quantité`) exécuté dans une transaction `BEGIN IMMEDIATE` ; s'il ne modifie aucune ligne, la transition est refusée en `400` et tout est annulé (`test_stock_decrement_guard_is_atomic`).
6. **Comment fonctionne le paiement Stripe ?** Le serveur crée une Checkout Session avec le montant dû (jamais le client), stocke la session en base, redirige le navigateur ; seuls les webhooks signés (HMAC, tolérance 300 s, idempotence par `event_id`, vérification montant/devise) modifient `payment_status`. Le retour navigateur n'est qu'un message d'attente.
7. **Pourquoi stocker les montants en flottants et est-ce sûr ?** SQLite stocke les montants en `REAL` ; chaque étape arrondit à 2 décimales et les comparaisons utilisent une tolérance de 0,005. C'est testé (`test_money_totals_rounding_stability`), suffisant pour MGA et ce volume ; une comptabilité stricte utiliserait des entiers en unités mineures ou `Decimal` (limite reconnue en 13.2).
8. **Comment les calques d'images sont-ils rendus sur le modèle 3D ?** Côté client, les images (prédéfinies ou uploadées) sont composées en Canvas 2D avec les 8 modes de fusion, puis appliquées comme texture sur le matériau de la surface choisie avec la projection demandée (`auto`, `uv`, `top`, `dome`, `front`, `side`). Les transformations (zoom, offsets, rotation, miroirs) sont normalisées côté serveur pour le prix et la reproductibilité (`image-transform.js`, `viewer.js`, 6.4).
9. **Pourquoi SSE et pas WebSocket ?** Les notifications sont unidirectionnelles (serveur vers client) : SSE repose sur HTTP, se reconnecte nativement, traverse facilement les proxys et se combine à un repli polling ; WebSocket serait utile pour du temps réel bidirectionnel (collaboration), hors périmètre.
10. **Comment protégez-vous les sessions et les mots de passe ?** Mots de passe hachés en scrypt avec sel (jamais stockés en clair), session JWT HS256 dans un cookie `httpOnly` (et `Secure` en production), vérification CSRF sur les requêtes mutantes, `token_version` pour révoquer les sessions, rate limiting sur l'authentification et la réinitialisation (`token_hash` SHA-256, usage unique, 30 min).
11. **Comment est testé le projet ?** 72 tests pytest (API et logique serveur avec base SQLite temporaire), 48 tests Vitest (logique du configurateur, des miniatures, des palettes, des éléments 3D et de la file d'import multiple), 8 tests E2E Playwright (vrais navigateurs et serveur), Ruff et ESLint, 4 jobs GitHub Actions ; les intégrations externes réelles sont mockées (11.6).
12. **Quelles sont les principales limites et la suite ?** SQLite mono-serveur, montants flottants, pas de file durable, pas de vérification d'e-mail/2FA, frontend sans framework ni repli WebGL. Suite : paiement hors ligne, pages légales et suppression/export de compte, durcissement production (PostgreSQL, entiers/Decimal, file durable, CSP/HSTS, observabilité).
13. **Comment fonctionnent les éléments 3D (pièces et textes) ?** Le commerçant déclare dans le dashboard jusqu'à 12 emplacements (`model_slots`) ancrés à des nœuds du GLB : une pièce remplace un nœud ou s'ajoute à l'ancre avec des variantes `.glb`, un texte accepte les caractères saisis par le client et une couleur parmi 24 options. Le serveur valide l'ancre, les fichiers et les textes, puis `resolve_model_selections` applique les choix par défaut et ajoute les suppléments au prix (7.3, 9.2). Le configurateur applique les transformations et construit le texte avec `TextGeometry` et la police locale ; le GLB exporté contient les groupes `forma3d-part-…` et `forma3d-text-…` (5.3.5).

### 14.5 Déroulé de démonstration suggéré (environ 10 minutes)

1. Lancer le serveur, ouvrir `/` (catalogue, recherche) et montrer les deux produits du seed.
2. Se connecter en client (`client@forma3d.fr`), ouvrir la Console LUMEN, changer une couleur/finition, ajouter un calque d'image (opacité, fusion), choisir une variante ou saisir un texte 3D, annuler/rétablir, exporter le GLB, envoyer un devis avec aperçu.
3. Ouvrir le suivi par lien (`mes-demandes.html?token=…`), montrer le montant, le lien PDF.
4. Se connecter en commerçant (`demo@forma3d.fr`), montrer la notification (cloche/SSE), les éléments 3D d'un produit configurable et la file d'import multiple, appliquer une remise et un acompte, accepter la demande (stock décrémenté).
5. Revenir côté client, régler l'acompte en mode simulé (référence `SIM-…`), puis montrer le refus/remboursement et le PDF archivé.
6. Commander le produit simple (Boîtier NOMADE), montrer la commande directe et sa fiche PDF sans configuration.
7. Terminer par `GET /api/docs`, `/api/health`, `pytest`, `npm test` et la CI (`.github/workflows/ci.yml`), puis évoquer les limites et perspectives (13).

---

<a id="s15"></a>
## 15. Index des fichiers

### 15.1 Arborescence commentée

```text
Projet_licence/
├── README.md                     # Démarrage rapide et vue d'ensemble (voir aussi DOCUMENTATION.md)
├── DOCUMENTATION.md              # Ce document (documentation complète)
├── ROADMAP.md                    # Plan initial, état d'avancement, améliorations réalisées
├── .env.example                  # Modèle commenté de toutes les variables d'environnement
├── .gitignore                    # Exclut .env, .venv, données, node_modules, builds, etc.
├── .dockerignore                 # Exclut .env, données, node_modules, frontend/dist du contexte Docker
├── Dockerfile                    # Build multi-étapes : Vite (Node 22) puis runtime Python 3.12 non root
├── docker-compose.yml            # Service forma3d + Redis persistant + volumes nommés
├── .github/workflows/ci.yml      # CI : backend, syntaxe JS, frontend, E2E Playwright
├── backend/
│   ├── pyproject.toml            # Configuration Ruff (py311, 100 colonnes, E4/E7/E9/F/I)
│   ├── requirements.txt          # Dépendances d'exécution épinglées
│   ├── requirements-dev.txt      # requirements.txt + pytest + ruff
│   ├── app/
│   │   ├── main.py               # Application FastAPI, middlewares (CSRF, en-têtes, CORS), montage
│   │   ├── config.py             # Lecture des variables d'environnement au démarrage
│   │   ├── database.py           # Connexion SQLite, PRAGMA, migrations 1 → 9
│   │   ├── schemas.py            # 23 modèles Pydantic de requête
│   │   ├── security.py           # scrypt, JWT, cookie, dépendances get_current_user/require_merchant
│   │   ├── rate_limit.py         # Fenêtre glissante mémoire/Redis
│   │   ├── redis_client.py       # Client Redis optionnel et repli
│   │   ├── events.py             # Broker SSE (mémoire ou pub/sub Redis)
│   │   ├── payments.py           # Stripe : sessions Checkout, signatures, remboursements
│   │   ├── push.py               # Web Push VAPID, abonnements, dispatch
│   │   ├── emailer.py            # E-mails SMTP (réinitialisation, commandes, reçus)
│   │   ├── google_oauth.py       # OAuth 2.0 Google
│   │   ├── glb.py                # Lecture GLB (en-tête, JSON, matériaux avec cache LRU, nœuds)
│   │   ├── model_slots.py        # Éléments 3D : transformations, options, résolution et suppléments
│   │   ├── order_pdf.py          # PDF du devis (ReportLab, sélections de surfaces et d'éléments 3D)
│   │   ├── pdf_archive.py        # Archivage versionné des PDF (SHA-256)
│   │   ├── maintenance.py        # Purge périodique (aperçus, miniatures, configurations, archives, médias)
│   │   └── routers/
│   │       ├── auth.py           # 10 routes : comptes, sessions, Google, mot de passe
│   │       ├── products.py       # 24 routes : catalogue, médias, GLB, miniatures, surfaces, éléments 3D
│   │       ├── configurations.py # 2 routes : création et lecture par share_code
│   │       ├── orders.py         # 13 routes : devis, suivi, PDF, CSV, paiements
│   │       ├── notifications.py  # 4 routes : liste, flux SSE, lecture
│   │       ├── push.py           # 4 routes : config, abonnement, test
│   │       ├── payments.py       # 2 routes : config publique, webhook Stripe
│   │       └── uploads.py        # 7 routes : fichiers servis (dont miniatures) + upload texture
│   ├── tests/
│   │   ├── conftest.py           # Variables d'environnement de test isolées
│   │   ├── test_api.py           # 20 tests
│   │   ├── test_phase1_security.py        # 9 tests
│   │   ├── test_phase2_commerce.py        # 10 tests
│   │   ├── test_phase3_layers_sse.py      # 4 tests
│   │   ├── test_phase4_push.py            # 3 tests
│   │   ├── test_phase5_stripe.py          # 3 tests
│   │   ├── test_phase6_redis.py           # 8 tests
│   │   ├── test_dashboard_performance.py  # 2 tests
│   │   ├── test_model_slots.py            # 4 tests (éléments 3D, configurations, PDF)
│   │   ├── test_product_thumbnails.py     # 4 tests
│   │   └── test_simple_products.py        # 5 tests
│   └── scripts/
│       ├── seed_demo.py          # Comptes et produits de démonstration (idempotent)
│       ├── backup_db.py          # Sauvegarde SQLite cohérente (--source, --dest, --keep)
│       ├── generate_vapid_keys.py
│       ├── make_sample_glb.py    # Écrit un GLB d'exemple
│       └── sample_glb.py         # Générateur GLB sans dépendance
├── frontend/
│   ├── index.html                # Catalogue public
│   ├── login.html, register.html, compte.html
│   ├── mot-de-passe-oublie.html, reinitialiser-mot-de-passe.html
│   ├── configurator.html         # Configurateur 3D
│   ├── dashboard.html            # Espace commerçant
│   ├── mes-demandes.html         # Suivi client (compte ou jeton)
│   ├── produit.html              # Fiche produit simple
│   ├── css/style.css             # Feuille de style unique
│   ├── assets/fonts/             # Police typeface JSON pour les textes 3D (TextGeometry)
│   ├── js/
│   │   ├── api.js                # window.API (fetch, erreurs, auth)
│   │   ├── layout.js             # window.Layout (en-tête, menus, rôles)
│   │   ├── notifications.js      # window.Notifications (SSE, badge, polling, Web Push)
│   │   ├── auth.js, account.js, catalog.js
│   │   ├── configurator.js       # Page configurateur (état, devis, UI)
│   │   ├── viewer.js             # Scène Three.js, calques, finitions, éléments 3D, export GLB
│   │   ├── model-elements.js     # Transformations, sélections, texte et suppléments des éléments 3D (Vitest)
│   │   ├── upload-queue.js       # Validation locale et file d'import multiple médias / presets (Vitest)
│   │   ├── image-transform.js, blend-modes.js   # Logique pure testée par Vitest
│   │   ├── thumbnail-defaults.js # Défauts des surfaces pour les miniatures (testé par Vitest)
│   │   ├── customization-palette.js # Palettes couleur/finition (testé par Vitest)
│   │   ├── finish-presets.js     # Presets de finition partagés (viewer + miniatures)
│   │   ├── thumbnail.js          # Miniatures 3D côté client (catalogue et dashboard, pièces par défaut)
│   │   ├── dashboard.js          # Produits, surfaces, éléments 3D, file d'import et demandes
│   │   ├── my-orders.js          # Suivi, paiements, réponses
│   │   └── simple-product.js     # Fiche produit simple, visionneuse et commande directe
│   ├── public/sw.js              # Service worker Web Push
│   ├── vendor/three/             # Three.js r170 et addons vendorisés (sans CDN)
│   ├── tests/
│   │   ├── blend-modes.test.js   # 4 tests Vitest
│   │   ├── image-transform.test.js  # 11 tests Vitest
│   │   ├── thumbnail-defaults.test.js # 6 tests Vitest
│   │   ├── customization-palette.test.js # 7 tests Vitest
│   │   ├── model-elements.test.js     # 13 tests Vitest
│   │   └── upload-queue.test.js       # 7 tests Vitest
│   ├── eslint.config.js          # Configuration plate ESLint 10
│   ├── vite.config.js            # Build multi-pages, plugin stripImportMap, Vitest
│   ├── package.json, package-lock.json
│   └── dist/                     # Sortie de npm run build (non versionnée)
├── e2e/
│   ├── playwright.config.js      # 1 worker, timeout 60 s, trace sur échec, canal E2E_CHANNEL
│   ├── package.json, package-lock.json
│   └── tests/
│       ├── helpers.js            # Comptes de démo, image PNG et GLB de test, login
│       ├── auth-account.spec.js
│       ├── catalogue-auth.spec.js
│       ├── configurator-quote.spec.js
│       ├── dashboard-customization.spec.js
│       ├── model-elements.spec.js
│       ├── product-thumbnail.spec.js
│       └── simple-product.spec.js
└── backend/data/                 # Non versionné : créé à l'exécution (base, uploads, PDF, backups)
```

### 15.2 Où trouver quoi

| Question | Section |
| --- | --- |
| Comprendre le projet et ses chiffres en deux minutes | Fiche d'identité, 1.3, 1.5 |
| Voir l'architecture, les conteneurs, le cycle d'une requête | 2.1 à 2.6 |
| Justifier les choix techniques (FastAPI, SQLite, Three.js, Stripe, SSE, Docker…) | 3, 3.1, 13.3 |
| Consulter le modèle de données, le diagramme ER, les 18 tables, les migrations | 4.2, 4.3, 4.5 |
| Trouver une route API, un module Python, un mécanisme transverse | 5.2, 5.3, 5.4, 15.3 |
| Comprendre une page, le configurateur 3D, l'espace commerçant, le suivi | 6.1 à 6.8 |
| Connaître une règle métier (publication, devis, paiement, notifications) | 7.1 à 7.9 |
| Vérifier la sécurité (mots de passe, CSRF, rate limits, uploads, production) | 8.1 à 8.9 |
| Suivre un parcours complet avec diagrammes de séquence | 10.1 à 10.7 |
| Comprendre les formules (TVA, remise, acompte, montant dû) et les machines à états | 9.1 à 9.7 |
| Lancer les tests, lire la CI, savoir ce qui n'est pas testé | 11.1 à 11.6 |
| Installer, configurer (.env), dockeriser, déployer, dépanner | 12.1 à 12.9 ; `.env.example` ; `README.md` |
| Préparer le rapport ou l'oral (glossaire, matrice, plan, questions jury) | 14.1 à 14.5 |
| Préparer une démonstration | 14.5, 12.1 |
| Connaître les limites et les évolutions possibles | 8.8, 13.1 à 13.4 |

### 15.3 Index des 66 routes API

Toutes les routes sont montées sous `/api`. L'accès indiqué est celui appliqué côté serveur (les contrôles de propriété — commerçant propriétaire du produit ou de la demande, client propriétaire de la commande — s'ajoutent aux rôles indiqués : un non-propriétaire reçoit `404` ou `403`). La santé `GET /api/health` est définie dans `main.py`.

**Auth — `/api/auth` (`routers/auth.py`, 10 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| POST | `/api/auth/register` | `register` | Public (rate limit IP ; rôle `merchant` selon `ALLOW_MERCHANT_SELF_REGISTER`) |
| POST | `/api/auth/login` | `login` | Public (rate limit IP+e-mail) |
| POST | `/api/auth/logout` | `logout` | Public (efface le cookie) |
| POST | `/api/auth/forgot-password` | `forgot_password` | Public (rate limit IP+e-mail, réponse générique) |
| POST | `/api/auth/reset-password` | `reset_password` | Public (jeton à usage unique) |
| POST | `/api/auth/change-password` | `change_password` | Authentifié |
| GET | `/api/auth/providers` | `auth_providers` | Public (Google configuré ou non) |
| GET | `/api/auth/google/login` | `google_login` | Public (redirection 302 vers Google, ou vers `login.html?google_error=config` si non configuré) |
| GET | `/api/auth/google/callback` | `google_callback` | Public (callback OAuth ; erreurs redirigées vers `login.html?google_error=…`) |
| GET | `/api/auth/me` | `me` | Authentifié |

**Produits — `/api/products` (`routers/products.py`, 24 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| GET | `/api/products` | `list_products` | Public (recherche `q`, catégorie) |
| GET | `/api/products/mine` | `list_my_products` | Commerçant |
| POST | `/api/products` | `create_product` | Commerçant |
| GET | `/api/products/{product_id}` | `get_product` | Public (optionnel ; le propriétaire voit un produit non publié) |
| GET | `/api/products/{product_id}/presets` | `list_product_presets` | Public (optionnel) |
| POST | `/api/products/{product_id}/presets` | `upload_product_preset` | Commerçant propriétaire |
| DELETE | `/api/products/{product_id}/presets/{preset_id}` | `delete_product_preset` | Commerçant propriétaire |
| POST | `/api/products/{product_id}/media` | `upload_product_media` | Commerçant propriétaire (produit simple) |
| POST | `/api/products/{product_id}/media/{media_id}/thumbnail` | `set_product_media_thumbnail` | Commerçant propriétaire |
| DELETE | `/api/products/{product_id}/media/{media_id}` | `delete_product_media` | Commerçant propriétaire |
| POST | `/api/products/{product_id}/thumbnail` | `upload_product_thumbnail` | Commerçant propriétaire (produit configurable) |
| PATCH | `/api/products/{product_id}` | `update_product` | Commerçant propriétaire |
| DELETE | `/api/products/{product_id}` | `delete_product` | Commerçant propriétaire (cascade commandes) |
| POST | `/api/products/{product_id}/model` | `upload_model` | Commerçant propriétaire (produit configurable) |
| GET | `/api/products/{product_id}/materials` | `get_product_materials` | Commerçant propriétaire |
| PUT | `/api/products/{product_id}/customization` | `update_customization` | Commerçant propriétaire |
| GET | `/api/products/{product_id}/model-slots` | `list_model_slots` | Public (propriétaire pour un brouillon) |
| POST | `/api/products/{product_id}/model-slots` | `create_model_slot` | Commerçant propriétaire |
| PATCH | `/api/products/{product_id}/model-slots/{slot_id}` | `update_model_slot` | Commerçant propriétaire |
| DELETE | `/api/products/{product_id}/model-slots/{slot_id}` | `delete_model_slot` | Commerçant propriétaire |
| POST | `/api/products/{product_id}/model-slots/{slot_id}/part-options` | `upload_model_part_option` | Commerçant propriétaire (multipart `.glb`) |
| POST | `/api/products/{product_id}/model-slots/{slot_id}/text-options` | `add_model_text_option` | Commerçant propriétaire (couleur `#RRGGBB`) |
| PATCH | `/api/products/{product_id}/model-slots/{slot_id}/options/{option_id}` | `update_model_slot_option` | Commerçant propriétaire |
| DELETE | `/api/products/{product_id}/model-slots/{slot_id}/options/{option_id}` | `delete_model_slot_option` | Commerçant propriétaire (suppression logique) |

**Configurations — `/api/configurations` (`routers/configurations.py`, 2 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| POST | `/api/configurations` | `create_configuration` | Public (optionnel ; rate limit IP) |
| GET | `/api/configurations/{share_code}` | `get_configuration` | Public (optionnel ; capacité `share_code`) |

**Demandes — `/api/orders` (`routers/orders.py`, 13 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| POST | `/api/orders` | `create_order` | Public (optionnel ; rate limit IP, honeypot) |
| POST | `/api/orders/simple` | `create_simple_order` | Public (optionnel ; rate limit IP, honeypot) |
| GET | `/api/orders` | `list_orders` | Commerçant (filtres `status`, `q`) |
| GET | `/api/orders/pending-count` | `pending_orders_count` | Commerçant |
| GET | `/api/orders/mine` | `my_orders` | Authentifié (commandes rattachées à son compte) |
| GET | `/api/orders/export.csv` | `export_orders_csv` | Commerçant |
| GET | `/api/orders/track/{token}` | `track_order` | Public via jeton signé |
| GET | `/api/orders/track/{token}/pdf` | `track_order_pdf` | Public via jeton signé |
| POST | `/api/orders/track/{token}/pay` | `pay_tracked_order` | Public via jeton signé |
| GET | `/api/orders/{order_id}/pdf` | `get_order_pdf` | Client propriétaire ou commerçant propriétaire |
| PATCH | `/api/orders/{order_id}/quote` | `update_order_quote` | Commerçant propriétaire |
| POST | `/api/orders/{order_id}/pay` | `pay_order` | Client propriétaire |
| PATCH | `/api/orders/{order_id}/status` | `update_order_status` | Commerçant propriétaire |

**Notifications — `/api/notifications` (`routers/notifications.py`, 4 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| GET | `/api/notifications` | `list_notifications` | Authentifié (30 dernières + compteur non lues) |
| GET | `/api/notifications/stream` | `stream_notifications` | Authentifié (cookie ; flux SSE) |
| PATCH | `/api/notifications/{notification_id}/read` | `mark_notification_read` | Authentifié (propriétaire de la notification) |
| POST | `/api/notifications/read-all` | `mark_all_notifications_read` | Authentifié |

**Paiements — `/api/payments` (`routers/payments.py`, 2 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| GET | `/api/payments/config` | `payment_config` | Public (mode, disponibilité, devise) |
| POST | `/api/payments/stripe/webhook` | `stripe_webhook` | Public signé (en-tête `Stripe-Signature`) |

**Web Push — `/api/push` (`routers/push.py`, 4 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| GET | `/api/push/config` | `push_config` | Public (clé publique VAPID, `enabled`, `simulated`) |
| POST | `/api/push/subscribe` | `subscribe` | Authentifié |
| DELETE | `/api/push/subscribe` | `unsubscribe` | Authentifié |
| POST | `/api/push/test` | `test_push` | Authentifié (aucun appel frontend) |

**Fichiers et uploads — `/api` (`routers/uploads.py`, 7 routes)**

| Méthode | Route | Handler | Accès |
| --- | --- | --- | --- |
| GET | `/api/models/{filename}` | `get_model` | Public (fichier GLB d'un produit) |
| GET | `/api/uploads/textures/{filename}` | `get_texture` | Public |
| GET | `/api/uploads/presets/{filename}` | `get_preset_image` | Public |
| GET | `/api/uploads/media/{filename}` | `get_product_media` | Public |
| GET | `/api/uploads/previews/{filename}` | `get_preview` | Public |
| GET | `/api/uploads/thumbnails/{filename}` | `get_product_thumbnail` | Public (miniature 3D d'un produit configurable) |
| POST | `/api/uploads/texture` | `upload_texture` | Public (optionnel ; rate limit IP) |

**Total : 10 + 24 + 2 + 13 + 4 + 2 + 4 + 7 = 66 routes métier**, plus `GET /api/health` (santé) et les routes techniques générées par FastAPI (`/api/docs`, `/api/openapi.json`).

### 15.4 Fonctions et symboles clés à connaître

| Fichier | Symbole | Rôle | Section |
| --- | --- | --- | --- |
| `orders.py` | `_round_money`, `_compute_totals`, `_financial_fields`, `_payment_due` | Arrondis, TVA, remise, acompte, montant dû | 9.1, 9.3, 9.5 |
| `orders.py` | `_apply_payment`, `_start_stripe_checkout` | Enregistrement d'un paiement (simulé ou Stripe) | 7.6, 10.4, 10.5 |
| `orders.py` | `_decrement_stock` | Décrément conditionnel atomique du stock | 7.5, 9.6 |
| `orders.py` | `_normalize_preview` | Validation et conversion WebP de l'aperçu envoyé par le configurateur | 8.6 |
| `orders.py` | `_finish_new_order`, `_serialize_order`, `_serialize_public_order` | Notifications de création, sérialisation complète/publique | 7.4, 7.8 |
| `orders.py` | `_pdf_response` | Réponse PDF avec empreinte, version et cache privé | 5.3.5 |
| `orders.py` | `_csv_safe`, `_csv_number` | Assainissement CSV (injection de formules) et format numérique | 5.3.5 |
| `configurations.py` | `_normalize_image_transform`, `_normalize_selection` | Bornes des transformations, normalisation et prix des surfaces ; appelle `resolve_model_selections` pour les éléments 3D | 7.3, 9.2 |
| `model_slots.py` | `normalize_transform`, `get_model_slots`, `resolve_model_selections` | Bornes des transformations, lecture des éléments/options actifs, validation des choix et suppléments des pièces et textes 3D | 5.3.5, 7.3, 9.2 |
| `routers/products.py` | `create_model_slot`, `update_model_slot`, `upload_model_part_option`, `add_model_text_option` | Routes de gestion des éléments 3D, validation des ancrages/nœuds GLB et des variantes `.glb` | 5.4.2, 8.6 |
| `viewer.js` | `applyModelSelections`, `exportGLB` | Application des pièces et textes 3D (ancrage, transformation, texte extrudé) et export GLB | 6.4.2, 6.4.4 |
| `model-elements.js` | `normalizeModelTransform`, `modelTransformMatrix`, `modelEntriesFromSelections`, `modelSelectionsPayload`, `modelSelectionDelta` | Logique pure des transformations, sélections, textes et suppléments des éléments 3D | 6.4, 9.2 |
| `upload-queue.js` | `buildUploadQueue`, `runUploadQueue`, `validateUploadFile`, `summarizeUploadResult` | Validation locale et envoi séquentiel de plusieurs médias ou images prédéfinies | 6.5 |
| `glb.py` | `list_nodes`, `list_nodes_from_file` | Extraction des noms de nœuds GLB pour les ancrages et remplacements des éléments 3D | 5.3.5, 8.6 |
| `payments.py` | `amount_to_minor`, `create_checkout_session`, `save_payment_session`, `create_refund`, `verify_webhook_signature`, `public_config`, `is_stripe_mode` | Intégration Stripe | 7.6 |
| `routers/payments.py` | `_process_checkout_session`, `_process_charge_refunded`, `_process_checkout_expired` | Traitement idempotent des événements Stripe | 10.5 |
| `events.py` | `broker` (`publish`, `subscribe`) | Diffusion SSE mémoire ou Redis | 5.3.2 |
| `glb.py` | `list_materials_from_file`, `_cached_materials` | Lecture des matériaux avec cache LRU (chemin, mtime, taille) et copie défensive | 5.2, 5.4.2 |
| `products.py` | `PRODUCT_SELECT`, `_product_base` | Miniature stockée, alias média et agrégats `slots_count`/`pending_orders` | 5.4.2 |
| `customization-palette.js` | `buildPalette`, `parsePalette`, `canPastePalette`, `duplicateOption` | Sérialisation, compatibilité et duplication des palettes couleur/finition | 6.5 |
| `dashboard.js` | `selectProduct`, `syncProductInList` | Sélection annulable (`AbortController`), synchronisation de la liste sans rechargement | 6.5 |
| `simple-product.js` | `openLightbox`, `closeLightbox`, `stepLightbox` | Visionneuse plein écran des médias, navigation et gestion du focus | 6.7 |
| `push.py` | `get_vapid_keys`, `dispatch_notification`, `send_test` | Clés VAPID, envoi Web Push, test | 7.7 |
| `emailer.py` | `is_configured`, `send_password_reset`, `send_order_created`, `send_order_updated`, `send_payment_receipt` | Envoi SMTP des quatre e-mails | 7.7 |
| `order_pdf.py`, `pdf_archive.py` | `get_or_create_archive` | Génération et archivage versionné du PDF | 5.3.5 |
| `config.py` | `validate_production_config` | Garde-fous de démarrage en production | 8.7 |
| `security.py` | `get_current_user`, `get_current_user_optional`, `require_merchant` | Dépendances FastAPI d'authentification et de rôle | 8.3 |
| `main.py` | `lifespan` | Démarrage : validation production, migrations, broker, maintenance | 2.3, 5.2 |
| `push.py`, `routers/payments.py` | `background.add_task(...)` | Effets asynchrones après réponse HTTP | 10.2 à 10.5 |

### 15.5 Maintenir cette documentation

Quelques règles simples pour qu'elle reste exacte après une évolution :

1. Ajouter une route ou un module : mettre à jour le tableau du routeur en 5.4, le total en fiche d'identité (66 routes, 25 modules Python, 19 modules JS), l'index 15.3, le tableau 6.1 et, si nécessaire, l'arborescence 15.1.
2. Modifier les calculs ou les statuts : mettre à jour la section 9 et les machines à états 9.6 en même temps que `orders.py`/`configurations.py`.
3. Ajouter une variable d'environnement : la documenter dans `.env.example` **et** dans le tableau 12.2 (défaut réel dans `config.py`).
4. Ajouter ou renommer un test : mettre à jour les tableaux 11.2, 11.4 et la matrice 14.2 (les noms de tests cités doivent correspondre aux fonctions `test_*` réelles).
5. Modifier le schéma : créer une nouvelle migration dans `database.py`, mettre à jour la section 4 (diagramme ER, tables, migrations).
6. En fin de lot : relancer Ruff, pytest, ESLint, Vitest, le build Vite et les E2E, puis répercuter les chiffres dans la fiche d'identité, 1.1, 3, 11, 14.3, 14.4, README et ROADMAP.

*Fin du document.*
