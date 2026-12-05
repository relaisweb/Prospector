# Règles de score

Implémentation : `packages/shared/src/scoring/priority.ts` (priorité) et `scoring/match.ts` (correspondance).
Pondérations : `settings.scoringWeights` (versionnées ; modifier → nouvelle version → recalcul explicite par
`POST /companies/:id/recalculate` ou en lot). Chaque calcul est historisé dans `score_history` avec le détail de chaque point.

## Score de priorité (0–100, déterministe, version 1)

| Composante | Règle | Points |
|---|---|---|
| **Besoin web** (max 50) | `NO_SITE_FOUND` **validé** | 50 |
| | `SOCIAL_ONLY` **validé** | 45 |
| | Site officiel validé **avec audit** : HTTPS absent confirmé | 10 |
| | viewport absent constaté | 8 |
| | appel à l'action absent constaté | 10 |
| | formulaire / chemin de soumission absent constaté | 10 |
| | informations services/contact manquantes constatées | 7 |
| | défaut important confirmé manuellement | 5 |
| | Inconnu, erreur, inaccessible, ambigu, non validé | 0 (provisoire, revue) |
| **Adéquation** (max 25) | métier dans la cible configurée | 15 |
| | zone cible | 5 |
| | clientèle résidentielle confirmée par preuve | 5 |
| **Activité** (max 15) | licence active au dernier instantané | 5 |
| | réalisation récente (≤ 12 mois) confirmée | 5 |
| | activité commerciale récente confirmée | 5 |
| **Joignabilité** (max 10) | téléphone professionnel confirmé | 7 |
| | canal professionnel supplémentaire confirmé | 3 |

- Seuls les contrôles d'audit en `FAIL` ajoutent des points ; `UNKNOWN` = 0, jamais une pénalité.
- Pas de cumul `NO_SITE_FOUND` + audit.
- Une donnée inconnue (`NULL`) vaut 0 et est comptée comme non couverte dans la **couverture des preuves** (%).
- Score **provisoire** si le besoin web n'est pas documenté ; un score provisoire n'entre jamais dans la file « À contacter ».
- Priorités : A 80–100, B 60–79, C 40–59, D 0–39. Le score est un ordre de travail, pas une probabilité de vente.
- Les exclusions ne modifient pas le score ; elles bloquent le contact et la file.
- Le métier est déduit des sous-catégories RBQ **seulement** via `settings.categoryTradeMapping` (vide par défaut : la
  nomenclature officielle doit être vérifiée et saisie) ou par saisie manuelle.

**Exemple du cahier (AC08)** : aucun site identifié validé 50 + métier 15 + zone 5 + licence 5 + réalisation 5 +
téléphone 7 = **87 (A)**. Testé en unitaire et de bout en bout dans l'API.

## File « À contacter » (Ma journée)

Admissible si : prospect vérifié humainement, licence non signalée douteuse, score non provisoire, aucune revue ouverte
(conflit d'identifiant, homonyme, doublon), canal autorisé (téléphone professionnel vérifié ou courriel admissible),
aucune exclusion, pas d'opportunité gagnée/perdue sans réouverture. Taille par défaut 10 (`settings.daily.size`).

## Correspondance entreprise ↔ site (0–100, indicatif)

| Signal | Points |
|---|---|
| Nom exact ou variante connue | 40 |
| Ville/région cohérente | 20 |
| Numéro RBQ ou NEQ exact | 35 |
| Téléphone professionnel confirmé | 25 |
| Métier cohérent | 10 |
| Identifiant contradictoire | −60 et revue obligatoire |

Plafonné à 100. Jamais accepté sur le nom seul. ≥ 80 avec au moins deux signaux indépendants et aucun conflit : candidat
fort (toujours validé par une personne) ; 50–79 ou doute : revue ; < 50 : rejet. Annuaires et plateformes tierces
refusés comme domaine officiel ; réseaux sociaux → `SOCIAL_ONLY` seulement après vérification.
