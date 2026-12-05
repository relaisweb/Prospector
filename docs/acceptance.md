# Acceptation — matrice AC01–AC20 et résultats réels

Exécution : 5 décembre 2026, conteneur Linux, Node 22.23.5, npm 10.9.9, Chromium Playwright 1.63, D1 local (workerd).
Aucun résultat n'est simulé : les sorties ci-dessous sont celles des commandes exécutées.

## Commandes et résultats

| Commande | Résultat |
|---|---|
| `npm run lint` | OK, 0 erreur, 0 avertissement |
| `npm run typecheck` | OK (shared, worker, web, scripts/tests) |
| `npm test` | **8 fichiers, 120 tests réussis** (34 s) |
| `npm run build` | OK : interface construite + `wrangler deploy --dry-run` (aucun déploiement) |
| `npm run test:e2e` | **4 réussis, 4 ignorés** (chaque scénario cible un seul projet : 3 desktop, 1 mobile) |
| `npm run perf` | 10 000 entreprises synthétiques : toutes les médianes < 105 ms (détail ci-dessous) |
| `npm run backup` + `npm run backup:test` | Sauvegarde chiffrée AES-256-GCM ; restauration dans une base vierge : 29 tables identiques, 0 violation de FK |
| Clone propre : `npm ci` → `cp .dev.vars.example .dev.vars` → `npm run db:migrate:local` → `npm run seed` → `npm run dev` | OK : 308 paquets en 6 s, migration appliquée, 96 entreprises démo, `/api/v1/me` en mode dev, SPA servie avec CSP |

Avertissement d'installation non bloquant : npm signale `eslint@9.39.5` comme n'étant plus supporté (ESLint 10 existe) ;
mise à niveau à planifier avec typescript-eslint.

## Matrice

| ID | Critère | État | Preuve |
|---|---|---|---|
| AC01 | Démarrage depuis clone propre, sans clé payante, données démo explicites | **PASS** | Clone propre ci-dessus ; bannière et badges « Démo » ; aucune clé requise |
| AC02 | Import CSV 100 lignes, erreurs, aucun doublon après répétition, CRM préservé | **PASS** | `tests/integration/import.test.ts` (AC02 : 4 tests, dont Windows-1252 et lot rejoué) ; fixture synthétique `tests/fixtures/rbq-synthetique-100.csv` |
| AC03 | Import interrompu reprenable ; partiel n'altère pas les absents | **PASS** | `import.test.ts` (AC03 : reprise au point de contrôle ; partiel vs complet confirmé → « à vérifier ») |
| AC04 | Homonymes et identifiants contradictoires en revue, jamais fusionnés | **PASS** | `import.test.ts` (AC04 : NEQ divergent, licence liée à une autre entité, homonymes, doublon manuel) ; `scoring.test.ts` (correspondance) |
| AC05 | Sans clé, 429, timeout, 403 ≠ NO_SITE_FOUND | **PASS** | `enrichment.test.ts` (AC05 : fournisseur désactivé sans approbation/clé ; 429/403/5xx/timeout → statut inchangé ; résultat vide → NO_SITE_FOUND **non validé**, confiance LOW, 0 point) |
| AC06 | Domaine manuel validable, preuve et date ; recherche manuelle | **PASS** | `crm.test.ts` (AC06) ; E2E desktop (recherche manuelle assistée + validation avec preuve) |
| AC07 | Audit fixture : PASS/FAIL/UNKNOWN exacts ; aucun faux Lighthouse | **PASS** | `enrichment.test.ts` (AC07 : carte exacte des contrôles, page dynamique → UNKNOWN, HTTP seul, troncature 1 Mio, 429/Retry-After, aucun cookie/Authorization envoyé) |
| AC08 | Score déterministe, détail et confiance ; 87 pour l'exemple | **PASS** | `scoring.test.ts` (« AC08 : exemple du cahier = 87 ») et `crm.test.ts` (87 de bout en bout via l'API) |
| AC09 | Parcours complet jusqu'à gagné ; KPI exacts | **PASS** | `crm.test.ts` (AC09) ; E2E desktop : tableau de bord 1 500,00 $ ponctuel, 129,00 $ MRR, 1 548,00 $ ARR, funnel « Gagné 1 » |
| AC10 | Refus/exclusion immédiat, tâches annulées, réimport sans réactivation | **PASS** | `crm.test.ts` (AC10), `import.test.ts` (exclusion conservée au réimport et après purge + réimport), E2E exclusion |
| AC11 | Courriel inconnu/expiré/révoqué interdit (serveur direct) | **PASS** | `crm.test.ts` (AC11, appels API directs), `rules.test.ts` |
| AC12 | Routes privées protégées ; mode dev impossible en prod | **PASS** | `auth.test.ts` (401 sur chaque route, aud/iss/exp/signature/identité, cookie, dev hors localhost, `DEV_AUTH` en prod refusé, config absente → 503, CSRF, erreurs sans pile, secrets masqués) |
| AC13 | SSRF et redirections vers cible privée rejetés | **PASS** (risque résiduel documenté) | `rules.test.ts` (SSRF), `enrichment.test.ts` (AC13 : saisie privée refusée, rebinding DNS, redirection vers métadonnées et vers nom privé → `SSRF_BLOCKED`) ; limite : ADR-004 |
| AC14 | Plafond respecté en concurrence ; job annulable, repris, sans duplication | **PASS** | `enrichment.test.ts` (AC14 : 20 réservations concurrentes / plafond 5 ; simultanéité 2/10 ; quota journalier 3/6 ; traitement dupliqué ×3 → effets uniques ; annulation ; pause/reprise/relance ; bail expiré → revue manuelle) |
| AC15 | Export sans contenu restreint ni injection de formule | **PASS** | `enrichment.test.ts` (AC15), `normalize.test.ts` (=, +, -, @, tabulation, CR) |
| AC16 | Mobile utilisable, clavier, erreurs/états vides | **PASS** (partiel : pas d'audit axe automatisé) | E2E mobile (Pixel 7 : menu, état vide, erreur explicite, aucun débordement horizontal) et clavier (lien d'évitement, focus visible). Conformité WCAG 2.2 AA **non certifiée** : revue manuelle/lecteur d'écran à faire |
| AC17 | Sauvegarde/restauration testées ; secrets absents du dépôt | **PASS** | `npm run backup` + `npm run backup:test` (ci-dessus) ; recherche de motifs de secrets sur les fichiers suivis : aucun ; `.dev.vars`, `backups/` ignorés |
| AC18 | lint, typecheck, test, build réussissent ; résultats consignés | **PASS** | Tableau « Commandes et résultats » |
| AC19 | Adaptateurs externes désactivés sans approbation/config ; aucune dépense en démo | **PASS** | `enrichment.test.ts` (Brave désactivé sans approbation ou clé ; mock à coût 0) ; IA non branchée ; Google exclu |
| AC20 | Pilote réel : CSV officiel inspecté, 20 entreprises validées, erreurs documentées | **BLOCKED** | Données Québec inaccessible depuis l'environnement (`CONNECT tunnel failed, response 403` sur `donneesquebec.ca`) ; aucune autorisation d'importer des données réelles. Action administrateur : télécharger le CSV, vérifier la licence, lancer `import:rbq inspect`/`dry-run`, valider 20 entreprises et consigner les écarts |

## Performance (AC « cible pilote », `npm run perf`)

Conditions : 10 000 entreprises synthétiques (licences, identifiants, une partie avec téléphone), D1 local
(workerd/SQLite via `getPlatformProxy`), 5 exécutions par mesure, même machine que les tests. Résultats
(`test-results/perf.json`) :

| Mesure | Médiane | Max |
|---|---:|---:|
| Liste triée par score (50) | 17 ms | 38 ms |
| Liste triée par nom (50) | 11 ms | 12 ms |
| Filtre municipalité + métier | 12 ms | 13 ms |
| Filtre statut web + priorité | 13 ms | 13 ms |
| Recherche par nom | 15 ms | 16 ms |
| Recherche par licence | 15 ms | 15 ms |
| Prospects page 1 (défaut) | 12 ms | 15 ms |
| Tableau de bord | 74 ms | 112 ms |
| Rapports | 104 ms | 109 ms |
| File du jour | 30 ms | 33 ms |

Ces mesures locales ne présagent pas de la latence en production (réseau, emplacement de la base D1, démarrage à froid).
Limites D1/Workers à considérer : taille de base, requêtes par invocation, temps CPU (voir `costs.md`).

## Fonctionnalités réelles vs simulées

| Fonction | État |
|---|---|
| CRM (prospects, opportunités, pipeline Kanban + menu, activités, tâches, offres, propositions), exclusions, consentements, file du jour, rapports, export, paramètres, journal d'audit | **Réel**, testé localement |
| Import RBQ (CLI, flux, mapping, dry-run, lots reprenables, conflits) | **Réel** sur CSV synthétique ; **non testé sur le CSV officiel** (AC20) |
| Authentification Cloudflare Access | **Réel dans le code**, testé avec des JWT signés localement ; **non testé contre un vrai tenant Access** |
| Recherche manuelle assistée | **Réelle** (liens ouverts par l'utilisateur) |
| Recherche simulée | **Simulée** (démo uniquement, marquée) |
| Brave Search | **Code présent, désactivé, jamais appelé avec une vraie clé** — non vérifié |
| Audit HTTP/HTML | **Réel dans le code** ; testé sur pages fixtures avec fetch injecté ; aucun site réel audité |
| IA | **Non implémentée** (validation de sortie seulement) |
| Queue / Cron | **Non activés** (traitement manuel) |
| Déploiement Cloudflare | **Non effectué** (dry-run seulement) |
