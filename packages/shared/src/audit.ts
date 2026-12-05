/**
 * Analyse HTML légère (méthode http-html-v1, §4.1).
 * Le HTML est traité uniquement comme données : aucun script n'est exécuté,
 * aucune instruction du contenu n'est suivie, aucun formulaire n'est soumis.
 * Une page dépendante de JavaScript produit des champs UNKNOWN, jamais des absences.
 * Aucun score Lighthouse / Core Web Vitals n'est produit.
 */
import type { CheckResult, Confidence } from "./constants.js";
import type { AuditSignals } from "./scoring/priority.js";

export const AUDIT_METHOD = "http-html-v1";
export const AUDIT_VERSION = 1;
export const AUDIT_USER_AGENT = "RelaisWebAuditBot/1.0 (+audit leger; contact via site Relais Web)";
export const AUDIT_LIMITS = { maxPages: 3, maxBytes: 1024 * 1024, timeoutMs: 10_000, maxRedirects: 3 } as const;

export interface PageFacts {
  url: string;
  title: string | null;
  metaDescription: string | null;
  hasViewport: boolean;
  h1: string[];
  lang: string | null;
  links: { href: string; text: string }[];
  telLinks: string[];
  mailtoLinks: string[];
  formCount: number;
  formWithFieldsCount: number;
  embeddedFormHint: boolean;
  jsonLdTypes: string[];
  textLength: number;
  scriptCount: number;
  likelyDynamic: boolean;
  ctaTexts: string[];
  servicesHint: boolean;
  zoneHint: boolean;
  galleryHint: boolean;
}

const decodeEntities = (s: string) =>
  s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)));

const clean = (s: string) => decodeEntities(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

function attr(tag: string, name: string): string | null {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = re.exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "") : null;
}

const CTA_RE =
  /(soumission|estimation|estim[ée] gratuit|devis|demande[rz]? (de |un )?prix|obtenir (un|votre) prix|contactez|nous joindre|joignez|appelez|prendre rendez-vous|get a (free )?quote|free (estimate|quote)|request a quote|contact us|call (us|now)|book (now|a call)|demander)/i;
const SERVICES_RE = /(nos services|services|expertises?|sp[ée]cialit[ée]s|what we do|our services)/i;
const ZONE_RE = /(zones? desservies?|secteurs? desservis?|r[ée]gions? desservies?|service areas?|nous desservons|territoire)/i;
const GALLERY_RE = /(r[ée]alisations?|galerie|portfolio|nos projets|projets r[ée]alis[ée]s|gallery|our (work|projects)|avant[- ]apr[eè]s)/i;
const CONTACT_LINK_RE = /(contact|nous joindre|joindre|soumission|estimation|devis|quote)/i;
const EMBED_FORM_RE = /(jotform|typeform|docs\.google\.com\/forms|forms\.gle|hsforms|hubspot|formstack|wufoo|cognitoforms|formsite|calendly|wpforms|gravityforms|contact-form-7|elementor-form)/i;
const LOCAL_BUSINESS_TYPES = /^(LocalBusiness|HomeAndConstructionBusiness|GeneralContractor|RoofingContractor|Electrician|Plumber|HVACBusiness|HousePainter|Locksmith|MovingCompany|ProfessionalService|Organization|Corporation)$/;

export function analyzeHtml(html: string, pageUrl: string): PageFacts {
  const src = html.slice(0, AUDIT_LIMITS.maxBytes).replace(/<!--[\s\S]*?-->/g, " ");
  const base = new URL(pageUrl);

  const jsonLdTypes: string[] = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let scriptCount = 0;
  for (const m of src.matchAll(scriptRe)) {
    scriptCount += 1;
    const type = attr(m[1] ?? "", "type");
    if (type && /ld\+json/i.test(type)) {
      try {
        const collect = (node: unknown): void => {
          if (Array.isArray(node)) return node.forEach(collect);
          if (node && typeof node === "object") {
            const o = node as Record<string, unknown>;
            const t = o["@type"];
            if (typeof t === "string") jsonLdTypes.push(t);
            else if (Array.isArray(t)) t.filter((x): x is string => typeof x === "string").forEach((x) => jsonLdTypes.push(x));
            if (o["@graph"]) collect(o["@graph"]);
          }
        };
        collect(JSON.parse((m[2] ?? "").slice(0, 100_000)));
      } catch {
        /* JSON-LD invalide : ignoré, pas de constat. */
      }
    }
  }
  const noScript = src.replace(scriptRe, " ").replace(/<style\b[\s\S]*?<\/style\s*>/gi, " ").replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, " ");
  const bodyMatch = /<body\b[^>]*>([\s\S]*)<\/body\s*>/i.exec(noScript);
  const bodyText = clean(bodyMatch ? bodyMatch[1]! : noScript);

  const titleM = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(noScript);
  const title = titleM ? clean(titleM[1]!) || null : null;

  let metaDescription: string | null = null;
  let hasViewport = false;
  for (const m of noScript.matchAll(/<meta\b[^>]*>/gi)) {
    const name = (attr(m[0], "name") ?? attr(m[0], "property") ?? "").toLowerCase();
    if (name === "viewport" && (attr(m[0], "content") ?? "").trim()) hasViewport = true;
    if ((name === "description" || name === "og:description") && !metaDescription) {
      const c = (attr(m[0], "content") ?? "").trim();
      if (c) metaDescription = c.slice(0, 300);
    }
  }
  const h1 = [...noScript.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1\s*>/gi)].map((m) => clean(m[1]!)).filter(Boolean).slice(0, 5);
  const htmlTag = /<html\b[^>]*>/i.exec(noScript);
  const lang = htmlTag ? attr(htmlTag[0], "lang") : null;

  const links: { href: string; text: string }[] = [];
  const telLinks: string[] = [];
  const mailtoLinks: string[] = [];
  const ctaTexts: string[] = [];
  for (const m of noScript.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = attr(` ${m[1] ?? ""}`, "href");
    const text = clean(m[2] ?? "") || (attr(` ${m[1] ?? ""}`, "aria-label") ?? "") || (attr(` ${m[1] ?? ""}`, "title") ?? "");
    if (!href) continue;
    if (/^tel:/i.test(href)) telLinks.push(href.slice(4).trim());
    else if (/^mailto:/i.test(href)) mailtoLinks.push(href.slice(7).split("?")[0]!.trim());
    else {
      try {
        const abs = new URL(href, base);
        if (abs.protocol === "http:" || abs.protocol === "https:") links.push({ href: abs.toString(), text: text.slice(0, 120) });
      } catch {
        /* lien invalide ignoré */
      }
    }
    if (CTA_RE.test(text)) ctaTexts.push(text.slice(0, 80));
  }
  for (const m of noScript.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button\s*>/gi)) {
    const t = clean(m[1] ?? "");
    if (CTA_RE.test(t)) ctaTexts.push(t.slice(0, 80));
  }

  const forms = [...noScript.matchAll(/<form\b[\s\S]*?<\/form\s*>/gi)];
  const formWithFieldsCount = forms.filter((f) => /<(input|textarea|select)\b/i.test(f[0]) && !/type\s*=\s*["']?search/i.test(f[0])).length;
  const iframes = [...noScript.matchAll(/<iframe\b[^>]*>/gi)].map((m) => attr(m[0], "src") ?? "");
  const embeddedFormHint = iframes.some((s) => EMBED_FORM_RE.test(s)) || EMBED_FORM_RE.test(noScript.slice(0, 200_000));

  const headingsAndLinks = [
    ...links.map((l) => `${l.text} ${l.href}`),
    ...[...noScript.matchAll(/<h[1-4]\b[^>]*>([\s\S]*?)<\/h[1-4]\s*>/gi)].map((m) => clean(m[1]!)),
  ].join(" \n ");

  const appShell = /<div[^>]+id\s*=\s*["']?(root|app|__next|__nuxt)["']?[^>]*>\s*<\/div>/i.test(noScript);
  const likelyDynamic = (bodyText.length < 200 && scriptCount > 0) || (appShell && bodyText.length < 500);

  return {
    url: pageUrl,
    title,
    metaDescription,
    hasViewport,
    h1,
    lang: lang ? lang.slice(0, 20) : null,
    links: links.slice(0, 300),
    telLinks: [...new Set(telLinks)].slice(0, 10),
    mailtoLinks: [...new Set(mailtoLinks)].slice(0, 10),
    formCount: forms.length,
    formWithFieldsCount,
    embeddedFormHint,
    jsonLdTypes: [...new Set(jsonLdTypes)].slice(0, 20),
    textLength: bodyText.length,
    scriptCount,
    likelyDynamic,
    ctaTexts: [...new Set(ctaTexts)].slice(0, 10),
    servicesHint: SERVICES_RE.test(headingsAndLinks),
    zoneHint: ZONE_RE.test(headingsAndLinks) || ZONE_RE.test(bodyText.slice(0, 50_000)),
    galleryHint: GALLERY_RE.test(headingsAndLinks),
  };
}

/** Sélectionne au plus 2 pages internes pertinentes (contact puis services). */
export function pickInternalPages(home: PageFacts, max = AUDIT_LIMITS.maxPages - 1): string[] {
  const host = new URL(home.url).hostname.replace(/^www\./, "");
  const internal = home.links.filter((l) => {
    try {
      const u = new URL(l.href);
      return u.hostname.replace(/^www\./, "") === host && !/\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?)$/i.test(u.pathname);
    } catch {
      return false;
    }
  });
  const pick = (re: RegExp) => internal.find((l) => re.test(l.text) || re.test(new URL(l.href).pathname));
  const out: string[] = [];
  const contact = pick(CONTACT_LINK_RE);
  if (contact) out.push(contact.href.split("#")[0]!);
  const services = pick(SERVICES_RE);
  if (services && !out.includes(services.href.split("#")[0]!)) out.push(services.href.split("#")[0]!);
  const homeNorm = home.url.split("#")[0]!.replace(/\/$/, "");
  return out.filter((u) => u.replace(/\/$/, "") !== homeNorm).slice(0, max);
}

export interface AuditCheck {
  code: string;
  label: string;
  result: CheckResult;
  reason: string;
  evidenceUrl: string | null;
  value?: string | number | boolean | null;
  confidence: Confidence;
}

export interface HttpOutcome {
  /** URL finale après redirections validées. */
  finalUrl: string | null;
  status: number | null;
  httpsAttempted: boolean;
  httpsWorked: boolean;
  /** Erreur technique (timeout, refus, robots, 403/429) : jamais une pénalité commerciale. */
  technicalError: string | null;
  responseMs: number | null;
}

export function evaluateChecks(http: HttpOutcome, pages: PageFacts[]): AuditCheck[] {
  const checks: AuditCheck[] = [];
  const home = pages[0];
  const ev = home?.url ?? http.finalUrl;
  const dyn = pages.length > 0 && pages.every((p) => p.likelyDynamic);
  const anyPage = (f: (p: PageFacts) => boolean) => pages.some(f);
  const tri = (
    code: string,
    label: string,
    present: boolean,
    passReason: string,
    failReason: string,
    opts: { dynamicUnknown?: boolean; confidence?: Confidence; value?: AuditCheck["value"] } = {},
  ): AuditCheck => {
    if (!home) return { code, label, result: "UNKNOWN", reason: "Page non récupérée.", evidenceUrl: http.finalUrl, confidence: "LOW" };
    if (present) return { code, label, result: "PASS", reason: passReason, evidenceUrl: ev, confidence: opts.confidence ?? "HIGH", value: opts.value };
    if (dyn && opts.dynamicUnknown !== false)
      return { code, label, result: "UNKNOWN", reason: "Page dynamique (JavaScript) ; vérification manuelle nécessaire.", evidenceUrl: ev, confidence: "LOW" };
    return { code, label, result: "FAIL", reason: failReason, evidenceUrl: ev, confidence: opts.confidence ?? "MEDIUM", value: opts.value };
  };

  // Accessibilité HTTP
  if (http.technicalError || http.status == null) {
    checks.push({ code: "http_reachable", label: "Accessibilité HTTP", result: "UNKNOWN", reason: `Erreur technique : ${http.technicalError ?? "aucune réponse"}. Ce n'est pas un constat d'absence.`, evidenceUrl: http.finalUrl, confidence: "LOW" });
  } else if (http.status >= 200 && http.status < 300) {
    checks.push({ code: "http_reachable", label: "Accessibilité HTTP", result: "PASS", reason: `Réponse HTTP ${http.status}.`, evidenceUrl: http.finalUrl, confidence: "HIGH", value: http.status });
  } else {
    checks.push({ code: "http_reachable", label: "Accessibilité HTTP", result: "FAIL", reason: `Réponse HTTP ${http.status}.`, evidenceUrl: http.finalUrl, confidence: "MEDIUM", value: http.status });
  }

  // HTTPS final
  if (!http.httpsAttempted) {
    checks.push({ code: "https", label: "HTTPS final", result: "UNKNOWN", reason: "HTTPS non testé.", evidenceUrl: http.finalUrl, confidence: "LOW" });
  } else if (http.finalUrl?.startsWith("https://") && http.httpsWorked) {
    checks.push({ code: "https", label: "HTTPS final", result: "PASS", reason: "La page finale est servie en HTTPS.", evidenceUrl: http.finalUrl, confidence: "HIGH" });
  } else if (http.finalUrl?.startsWith("http://") && http.status != null && http.status < 400) {
    checks.push({ code: "https", label: "HTTPS final", result: "FAIL", reason: "HTTPS indisponible ; site servi en HTTP sans redirection.", evidenceUrl: http.finalUrl, confidence: "HIGH" });
  } else {
    checks.push({ code: "https", label: "HTTPS final", result: "UNKNOWN", reason: "Résultat HTTPS indéterminé (erreur technique).", evidenceUrl: http.finalUrl, confidence: "LOW" });
  }

  checks.push(tri("viewport", "Balise viewport (indicateur seulement)", anyPage((p) => p.hasViewport), "Balise viewport présente (n'est pas une preuve d'adaptation mobile).", "Aucune balise viewport dans le HTML reçu."));
  checks.push(tri("title", "Titre de page", !!home?.title, `Titre : « ${home?.title ?? ""} »`, "Aucune balise <title> non vide.", { value: home?.title ?? null }));
  checks.push(tri("meta_description", "Meta description", !!home?.metaDescription, "Meta description présente.", "Aucune meta description."));
  checks.push(tri("h1", "Titre H1", anyPage((p) => p.h1.length > 0), "Au moins un H1 présent.", "Aucun H1 trouvé dans le HTML reçu."));
  checks.push(tri("tel_link", "Lien téléphone (tel:)", anyPage((p) => p.telLinks.length > 0), "Lien tel: présent.", "Aucun lien tel: trouvé."));
  const contactPresent = anyPage((p) => p.telLinks.length > 0 || p.mailtoLinks.length > 0) || pages.length > 1 || anyPage((p) => p.links.some((l) => CONTACT_LINK_RE.test(l.text)));
  checks.push(tri("contact_info", "Contact identifiable", contactPresent, "Chemin de contact identifiable.", "Aucun chemin de contact identifiable."));
  checks.push(tri("cta", "Appel à l'action soumission", anyPage((p) => p.ctaTexts.length > 0), `CTA détecté : ${pages.flatMap((p) => p.ctaTexts).slice(0, 2).join(" ; ")}`, "Aucun appel à l'action de soumission détecté (heuristique FR/EN)."));

  // Formulaire : une intégration tierce (iframe) rend le résultat inconnu plutôt qu'absent.
  const formPresent = anyPage((p) => p.formWithFieldsCount > 0);
  if (!formPresent && anyPage((p) => p.embeddedFormHint)) {
    checks.push({ code: "form", label: "Formulaire visible dans le HTML", result: "UNKNOWN", reason: "Formulaire intégré par un service tiers probable ; vérification manuelle.", evidenceUrl: ev ?? null, confidence: "LOW" });
  } else {
    checks.push(tri("form", "Formulaire visible dans le HTML", formPresent, "Formulaire présent (pas une preuve qu'il fonctionne).", pages.length > 1 ? "Aucun formulaire dans les pages examinées." : "Aucun formulaire sur l'accueil ; page contact non trouvée.", { confidence: pages.length > 1 ? "MEDIUM" : "LOW" }));
  }
  const services = tri("services_pages", "Pages services / zone", anyPage((p) => p.servicesHint || p.zoneHint), "Informations de services/zone détectées.", "Aucune information de services ou de zone détectée.");
  checks.push(services);
  const contact = checks.find((c) => c.code === "contact_info")!;
  const combined: CheckResult =
    services.result === "FAIL" || contact.result === "FAIL" ? "FAIL" : services.result === "UNKNOWN" || contact.result === "UNKNOWN" ? "UNKNOWN" : "PASS";
  checks.push({ code: "services_contact_info", label: "Informations services/contact", result: combined, reason: combined === "FAIL" ? "Information de services ou de contact manquante." : combined === "PASS" ? "Services et contact présents." : "Indéterminé.", evidenceUrl: ev ?? null, confidence: combined === "UNKNOWN" ? "LOW" : "MEDIUM" });
  checks.push(tri("gallery", "Galerie / réalisations", anyPage((p) => p.galleryHint), "Section réalisations/galerie détectée.", "Aucune galerie ou section réalisations détectée.", { confidence: "LOW" }));
  const ldTypes = pages.flatMap((p) => p.jsonLdTypes);
  checks.push(tri("structured_data", "Données structurées pertinentes", ldTypes.some((t) => LOCAL_BUSINESS_TYPES.test(t)), `Types : ${ldTypes.join(", ")}`, ldTypes.length ? `Types non pertinents : ${ldTypes.join(", ")}` : "Aucune donnée structurée JSON-LD."));
  checks.push(tri("lang", "Langue déclarée", !!home?.lang, `lang="${home?.lang ?? ""}"`, "Attribut lang absent.", { value: home?.lang ?? null }));
  checks.push({ code: "response_time", label: "Temps de réponse observé", result: "NOT_APPLICABLE", reason: "Mesure informative d'une requête ; ce n'est pas un indicateur Core Web Vitals.", evidenceUrl: http.finalUrl, value: http.responseMs, confidence: "LOW" });
  checks.push({ code: "broken_links", label: "Liens cassés", result: "NOT_APPLICABLE", reason: "Contrôle désactivé au MVP.", evidenceUrl: null, confidence: "LOW" });
  return checks;
}

export function signalsFromChecks(checks: { code: string; result: CheckResult }[]): AuditSignals {
  const get = (c: string) => checks.find((x) => x.code === c)?.result;
  return { https: get("https"), viewport: get("viewport"), cta: get("cta"), form: get("form"), servicesContactInfo: get("services_contact_info") };
}
