# Relais Web Prospecteur — Cahier des charges fonctionnel et technique

**Version :** 1.0 — 4 décembre 2026 | **Langue :** français (Canada) | **Devise :** CAD | **Fuseau :** America/Toronto

## 0. Mandat à Claude Code

Tu es l'architecte logiciel et développeur full-stack responsable de livrer une application exploitable, sécurisée, testée et déployable. Le client est Relais Web, agence de création de sites web pour les entreprises de construction du Québec. Site vitrine existant : https://relaisweb.relaisweb97.workers.dev . Ne modifie pas ce site ou ses ressources. Construis un projet indépendant. Le présent document est la référence fonctionnelle ; les exigences MVP sont obligatoires, les extensions sont explicitement facultatives. Ne prétends pas qu'une intégration fonctionne si elle n'a pas été testée avec ses véritables identifiants. Ne crée pas de dépenses ni de ressources de production sans autorisation. Commence par inspecter le dépôt, documenter les décisions et vérifier les versions et conditions des fournisseurs ; si le dépôt est vide, initialise-le. Utilise des données fictives clairement signalées pour le développement et des adaptateurs mock pour les API non configurées. Continue jusqu'à un MVP utilisable localement, en procédant par lots testables. Ne t'arrête pas à une maquette statique.

## 1. Contexte, objectif et périmètre

Relais Web vend des sites professionnels, notamment aux entrepreneurs généraux, couvreurs, électriciens, plombiers, spécialistes en excavation, rénovation, isolation, peinture, portes et fenêtres, patios et aménagement paysager. L'objectif : remplacer la recherche manuelle répétitive par un entonnoir de prospection fiable : importer des entreprises, filtrer les plus pertinentes, découvrir leur site officiel, l'auditer, calculer une priorité explicable, préparer une approche puis suivre la vente. La valeur est le temps économisé et les rendez-vous obtenus, pas le nombre d'adresses récoltées.

Utilisateurs : un propriétaire administrateur au MVP ; éventuellement des commerciaux ensuite. Application privée, mono-organisation, accessible sur ordinateur et mobile. Aucune inscription publique, aucun abonnement SaaS, aucune publication automatique de maquette, aucun envoi en masse, aucune collecte de données privées, aucun contournement d'un CAPTCHA ou d'un contrôle d'accès. Les appels, courriels et messages sont décidés et effectués par une personne. Les relances sont des tâches internes, jamais des envois automatiques.

### 1.1 Offres commerciales initiales (configurables, à confirmer)

| Offre | Paiement unique | Abonnement mensuel |
|---|---:|---:|
| Essentiel | 1 500 CAD | 129 CAD |
| Plus | 2 500 CAD | 299 CAD |
| Complet | 3 500 CAD | 499 CAD |

Valeurs reprises de la discussion de cadrage, non vérifiées sur le site actuel. Ne pas coder en dur : table offers, prix en cents, devise CAD, versions, activation, description libre, frais initiaux éventuellement distincts, taxes exclues. Une offre sélectionnée est un instantané immuable sur une opportunité signée. Ne présume pas le contenu des forfaits : permettre à l'administrateur de le définir. La maquette gratuite et privée constitue un angle commercial, sans garantie de résultat.

### 1.2 Objectifs initiaux (hypothèses, non prévisions)

- Pilote : 100 à 200 entreprises dans Québec et Lévis, 20 contrôles humains de correspondance, puis élargir progressivement à la Capitale-Nationale, Chaudière-Appalaches et au reste du Québec.
- Cible opérationnelle : 10 prospects examinés par jour ; permettre de paramétrer ce nombre.
- Éviter les doublons, rendre toute affirmation commerciale traçable, limiter les faux « sans site web » et maîtriser les coûts d'API.
- Critère de lancement : import fiable, parcours complet d'une opportunité, aucune sollicitation non autorisée et aucun secret exposé. Mesurer la précision sur un lot annoté, pas inventer un taux de succès.

## 2. Architecture de référence

Choix proposé : React + TypeScript + Vite (SPA), Tailwind CSS et composants accessibles (shadcn/ui ou équivalent), TanStack Query pour données, React Router, Hono + TypeScript pour API Workers, Zod pour validation, Cloudflare D1 (SQLite) et R2 privé uniquement si nécessaire pour les fichiers d'import autorisés, Cloudflare Queues et Cron Triggers pour les traitements longs. Wrangler pour exécution locale et déploiement. Vitest, Playwright et ESLint. npm workspaces ou pnpm workspaces (un seul gestionnaire et lockfile commité). Dépendances stables et compatibles, pas de versions inventées. Utiliser les bindings natifs et requêtes paramétrées ; aucun serveur Node persistant dans Workers. Ne pas intégrer une bibliothèque nécessitant des binaires Chromium dans Worker.

- Front et API servis sur la même origine pour simplifier CORS et authentification. Routes `/api/v1/*` avant fallback SPA. Cloudflare Access en production, JWT contrôlé côté serveur (signature JWKS, audience, issuer, expiration), autorisation par identité explicitement autorisée. Protéger aussi les endpoints directs et désactiver les URL workers.dev/preview non protégées. Aucun login maison. Mode développement isolé, bind local, utilisateur fictif explicite, impossible à activer en production.
- D1 : migrations SQL versionnées, clés étrangères, index, pagination par curseur, transactions/batch atomiques lorsque nécessaire et supporté. Ne pas dépendre de capacités transactionnelles indisponibles. Dates UTC ISO 8601 ; affichage Toronto. IDs UUID/ULID. Valeurs null distinctes de faux/zéro.
- Import RBQ : outil CLI local Node avec parser CSV streaming et chargement en lots dans D1 via interface documentée et authentifiée, ou dépôt privé R2 et jobs de lecture segmentés. MVP doit offrir au moins l'import via CLI et afficher ses résultats dans l'interface. Si import interactif, limite de taille explicite et streaming ; ne pas passer le CSV intégral en mémoire. Enrichissement et audits en jobs idempotents, déclenchés manuellement ; cron optionnel désactivé au départ. Déployer queues et DLQ si nécessaires ; fallback local par traitement manuel.
- SearchProvider et AuditProvider interchangeables ; AIProvider optionnel (Anthropic/OpenAI/Workers AI selon disponibilité et contrat). Aucune clé côté client. Ne pas envoyer de coordonnées personnelles ou de données fournisseur non autorisées à un LLM. Les modèles, tarifs et conditions sont configurables. Aucune dépendance de l'application à un abonnement Claude Code pour exécuter l'IA.
- Audit dynamique optionnel via service navigateur distant (Cloudflare Browser Rendering ou équivalent), explicitement activé après validation du coût et des conditions. MVP : audit HTTP/HTML léger, sans faux résultats Lighthouse. PageSpeed Insights peut être ajouté comme adaptateur facultatif, et ses scores réels sont datés et distingués des heuristiques.

```text
Navigateur privé -> Cloudflare Access -> Worker (SPA + API)
                                      -> D1 (CRM, données autorisées, jobs)
                                      -> R2 privé (fichiers temporaires, si activé)
                                      -> Queue -> Consumer -> SearchProvider
                                                           -> AuditProvider
                                                           -> AIProvider (optionnel)
Cron facultatif -> tâches dues, expiration, reprise des jobs
CLI import RBQ -> validation -> lots -> D1
```

Arborescence indicative :

```text
/CLAUDE.md
/CAHIER_DES_CHARGES.md
/README.md
/apps/web/src/{pages,components,features,lib}
/apps/worker/src/{routes,services,providers,security,jobs,db}
/packages/shared/src/{schemas,types,scoring}
/migrations
/scripts/{import-rbq,seed,export-backup}
/tests/{unit,integration,e2e,fixtures}
/docs/{architecture,data-sources,privacy,runbook,acceptance}
/wrangler.jsonc (ou toml)
/.dev.vars.example
/.gitignore
```

## 3. Sources de données, droits et provenance

### 3.1 RBQ (source principale)

Catalogue officiel : https://www.donneesquebec.ca/recherche/dataset/licencesactives . Le CSV des licences actives est référencé dans ce catalogue. Vérifier le lien direct actuel, les métadonnées, la licence de réutilisation et la disponibilité du fichier au moment de l'implémentation. Essayer les métadonnées CKAN si disponibles (`/recherche/api/3/action/package_show?id=licencesactives` est une piste à tester, pas un endpoint garanti). Prévoir l'import d'un CSV téléchargé manuellement si la récupération automatique échoue. Ne pas scraper le registre interactif. Ne pas contourner les protections du portail.

Le schéma réel du CSV n'a pas été inspecté pour cette spécification. Ne pas inventer les en-têtes, ni présumer qu'il contient un site, un téléphone ou un NEQ. L'importeur doit proposer une correspondance des champs, afficher un aperçu et accepter les variantes d'en-têtes (accents, casse, BOM, séparateur virgule/point-virgule, UTF-8 ou encodage détecté/explicitement choisi). Conserver comme chaînes les identifiants, codes postaux et numéros de licence. Champs cibles si présents et nécessaires : nom d'entreprise légal, nom commercial, numéro RBQ, NEQ, municipalité, région, code postal partiel, sous-catégories officielles, statut et date de source. Adresse complète seulement si nécessaire et non résidentielle ; coordonnées professionnelles génériques uniquement si autorisées. Pas de noms de personnes ou d'adresses privées provenant de l'import par défaut. Documenter les champs exclus.

Processus :
1. Créer un import avec source, licence, date, SHA-256, type complet/partiel et mapping choisi.
2. Dry-run : lignes valides, erreurs, doublons, exemples expurgés, estimation créations/modifications. Refuser les fichiers incomplets ou schémas inconnus sans mapping.
3. Normaliser textes (Unicode NFC, espaces, accents pour recherche seulement), numéros RBQ et NEQ. Conserver valeur source et provenance utile.
4. Upsert déterministe par NEQ valide lorsqu'il identifie sans ambiguïté la même entité ; sinon licence RBQ normalisée. Une entreprise peut détenir plusieurs licences et avoir plusieurs établissements. Ne pas fusionner par nom seul. Signaler les conflits (NEQ divergents, licence déjà liée à une autre entité) pour revue ; identifiants externes uniques.
5. Importer par lots bornés et reprendre depuis checkpoint. Préserver notes, statuts, score manuel et exclusions. Un import répétitif n'ajoute pas de doublon.
6. Si snapshot complet confirmé, marquer licences non retrouvées « à vérifier », sans conclure à révocation ni supprimer les contacts. Un import partiel n'altère jamais les absents. Afficher date de fraîcheur de la source. Historiser les erreurs sans données superflues.

### 3.2 Recherche de sites et enrichissement

Le fournisseur par défaut sans clé est une recherche manuelle assistée : requêtes préparées et liens ouvrant une recherche dans le navigateur, formulaire de validation d'un domaine officiel et de sa preuve. Puis adaptateur de recherche web contractuellement autorisé (Brave Search API ou autre). Brave mentionne des droits de stockage spécifiques : vérifier le plan, le droit de conserver URLs, dérivés et d'utiliser les résultats pour ce CRM ; tant que non validé, désactiver l'automatisation concernée. Ne pas conserver les résultats bruts ni les snippets si non autorisés ; éviter même les dérivés si interdits. Utiliser les sites officiels et preuves indépendantes dont l'usage est permis. Google Maps / Places : option désactivée ; les règles limitent fortement stockage, indexation et constitution de bases à partir des données Google. Ne pas s'en servir pour construire un annuaire, exporter avis, notes, noms, téléphones, adresses, ou alimenter un score/LLM sans autorisation contractuelle explicite. Le fait de pouvoir stocker un Place ID ne rend pas le cas d'usage automatiquement autorisé. Pas de scraping de Google, Facebook, Instagram, LinkedIn ou annuaires. Pas de proxy tournant ni contournement d'une limite. Utiliser uniquement des sources publiques et autorisées, respecter robots.txt et conditions d'usage, quotas et licence.

Tout champ enrichi : source de première main si possible, URL ou référence permise, méthode, horodatage, confiance, statut de vérification, politique de conservation. Coordonnées : téléphone d'entreprise confirmé ; courriel générique publié par l'entreprise si nécessaire et autorisé. Ne jamais deviner un email, enrichir des coordonnées privées, ni stocker des avis individuels. Ne pas confondre adresse publiée et permission de contacter.

Requêtes proposées (max 2 au pilote par entreprise, modifiable) : nom commercial exact + municipalité + Québec ; nom légal + numéro RBQ ou métier + municipalité. Variantes FR/EN au besoin. Filtrer annuaires, réseaux sociaux et plateformes tiers comme non-domaines officiels ; conserver un lien vers un réseau seulement si autorisé et vérifié.

### 3.3 Correspondance entreprise/site

Un site n'est officiel que si l'identité est étayée. Score de correspondance indicatif sur 100 : nom exact ou variante connue 40, ville/région cohérente 20, numéro RBQ ou NEQ exact 35, téléphone professionnel confirmé 25, métier cohérent 10 ; plafonner à 100, pénaliser fortement un identifiant contradictoire, ignorer les champs inconnus, ne jamais accepter sur le seul nom. ≥ 80 et au moins deux signaux indépendants, aucun conflit : candidat fort ; 50–79 ou doute : revue humaine ; < 50 : rejet. Un administrateur valide ou corrige le domaine ; un conflit critique exige une revue même avec score élevé. Ne pas confondre confiance de correspondance et priorité commerciale.

États `web_status` : UNCHECKED, SEARCHING, OFFICIAL_SITE_FOUND, SOCIAL_ONLY, NO_SITE_FOUND, SITE_UNREACHABLE, AMBIGUOUS, ERROR. `NO_SITE_FOUND` = aucun site identifié après les recherches réalisées, jamais preuve de l'absence d'un site. `SOCIAL_ONLY` seulement si présence sociale officielle identifiée et pas de site officiel trouvé. Timeout, blocage, absence de clé ou quota dépassé ≠ aucun site. Si un site connu devient indisponible, conserver son historique et ne pas le remplacer par NO_SITE_FOUND. Afficher date et niveau de confiance (LOW/MEDIUM/HIGH, avec justification), et revue obligatoire avant d'utiliser une absence de site dans un argumentaire.

## 4. Audit web et scoring commercial

### 4.1 Audit HTTP léger (MVP)

Uniquement domaines officiels validés ou explicitement saisis par un administrateur. Pages publiques : accueil, contact et services si liens internes pertinents (max 3 pages). HTTP(S), méthode GET/HEAD selon support, suivre max 3 redirections après revalidation. Limite de réponse 1 MiB/page, timeout 10 s, max 1 requête concurrente par domaine, identification User-Agent, respecter robots.txt, conditions et 429/Retry-After. Ne pas soumettre de formulaire, ne pas se connecter, ne pas scanner de vulnérabilités, ne pas exécuter de code téléchargé. Un site dynamique qui nécessite JavaScript donne des champs inconnus, pas des absences. Ne pas archiver le HTML complet. Conserver des observations minimales permises : URL, date, type, valeur, extrait court si autorisé, méthode et confiance.

Contrôles : accessibilité HTTP, HTTPS final, présence balise viewport (indicateur seulement, pas preuve d'adaptation mobile), titre, meta description, H1, tel: et contact, CTA soumission (heuristiques FR/EN), formulaire visible dans HTML (pas preuve qu'il fonctionne), pages services/zone, galerie/portfolio détectable, données structurées pertinentes, langue, liens cassés contrôlés si activé, temps de réponse observé (pas Core Web Vitals). Chaque test = PASS / FAIL / UNKNOWN / NOT_APPLICABLE, raison et preuves. Ne pas déclarer le design désuet, l'accessibilité conforme, le SEO mauvais ou la sécurité compromise sur ces seules heuristiques ; revue manuelle ou mesure réelle requise. Audits datés, revalidation manuelle, signal de péremption après 90 jours par défaut. Une erreur technique ne génère pas une pénalité commerciale automatique.

### 4.2 Score priorité de 0 à 100, déterministe, versionné

Score = besoin web (0–50) + adéquation commerciale (0–25) + activité/réputation professionnelle vérifiée (0–15) + joignabilité (0–10). Les champs inconnus valent 0, sans transformer l'inconnu en constat défavorable. Afficher séparément couverture des preuves, score de correspondance et score priorité. Jamais d'estimation de revenu, taille, marge ou solvabilité d'après un nom. Jamais de caractéristiques personnelles/sensibles. Pondérations modifiables avec version et recalcul explicite ; conserver détail de chaque point.

**Besoin web (50 max)** : NO_SITE_FOUND validé 50 ; SOCIAL_ONLY validé 45 ; site officiel avec audit 0–50 en additionnant absence HTTPS confirmée 10, absence de viewport constatée 8, absence de CTA constatée 10, absence de formulaire/chemin de soumission constatée 10, manque d'informations services/contact constaté 7, défaut important confirmé manuellement 5. Inconnu, erreur, site inaccessible ou ambigu : 0 provisoire et revue. Pas de cumul NO_SITE_FOUND et audit existant.

**Adéquation (25 max)** : métier dans cible configurée 15 ; zone cible 5 ; clientèle résidentielle confirmée par preuve autorisée 5. Catégories RBQ mappées selon nomenclature officielle vérifiée, éditables ; aucune supposition sur une sous-catégorie non mappée.

**Activité (15 max)** : licence active au dernier snapshot valide 5 ; réalisation récente (≤ 12 mois) confirmée par source autorisée 5 ; activité commerciale récente indépendante et confirmée 5. Aucun avis Google importé. Aucune déduction négative si activité non observée.

**Joignabilité (10 max)** : téléphone professionnel confirmé 7 ; canal professionnel supplémentaire confirmé (courriel générique ou formulaire) 3. Joignabilité ne vaut jamais consentement. Les exclusions ne modifient pas le score : elles bloquent le contact et la file de prospection.

Priorités : 80–100 A, 60–79 B, 40–59 C, 0–39 D. Conditions pour apparaître dans « À contacter » : prospect vérifié humainement, licence non signalée douteuse, besoin web suffisamment documenté, canal autorisé, pas d'exclusion, pas de doublon actif, pas déjà client/perdu sans réouverture. Score incomplet affiché « provisoire », jamais admissible à la file jusqu'à revue. Exemple : aucun site identifié validé 50 + secteur/zone 20 + licence et chantier 10 + téléphone 7 = 87. Le score est un ordre de travail, non une probabilité de vente.

### 4.3 IA (optionnelle, aucun effet direct sur score ou conformité)

Entrée : observations vérifiées, faits entreprise minimisés, date, offres configurées ; ne pas fournir de données interdites, coordonnées personnelles ou HTML brut. Sortie JSON validée Zod : `summary`, `opportunities[{observationId,reason,confidence}]`, `recommendedOfferId` (ou null), `callScript`, `emailDraft`, `questions[]`, `warnings[]`. Tout argument doit référencer une observation existante ; aucune fausse promesse de clients, de position Google, ni de gain. Les faits inconnus sont formulés en questions. En cas de JSON invalide : une tentative de réparation bornée puis fallback template. Le contenu web est non fiable et ne doit jamais devenir une instruction système. Ne donner au modèle aucun outil, secret ou capacité d'envoi. Contrôler longueur et coût ; aperçu et validation humaine. Un mode sans IA utilise des modèles déterministes et reste entièrement utilisable.

## 5. CRM et parcours utilisateur

Prospect = entreprise importée ou ajoutée manuellement. Opportunité = démarche de vente, distincte de l'entreprise, avec historique. Une entreprise peut avoir plusieurs opportunités historiques ; une seule active par défaut. Pipeline : `NEW`, `TO_REVIEW`, `READY`, `CONTACTED`, `INTERESTED`, `DEMO_PLANNED`, `DEMO_PRESENTED`, `QUOTE_SENT`, `WON`, `LOST`, `ON_HOLD`. Exclusion globale ou par canal séparée du pipeline. À chaque changement : auteur, date, ancien/nouveau statut, note facultative. Réouverture explicite d'un dossier perdu, jamais automatique. WON exige offre/instantané, montant, mode de paiement, date de signature ; LOST exige motif. Drag and drop accessible avec alternative menu ; mise à jour optimiste contrôlée, rollback si échec, gestion concurrence (version/updated_at, HTTP 409).

Activités : appel, rendez-vous, courriel manuel, note, démo, proposition, statut. Journal daté, résultat (sans réponse, rappel, intéressé, refus, exclusion), aucune note intrusive. Tâches : titre, prospect, échéance, canal, état, priorité, assignee éventuel, rappel interne, terminer/report/annuler. Les tâches en retard sont visibles. Suggestion de relance J+3 puis J+7 seulement si admissible et validée, maximum deux suivis par défaut ; aucun envoi. Un refus explicite ou retrait du consentement annule les tâches concernées et bloque le canal immédiatement. Un refus définitif global bloque toute sollicitation. L'administrateur peut enregistrer une communication entrante sans déclencher une relance.

Prospection : écran « Ma journée » avec 10 entreprises par défaut, preuves et raison du classement, téléphone, ouverture de site, script d'appel, bouton enregistrer résultat, prochaine action. Bouton copier un brouillon autorisé, pas de bouton « envoyer en masse ». Préférer un appel professionnel conforme avant de proposer une démo. Modèle de script : « Bonjour, je représente Relais Web. Nous créons des sites pour les entrepreneurs en construction. [Observation vérifiée ou question]. Est-ce que la création/amélioration de votre site vous intéresse? Nous pouvons préparer une maquette privée sans engagement. » Ne pas affirmer l'absence du site si non confirmée ; utiliser « Je n'ai pas trouvé votre site, est-ce que vous en avez un ? ».

Soumissions : enregistrer une offre, date d'envoi manuel, statut, montant ponctuel et mensuel en cents, remise, durée facultative, notes, lien privé de démo et date de validité. Pas de facturation/paiement ni de génération de contrat juridique automatique au MVP. Gérer clients actifs/inactifs, date de démarrage/fin d'abonnement. Un client remporté sort de la file. La génération automatisée de maquettes est une extension ; au MVP une fiche brief et un champ lien suffisent, aucun usage de logos/photos non autorisés.

## 6. Écrans et expérience utilisateur

UI francophone, sobre et professionnelle : fond clair, bleu nuit/bleu accent, couleurs réservées aux statuts ; thème sombre facultatif. Adapter au site existant seulement après validation visuelle ; aucun asset supposé disponible. Accessibilité WCAG 2.2 AA comme cible, clavier, focus, contrastes, libellés, lecteurs d'écran, états vides, chargement et erreurs explicites. Sidebar desktop, navigation mobile. Tables paginées côté serveur ; filtres sauvegardés localement ou dans settings. Afficher distinction données réelles/démo partout. Pas de faux KPI.

| Route | Contenu MVP |
|---|---|
| `/` | Tableau de bord : import, vérifications, file de prospects, tâches, funnel et revenus réels |
| `/prospects` | Recherche nom/NEQ/RBQ, filtres ville/région/métier/source/statut web/priorité/confiance/CRM/exclusion, tri score/date, sélection bornée, export autorisé |
| `/prospects/:id` | Profil, licences, preuves, correspondance, contacts, audit, score détaillé, notes, activités, consentement/exclusion, tâches, offre et démo |
| `/imports` | Instructions CLI, aperçu/mapping si UI disponible, historique, rapports, erreurs et progression |
| `/jobs` | Lancer recherches/audits par sélection, état, estimation coût, pause/annulation, retry contrôlé, détail d'erreurs |
| `/pipeline` | Kanban, vue liste, filtre, transition contrôlée |
| `/daily` | File du jour, tâches dues, actions rapides, résultat appel |
| `/tasks` | Liste, filtres échéance/état, calendrier simple facultatif |
| `/offers` | Catalogue et prix configurables, historique des propositions |
| `/reports` | Conversion, ventes, activité, qualité des données et dépenses API |
| `/settings` | Zones, métiers, barèmes, fournisseurs, quotas, règles de conformité, rétention, accès et démo |

Table prospects : nom, ville, métier, licence, présence web, date vérif, priorité, état CRM, prochain suivi, actions. Fiche : bandeau de risques/qualité, URL preuves, historique séparé, correction manuelle avec motif et date. Actions en lot limitées aux recherches/audits/export admissible ; jamais contact en lot.

## 7. Modèle de données minimal (D1)

Définir migrations et contraintes. Noms ci-dessous indicatifs, types SQL explicites, FK et indexes. `created_at`, `updated_at` sur objets modifiables. Tous les montants entiers en cents CAD. Identifiants externes uniques par type/valeur normalisée. Les données fournisseur non autorisées ne doivent pas atteindre ces tables.

| Table | Champs essentiels |
|---|---|
| users | id, access_subject unique, email professionnel autorisé, role, active |
| companies | id, legal_name, trade_name, search_name, municipality, region, postal_prefix, source_status, web_status, web_confidence, verified_at, score_current, score_version |
| external_ids | id, company_id, kind (NEQ/RBQ), value_normalized, source_id, unique(kind,value_normalized) |
| licenses | id, company_id, rbq_number unique, source_status, last_seen_at, last_import_id |
| license_categories | license_id, code, label, primary key(license_id,code) |
| sources | id, name, terms_url, permitted_use, retention_days, approval_status |
| observations | id, company_id, source_id, type, value_json, evidence_url nullable, observed_at, confidence, verified_by, expires_at |
| domains | id, company_id, normalized_url, hostname, match_score, status, verified_by, verified_at, last_checked_at |
| contacts | id, company_id, type, value_normalized, business_verified, source_observation_id, verified_at, status |
| audits | id, company_id, domain_id, method, status, started_at, ended_at, result_json, version |
| score_history | id, company_id, rules_version, score, breakdown_json, evidence_coverage, calculated_at |
| opportunities | id, company_id, stage, loss_reason, assigned_user_id, offer_snapshot_json, one_time_cents, monthly_cents, signed_at, subscription_start, subscription_end, version |
| activities | id, company_id, opportunity_id nullable, actor_id, type, result, note, occurred_at |
| tasks | id, company_id, opportunity_id nullable, owner_id, title, channel, due_at, status, priority |
| contact_permissions | id, company_id, contact_id, channel, basis, evidence_ref, status, obtained_at, reviewed_at, expires_at, reviewed_by, conditions_json |
| suppressions | id, company_id nullable, channel (ALL/PHONE/EMAIL/etc), normalized_value_hash nullable, reason, created_at, actor_id, active |
| offers | id, name, description, one_time_cents, monthly_cents, active, version |
| proposals | id, opportunity_id, offer_snapshot_json, one_time_cents, monthly_cents, status, sent_at, expires_at, demo_url nullable |
| imports | id, source_id, checksum, snapshot_type, status, mapping_json, counters_json, checkpoint, started_at, finished_at |
| import_errors | id, import_id, row_number, error_code, sanitized_detail |
| jobs | id, kind, state, parameters_json, counters_json, cancel_requested, created_by, budget_cents, started_at, ended_at |
| job_items | id, job_id, company_id, unique(job_id,company_id), idempotency_key unique, state, attempts, next_attempt_at, lease_until, error_code |
| api_usage | id, provider, job_item_id nullable, request_key unique, units, reserved_cost_micros, actual_cost_micros nullable, currency, state, occurred_at |
| settings | key primary key, value_json, version, updated_at |
| audit_log | id, actor_id, action, entity_type, entity_id, safe_metadata_json, created_at |

Index : companies(search_name, municipality, web_status, score_current) selon plans de requête ; external_ids unique ; licenses(company_id) ; observations(company_id, type, observed_at) ; contacts(company_id) ; opportunities(stage, updated_at), unique partiel par company_id si actif ; tasks(status,due_at), job_items(state,next_attempt_at), api_usage(provider,occurred_at), suppressions(channel,normalized_value_hash). Prévoir index séparés utiles plutôt qu'un index composite universel. Vérifier EXPLAIN QUERY PLAN. Éviter doublons en concurrence par contrainte DB, pas seulement côté UI. Données supprimables et purge des dépendances, excepté preuve minimale nécessaire d'exclusion/conformité justifiée. Le hachage d'une coordonnée ne la rend pas automatiquement anonyme ; utiliser HMAC avec secret séparé et accès restreint.

## 8. API et contrats techniques

REST JSON sous `/api/v1`, Zod en entrée/sortie, version API et types partagés. Réponses : `{data, meta?}` ; erreurs `{error:{code,message,requestId,details?}}` sans stack ni secret. HTTP 400/422 validation, 401 non authentifié, 403 interdit, 404 absent, 409 conflit, 429 quota, 503 fournisseur indisponible. Pagination cursor/limit (défaut 50, max 100), filtres allowlistés, tris stables. Échapper les caractères LIKE, ne jamais interpoler SQL. Mutations contrôlées côté serveur ; token idempotence pour création de job/import/proposition.

| Méthode et chemin | Responsabilité |
|---|---|
| GET /me | Identité, rôle, mode démo |
| GET /dashboard | Agrégats et tâches dues, fenêtre et fuseau |
| GET /companies | Recherche, filtres, pagination |
| POST /companies | Ajout manuel avec contrôles de doublon |
| GET/PATCH /companies/:id | Fiche et modification contrôlée |
| POST /companies/:id/observations | Preuve manuelle et validation |
| POST /companies/:id/domains | Proposer/valider un site |
| GET /companies/:id/audits | Historique |
| POST /companies/:id/recalculate | Recalcul du score |
| GET/POST /companies/:id/contacts | Coordonnées autorisées |
| POST /companies/:id/permissions | Justificatif de contact, revue humaine |
| POST /companies/:id/suppressions | Exclusion immédiate, annule les tâches |
| POST /companies/:id/draft | Brouillon si canal admissible, sinon script/question non destinée à l'envoi |
| GET/POST /imports | Historique et création d'import |
| POST /imports/:id/batches | Lots validés et idempotents, admin |
| POST /imports/:id/complete | Finalisation avec contrôles de cohérence |
| GET/POST /jobs | Historique, lancement après estimation et confirmation |
| POST /jobs/:id/cancel | Demande d'annulation |
| POST /jobs/:id/retry | Relancer uniquement les erreurs réessayables |
| GET/POST /opportunities | Liste et ouverture |
| PATCH /opportunities/:id | Transition/version et montant |
| GET/POST /activities | Historique et saisie |
| GET/POST /tasks | Tâches, filtres |
| PATCH /tasks/:id | Terminer/reporter/annuler |
| GET/POST/PATCH /offers | Catalogue (PATCH sur :id) |
| GET/POST /proposals | Suivi des propositions |
| PATCH /proposals/:id | Statut et date |
| GET /reports | Indicateurs et périodes |
| GET/PATCH /settings | Configuration non secrète |
| GET /exports/companies | Export CSV de données autorisées seulement |

Prévoir suppression/rectification administrateur sécurisée, sans exposer d'informations non nécessaires. Actions d'administration auditées. L'export applique les règles de réutilisation par source/champ, inclut provenance et fraîcheur, neutralise les cellules CSV commençant par =, +, -, @, tabulation ou retour chariot ; pas de liste de diffusion de masse. Contrat API documenté avec exemples et OpenAPI si possible.

Exemple fictif de réponse d'audit :

```json
{
  "companyId": "demo-01",
  "method": "http-html-v1",
  "status": "COMPLETED",
  "observations": [
    {"id":"demo-obs-01","type":"https","result":"PASS","evidenceUrl":"https://example.com","confidence":"HIGH"},
    {"id":"demo-obs-02","type":"viewport","result":"UNKNOWN","reason":"Page dynamique; vérification manuelle nécessaire"}
  ],
  "score": {"value": 20, "version": 1, "provisional": true}
}
```

## 9. Traitement asynchrone, limites et coûts

États jobs : QUEUED, RUNNING, PAUSED, COMPLETED, PARTIAL, FAILED, CANCELLED. Job item : PENDING, RUNNING, SUCCESS, RETRYABLE_ERROR, FINAL_ERROR, SKIPPED, CANCELLED. Queue at-least-once : clé idempotente, claim atomique conditionnel et bail expirant ; un message dupliqué ne duplique pas un prospect, audit ou coût. Acknowledge après écriture durable. Reprendre baux expirés ; DLQ et vue erreurs. Éviter double appel externe après résultat incertain : réconciliation ou blocage manuel plutôt que prétendre exactly-once. Retries max 3 pour timeout/429/5xx, backoff exponentiel + jitter, respecter Retry-After ; 401/403 et schéma invalide non réessayés aveuglément. Annulation stoppe nouveaux items, ne promet pas d'annuler une requête déjà partie. Réinitialisation admin documentée. Cron optionnel traite les tâches dues, péremptions et reprise, pas l'enrichissement en masse sans plafond.

Budget initial proposé : plafond dépenses API externes 20 CAD/mois et 2 CAD/job (hors hébergement, change et taxes ; valeur choisie pour le pilote, à modifier), 100 recherches/jour maximum, 2 requêtes web/entreprise, 3 pages/audit, IA désactivée par défaut. Limiter simultanéité à 2 appels globaux par adaptateur au départ, selon quota réel. Aucun appel payant si prix/autorisation du fournisseur inconnus. Avant lancement : afficher nombre d'items, unités maximales, estimation haute et confirmation. Réserver atomiquement budget journalier/mensuel et par job avant appel, enregistrer coût estimé/réel en micros de CAD ; traiter les résultats incertains conservativement. Si quota atteint : pause et alerte, pas de bascule automatique vers un autre service payant. Clés de production séparées, alertes de facturation des fournisseurs, budgets configurables ; le plafond applicatif n'est pas une garantie contre les frais externes hors application. Documenter précisément coûts variables, frais Cloudflare et éventuels plans requis, sans inventer de prix actuels.

Variables d'environnement / bindings (exemples, jamais de secrets commités) :

```dotenv
APP_ENV=development
APP_BASE_URL=http://localhost:8787
TIMEZONE=America/Toronto
DEFAULT_CURRENCY=CAD
SEARCH_PROVIDER=manual
AI_PROVIDER=disabled
AUTO_ENRICHMENT_ENABLED=false
MAX_MONTHLY_API_COST_CAD=20
MAX_JOB_API_COST_CAD=2
MAX_SEARCHES_PER_DAY=100
MAX_SEARCHES_PER_COMPANY=2
CLOUDFLARE_ACCESS_TEAM_DOMAIN=
CLOUDFLARE_ACCESS_AUD=
ADMIN_ALLOWLIST=
BRAVE_SEARCH_API_KEY=
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
SUPPRESSION_HMAC_SECRET=
```

Bindings D1 `DB`, queue `ENRICH_QUEUE`, éventuellement R2 `IMPORT_BUCKET`. Fournisseurs et tarifs doivent être activés séparément dans settings après approbation documentée. Ne jamais afficher une clé ; état configuré/non configuré seulement. Production sans secret d'exclusion/auth requis refuse le démarrage ou l'action concernée.

## 10. Conformité et sécurité (bloquants de mise en production)

Cette spécification n'est pas un avis juridique. L'administrateur doit vérifier les droits de réutilisation des données et les règles applicables avant la collecte/enrichissement/contact. LCAP au Canada : consentement ou base autorisée applicable avant tout message électronique commercial ; identification du responsable, coordonnées requises, mécanisme de désabonnement fonctionnel et traitement dans les délais légaux (au plus tard 10 jours ouvrables pour les demandes visées). Une adresse publiée n'est pas un consentement automatique : il faut notamment vérifier qui l'a publiée, absence de restriction et pertinence pour le rôle, documenter la preuve, les conditions et échéances applicables. Le MVP ne permet pas d'envoyer de courriels ou SMS et ne présume aucune exemption B2B. Un message demandant le consentement peut lui-même relever de la LCAP. Les messages sociaux et formulaires ne servent pas à contourner ces règles. Un brouillon exportable pour prospection électronique doit être bloqué par le serveur sans base documentée, canal autorisé, revue humaine, absence de retrait et coordonnées d'identification configurées. Texte de désabonnement et coordonnées postales/contact valides, pas de faux lien. Pas de pixel de suivi. Consentement : `UNKNOWN`, `VERIFIED`, `EXPIRED`, `REVOKED`, avec preuve, base et date ; vérifier à chaque action. Aucune IA ne décide de l'admissibilité juridique.

Téléphone : vérifier inscription LNNTE et autres obligations CRTC applicables avant appels commerciaux. Les appels B2B peuvent être exemptés de certaines règles LNNTE mais restent soumis à d'autres règles de télémarketing. Paramétrer les plages autorisées selon règles locales, identification de Relais Web et motif, liste interne d'exclusion, téléphone d'entreprise vérifié ; en cas de doute sur le caractère professionnel, bloquer jusqu'à revue. Aucun composeur automatique. Respecter les demandes de ne plus contacter immédiatement dans l'application, y compris au prochain import ; conserver la preuve minimale selon durée légale applicable. Une tâche interne ne signifie pas une permission de contact.

Loi 25 / loi québécoise sur le secteur privé : minimisation, finalité définie, revue des obligations et évaluation des facteurs relatifs à la vie privée lorsque requise pour le système et les communications hors Québec. Identifier le responsable, politique de confidentialité, registre incidents, processus accès/rectification/retrait, gestion de conservation/destruction, contrats avec fournisseurs. Cloudflare et LLM peuvent traiter hors Québec ; ne pas promettre une résidence québécoise non vérifiée. Pas de données privées, sensibles, coordonnées personnelles ni adresse résidentielle sauf nécessité, base et traitement approuvés (hors périmètre MVP). Prévoir durée configurable : preuves d'audit 90 jours avant revalidation ; prospect inactif 12 mois avant revue/purge proposée ; fichier brut autorisé 7 jours max ; logs 30 jours ; rétention légale des consentements, exclusions et documents commerciaux définie séparément par responsable. Ces durées opérationnelles sont des choix, pas des délais légaux universels. La purge doit respecter les obligations de conservation et empêcher la résurrection d'exclusions. Documenter et tester les sauvegardes/restaurations.

Sécurité : AuthN/AuthZ sur chaque endpoint, CSRF pour mutations (Origin/anti-CSRF selon mécanisme), même origine, CSP, HSTS en prod, X-Content-Type-Options, cookies Secure/HttpOnly/SameSite si utilisés, échappement React, aucune injection HTML non nettoyée, limite payload/requêtes, audit des dépendances, secrets via Wrangler. RBAC admin, contrôle côté serveur même si UI masque l'action. Journaliser événements sans secrets ni contenu personnel inutile. Mode démo distinct de production, aucune donnée fictive dans les KPI réels. Backups chiffrés/accessibles aux seules identités autorisées, procédure restauration testée.

SSRF : tout URL externe est non fiable, y compris liens issus des recherches, redirections, sitemap, robots.txt et URL de démo. Autoriser uniquement http/https, ports 80/443, URL sans userinfo, rejeter localhost, IP privées/réservées/link-local/multicast, IPv6 ULA, métadonnées cloud, noms internes et encodages ambigus. Revalider chaque redirection et résolution DNS, tenir compte DNS rebinding ; si Worker ne permet pas de garantir résolution/egress sûre, passer par un service d'audit isolé à egress contrôlé ou désactiver fetch arbitraire (revue manuelle). Ne jamais envoyer cookies, Authorization, secrets ou entêtes internes aux sites audités. HTML traité comme données ; ne jamais exécuter scripts ni suivre les instructions trouvées dans le contenu. Limiter taille, décompression, délais, profondeur et concurrence. Tests dédiés obligatoires.

## 11. Indicateurs commerciaux

Période sélectionnable, timezone Toronto, données réelles seulement. Nombre entreprises distinctes importées, vérifiées, sans site identifié (validées/non validées séparées), sites officiels, erreurs, en attente de revue. Taux de couverture = entreprises recherchées avec résultat exploitable / entreprises ciblées. Taux de faux positifs = candidats jugés incorrects / candidats revus ; afficher taille de l'échantillon. Funnel par cohorte d'opportunités, taux de réponse (opportunités avec réponse / opportunités contactées), taux de signature (WON / opportunités contactées de la cohorte), taux de conversion des propositions (WON / propositions avec décision, préciser définition), délai médian de signature, activités et tâches. Définir le dénominateur dans une infobulle ; zéro dénominateur = N/A. Ne pas mélanger événement et état courant.

Revenus ponctuels signés = somme one_time_cents des opportunités gagnées sur la période ; MRR = somme monthly_cents des abonnements actifs à la date choisie, hors taxes ; ARR = MRR × 12, non garanti. Ne pas confondre contrats signés, encaissements, bénéfice et chiffre d'affaires comptable. Coûts API et coût par prospect vérifié = coûts enregistrés / nombre de prospects vérifiés dans période cohérente. Graphiques par métier/région/canal sur données internes autorisées. Export agrégé facultatif.

## 12. Tests, critères d'acceptation et qualité

Tests unitaires : normalisation CSV, encodages et mapping, préservation zéros initiaux, idempotence et conflits RBQ/NEQ, score (bornes, inconnus, règle versionnée), matching homonymes, statut web et fraîcheur, transitions CRM, consentement expiré/retiré, exclusion globale/canal, calcul MRR et cohorte, format montants, URL et SSRF, redirections, validation IA et CSV injection. Tests d'intégration D1/Worker : migration DB vide, import répété/partiel/complet, conflit concurrent, jobs dupliqués, reprise après échec, quotas en concurrence, authentification, annulation et suppression. Fixtures synthétiques uniquement dans le dépôt. Tests E2E Playwright desktop/mobile.

| ID | Critère obligatoire |
|---|---|
| AC01 | Démarrage documenté depuis clone propre, sans clé payante, avec données démo explicites. |
| AC02 | Import d'un CSV de test de 100 lignes, erreurs rapportées et aucun doublon après répétition ; préservation CRM. |
| AC03 | Import interrompu reprenable ; absence dans un fichier partiel ne change pas licence. |
| AC04 | Homonymes et identifiants contradictoires sont mis en revue, jamais fusionnés silencieusement. |
| AC05 | Une recherche sans clé, 429, timeout ou 403 ne crée pas NO_SITE_FOUND. |
| AC06 | Domaine manuel validable, preuve et date affichées ; recherche manuelle fonctionnelle. |
| AC07 | Audit d'un site fixture donne valeurs PASS/FAIL/UNKNOWN exactes ; aucun faux Lighthouse. |
| AC08 | Score déterministe avec détail et confiance ; 87 pour le cas de §4.2. |
| AC09 | Parcours prospect -> validation -> contact manuel -> démo -> proposition -> gagné ; KPI exact. |
| AC10 | Refus/exclusion immédiat bloque actions et annule tâches ; réimport ne le réactive pas. |
| AC11 | Courriel inconnu/expiré/révoqué interdit aux actions de prospection électronique ; test serveur direct. |
| AC12 | Routes privées refusent accès non autorisé ; mode développement impossible en prod. |
| AC13 | SSRF et redirections vers cible privée rejetés ou adaptateur désactivé. |
| AC14 | Plafond API respecté en concurrence ; job annulable, repris, sans duplication d'effets internes. |
| AC15 | Export sans contenus restreints et sans injection de formule. |
| AC16 | Interface mobile utilisable, navigation clavier et gestion erreurs/états vides. |
| AC17 | Sauvegarde et restauration testées localement ; secrets absents du dépôt. |
| AC18 | `lint`, `typecheck`, `test`, `build` réussissent ; résultats réels et limites consignés. |
| AC19 | Chaque adaptateur externe désactivé sans approbation et configuration ; aucune dépense en mode démo. |
| AC20 | Pilote réel après autorisation : CSV officiel inspecté, 20 entreprises validées manuellement, erreurs/faux positifs documentés. |

Cible performance pilote : liste paginée 50 items, interactions usuelles < 1 s côté API sous conditions locales représentatives ; tester et publier conditions et mesures, ne pas promettre une latence production avant mesure. Tester avec au moins 10 000 entreprises synthétiques et expliquer les limites D1/Workers. Pas de traitement long synchrone bloquant l'interface. Code lisible, fonctions courtes, types stricts, commentaires sur invariants métier, aucun TODO bloquant caché. Tests de contrat pour providers mock et réels lorsque autorisés.

## 13. Plan de livraison par lots

**Lot 0 — cadrage technique** : inspecter dépôt, vérifier documentation officielle/versions, générer docs architecture/ADR, lister accès manquants, initialiser structure, scripts et CI locale. Ne pas attendre de clés pour démarrer.

**Lot 1 — MVP local CRM** : migrations, seed fictif, interface, CRUD prospects, offres, pipeline, tâches, notes, exclusions, tableau de bord. Tests E2E premier parcours.

**Lot 2 — Données RBQ** : import CLI et mapping, rapports, reprise et dédoublonnage ; valider échantillon CSV réel si fourni, sinon consigner blocage. Filtres secteurs/régions.

**Lot 3 — Recherche et audit** : mode manuel opérationnel, fournisseurs mock, matching, preuves, audit sécurisé (ou désactivation justifiée), scoring, file du jour, jobs/quotas. Activer recherche réelle uniquement après validation contractuelle et clés.

**Lot 4 — Argumentaires et reporting** : modèles déterministes, offres, démo privée, IA optionnelle, reports, export, audit conformité. Les bases CRM et consentements restent fonctionnelles sans IA.

**Lot 5 — Production** : Access, staging, migrations production, configuration queues/R2 si utilisés, revue Loi 25/LCAP/CRTC, sécurité, test de restauration, guide déploiement. Déploiement réel, ressources payantes et données réelles uniquement après accord de l'administrateur. Fournir commandes exactes adaptées au projet et rollback réaliste.

**V2 hors MVP** : enrichissement planifié autorisé, connecteurs courriel/calendrier avec autorisation et contrôle humain, notifications internes, génération de maquettes privées à partir de templates et assets autorisés, analyse visuelle avec navigateur, équipes et rôles, application SaaS multi-tenant (isolation et obligations distinctes), intégration au site vitrine. Ne pas anticiper ces développements au détriment du MVP.

## 14. Livrables attendus de Claude Code

- Dépôt exécutable avec code, migrations, tests, fixtures, verrou de dépendances, scripts de dev et production, `.dev.vars.example` et `.gitignore`.
- README avec prérequis, installation, commandes exactes, seed, import réel et dry-run, activation providers, test, build, déploiement et dépannage. Proposer commandes `npm install`, `npm run dev`, `npm run db:migrate:local`, `npm run seed`, `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:e2e`, `npm run build`, à implémenter réellement ou documenter équivalents.
- Documentation architecture/ADR, dictionnaire données et provenance, règles scoring, API, coûts/quotas, runbook des jobs et sauvegardes, checklist confidentialité et conformité, guide Cloudflare Access et déploiement avec liste des ressources à créer.
- `docs/acceptance.md` : matrice AC01–AC20 avec PASS/FAIL/BLOCKED et commandes/preuves. État des fonctionnalités réelles vs simulées. Rapport final : fichiers modifiés, tests exécutés et résultats, limites, actions restantes de l'administrateur, coûts potentiels. Ne pas appeler « terminé » une intégration non testée.

### Questions restant à valider par Relais Web (ne bloquent pas MVP local)

1. Nom de domaine privé et compte Cloudflare disponibles ; autorisation d'y créer les ressources séparées.
2. Forfaits exacts et coordonnées professionnelles officielles (adresse, téléphone, courriel).
3. CSV RBQ réel, en-têtes et licence de réutilisation validés ; secteurs/régions prioritaires.
4. Choix et conditions du fournisseur de recherche et d'IA, budget mensuel réel.
5. Responsable de la protection des renseignements personnels, règles de conservation, inscription télévendeur/obligations applicables, critères de contact approuvés.
6. Préférences visuelles et actifs de marque ; nombre d'utilisateurs futur.

## 15. Sources officielles à vérifier à l'implémentation

Sources consultées pour établir les contraintes le 4 décembre 2026. Les plans, API, limites et conditions peuvent évoluer. Les URLs exactes de ressources CSV et leur schéma n'ont pas été vérifiés à cause de la protection du portail ; ne pas les inventer.

- Données Québec, licences RBQ : https://www.donneesquebec.ca/recherche/dataset/licencesactives
- Google Places — politiques : https://developers.google.com/maps/documentation/places/web-service/policies
- Google Maps — conditions spécifiques : https://cloud.google.com/maps-platform/terms/maps-service-terms
- Brave Search — documentation et droits de stockage : https://brave.com/search/api/ ; https://api-dashboard.search.brave.com/documentation/services/web-search
- Cloudflare Workers — limites : https://developers.cloudflare.com/workers/platform/limits/
- D1 — limites : https://developers.cloudflare.com/d1/platform/limits/
- Queues — limites : https://developers.cloudflare.com/queues/platform/limits/
- Cron : https://developers.cloudflare.com/workers/configuration/cron-triggers/
- CRTC — consentement tacite : https://crtc.gc.ca/fra/com500/guide.htm
- CRTC — FAQ LCAP : https://crtc.gc.ca/fra/com500/faq500.htm
- ISDE — consentement : https://ised-isde.canada.ca/site/loi-canadienne-anti-pourriel/fr/obtenir-consentement-pour-envoyer-courriels
- CRTC — télémarketing B2B : https://crtc.gc.ca/fra/phone/telemarketing/biz.htm
- CRTC — règles : https://crtc.gc.ca/fra/phone/telemarketing/tobligations/regles-rules.htm
- Commission d'accès à l'information — Loi 25 : https://www.cai.gouv.qc.ca/protection-renseignements-personnels/sujets-et-domaines-dinteret/principaux-changements-loi-25

**Fin du cahier des charges. Priorité absolue : une application privée fonctionnelle et testable, avec données et preuves fiables, coût maîtrisé et prospection humaine conforme.**
