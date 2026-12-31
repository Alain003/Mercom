# SouriS — Cahier de marque, catalogue et scénario de démonstration

> Document de travail pour la simulation d'entreprise **SouriS**.
>
> Statut : brouillon à compléter. Les valeurs marquées « Exemple » ou placées entre crochets sont à valider avant toute intégration dans l'application.

## 0. Cadrage

| Sujet | Décision | Statut |
| --- | --- | --- |
| Rôle de SouriS | Marque visible du site : SouriS remplace Forma3D là où la marque apparaît (interface, titres, PDF, e-mails). | Validé |
| Devise | MGA (ariary). L'application est déjà configurée pour le MGA. | Validé |
| TVA | 20 % pour les produits. | Validé |
| Catalogue de départ | 3 produits configurables (`SouriS One`, `SouriS Desk`, `SouriS Case`) + 1 produit simple optionnel (`SouriS Pad Classic`). | Validé, exemples à confirmer |
| Logo et identité visuelle | À fournir par l'équipe SouriS (logo, palette, typographies, slogan). | À compléter |
| Domaine et adresses de contact | À définir (ex. `contact@souris.local` pour la simulation). | À compléter |
| Identité juridique | Données fictives à compléter. | À compléter |
| Modèles de téléphones compatibles | À confirmer pour `SouriS Case`. | À compléter |
| Prix, stocks et délais | Valeurs d'exemple ci-dessous à valider. | À confirmer |

## 1. Identité de marque

### 1.1 Éléments à fournir

- [ ] `logo-souris.svg` — logo principal vectoriel, fond transparent, lisible sur fond clair et sombre.
- [ ] `logo-souris-mark.svg` — symbole seul, sans texte, pour le header (34 × 34 px), le favicon et l'avatar.
- [ ] `logo-souris-white.svg` et `logo-souris-black.svg` — déclinaisons monochromes.
- [ ] `favicon-32.png` et `apple-touch-icon.png` (180 × 180 px).
- [ ] `logo-souris-512.png` — avatar pour les réseaux fictifs et supports de présentation.
- [ ] Palette de marque : 3 à 5 couleurs avec codes hex (voir tableau ci-dessous).
- [ ] Typographies : police des titres et police des textes (ou une seule police avec plusieurs graisses).
- [ ] Slogan / baseline.
- [ ] Description courte (moins de 160 caractères) et description longue (2 à 3 phrases).
- [ ] Coordonnées fictives : e-mail, téléphone, adresse, réseaux sociaux.
- [ ] Mini charte d'une page (optionnel) : logo, couleurs, typographies, exemples d'utilisation.

### 1.2 Palette SouriS

| Rôle | Variable CSS cible | Valeur actuelle Forma3D | Valeur SouriS (hex) | Usage |
| --- | --- | --- | --- | --- |
| Fond principal | `--bg` | `#080c12` | [à définir] | Fond général du site |
| Fond élevé | `--bg-elev` | `#0c131c` | [à définir] | Zones en retrait |
| Panneau | `--panel` | `#111923` | [à définir] | Cartes, formulaires, dashboard |
| Panneau secondaire | `--panel-2` | `#16212e` | [à définir] | Éléments imbriqués |
| Bordure | `--border` | `#1f2c3b` | [à définir] | Contours des cartes et champs |
| Texte principal | `--text` | `#e9f0f8` | [à définir] | Titres et texte courant |
| Texte secondaire | `--muted` | `#8396ab` | [à définir] | Aides et légendes |
| Couleur primaire | `--accent` | `#4f8cff` | [à définir] | Boutons et liens importants |
| Couleur secondaire | `--accent-2` | `#36d6ff` | [à définir] | Dégradés et accents |
| Succès | `--success` | `#34d399` | [à définir] | Confirmations |
| Erreur | `--danger` | `#f87171` | [à définir] | Messages d'erreur |

> La feuille `frontend/css/style.css` contient aussi des dégradés et halos bleus/cyan codés directement en `rgba()` : ils devront être alignés sur la palette SouriS lors du rebranding.

### 1.3 Ton et textes de référence

- **Ton** : chaleureux, créatif, simple, orienté personnalisation et accessoires du quotidien.
- **Slogan proposé** : « Votre style, à portée de main. » [à valider]
- **Description courte proposée** : « SouriS personnalise souris, tapis de souris et coques de téléphone : choisissez vos couleurs, ajoutez votre logo ou votre visuel, et recevez un accessoire unique. »
- **Description longue proposée** : « SouriS crée des accessoires personnalisables pour votre bureau et votre téléphone. Personnalisez une souris, un tapis de souris ou une coque avec vos couleurs, votre logo, une photo ou un texte 3D, puis commandez votre création en quelques clics. »
- **Signature e-mail / pied de page** : `SouriS — [slogan] — [site fictif]`

### 1.4 Déclinaisons visuelles du site

- **Header** : remplacer la pastille `F3` et le texte `Forma3D` par le symbole SouriS et le nom `SouriS`.
  - Emplacement actuel : `frontend/js/layout.js:133` (classe `.brand`, `.brand-mark`, `.brand-text`).
- **Favicon** : utiliser le symbole SouriS dans toutes les pages HTML.
- **Titres et métadonnées** : tous les `<title>` et les descriptions doivent porter « SouriS » (liste des pages en section 5.3).
- **Contact** : remplacer l'adresse de contact actuelle par l'adresse SouriS dans `frontend/js/layout.js`, `frontend/login.html` et `frontend/register.html`.
- **PDF et e-mails** : reprendre le nom SouriS, le logo ou le symbole et la couleur principale.

### 1.5 Arborescence cible des assets de marque

```text
frontend/assets/brand/
├── logo-souris.svg
├── logo-souris-mark.svg
├── logo-souris-white.svg
├── logo-souris-black.svg
├── logo-souris-512.png
├── favicon-32.png
└── apple-touch-icon.png
```

## 2. Catalogue SouriS

> Les prix, stocks et délais ci-dessous sont des exemples de travail en MGA avec une TVA de 20 %. Ils sont à confirmer avant l'intégration. Le prix TTC est calculé comme `prix HT × 1,20`.

### 2.1 Vue d'ensemble

| Produit | Type | Catégorie | Prix HT (MGA) | TVA | Prix TTC (MGA) | Stock | Délai | Statut |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| SouriS One | `customizable` | Souris | 120 000 | 20 % | 144 000 | 40 | 5 jours ouvrés | Exemple à valider |
| SouriS Desk | `customizable` | Tapis de souris | 55 000 | 20 % | 66 000 | 30 | 3 jours ouvrés | Exemple à valider |
| SouriS Case | `customizable` | Coques de téléphone | 45 000 | 20 % | 54 000 | 50 | 4 jours ouvrés | Exemple à valider |
| SouriS Pad Classic | `simple` | Tapis de souris | 35 000 | 20 % | 42 000 | 25 | 2 jours ouvrés | Optionnel, exemple à valider |

### 2.2 SouriS One — souris personnalisable

| Champ | Valeur |
| --- | --- |
| Nom | `SouriS One` |
| Type | `customizable` |
| Catégorie | `Souris` |
| Référence | `SR-ONE-001` [à confirmer] |
| Prix HT / TVA / TTC | 120 000 MGA / 20 % / 144 000 MGA |
| Stock / délai | 40 pièces / 5 jours ouvrés |
| Description | Souris personnalisable SouriS One : choisissez la couleur de la coque et de la base, la finition de la molette, puis ajoutez votre logo, votre visuel ou un texte 3D sur la zone dédiée. |

**Modèle 3D** : `souris-one.glb` (à placer dans les modèles de l'application, 50 Mo maximum).

| Matériau GLB | Type de surface | Libellé affiché | Options / réglages |
| --- | --- | --- | --- |
| `Coque` | `color` | Coque supérieure | Noir mat `#1b1d20` (défaut, +0) ; Blanc cassé `#f3f0ea` (+0) ; Bleu SouriS `[hex logo]` (+5 000) ; Rose poudré `#e8a7b0` (+5 000) ; Vert sauge `#8ea88b` (+5 000) |
| `Base` | `color` | Base | Noir mat `#1b1d20` (défaut, +0) ; Gris graphite `#4a4f57` (+0) ; Blanc cassé `#f3f0ea` (+0) |
| `Plaque` | `image` | Zone logo / visuel | Supplément impression : +15 000 MGA ; projection `auto` ou `uv` ; visuels prédéfinis ci-dessous |
| `Molette` | `finish` | Molette | Mat `mat` (défaut, +0) ; Satin `satin` (+5 000) ; Brillant `brillant` (+8 000) ; Métallique `metallique` (+12 000) |

**Visuels prédéfinis pour la surface `Plaque`** :

| Fichier proposé | Libellé | Description |
| --- | --- | --- |
| `preset-one-logo-souris.png` | Logo SouriS | Logo SouriS centré, fond transparent |
| `preset-one-gaming.png` | Gaming | Motif géométrique contrasté |
| `preset-one-minimal.png` | Minimal | Traits fins et fond uni |
| `preset-one-photo.png` | Photo | Cadre photo à personnaliser |

**Éléments 3D** :

| Élément | Type | Ancre GLB | Remplacement | Réglages proposés |
| --- | --- | --- | --- | --- |
| Texte personnalisé | `text` | `ZoneTexte` | — | Longueur max 12 caractères (limite applicative : 60) ; taille `0.25` ; profondeur `0.04` ; couleurs Blanc (+0), Noir (+0), Or (+5 000) |
| Logo en volume (optionnel) | `part` | `ZoneLogo` | `LogoDefaut` | Variantes GLB `logo-souris.glb` (+0, défaut) et `logo-client.glb` (+10 000) |

> Les nœuds `ZoneTexte`, `ZoneLogo` et `LogoDefaut` doivent exister dans `souris-one.glb` pour que les éléments 3D puissent être configurés.

**Miniature** : générée automatiquement depuis le dashboard commerçant après import du modèle ; aucun fichier manuel n'est requis.

### 2.3 SouriS Desk — tapis de souris personnalisable

| Champ | Valeur |
| --- | --- |
| Nom | `SouriS Desk` |
| Type | `customizable` |
| Catégorie | `Tapis de souris` |
| Référence | `SR-DESK-001` [à confirmer] |
| Prix HT / TVA / TTC | 55 000 MGA / 20 % / 66 000 MGA |
| Stock / délai | 30 pièces / 3 jours ouvrés |
| Description | Tapis de souris SouriS Desk : choisissez la couleur du bord, imprimez votre logo, votre motif ou votre photo sur toute la surface et ajoutez un texte 3D pour un bureau qui vous ressemble. |

**Modèle 3D** : `souris-desk.glb` (50 Mo maximum). Dimensions conseillées : 60 × 30 cm ; variante 90 × 40 cm possible via un élément 3D `Pièce 3D` avec les GLB `souris-desk-90x40.glb` (optionnel).

| Matériau GLB | Type de surface | Libellé affiché | Options / réglages |
| --- | --- | --- | --- |
| `Tapis` | `image` | Surface imprimée | Supplément impression : +10 000 MGA ; projection `top` ou `uv` ; visuels prédéfinis ci-dessous |
| `Bord` | `color` | Bord | Noir mat `#1b1d20` (défaut, +0) ; Gris graphite `#4a4f57` (+0) ; Blanc cassé `#f3f0ea` (+0) |

**Visuels prédéfinis pour la surface `Tapis`** :

| Fichier proposé | Libellé | Description |
| --- | --- | --- |
| `preset-desk-logo-souris.png` | Logo SouriS | Logo sur fond uni |
| `preset-desk-pattern.png` | Motif | Motif géométrique ou abstrait |
| `preset-desk-minimal.png` | Minimal | Composition épurée |
| `preset-desk-illustration.png` | Illustration | Visuel coloré |

**Éléments 3D** :

| Élément | Type | Ancre GLB | Remplacement | Réglages proposés |
| --- | --- | --- | --- | --- |
| Texte personnalisé | `text` | `ZoneTexte` | — | Longueur max 20 caractères (limite applicative : 60) ; taille `0.25` ; profondeur `0.04` ; couleurs Blanc (+0), Noir (+0) |

**Miniature** : générée automatiquement depuis le dashboard commerçant.

### 2.4 SouriS Case — coque de téléphone personnalisable

| Champ | Valeur |
| --- | --- |
| Nom | `SouriS Case` |
| Type | `customizable` |
| Catégorie | `Coques de téléphone` |
| Référence | `SR-CASE-001` [à confirmer] |
| Compatibilité | [modèle 1 à confirmer, ex. iPhone 15] ; [modèle 2 à confirmer, ex. Galaxy S24]. Un produit par modèle est recommandé pour la première version. |
| Prix HT / TVA / TTC | 45 000 MGA / 20 % / 54 000 MGA |
| Stock / délai | 50 pièces / 4 jours ouvrés |
| Description | Coque SouriS Case : personnalisez la couleur du bord et le dos de votre coque avec votre logo, une photo, un motif ou un texte 3D. |

**Modèle 3D** : `souris-case.glb` (50 Mo maximum ; adapter le nom du fichier au modèle de téléphone si plusieurs références).

| Matériau GLB | Type de surface | Libellé affiché | Options / réglages |
| --- | --- | --- | --- |
| `Dos` | `image` | Dos de la coque | Supplément impression : +8 000 MGA ; projection `uv` ou `auto` ; visuels prédéfinis ci-dessous |
| `Bord` | `color` | Bord | Noir mat `#1b1d20` (défaut, +0) ; Blanc cassé `#f3f0ea` (+0) ; Bleu SouriS `[hex logo]` (+5 000) ; Transparent simulé `#d9e4ec` (+0) |

**Visuels prédéfinis pour la surface `Dos`** :

| Fichier proposé | Libellé | Description |
| --- | --- | --- |
| `preset-case-logo-souris.png` | Logo SouriS | Logo SouriS centré |
| `preset-case-gaming.png` | Gaming | Motif géométrique |
| `preset-case-minimal.png` | Minimal | Fond uni avec accent |
| `preset-case-photo.png` | Photo | Emplacement photo |

**Éléments 3D** :

| Élément | Type | Ancre GLB | Remplacement | Réglages proposés |
| --- | --- | --- | --- | --- |
| Texte personnalisé | `text` | `ZoneTexte` | — | Longueur max 12 caractères (limite applicative : 60) ; taille `0.2` ; profondeur `0.03` ; couleurs Blanc (+0), Noir (+0), Or (+5 000) |

**Miniature** : générée automatiquement depuis le dashboard commerçant.

### 2.5 SouriS Pad Classic — produit simple optionnel

| Champ | Valeur |
| --- | --- |
| Nom | `SouriS Pad Classic` |
| Type | `simple` |
| Catégorie | `Tapis de souris` |
| Référence | `SR-PAD-001` [à confirmer] |
| Prix HT / TVA / TTC | 35 000 MGA / 20 % / 42 000 MGA |
| Stock / délai | 25 pièces / 2 jours ouvrés |
| Description | Tapis de souris SouriS Pad Classic, prêt à l'emploi : format compact, surface lisse et base antidérapante, avec le motif signature SouriS. |

- Pas de modèle GLB ni d'éléments 3D : ce produit utilise uniquement des médias.
- **Médias à fournir** : 3 à 5 images (`pad-classic-face.png`, `pad-classic-detail.png`, `pad-classic-contexte.png`) et éventuellement une vidéo courte de présentation (15 à 30 secondes).
- La miniature du produit est l'image marquée comme miniature dans le dashboard commerçant.
- Format conseillé : images 1600 × 1200 px ou 2000 × 2000 px, PNG/JPG/WebP, 5 Mo maximum chacune ; vidéo MP4/WebM, 30 Mo maximum.

### 2.6 Contraintes techniques de l'application

| Élément | Limite / règle |
| --- | --- |
| Modèle GLB | 50 Mo maximum ; matériaux et nœuds correctement nommés |
| Image (surface, visuel prédéfini, média) | 5 Mo maximum ; 4096 px maximum ; PNG, JPG ou WebP |
| Vidéo (produit simple) | 30 Mo maximum ; MP4 ou WebM |
| Médias par produit simple | 12 maximum |
| Éléments 3D par produit | 12 maximum |
| Options par élément 3D | 24 maximum (couleurs ou variantes GLB) |
| Texte 3D | 60 caractères maximum ; les valeurs de fiche ci-dessus sont des limites conseillées plus courtes |
| Calques d'image | 4 maximum |
| Devise | MGA |
| Longueur des champs | Nom : 120 caractères ; catégorie : 60 ; description : 2 000 |
| Projection d'image | `auto`, `uv`, `top`, `dome`, `front` ou `side` |

## 3. Dossier entreprise fictif

> Toutes les informations de cette section sont fictives et servent uniquement à la simulation. Ne pas utiliser de vrais numéros d'entreprise, de vraie adresse ou de vraies coordonnées bancaires.

### 3.1 Fiche d'identité

| Champ | Valeur à compléter |
| --- | --- |
| Dénomination | SouriS |
| Forme juridique | [à définir, ex. SARL fictive] |
| Siège social | [adresse fictive] |
| Numéro d'immatriculation fictif | [numéro clairement identifié comme fictif] |
| Capital fictif | [montant] MGA |
| Date de création | [date] |
| Gérant / fondateur | [nom] |
| Activité | Personnalisation d'accessoires : souris, tapis de souris et coques de téléphone |
| E-mail de contact | [adresse SouriS] |
| Téléphone | [numéro fictif] |
| Site fictif | [adresse] |
| Devise | MGA |
| TVA | 20 % |
| Moyens de paiement simulés | [ex. paiement mobile, espèces, virement fictif] |

### 3.2 Documents à préparer

- [ ] Mentions légales (éditeur, hébergement fictif, propriété intellectuelle).
- [ ] Conditions générales de vente (prix, commande, paiement, livraison, retour, garantie).
- [ ] Politique de confidentialité (données collectées, utilisation, conservation).
- [ ] FAQ (délais, personnalisation, formats d'image acceptés, suivi de commande).
- [ ] Conditions de livraison et de retour.
- [ ] Modèle de devis et de facture.
- [ ] Modèle de bon de commande ou de suivi de production.

### 3.3 Dossier commercial et financier

- [ ] Grille tarifaire complète (produits, options, suppléments, livraison).
- [ ] Planning de fabrication et de livraison.
- [ ] Liste de fournisseurs fictifs (coques vierges, tapis, impression, emballage).
- [ ] Coûts unitaires et marge prévisionnelle par produit.
- [ ] Prévisionnel simple : ventes mensuelles, chiffre d'affaires, coûts, trésorerie.
- [ ] Objectifs commerciaux de la simulation (nombre de commandes, panier moyen, délai).

### 3.4 Supports marketing

- [ ] Bannière de présentation SouriS pour la page d'accueil.
- [ ] 3 à 5 publications fictives pour les réseaux sociaux.
- [ ] Mockups de packaging (boîte, carte de remerciement, autocollant).
- [ ] Signature e-mail et carte de visite fictive.
- [ ] Visuels de présentation pour la soutenance.

## 4. Scénario de démonstration

### 4.1 Comptes proposés

| Rôle | E-mail proposé | Mot de passe provisoire | Remarque |
| --- | --- | --- | --- |
| Commerçant SouriS | `demo@souris.local` | `demo1234` | À confirmer avant modification du seed et des tests |
| Client démo | `client@souris.local` | `client1234` | À confirmer avant modification du seed et des tests |

> Tant que ces adresses ne sont pas validées, le seed et les tests E2E actuels utilisent `demo@forma3d.fr` / `demo1234` et `client@forma3d.fr` / `client1234`.

### 4.2 Configurations types

| Nom de la configuration | Produit | Réglages |
| --- | --- | --- |
| Classique SouriS | SouriS One | Coque noire mate, logo SouriS sur la plaque, molette satin, texte « SouriS » |
| Gaming | SouriS One | Coque bleu SouriS, visuel prédéfini Gaming, molette métallique, texte « NOVA » |
| Minimal | SouriS Desk | Visuel Minimal, bord noir, texte « MON SETUP » |
| Photo | SouriS Case | Photo personnalisée sur le dos, bord blanc, texte prénom |
| SouriS Signature | SouriS Desk | Logo SouriS, bord bleu SouriS, texte « SouriS » |

### 4.3 Parcours de présentation

1. Page d'accueil : présenter SouriS, le logo et les produits.
2. Catalogue : montrer les 3 familles de produits et le produit simple.
3. Configurateur `SouriS One` : changer les couleurs, la finition, appliquer un visuel prédéfini et un texte 3D.
4. Tester l'import d'une image (logo ou photo) sur la surface prévue.
5. Partager la configuration ou envoyer une demande de devis.
6. Se connecter avec le compte client : retrouver la demande et la commande.
7. Dashboard commerçant : montrer le produit, les commandes, le devis PDF et les notifications.
8. Commande simple : ajouter `SouriS Pad Classic` et montrer le parcours sans configurateur 3D.

### 4.4 Jeu de données de démonstration

- [ ] 3 produits configurables publiés (`SouriS One`, `SouriS Desk`, `SouriS Case`).
- [ ] 1 produit simple publié (`SouriS Pad Classic`).
- [ ] 4 à 8 visuels prédéfinis par surface d'impression.
- [ ] 1 compte commerçant SouriS et 1 compte client.
- [ ] 2 commandes d'exemple : 1 devis en attente et 1 commande confirmée (paiement fictif).
- [ ] 5 configurations enregistrées correspondant aux configurations types.
- [ ] 2 notifications fictives pour montrer le centre de notifications.

## 5. Intégration future dans l'application

> Cette section décrit le travail à prévoir après validation des assets. Elle ne fait pas partie de la création de ce document.

### 5.1 Ordre de mise en œuvre

1. Valider le logo, la palette, les textes et le catalogue.
2. Ajouter les assets de marque et adapter le thème CSS.
3. Remplacer les textes visibles `Forma3D` par `SouriS` et les coordonnées de contact.
4. Créer les modèles GLB SouriS et adapter le seed de démonstration.
5. Mettre à jour les e-mails, PDF, paiements et notifications.
6. Adapter les tests E2E, les tests backend et la documentation.
7. Lancer la validation complète sur une base de données isolée.

### 5.2 Fichiers à modifier

| Fichier | Modifications prévues |
| --- | --- |
| `frontend/js/layout.js` | Logo et nom SouriS dans le header ; adresse de contact et objet `mailto` |
| `frontend/css/style.css` | Palette SouriS dans les variables CSS et les dégradés/halos codés en dur ; styles `.brand-mark` et `.brand-text` |
| `frontend/assets/brand/` | Ajout des logos, favicon et icônes |
| `frontend/index.html`, `login.html`, `register.html`, `dashboard.html`, `configurator.html`, `produit.html`, `compte.html`, `mes-demandes.html`, `mot-de-passe-oublie.html`, `reinitialiser-mot-de-passe.html` | Titres, métadonnées, favicon et textes de marque ; adresses de contact dans `login.html` et `register.html` |
| `frontend/js/configurator.js` | Titre dynamique du document ; nom du fichier GLB exporté (`-forma3d.glb` à renommer si souhaité) |
| `backend/app/main.py` | Titre de l'API (`Forma3D API`) |
| `backend/app/emailer.py` | Signatures, objets et corps des e-mails |
| `backend/app/order_pdf.py` | En-tête, pied de page et métadonnées du PDF |
| `backend/app/payments.py` | Libellé du produit Stripe |
| `backend/app/push.py` | Titres, corps et textes des notifications visibles |
| `backend/app/config.py` | `VAPID_SUBJECT` par défaut si une adresse SouriS est utilisée |
| `backend/scripts/seed_demo.py` | Nom du commerçant, comptes, produits, prix, options et modèles SouriS |
| `backend/scripts/sample_glb.py` ou nouveau module dédié | Génération des modèles SouriS avec matériaux et nœuds nommés |
| `e2e/tests/helpers.js` | Identifiants de démonstration si les comptes changent |
| `e2e/tests/catalogue-auth.spec.js` | Références à `Console LUMEN` (lignes 12 et 29) |
| `e2e/tests/configurator-quote.spec.js` | Références à `Console LUMEN` (lignes 23, 27 et 144) |
| `backend/tests/test_api.py` | Assertion sur `Forma3D` dans le HTML (ligne 139) |
| `README.md`, `DOCUMENTATION.md`, `ROADMAP.md` | Nom de marque, comptes de démonstration, catalogue et captures ou exemples concernés |

### 5.3 Identifiants techniques à conserver (recommandation)

Pour éviter de casser les sessions, les données locales et les tests, conserver les identifiants internes suivants même après le rebranding visible :

- cookie `forma3d_session` et préfixe de test associé ;
- clés `localStorage` / `sessionStorage` : `forma3d_user`, `forma3d_google_next`, `forma3d:thumb:`, `forma3d_draft_v1:`, `forma3d:customization-palette` ;
- préfixe Redis `forma3d:` et noms de loggers internes ;
- tags techniques de notification (`forma3d-*`).

Le rebranding doit porter en priorité sur les textes, logos, couleurs et documents visibles par l'utilisateur.

### 5.4 Impacts sur les tests

- Les tests E2E se connectent avec les comptes de `e2e/tests/helpers.js` et attendent `Console LUMEN` dans le catalogue et le configurateur.
- `backend/tests/test_api.py` vérifie la présence de `Forma3D` dans le HTML de la page d'accueil.
- Après modification du seed, des comptes ou des noms de produits, mettre à jour ces attentes et relancer la validation complète.
- Les identifiants internes `forma3d_*` peuvent rester inchangés pour limiter les régressions.

### 5.5 Validation attendue après intégration

- Seed exécuté sur une base vide : comptes, 3 produits configurables et produit simple visibles.
- Modèles GLB importés avec les matériaux et nœuds nommés attendus ; miniatures générées.
- Configurateur : couleurs, finitions, image, texte 3D, partage et demande de devis fonctionnels.
- Dashboard commerçant : produits, options, commandes, PDF et notifications.
- Suite de validation : Ruff, pytest, ESLint, Vitest, build Vite et E2E Playwright.

## 6. Checklist finale

### Indispensable pour la démonstration

- [ ] Logo SouriS validé et exporté dans tous les formats.
- [ ] Palette et typographies validées.
- [ ] Slogan et descriptions validés.
- [ ] Adresse de contact et comptes de démonstration validés.
- [ ] 3 modèles GLB (`souris-one.glb`, `souris-desk.glb`, `souris-case.glb`) avec matériaux et nœuds conformes.
- [ ] Visuels prédéfinis pour les surfaces d'impression.
- [ ] Fiches produits, prix, TVA, stocks et délais validés.
- [ ] Identité juridique fictive et documents légaux de base.
- [ ] Comptes commerçant et client fonctionnels.
- [ ] Parcours de démonstration répété de bout en bout.

### Optionnel / pour enrichir la soutenance

- [ ] Produit simple `SouriS Pad Classic` avec images et vidéo.
- [ ] Éléments 3D supplémentaires (logo en volume, variantes de taille).
- [ ] Bannière, publications sociales et mockups de packaging.
- [ ] Prévisionnel financier et objectifs commerciaux.
- [ ] Mini charte graphique d'une page.
- [ ] Captures d'écran avant/après pour montrer le rebranding.
