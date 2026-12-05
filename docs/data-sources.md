# Sources de données, provenance et dictionnaire

## Sources

| Source | Statut dans le dépôt | Usage | Conditions |
|---|---|---|---|
| RBQ — licences actives (Données Québec, `dataset/licencesactives`) | **Non vérifiée** : le portail est bloqué depuis l'environnement de développement ; CSV, en-têtes et licence non inspectés | Import CLI avec mapping explicite | L'administrateur vérifie la licence de réutilisation, puis approuve la source (Paramètres → Sources : `approval_status`, `permitted_use`, champs exportables, rétention) |
| Saisie manuelle (administrateur) | Active | Ajout de prospects, domaines, coordonnées professionnelles, preuves | Preuve (URL ou note) et date obligatoires pour une validation |
| Recherche manuelle assistée | Active | Requêtes préparées ouvertes dans le navigateur de l'utilisateur ; aucun appel serveur, rien n'est stocké automatiquement | Respect des conditions du moteur utilisé par la personne |
| Recherche simulée (mock) | Démo seulement | Fiches `is_demo` ; résultats fictifs (`*.exemple-demo.ca`, annuaire et page sociale fictifs pour tester les filtres) | Aucune donnée réelle |
| Brave Search API | **Désactivée** | Recherche automatisée (au plus 2 requêtes/entreprise) | Activer seulement après validation du plan, des droits de stockage (URL, dérivés), du coût par requête ; les extraits (snippets) ne sont **jamais** demandés ni stockés ; le titre sert transitoirement au calcul de correspondance ; seuls la racine de l'URL candidate et le nom d'hôte sont conservés |
| Audit HTTP/HTML (`http-html-v1`) | Actif pour domaines validés | Observations minimales | robots.txt, 1 requête/domaine, 3 pages, 1 Mio, 10 s, User-Agent identifié |
| Google Maps / Places | **Exclue, non implémentée** | — | Conditions d'utilisation incompatibles avec la constitution d'une base |
| Réseaux sociaux, annuaires | **Aucun scraping** | Lien social conservé seulement s'il est saisi et vérifié par une personne | — |

## Import RBQ — champs

Champs cibles (s'ils existent dans le CSV et que l'administrateur les mappe) : `rbq_number` (requis), `legal_name`
(requis), `neq`, `trade_name`, `municipality`, `region`, `postal_code` (seul le préfixe de 3 caractères est conservé),
`categories` (sous-catégories, séparateur `;` ou `|`), `status`, `source_date`.

**Champs exclus par conception** : noms de personnes (répondants, dirigeants), adresses complètes, téléphones,
courriels, sites web présents dans la source. Toute colonne non mappée est ignorée et jamais stockée. Les identifiants
(licence, NEQ, codes postaux) sont conservés comme chaînes (zéros initiaux préservés) avec la valeur source.

Règles : upsert par NEQ valide sans ambiguïté, sinon par numéro de licence normalisé ; jamais par nom seul.
Conflits (NEQ divergents, licence liée à une autre entité, homonymes) → `review_items`, jamais de fusion silencieuse.
Import partiel : n'altère jamais les absents. Instantané complet confirmé (`--snapshot FULL --confirm-full`) :
licences absentes → `source_status = 'TO_VERIFY'`, jamais supprimées. Notes, statuts, score manuel et exclusions sont
préservés.

## Provenance d'une donnée enrichie

Chaque observation (`observations`) porte : `source_id`, `method` (ex. `manual`, `http-html-v1`, `brave-search`,
`mock-search`), `evidence_url` (si permise), `observed_at`, `confidence` (LOW/MEDIUM/HIGH), `verification_status`,
`verified_by`/`verified_at`, `expires_at` (péremption : 90 jours pour les audits). Les domaines gardent
`match_score` + `match_breakdown_json` ; les contacts, `source_observation_id`, `evidence_url` et `business_verified`.

`web_status` : UNCHECKED, SEARCHING, OFFICIAL_SITE_FOUND, SOCIAL_ONLY, NO_SITE_FOUND, SITE_UNREACHABLE, AMBIGUOUS,
ERROR. `NO_SITE_FOUND` = aucun site identifié après les recherches consignées (`searches_done`), jamais une preuve
d'absence ; sa validation exige au moins une recherche consignée et une personne. Clé absente, quota, 403, 429,
timeout ou 5xx laissent le statut inchangé.

## Dictionnaire de données (migration `0001_initial.sql`)

| Table | Colonnes principales | Notes |
|---|---|---|
| users | id, access_subject (unique), email, role (ADMIN/SALES), active | Créé au premier accès d'une identité autorisée |
| sources | id, name, kind, terms_url, permitted_use, exportable_fields_json, retention_days, approval_status | L'export masque les champs d'une source non approuvée |
| companies | legal_name, trade_name, search_name, name_key, municipality(_search), region, postal_prefix, origin, is_demo, source_status, source_date, web_status, web_status_validated, web_confidence(_reason), web_checked_at, searches_done, verified_at/by, review_required, license_doubtful, residential/recent_project/recent_activity/major_defect_confirmed, score_current, score_version, score_provisional, priority, evidence_coverage, match_score, notes, deleted_at, version | Booléens nullable : NULL = inconnu |
| external_ids | company_id, kind (NEQ/RBQ), value_normalized, value_source, source_id | unique(kind, value_normalized) |
| licenses | company_id, rbq_number (unique), rbq_number_source, source_status, source_label, last_seen_at, last_import_id | |
| license_categories | license_id, code, label | PK(license_id, code) ; mapping métier dans `settings.categoryTradeMapping` (vide par défaut) |
| imports / import_batches / import_errors | source, fichier, SHA-256, type d'instantané, licence, date, mapping, compteurs ; lots (n°, résultat) ; erreurs expurgées | Point de reprise = lots enregistrés |
| review_items | kind (ID_CONFLICT, HOMONYM, DOMAIN_MATCH, LICENSE_TO_VERIFY, MANUAL_DUPLICATE), company_id, related_company_id, detail_json, status, résolution | Bloque la file « À contacter » tant qu'ouvert |
| observations | voir provenance | `superseded_at` pour l'historique |
| domains | normalized_url, hostname, kind (WEBSITE/SOCIAL), match_score, status, preuve, proposé/vérifié par | Un site indisponible garde son historique |
| contacts | type (PHONE/EMAIL/FORM), value_normalized, business_verified, source_observation_id, status | Jamais de courriel deviné ni de coordonnée personnelle |
| audits | domain_id, method, status, result_json, version, is_fixture, expires_at | Pas de HTML stocké |
| score_history | rules_version, score, provisional, breakdown_json, evidence_coverage | Détail de chaque point |
| offers | code, name, description, one_time_cents, setup_fee_cents, monthly_cents, currency, taxes_included, active, version | |
| opportunities / opportunity_events | stage, is_open, loss_reason, offer_snapshot_json, montants, payment_mode, signed_at, abonnement, version ; événements de transition | Une seule opportunité ouverte par entreprise (index unique partiel) |
| activities, tasks | type, direction, result, note ; title, channel, due_at, status, priority, followup_index, version | |
| contact_permissions | channel, basis, evidence_ref, status (UNKNOWN/VERIFIED/EXPIRED/REVOKED), obtained/reviewed/expires_at, reviewed_by, conditions_json | |
| suppressions | company_id, channel (ALL/PHONE/EMAIL/…), normalized_value_hash, external_id_hash (HMAC), reason, active | Survit à la purge d'une entreprise : empêche la résurrection au réimport |
| proposals | offer_snapshot_json, montants, remise, durée, status, sent_at, expires_at, decided_at, demo_url | |
| jobs / job_items | kind, state, provider, paramètres, compteurs, estimation, cancel_requested ; état, tentatives, bail, erreur | unique(job_id, company_id), idempotency_key unique |
| api_usage | provider, job_item_id, request_key (unique), units, coûts réservé/réel (micro-CAD), state, day, month | Réservation atomique |
| settings | key, value_json, version | Configuration non secrète |
| audit_log | actor_id, action, entity_type, entity_id, safe_metadata_json, request_id | Sans secret ni contenu personnel |
| idempotency_keys | key, scope, entity_id | |
