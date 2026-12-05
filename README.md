# Relais Web — Prospecteur (MVP local)

Application **privée** de prospection commerciale pour Relais Web : import autorisé des licences RBQ,
vérification humaine de la présence web, audit HTTP/HTML léger, score de priorité déterministe,
CRM (pipeline, tâches, offres, propositions), conformité (consentement, exclusions) et rapports.

Indépendante du site vitrine. Aucun envoi automatique, aucun scraping, aucune donnée privée.
Spécification : [`CAHIER_DES_CHARGES.md`](CAHIER_DES_CHARGES.md) · Acceptation : [`docs/acceptance.md`](docs/acceptance.md).

## Pile

React 19 + TypeScript + Vite 7 + Tailwind 4 + TanStack Query + React Router (SPA) · Cloudflare Workers + Hono + Zod (API `/api/v1`) ·
Cloudflare D1 (SQLite) · Wrangler 4 · Vitest 4 · Playwright · ESLint 9. npm workspaces, un seul `package-lock.json`.

```
apps/web          interface (SPA)          apps/worker   API, jobs, sécurité, fournisseurs
packages/shared   règles métier partagées  migrations    schéma D1 versionné
scripts           import RBQ, seed, sauvegardes        tests   unit, integration, e2e, fixtures
docs              architecture/ADR, données, confidentialité, runbook, déploiement, coûts, score, API
```

## Prérequis

- Node.js ≥ 22 (testé : 22.23.5) et npm ≥ 10 (testé : 10.9.9).
- Aucun compte ni clé payante pour le développement local.
- Tests E2E : Chromium compatible avec `@playwright/test` 1.63 (`npx playwright install chromium` si absent).

## Démarrage local (depuis un clone propre)

```bash
npm install                      # .npmrc : legacy-peer-deps (voir ADR-002)
cp .dev.vars.example .dev.vars   # APP_ENV=development + DEV_AUTH=true (utilisateur fictif local)
npm run db:migrate:local         # base D1 locale (.wrangler/state)
npm run seed                     # données DÉMO fictives (is_demo), facultatif
npm run dev                      # construit l'interface puis http://127.0.0.1:8787
```

Basculez « Réelles / Démo » en haut de l'écran : les données démo sont marquées partout et ne sont
jamais comptées dans les indicateurs réels. Sans `.dev.vars`, le serveur refuse de démarrer
(configuration Cloudflare Access absente) : c'est voulu.

Rechargement à chaud de l'interface : `npm run dev:hot` (Vite sur http://localhost:5173, proxy `/api` vers 8787).

## Commandes

| Commande | Effet |
|---|---|
| `npm run dev` | Construit l'interface et lance `wrangler dev` (local, 127.0.0.1:8787) |
| `npm run dev:hot` | API (8787) + Vite avec rechargement (5173) |
| `npm run db:migrate:local` | Applique `migrations/` à la base locale |
| `npm run db:reset:local -- --yes` | Efface la base **locale** et réapplique les migrations |
| `npm run seed` / `npm run seed -- --reset` | Données démo fictives (refuse s'il en existe ; `--reset` ne supprime que les données démo) |
| `npm run import:rbq -- <cmd> <fichier.csv> …` | Import RBQ en ligne de commande (voir ci-dessous) |
| `npm run fixtures:rbq` | Régénère le CSV synthétique de test |
| `npm run lint` · `npm run typecheck` | ESLint · TypeScript strict (shared, worker, web, scripts/tests) |
| `npm test` | Tests unitaires + intégration (D1 local réel via workerd) |
| `npm run test:e2e` | Playwright desktop + mobile sur une base isolée (`.wrangler/e2e`, port 8788) |
| `npm run perf` | Volume : 10 000 entreprises synthétiques ; mesures dans `test-results/perf.json` |
| `npm run build` | Construit l'interface + `wrangler deploy --dry-run` (aucun déploiement) |
| `npm run backup` · `npm run backup:test` | Sauvegarde D1 (chiffrée si `BACKUP_PASSPHRASE`) · restauration vérifiée dans une base vierge |

## Import RBQ

Le schéma réel du CSV des licences RBQ **n'a pas pu être inspecté** (portail inaccessible depuis l'environnement
de développement) : aucun en-tête n'est supposé. La correspondance des colonnes est explicite ; l'importeur
propose des suggestions et refuse un fichier sans correspondance complète. Le CSV de test
`tests/fixtures/rbq-synthetique-100.csv` est **synthétique**, avec des en-têtes **hypothétiques**.

```bash
npm run import:rbq -- inspect fichier.csv                       # encodage, séparateur, en-têtes, suggestion
npm run import:rbq -- dry-run fichier.csv --map rbq_number="En-tête licence" --map legal_name="En-tête nom" …
npm run import:rbq -- apply fichier.csv --map … --snapshot PARTIAL --source-date AAAA-MM-JJ --license "Licence de la source"
#   --snapshot FULL --confirm-full : licences absentes marquées « à vérifier » (jamais supprimées)
#   --demo : import marqué démo · --server URL : autre instance (Access : CF_ACCESS_CLIENT_ID/SECRET)
#   relancer la même commande reprend au dernier lot validé ; --new-run force un nouvel import
```

Exemple sur la fixture synthétique (le fichier `.map` contient les `--map` des en-têtes hypothétiques ; `xargs` respecte leurs guillemets) :

```bash
xargs -a tests/fixtures/rbq-synthetique.map npm run import:rbq -- dry-run tests/fixtures/rbq-synthetique-100.csv
```

L'aperçu de correspondance est aussi
disponible dans l'interface (`/imports`, lecture locale du fichier, sans téléversement).

Import réel : seulement après vérification de la licence de réutilisation et approbation de la source
(Paramètres → Sources). Voir [`docs/data-sources.md`](docs/data-sources.md).

## Fournisseurs externes (tous désactivés par défaut)

| Adaptateur | État par défaut | Activation |
|---|---|---|
| Recherche manuelle assistée | Actif | Liens de recherche ouverts par l'utilisateur ; aucun appel serveur |
| Recherche simulée (mock) | Démo seulement | Fiches `is_demo` uniquement ; coût 0 |
| Brave Search API | **Désactivé** | Secret `BRAVE_SEARCH_API_KEY` **et** Paramètres → Fournisseurs : approuvé + note, droits de stockage validés, coût par requête |
| Audit HTTP/HTML (`http-html-v1`) | Actif (domaines validés seulement) | Paramètres → Fournisseurs → Audit HTTP |
| IA (Anthropic / OpenAI / Workers AI) | **Désactivée, non implémentée** | Validation de sortie seulement (voir ADR-011) |
| Google Maps / Places | **Exclu** | Non implémenté (conditions d'utilisation) |

Plafonds : 20 CAD/mois, 2 CAD/traitement, 100 recherches/jour, 2 recherches/entreprise, 2 appels simultanés,
réservés atomiquement avant tout appel. Voir [`docs/costs.md`](docs/costs.md).

## Tarifs de départ (configurables, à confirmer)

Essentiel 1 500 $ + 129 $/mois · Plus 2 500 $ + 299 $/mois · Complet 3 500 $ + 499 $/mois (CAD, hors taxes) —
modifiables dans `/offers` ; les propositions et contrats conservent un instantané immuable.

## Tests et qualité

Voir [`docs/acceptance.md`](docs/acceptance.md) pour les résultats réels (commandes et sorties) et la matrice AC01–AC20.

## Déploiement

Aucun déploiement n'est fait par ce dépôt. Guide pas à pas (Cloudflare Access, D1, secrets, rollback) :
[`docs/deployment.md`](docs/deployment.md). Exploitation, jobs et sauvegardes : [`docs/runbook.md`](docs/runbook.md).

## Dépannage

| Symptôme | Cause / solution |
|---|---|
| `CONFIG_AUTH_MISSING` en local | `.dev.vars` absent : `cp .dev.vars.example .dev.vars` |
| `npm install` échoue sur `edgesOut` | Bogue npm avec les dépendances pairs : `.npmrc` (`legacy-peer-deps=true`) doit être présent |
| Interface « non construite » | `npm run build:web` (fait par `npm run dev`) |
| `no such table` | `npm run db:migrate:local` |
| E2E : navigateur introuvable | `npx playwright install chromium` |
| Port 8787/8788 occupé | Arrêter l'autre `wrangler dev` |
| Avertissement « Proxy environment variables detected » | Normal derrière un proxy d'entreprise |
