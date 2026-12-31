# Feuille de route — Forma3D

Ce document conserve le plan de référence du projet et la liste des améliorations à reprendre
plus tard, en particulier celles qui nécessitent un téléchargement ou une installation réseau.

## 1. Plan initial — état actuel (réalisé sans téléchargement local)

Le plan initial reste la référence. Il a été exécuté en 4 phases :

- **Phase 1 — Sécurité et comptes** : session JWT en cookie `httpOnly`, anti-CSRF, rate limits,
  réinitialisation / changement de mot de passe, connexion Google, page « Mon compte »,
  configuration de production validée.
- **Phase 2 — Commerce** : TVA par produit, stock nullable, remises, acomptes, paiements simulés,
  remboursements simulés, PDF/CSV/e-mails enrichis, notifications in-app.
- **Phase 3 — Calques, SSE et UX** : jusqu'à 4 calques d'images par surface, composition Three.js,
  recherche/tri des images prédéfinies, undo/redo, erreurs WebGL/3D explicites, notifications
  temps réel via SSE avec reconnexion et repli polling.
- **Phase 4 — Industrialisation** : Dockerfile, docker-compose, workflow GitHub Actions
  (Ruff + pytest + syntaxe JS + ESLint + Playwright), suites E2E Playwright, README et
  `.env.example` à jour.

Validation actuelle : **72 tests pytest passent**, **Ruff OK**, **48 tests Vitest passent**,
**ESLint OK**, build Vite OK, **8 tests E2E Playwright passent** avec Edge local
(`E2E_CHANNEL=msedge`, base de démonstration isolée), et **build Docker + `docker compose up`
validé** (healthcheck, Redis, volume persistant après redémarrage). Le téléchargement de
Chromium Playwright a été interrompu par timeout réseau ; le fallback Edge système a été
utilisé. Le push/Stripe sont testés en mode simulé/mocké sans clés réelles.

Dernier lot fonctionnel : **éléments 3D du modèle** (pièces `.glb` et textes extrudés ancrés aux
nœuds du GLB, jusqu'à 12 éléments et 24 options par élément, suppléments intégrés au prix, au
partage, au devis, au PDF et à l'export GLB, miniatures dashboard avec pièces par défaut) et
**file d'import multiple** côté commerçant (validation locale, progression, bilan succès/échecs).

Durcissement avant soutenance : retrait de `encrypted.data` du dépôt et ajout au `.gitignore`,
décrément de stock atomique (plus de course sur les acceptations concurrentes), rate limit et
purge des configurations anonymes orphelines, `FORWARDED_ALLOW_IPS` explicite pour les rate
limits derrière reverse proxy, dépendances Python épinglées (`requirements-dev.txt`), Ruff côté
backend et ESLint côté frontend, tests d'arrondis monétaires et accordéon des cartes de
demandes couvert en E2E.

## 2. Plan d'avant à reprendre plus tard — état d'exécution

1. **Playwright en local** : `npm install` dans `e2e/`, installation de Chromium, exécution et
   affinage des tests E2E sur poste. — **Fait** (fallback Edge `E2E_CHANNEL=msedge`).
2. **Docker en local** : build de l'image, test de `docker compose up`, vérification du volume
   persistant et du healthcheck. — **Fait** (compose avec service Redis, seed et redémarrage
   vérifiés).
3. **Three.js local** : vendoriser Three.js et les addons dans `frontend/` pour supprimer la
   dépendance au CDN jsdelivr (utile en environnement hors ligne). — **Fait** (`frontend/vendor/three`).
4. **Paiement réel** : intégrer un prestataire (Stripe ou équivalent), webhooks signés et
   réconciliation avec les statuts de commande ; conserver le mode simulé en option de démo. —
   **Fait** (Stripe Checkout + webhooks signés idempotents, mode simulé par défaut).
5. **Infrastructure multi-instances** : Redis (ou équivalent) pour le broker SSE, les rate limits
   et la purge, afin de supporter plusieurs workers derrière un reverse proxy. — **Fait**
   (optionnel via `REDIS_URL`, service compose, repli mémoire, migrations `BEGIN IMMEDIATE`).
6. **Outils frontend optionnels** : build/Vite, bundling, minification et éventuels tests
   unitaires JS. — **Fait** (Vite multi-pages, Vitest, bundle `frontend/dist`).
7. **Autres améliorations lourdes** : modes de fusion avancés entre calques, notifications push,
   archivage des PDF, export 3D. — **Fait** (modes de fusion, Web Push VAPID, archives PDF
   versionnées, export GLB).
8. **Compléments produit** : éléments 3D du modèle (variantes de pièces `.glb`, textes extrudés
   et couleurs) et file d'import multiple des médias / images prédéfinies. — **Fait** (tables
   `model_slots` / `model_slot_options`, migration 9, panneau dashboard, intégration
   configurateur / devis / PDF / export GLB, `upload-queue.js`).

> Notes : les éléments ci-dessus ont été exécutés après accord explicite. Les tests locaux
> Stripe/Web Push restent mockés/simulés (aucune clé réelle) et le build Docker a été validé
> localement avec Docker Desktop.
