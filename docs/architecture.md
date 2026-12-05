# Architecture et décisions (ADR)

Référence fonctionnelle : [`CAHIER_DES_CHARGES.md`](../CAHIER_DES_CHARGES.md) (§2). Ce document décrit ce qui est **réellement implémenté**.

## Vue d'ensemble

```text
Navigateur privé ─▶ Cloudflare Access (prod) ─▶ Worker unique (même origine)
                                                 ├─ /api/v1/*  Hono + Zod (auth, CSRF, en-têtes de sécurité)
                                                 ├─ SPA React (ASSETS, run_worker_first → mêmes en-têtes)
                                                 └─ D1 (CRM, données autorisées, jobs, budget, journal)
Jobs (recherche, audit) : création → estimation → confirmation → traitement manuel par lots
                          (bouton « Traiter » ou POST /jobs/:id/process). Queue/Cron : prévus, désactivés (ADR-006).
CLI import RBQ (Node, flux) ─▶ dry-run local ─▶ POST /imports, /batches (lots de 25), /complete
```

| Dossier | Rôle |
|---|---|
| `packages/shared` | Règles métier pures et testées : normalisation, CSV RBQ, score de priorité, correspondance, conformité (LCAP/téléphone), transitions CRM, SSRF (validation d'URL/IP), robots.txt, analyse HTML, validation IA, KPI, montants, schémas Zod de l'API |
| `apps/worker` | API Hono : `routes/` (companies, crm, imports, jobs, offers, reports, admin), `security/` (Access JWT, CSRF, en-têtes, HMAC), `services/` (import, score, admissibilité, exclusions, paramètres, journal), `providers/` (recherche, audit, récupération sûre), `jobs/` (moteur, budget) |
| `apps/web` | SPA : pages des routes §6, composants accessibles maison (pas de shadcn : voir ADR-012) |
| `migrations/0001_initial.sql` | 29 tables, FK, index, contraintes d'unicité (dont opportunité active unique par entreprise) |
| `scripts/` | `import-rbq` (CLI), `seed` (démo), `export-backup` (sauvegarde/restauration), `reset-local-db`, `dev-hot` |

Conventions : dates UTC ISO 8601 en base, affichage `America/Toronto` ; ULID préfixés (`cmp_…`) ; montants en cents
(coûts API en micro-CAD) ; `NULL` ≠ faux/zéro ; pagination par curseur (défaut 50, max 100) ; concurrence optimiste
par `version` (HTTP 409) ; clés d'idempotence pour imports, jobs et propositions ; toutes les requêtes SQL paramétrées,
`LIKE` échappé.

## Versions vérifiées (lockfile commité)

Node 22.23.5, npm 10.9.9 · TypeScript 6.0.3 · Vite 7.3.8 · React 19.3.1 · React Router 7.18.7 · TanStack Query 5.108.4 ·
Tailwind 4.3.5 · Hono 4.13.23 · Zod 4.6.7 · Wrangler 4.171.0 · Vitest 4.1.12 · Playwright 1.63.0 · ESLint 9.39.5 +
typescript-eslint 8.74.0. Versions résolues depuis le registre npm au moment du développement, pas inventées.

## ADR

Format : contexte → décision → conséquences.

**ADR-001 — Pile de référence §2 conservée.** React/Vite/Tailwind/TanStack Query/React Router, Hono/Zod sur Workers, D1,
Wrangler, Vitest/Playwright/ESLint, npm workspaces. Aucun serveur Node persistant ; aucune bibliothèque Chromium dans le Worker.

**ADR-002 — `legacy-peer-deps=true` (`.npmrc`).** npm 10.9 échoue (`Cannot read properties of null (reading 'edgesOut')`)
en résolvant certains pairs facultatifs de l'outillage. Les versions effectivement installées sont compatibles et figées
par le lockfile ; à retirer quand npm corrige le bogue. Risque : un conflit de pairs réel ne serait pas signalé à
l'installation — atténué par `typecheck`, tests et build.

**ADR-003 — Tests d'intégration sur D1 local réel.** `wrangler.getPlatformProxy()` fournit une vraie base D1 (workerd/SQLite)
et l'application Hono est appelée via `createApp(deps).fetch`. Les dépendances externes (JWKS, DNS, fetch d'audit, fetch
de recherche, horloge, sommeil) sont injectables : aucune connexion réseau réelle dans les tests, aucun résultat simulé
présenté comme réel.

**ADR-004 — SSRF : validation + DNS-over-HTTPS, risque résiduel de DNS rebinding.** Chaque URL et chaque redirection
(max 3) est validée (http/https, ports 80/443, pas d'userinfo, pas d'IP privée/réservée/link-local/multicast/ULA/
métadonnées, pas de nom interne ni d'encodage ambigu), puis le nom est résolu (DoH `cloudflare-dns.com`) et toutes les
adresses doivent être publiques. Un Worker ne peut pas épingler l'IP résolue pour la connexion : un rebinding entre la
résolution et la connexion reste théoriquement possible. En production, l'egress Cloudflare n'atteint pas de réseau
privé de l'organisation (aucun tunnel/VPC n'est configuré) ; si un tel lien est ajouté, l'audit doit passer par un
service isolé à egress contrôlé ou être désactivé (`providers.httpAudit.enabled=false`).

**ADR-005 — `run_worker_first: true`.** Le Worker reçoit toutes les requêtes, y compris celles des fichiers statiques, afin
d'appliquer CSP, HSTS (prod), `nosniff`, `Referrer-Policy`, etc. à la SPA, et de garantir que `/api/v1/*` passe avant le
repli SPA.

**ADR-006 — Queues et Cron désactivés ; traitement manuel par lots.** Le cahier exige des jobs déclenchés manuellement,
cron désactivé au départ et un repli local par traitement manuel. Le moteur (`jobs/engine.ts`) implémente déjà les
garanties d'une file at-least-once : réclamation atomique conditionnelle, bail expirant, clé d'idempotence, réservation
de budget avant appel, retries bornés (3) avec backoff + jitter et `Retry-After`. Brancher Cloudflare Queues consiste
à appeler `processJob` depuis un consumer (bindings commentés dans `wrangler.jsonc`). Non activé : aucune ressource à créer.

**ADR-007 — En-têtes RBQ inconnus : correspondance explicite obligatoire.** Le portail Données Québec est inaccessible
depuis l'environnement de développement (proxy) ; le CSV réel n'a pas été inspecté. Aucun en-tête n'est codé en dur :
l'importeur exige un mapping complet (`--map champ=En-tête`), suggère des correspondances tolérantes (accents, casse,
BOM) et refuse sinon. Les fixtures utilisent des en-têtes **hypothétiques** clairement nommés comme tels.

**ADR-008 — Lots d'import de 25 lignes.** D1 limite le nombre d'instructions liées et la taille des batchs ; un lot de
25 lignes (plusieurs instructions par ligne : entreprise, identifiants, licence, catégories, revues) reste nettement sous les limites tout en permettant la reprise par point de contrôle
(`checkpoint` = dernier lot validé, lots idempotents par numéro + somme de contrôle).

**ADR-009 — Aucun Lighthouse ni Core Web Vitals.** L'audit MVP `http-html-v1` est HTTP/HTML léger. Le temps de réponse est
« observé », jamais présenté comme une mesure de performance. Un site nécessitant JavaScript donne `UNKNOWN`.

**ADR-010 — Exclusions hachées par HMAC.** Les valeurs d'exclusion (téléphone/courriel) sont stockées en
HMAC-SHA-256 avec `SUPPRESSION_HMAC_SECRET` (secret séparé). En production, l'absence du secret bloque la création
d'exclusions par valeur (erreur explicite) au lieu de stocker en clair. L'exclusion par entreprise fonctionne toujours.
Un HMAC reste une donnée personnelle pseudonymisée, pas anonyme.

**ADR-011 — IA non branchée ; validation de sortie seulement.** Aucun appel LLM n'est implémenté (aucun contrat, aucune
clé testée). Le module `shared/ai.ts` valide le contrat de sortie §4.3 (JSON Zod, références à des observations
existantes, refus des fausses promesses) pour un branchement futur. Les scripts et brouillons utilisent des modèles
déterministes (`shared/templates.ts`).

**ADR-012 — Composants accessibles maison au lieu de shadcn/ui.** Le cahier autorise « shadcn/ui ou équivalent ». Un
petit jeu de composants (`components/ui.tsx`) avec libellés, `aria-*`, focus visible et dialogues natifs évite une
dépendance générée volumineuse. Pas d'audit axe automatisé (voir acceptance AC16).

**ADR-013 — Audits sur pages fixtures marqués `is_fixture`.** En démo, l'audit lit des pages HTML synthétiques locales
(aucune requête réseau). Ces audits sont marqués `is_fixture` et visibles comme tels.

**ADR-014 — `APP_ENV=production` par défaut dans `wrangler.jsonc`.** Défaut prudent : sans `.dev.vars`, l'application se
comporte comme en production et refuse de démarrer sans configuration Access (`CONFIG_AUTH_MISSING`). Le mode
développement s'active uniquement par `.dev.vars` (APP_ENV=development, DEV_AUTH=true) et seulement sur localhost.
`DEV_AUTH=true` avec `APP_ENV=production` est refusé (`CONFIG_DEV_AUTH_IN_PROD`).

**ADR-015 — Données démo isolées.** Colonne `is_demo` sur les entités ; les requêtes prennent un `scope` (`real`/`demo`)
et les KPI réels excluent toujours la démo. Domaines démo en `*.example.com`, téléphones fictifs `418 555-01xx`.
La recherche simulée ne s'applique qu'aux fiches démo.

**ADR-016 — Pas de R2.** L'import se fait par CLI en flux ; aucun fichier brut n'est stocké côté serveur. La rétention
« fichier brut 7 jours » ne s'applique donc qu'aux copies locales de l'administrateur (documenté dans `privacy.md`).

## Limites connues

- Restauration de sauvegarde : découpage des instructions sur `;\n` (suffisant pour l'export D1 actuel, qui n'a pas de
  `;` suivi d'un saut de ligne dans les valeurs ; à surveiller).
- Un seul rôle effectif (ADMIN) au MVP ; le rôle `SALES` existe dans le schéma et est refusé sur les routes admin.
- Fuseau : calculs de jours civils Toronto testés (heure d'été/normale) ; les rapports s'appuient sur des bornes UTC calculées.
