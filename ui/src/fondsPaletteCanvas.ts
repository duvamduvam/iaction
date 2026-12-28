/*
 * T-237 §9.2 — extraction de la palette d'une image : la couche canvas.
 *
 * Fine par construction : charger, réduire à 64 px, lire les pixels, puis
 * `quantifier` (fondsPalette.ts) fait le travail. Rien ici ne se teste sans
 * navigateur ; ce qui se décide est dans la feuille pure.
 *
 * ── Pourquoi on ne charge pas l'URL d'affichage ─────────────────────────
 * `Special:FilePath` redirige (302 puis 301) vers upload.wikimedia.org, et les
 * réponses de redirection de Commons ne portent pas d'en-tête CORS : une image
 * `crossOrigin="anonymous"` chargée par ce chemin serait refusée. On demande
 * donc à l'API de Commons (`origin=*`) l'URL directe d'une miniature de 250 px,
 * servie par upload.wikimedia.org ou thumb.wikimedia.org avec `Access-Control-Allow-Origin: *`.
 * Si le navigateur contamine malgré tout le canvas, l'œuvre garde le thème
 * d'origine et l'erreur est rendue à l'appelant (qui la journalise).
 */
import { COMMONS_API, HOTES, nomFichierCommons, type Fetcher } from "./fondsCatalogue";
import { quantifier, type Palette } from "./fondsPalette";

const COTE_MAX = 64;
const LARGEUR_MINIATURE = 250; // largeur « standard » de Commons : les autres peuvent être refusées
const DELAI_IMAGE_MS = 30_000;

/** URL de miniature dans la réponse de l'API Commons, seulement si elle est sur upload.wikimedia.org ou thumb.wikimedia.org
 * (depuis fin 2026, `imageinfo` renvoie le second ; les paramètres `utm_*` sont inoffensifs). */
export function urlMiniature(json: unknown): string | null {
  const pages = (json as { query?: { pages?: Record<string, { imageinfo?: { thumburl?: unknown }[] }> } } | null)?.query?.pages;
  for (const p of Object.values(pages ?? {})) {
    const u = p.imageinfo?.[0]?.thumburl;
    if (typeof u !== "string") continue;
    try {
      const url = new URL(u);
      if (url.protocol === "https:" && (url.hostname === HOTES.upload || url.hostname === HOTES.miniatures)) return u;
    } catch {
      /* URL illisible : on passe à la page suivante */
    }
  }
  return null;
}

function chargerImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const minuteur = window.setTimeout(() => reject(new Error("délai dépassé au chargement de la miniature")), DELAI_IMAGE_MS);
    img.crossOrigin = "anonymous";
    img.onload = () => {
      window.clearTimeout(minuteur);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(minuteur);
      reject(new Error("miniature non chargée (réseau ou CORS)"));
    };
    img.src = url;
  });
}

/** Petite version d'une image Civitai, servie directement avec CORS ; `null` pour une autre source. */
export function miniatureCivitai(imageUrl: string): string | null {
  return new URL(imageUrl).hostname === HOTES.civitaiImages ? imageUrl.replace("/width=1920/", `/width=${LARGEUR_MINIATURE}/`) : null;
}

/** URL directe de la miniature d'un fichier Commons, demandée à son API. */
async function miniatureCommons(imageUrl: string, fetcher: Fetcher): Promise<string> {
  const nom = nomFichierCommons(imageUrl);
  if (!nom) throw new Error("nom de fichier Commons introuvable dans l'URL de l'image");
  const api =
    `${COMMONS_API}?action=query&prop=imageinfo&iiprop=url&iiurlwidth=${LARGEUR_MINIATURE}` +
    `&format=json&origin=*&titles=${encodeURIComponent(`File:${nom}`)}`;
  const rep = await fetcher(api);
  if (!rep.ok) throw new Error(`HTTP ${rep.status} sur l'API Commons`);
  const miniature = urlMiniature(await rep.json());
  if (!miniature) throw new Error("miniature absente de la réponse de Commons");
  return miniature;
}

/** Palette de l'œuvre dont l'image d'affichage est `imageUrl`. Lève si elle ne peut pas être extraite. */
export async function extrairePalette(imageUrl: string, fetcher: Fetcher = (u) => fetch(u)): Promise<Palette> {
  const miniature = miniatureCivitai(imageUrl) ?? (await miniatureCommons(imageUrl, fetcher));
  const img = await chargerImage(miniature);
  const echelle = Math.min(1, COTE_MAX / Math.max(img.naturalWidth, img.naturalHeight, 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * echelle));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * echelle));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("contexte canvas indisponible");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  let donnees: ImageData;
  try {
    donnees = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch (err) {
    throw new Error(`canvas contaminé, pixels illisibles (${err instanceof Error ? err.name : "erreur"})`);
  }
  const palette = quantifier(donnees.data);
  if (palette.length === 0) throw new Error("image sans pixel opaque");
  return palette;
}
