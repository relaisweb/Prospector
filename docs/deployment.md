# Déploiement (Lot 5) — guide, ressources à créer, rollback

> **Rien n'a été déployé.** Aucune ressource Cloudflare n'a été créée. Chaque étape ci-dessous est une action de
> l'administrateur, à réaliser seulement après accord (cahier §0, §13 Lot 5) et après la checklist de `privacy.md`.

## Ressources à créer

| Ressource | Nom proposé | Obligatoire | Coût |
|---|---|---|---|
| Base D1 | `relais-web-prospecteur` (+ `relais-web-prospecteur-staging`) | Oui | Selon plan Workers/D1 (vérifier la page de tarification au moment de la création) |
| Worker | `relais-web-prospecteur` (+ environnement staging) | Oui | Idem |
| Domaine/sous-domaine privé | ex. `prospect.<domaine-relais-web>` (zone gérée par Cloudflare) | Oui | Selon registraire |
| Application Cloudflare Access (self-hosted) | sur ce sous-domaine | Oui | Plan Zero Trust : vérifier les conditions du plan gratuit |
| Jeton de service Access (CLI d'import) | `rwp-import-cli` | Pour l'import distant | — |
| Queue + DLQ | `rwp-enrich`, `rwp-enrich-dlq` | **Non** (ADR-006) | Selon plan |
| R2 | — | **Non** (ADR-016) | — |

Le site vitrine existant (`relaisweb.relaisweb97.workers.dev`) n'est **pas** concerné : Worker et domaine séparés.

## 1. Cloudflare Access

1. Zero Trust → Access → Applications → *Add* → *Self-hosted* ; domaine = sous-domaine privé (couvre `/` **et** `/api/*`).
2. Politique *Allow* : e-mails explicites de l'administrateur (et, pour la CLI, une politique *Service Auth* incluant le jeton de service).
3. Récupérer l'**Application Audience (AUD) tag** et le **team domain** (`<équipe>.cloudflareaccess.com`).
4. Le Worker vérifie lui-même le JWT (`Cf-Access-Jwt-Assertion` ou cookie `CF_Authorization`) : signature JWKS,
   `aud`, `iss = https://<team domain>`, expiration, puis l'identité (`email`, ou `common_name` d'un jeton de service)
   doit figurer dans `ADMIN_ALLOWLIST`. Une requête qui contournerait Access est donc refusée (401).
5. `workers_dev: false` et `preview_urls: false` sont déjà fixés dans `wrangler.jsonc`.

## 2. Base D1 et configuration

```bash
npx wrangler login
npx wrangler d1 create relais-web-prospecteur            # copier le database_id affiché dans wrangler.jsonc
npx wrangler d1 migrations apply DB --remote              # applique migrations/ (vérifier la liste avant de confirmer)
npx wrangler secret put CLOUDFLARE_ACCESS_TEAM_DOMAIN     # <équipe>.cloudflareaccess.com
npx wrangler secret put CLOUDFLARE_ACCESS_AUD
npx wrangler secret put ADMIN_ALLOWLIST                   # e-mails (et client ID du jeton de service), séparés par des virgules
npx wrangler secret put SUPPRESSION_HMAC_SECRET           # ≥ 32 octets aléatoires : openssl rand -base64 48 ; à conserver (perdu = exclusions par valeur inopérantes)
# Facultatif, seulement après approbation documentée :
# npx wrangler secret put BRAVE_SEARCH_API_KEY
```

`APP_ENV` vaut `production` dans `wrangler.jsonc` ; **ne jamais** définir `DEV_AUTH` en production (refus de démarrer).
Sans `CLOUDFLARE_ACCESS_*`/`ADMIN_ALLOWLIST`, l'API répond 503 `CONFIG_AUTH_MISSING`.

## 3. Staging puis production

Recommandé : ajouter un bloc `env.staging` dans `wrangler.jsonc` (base D1 distincte, application Access distincte), puis :

```bash
npm ci && npm run lint && npm run typecheck && npm test && npm run build   # build = dry-run, ne déploie rien
npx wrangler deploy --env staging        # puis vérification manuelle (connexion Access, /api/v1/me, parcours démo)
npx wrangler deploy                      # production, après accord
```

Vérifications après déploiement : accès sans Access refusé ; `/api/v1/me` renvoie l'identité ; en-têtes CSP/HSTS présents ;
`Paramètres → Fournisseurs` : clés « non configurées » sauf celles volontairement ajoutées ; aucune donnée démo en production
(ne pas lancer `npm run seed` contre la production — le script n'opère qu'en local).

## 4. Import réel (après approbation de la source)

```bash
export CF_ACCESS_CLIENT_ID=… CF_ACCESS_CLIENT_SECRET=…
npm run import:rbq -- inspect licences.csv
npm run import:rbq -- dry-run licences.csv --map …
npm run import:rbq -- apply licences.csv --map … --server https://prospect.<domaine> --snapshot PARTIAL --source-date AAAA-MM-JJ --license "…"
```

## 5. Rollback

- **Code** : `npx wrangler deployments list` puis `npx wrangler rollback <version-id>` (revient au code précédent ; ne touche pas D1).
- **Schéma** : les migrations sont additives ; en cas de problème, créer une migration corrective (pas de retour arrière
  destructeur). Toujours `npm run backup -- --remote` **avant** une migration.
- **Données** : restaurer dans une nouvelle base (voir `runbook.md`) ou D1 Time Travel selon disponibilité du plan.
- **Fournisseur** : désactiver dans Paramètres → Fournisseurs (effet immédiat) et/ou `wrangler secret delete BRAVE_SEARCH_API_KEY`.

## Activation facultative de la Queue

Décommenter `queues` dans `wrangler.jsonc`, créer `rwp-enrich` et `rwp-enrich-dlq`, ajouter un handler `queue` dans
`apps/worker/src/index.ts` qui appelle `processJob` pour chaque message (idempotent). Non implémenté au MVP : le
traitement manuel suffit pour le pilote (ADR-006).
