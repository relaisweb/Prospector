# API `/api/v1`

Contrats Zod partagés : `packages/shared/src/schemas/api.ts` (entrées) ; types de réponse dans `packages/shared/src/types`.
Pas de fichier OpenAPI généré au MVP (les schémas Zod font foi).

## Conventions

- Même origine que l'interface. Authentification : JWT Cloudflare Access (`Cf-Access-Jwt-Assertion` ou cookie
  `CF_Authorization`) + identité dans `ADMIN_ALLOWLIST`. En local uniquement : utilisateur fictif (`DEV_AUTH`).
- Mutations : `Content-Type: application/json` obligatoire et en-tête `Origin` de même origine (CSRF), sinon 403.
- Corps limité ; validation Zod → 400/422 avec `details` (chemins de champs, sans valeurs).
- Succès : `{ "data": …, "meta"?: { "nextCursor": "…" } }`. Erreur : `{ "error": { "code", "message", "requestId", "details"? } }`,
  sans pile ni secret.
- Codes : 400/422 validation, 401 non authentifié, 403 interdit/CSRF, 404 absent, 409 conflit (version, doublon, transition),
  429 quota, 503 fournisseur indisponible ou configuration manquante.
- Pagination : `?cursor=&limit=` (défaut 50, max 100), tri stable avec départage par `id`.
- Concurrence : les objets modifiables portent `version` ; un PATCH avec une version périmée → 409 `VERSION_CONFLICT`.
- Idempotence : `idempotencyKey` pour imports, jobs, propositions (même clé → même ressource).
- `scope` : `real` / `demo` (/ `all` pour les listes) ; les KPI réels excluent toujours la démo.

## Routes

| Méthode | Chemin | Rôle | Notes |
|---|---|---|---|
| GET | /me | tous | identité, rôle, `dev`, environnement |
| GET | /dashboard | tous | `?scope=` ; agrégats, tâches dues, funnel, revenus (mois courant, Toronto) |
| GET | /daily | tous | file « Ma journée » (admissibilité serveur), tâches dues, script |
| GET | /reports | tous | `?from=&to=&scope=&at=` ; conversion, ventes (ponctuel, MRR, ARR), activité, qualité, dépenses API |
| GET | /companies | tous | filtres : `q, municipality, region, trade, origin, webStatus, priority, confidence, stage, excluded, review, sort, scope` |
| POST | /companies | tous | ajout manuel ; doublon potentiel → 409 `POSSIBLE_DUPLICATE` (re-soumettre avec `confirmPossibleDuplicate: true`) |
| GET/PATCH | /companies/:id | tous | fiche complète / modification contrôlée (version, motif pour corrections) |
| DELETE | /companies/:id | admin | purge avec motif ; exclusions conservées |
| POST | /companies/:id/observations | tous | preuve manuelle |
| POST | /companies/:id/domains | tous | `action: PROPOSE | VALIDATE | REJECT`, signaux de correspondance, preuve ; SSRF contrôlé |
| GET | /companies/:id/audits | tous | historique, observations, `is_fixture` |
| POST | /companies/:id/recalculate | tous | recalcul du score (règles courantes) |
| GET/POST | /companies/:id/contacts | tous | coordonnées professionnelles seulement |
| POST | /companies/:id/permissions | admin | base de consentement, preuve, échéance, revue |
| POST | /companies/:id/suppressions | tous | exclusion immédiate (globale/canal) ; annule les tâches |
| POST | /companies/:id/draft | tous | `channel: PHONE | EMAIL` ; courriel refusé (403 + motifs) si non admissible |
| GET/POST/PATCH | /opportunities, /opportunities/:id | tous | transitions contrôlées ; WON : offre, montant, paiement, date ; LOST : motif ; `reopen` explicite |
| GET/POST | /activities | tous | résultat `REFUSED`/`EXCLUSION` → exclusion du canal |
| GET/POST, PATCH | /tasks, /tasks/:id | tous | terminer, reporter, annuler |
| GET, POST/PATCH | /offers, /offers/:id | tous, admin | prix en cents, versions |
| GET/POST, PATCH | /proposals, /proposals/:id | tous | instantané d'offre immuable |
| GET, GET | /imports, /imports/:id | tous | historique, compteurs, erreurs expurgées |
| POST | /imports, /imports/:id/batches, /imports/:id/complete, /imports/:id/cancel, /imports/preview | admin | CLI ; lots idempotents |
| GET, GET | /jobs, /jobs/:id | tous | |
| POST | /jobs | admin | `dryRun` (défaut) → estimation ; `dryRun:false, confirm:true` → création |
| POST | /jobs/:id/process, /cancel, /resume, /retry | admin | traitement manuel par lot, annulation, reprise, relance des erreurs réessayables |
| GET, PATCH | /settings | tous, admin | configuration non secrète (version) ; secrets : `configured: true/false` seulement |
| PATCH | /sources/:id | admin | approbation d'une source |
| GET, PATCH | /reviews, /reviews/:id | tous, admin | conflits d'identifiants, homonymes, doublons |
| GET | /exports/companies | admin | CSV : provenance, fraîcheur, champs autorisés, formules neutralisées, max 5 000 lignes |
| GET | /audit-log | admin | 200 derniers événements |
| GET, POST | /retention, /retention/purge-logs | admin | prospects inactifs à revoir ; purge des journaux > durée configurée |

## Exemples

```bash
# Local (DEV_AUTH) — lecture
curl -s 'http://127.0.0.1:8787/api/v1/companies?scope=demo&priority=A&limit=5'

# Mutation : JSON + Origin obligatoires
curl -s -X POST http://127.0.0.1:8787/api/v1/companies \
  -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:8787' \
  -d '{"legalName":"Toitures Exemple inc. (fictif)","municipality":"Québec"}'
```

Erreur type :

```json
{ "error": { "code": "VERSION_CONFLICT", "message": "La fiche a été modifiée entre-temps.", "requestId": "01K…" } }
```
