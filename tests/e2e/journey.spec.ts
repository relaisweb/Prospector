/**
 * Parcours E2E (données saisies pendant le test, base isolée) :
 * prospect manuel → validation → contact manuel → démo → proposition → gagné → KPI réel.
 */
import { expect, test, type Page } from "@playwright/test";

async function moveTo(page: Page, stage: string) {
  await page.getByRole("group", { name: "Changer d'étape" }).getByRole("button", { name: `→ ${stage}` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

test("parcours complet jusqu'à « Gagné » (desktop)", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Parcours complet exécuté sur desktop");
  const name = `Toitures E2E ${Date.now()}`;
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Tableau de bord/ })).toBeVisible();
  await expect(page.getByText("Aucune entreprise réelle")).toBeVisible();

  // Création manuelle.
  await page.getByRole("link", { name: "Prospects" }).first().click();
  await page.getByRole("button", { name: "Ajouter une entreprise" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("Nom légal").fill(name);
  await dlg.getByLabel("Municipalité").fill("Québec");
  await dlg.getByLabel("Métier").selectOption("couvreur");
  await dlg.getByRole("button", { name: "Créer" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();

  // Contact professionnel (numéro fictif 555-01xx).
  await page.getByRole("tab", { name: "Contacts et conformité" }).click();
  await page.getByLabel("Valeur", { exact: true }).fill("418 555-0142");
  await page.getByRole("button", { name: "Ajouter" }).click();
  await expect(page.getByText("418 555-0142")).toBeVisible();
  // Courriel interdit sans base documentée (AC11, côté interface).
  await expect(page.getByRole("button", { name: "Brouillon de courriel" })).toBeDisabled();

  // Recherche manuelle consignée puis validation humaine : aucun site.
  await page.getByRole("tab", { name: "Présence web" }).click();
  await expect(page.getByRole("link", { name: /DuckDuckGo/ }).first()).toHaveAttribute("rel", /noopener/);
  await page.getByLabel(/Constat de recherche/).fill("3 requêtes manuelles, aucun site officiel trouvé.");
  await page.getByRole("button", { name: "Consigner" }).click();
  await page.getByRole("tab", { name: "Synthèse" }).click();
  await page.getByRole("button", { name: "Corriger" }).click();
  const edit = page.getByRole("dialog");
  await edit.getByLabel("Motif de la correction (obligatoire)").fill("Validation après recherche manuelle");
  await edit.getByLabel("Statut", { exact: true }).selectOption("NO_SITE_FOUND");
  await edit.getByLabel("Je valide ce statut après vérification").check();
  await edit.getByLabel("Confiance", { exact: true }).selectOption("MEDIUM");
  await edit.getByLabel("Clientèle résidentielle").selectOption("true");
  await edit.getByLabel("Fiche vérifiée par moi").check();
  await edit.getByRole("button", { name: "Enregistrer la correction" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Aucun site identifié").first()).toBeVisible();

  // Opportunité et transitions contrôlées.
  await page.getByRole("tab", { name: "CRM" }).click();
  await page.getByRole("button", { name: "Créer une nouvelle opportunité" }).click();
  for (const s of ["Prêt", "Contacté", "Intéressé", "Démo planifiée", "Démo présentée"]) {
    const d = await moveTo(page, s);
    await d.getByRole("button", { name: "Confirmer" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByText(s, { exact: true }).first()).toBeVisible();
  }
  // Proposition.
  await page.getByLabel("Offre").selectOption({ label: "Essentiel" });
  await page.getByRole("button", { name: "Créer la proposition" }).click();
  await page.getByRole("button", { name: "Marquer envoyée" }).click();
  await expect(page.getByText("SENT", { exact: true })).toBeVisible();
  const q = await moveTo(page, "Soumission envoyée");
  await q.getByRole("button", { name: "Confirmer" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  // « Gagné » exige les champs requis : erreur explicite puis succès.
  const won = await moveTo(page, "Gagné");
  await won.getByRole("button", { name: "Confirmer" }).click();
  // Champ requis : le formulaire n'est pas soumis (la règle serveur est couverte par les tests d'intégration).
  await expect(won).toBeVisible();
  expect(await won.getByLabel("Offre").evaluate((e) => (e as unknown as HTMLSelectElement).validity.valueMissing)).toBe(true);
  await won.getByLabel("Offre").selectOption({ index: 1 });
  await won.getByLabel("Début de l'abonnement").fill(new Date().toISOString().slice(0, 10));
  await won.getByRole("button", { name: "Confirmer" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.getByText("Gagné").first()).toBeVisible();

  // KPI réels exacts (offre Essentiel : 1 500 $ + 129 $/mois).
  await page.getByRole("link", { name: "Tableau de bord" }).click();
  const revenue = page.getByRole("region", { name: "Revenus contractuels" });
  await expect(revenue).toContainText("Ponctuel signé ce mois1 500,00 $");
  await expect(revenue).toContainText("MRR actif129,00 $");
  await expect(revenue).toContainText("ARR (MRR × 12)1 548,00 $");
  await expect(page.getByRole("region", { name: "Funnel (opportunités par étape)" })).toContainText("Gagné1");
});

test("exclusion : bloque immédiatement les actions (desktop)", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "desktop");
  const name = `Exclusion E2E ${Date.now()}`;
  await page.goto("/prospects?new=1");
  await page.getByRole("dialog").getByLabel("Nom légal").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Créer" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await page.getByRole("tab", { name: "Contacts et conformité" }).click();
  await page.getByLabel("Motif").fill("Demande de ne plus être contacté");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Exclure" }).click();
  await expect(page.getByText("Exclusion globale active")).toBeVisible();
  await page.getByRole("tab", { name: "Synthèse" }).click();
  await expect(page.getByText("bloqué").first()).toBeVisible();
});

test("mobile : navigation, états vides et erreurs explicites", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "mobile");
  await page.goto("/");
  // La barre latérale est masquée ; le menu mobile est accessible.
  const menu = page.getByRole("button", { name: "Menu" });
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("navigation", { name: "Navigation mobile" }).getByRole("link", { name: "Ma journée" }).click();
  await expect(page.getByRole("heading", { name: "Ma journée" })).toBeVisible();
  await expect(page.getByText(/File du jour \(/)).toBeVisible();
  // État vide explicite (aucun import dans la base E2E).
  await page.goto("/imports");
  await expect(page.getByText("Aucun import.")).toBeVisible();
  // Pas de défilement horizontal de la page.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  // Bascule démo visible et distincte.
  await page.getByText("Démo", { exact: true }).click();
  await expect(page.getByText(/données fictives de démonstration/)).toBeVisible();
  // Fiche inexistante : erreur explicite.
  await page.goto("/prospects/cmp_inexistant");
  await expect(page.getByRole("alert")).toContainText(/introuvable/i);
  await page.goto("/route-inconnue");
  await expect(page.getByRole("heading", { name: "Page introuvable" })).toBeVisible();
});

test("clavier : lien d'évitement et focus visible", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "desktop");
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Aller au contenu" });
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#contenu")).toBeFocused();
  // Le Kanban propose une alternative au glisser-déposer : sélecteur « Déplacer vers… ».
  await page.goto("/pipeline");
  await expect(page.getByRole("heading", { name: "Pipeline" })).toBeVisible();
});
