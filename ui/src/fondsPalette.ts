/*
 * T-237 §9.2 — couleurs accordées à l'œuvre : la logique pure.
 *
 * Quantification d'une image en 5 couleurs dominantes (médiane de coupe),
 * conversions HSL, contraste WCAG, et correspondance palette → variables du
 * thème (theme.css). Aucun DOM, aucun réseau : l'extraction par canvas vit à
 * côté (fondsPaletteCanvas.ts), l'écriture sur `:root` aussi (fondsThemeDom.ts).
 *
 * ── Ce que ce fichier garantit (critères 8 et 9) ────────────────────────
 * - Tout accent produit a un contraste ≥ 4,5:1 sur `--bg-1` ; `--text-0` ≥ 7:1
 *   sur CHACUN des quatre fonds. Un accent qu'on ne sait pas amener à 4,5:1
 *   reprend sa valeur d'origine.
 * - Les fonds restent très sombres : seule la TEINTE vient de l'œuvre ;
 *   luminosité et saturation sont celles du thème d'origine.
 * - Aucune variable `--status-*` (ni les halos `--glow-ok/warn/error`, qui en
 *   dérivent) n'est jamais produite : ok / attention / erreur ne dépendent pas
 *   de l'œuvre.
 */

export interface CouleurPoids {
  /** `#rrggbb`. */
  hex: string;
  /** Part des pixels, dans ]0, 1] ; la somme d'une palette vaut 1. */
  poids: number;
}

export type Palette = CouleurPoids[];
type Rgb = [number, number, number];
export interface Hsl {
  h: number; // [0, 360)
  s: number; // [0, 1]
  l: number; // [0, 1]
}

export const NB_COULEURS = 5;
export const SATURATION_MIN_ACCENT = 0.25;
export const CONTRASTE_ACCENT = 4.5;
export const CONTRASTE_TEXTE = 7;
/** Au-dessous, une couleur est un gris : sa teinte ne dit rien, le fond garde sa teinte d'origine. */
const SATURATION_TEINTE_MIN = 0.12;
/** 0,09 et non 0,10 : l'arrondi à 8 bits par canal peut remonter la saturation d'un point. */
const SATURATION_TEXTE_MAX = 0.09;

/* ───────────── Conversions ───────────── */

export function hexVersRgb(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbVersHex([r, g, b]: Rgb): string {
  const c = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

export function rgbVersHsl([r, g, b]: Rgb): Hsl {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

export function hslVersRgb({ h, s, l }: Hsl): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export const hslVersHex = (hsl: Hsl): string => rgbVersHex(hslVersRgb(hsl));
export const hexVersHsl = (hex: string): Hsl => rgbVersHsl(hexVersRgb(hex));

/* ───────────── Contraste WCAG ───────────── */

export function luminance(hex: string): number {
  const [r, g, b] = hexVersRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contraste(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/* ───────────── Quantification (médiane de coupe) ───────────── */

/** Boîte de pixels ; le canal le plus étendu décide de la coupe. */
function etendue(px: Rgb[]): { canal: 0 | 1 | 2; ecart: number } {
  let meilleur: { canal: 0 | 1 | 2; ecart: number } = { canal: 0, ecart: -1 };
  for (const canal of [0, 1, 2] as const) {
    let mn = 255;
    let mx = 0;
    for (const p of px) {
      if (p[canal] < mn) mn = p[canal];
      if (p[canal] > mx) mx = p[canal];
    }
    if (mx - mn > meilleur.ecart) meilleur = { canal, ecart: mx - mn };
  }
  return meilleur;
}

/**
 * Extrait `n` couleurs dominantes d'un tampon RGBA (celui d'`ImageData`). Les
 * pixels à moitié transparents ou plus sont ignorés. Tri par poids décroissant.
 */
export function quantifier(rgba: ArrayLike<number>, n = NB_COULEURS): Palette {
  const pixels: Rgb[] = [];
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] >= 128) pixels.push([rgba[i], rgba[i + 1], rgba[i + 2]]);
  }
  if (pixels.length === 0) return [];
  const boites: Rgb[][] = [pixels];
  while (boites.length < n) {
    // La boîte la plus « grosse » : étendue × effectif.
    let iMax = -1;
    let score = 0;
    boites.forEach((b, i) => {
      const s = b.length > 1 ? etendue(b).ecart * b.length : 0;
      if (s > score) {
        score = s;
        iMax = i;
      }
    });
    if (iMax < 0) break; // plus rien de divisible : image presque unie
    const boite = boites[iMax];
    const { canal } = etendue(boite);
    const tri = [...boite].sort((a, b) => a[canal] - b[canal]);
    // Coupe à la frontière de valeur la plus proche du milieu : couper au milieu d'un aplat
    // mélangerait deux couleurs distinctes dans la même boîte.
    const milieu = Math.floor(tri.length / 2);
    let coupe = -1;
    for (let d = 0; d < tri.length && coupe < 0; d++) {
      for (const i of [milieu - d, milieu + d]) {
        if (i > 0 && i < tri.length && tri[i - 1][canal] !== tri[i][canal]) {
          coupe = i;
          break;
        }
      }
    }
    boites.splice(iMax, 1, tri.slice(0, coupe), tri.slice(coupe));
  }
  return boites
    .filter((b) => b.length > 0)
    .map((b) => {
      const somme = b.reduce<Rgb>((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]);
      return { hex: rgbVersHex([somme[0] / b.length, somme[1] / b.length, somme[2] / b.length]), poids: b.length / pixels.length };
    })
    .sort((a, b) => b.poids - a.poids);
}

/* ───────────── Palette → variables du thème ───────────── */

/** Valeurs d'origine de theme.css (un test vérifie qu'elles n'ont pas dérivé). */
export const THEME_ORIGINE = {
  "--bg-0": "#0d0a1f",
  "--bg-1": "#150f2b",
  "--bg-2": "#1e163e",
  "--bg-inset": "#0b081a",
  "--neon-cyan": "#00e5ff",
  "--neon-magenta": "#ff2e97",
  "--neon-violet": "#a855f7",
  "--border-0": "#2a2050",
  "--border-1": "#3a2d68",
  "--text-0": "#e6ecf5",
  "--text-1": "#9a93b8",
  "--text-2": "#6c6493",
} as const;

const FONDS = ["--bg-0", "--bg-1", "--bg-2", "--bg-inset"] as const;
const ACCENTS = [
  { nom: "cyan", variable: "--neon-cyan" },
  { nom: "magenta", variable: "--neon-magenta" },
  { nom: "violet", variable: "--neon-violet" },
] as const;

/** Teinte de la couleur dominante (la plus lourde qui ne soit pas un gris), ou `null`. */
export function teinteDominante(palette: Palette): number | null {
  for (const c of [...palette].sort((a, b) => b.poids - a.poids)) {
    const hsl = hexVersHsl(c.hex);
    if (hsl.s >= SATURATION_TEINTE_MIN && hsl.l > 0.05 && hsl.l < 0.95) return hsl.h;
  }
  return null;
}

/** Remonte la luminosité de `couleur` jusqu'au contraste voulu contre tous les `fonds`, ou `null`. */
function eclaircirJusqua(couleur: Hsl, fonds: readonly string[], minimum: number): string | null {
  for (let l = Math.max(couleur.l, 0.5); l <= 0.98; l += 0.01) {
    const hex = hslVersHex({ ...couleur, l });
    if (fonds.every((f) => contraste(hex, f) >= minimum)) return hex;
  }
  return null;
}

/** Jusqu'à trois accents : les couleurs les plus saturées de la palette, saturation ≥ 0,25. */
function accentsDeLaPalette(palette: Palette): Hsl[] {
  return palette
    .map((c) => hexVersHsl(c.hex))
    .filter((h) => h.s >= SATURATION_MIN_ACCENT)
    .sort((a, b) => b.s - a.s)
    .slice(0, ACCENTS.length);
}

/**
 * Variables de thème pour une palette. Une palette vide (ou terne) donne des
 * fonds d'origine et des accents d'origine : le résultat est alors équivalent
 * au thème de départ, jamais pire.
 */
export function variablesPourPalette(palette: Palette): Record<string, string> {
  const vars: Record<string, string> = {};
  const teinte = teinteDominante(palette);

  const teinter = (variable: keyof typeof THEME_ORIGINE, saturationMax = 1): Hsl => {
    const o = hexVersHsl(THEME_ORIGINE[variable]);
    return { h: teinte ?? o.h, s: Math.min(o.s, saturationMax), l: o.l };
  };

  // Fonds et bordures : teinte de l'œuvre, luminosité et saturation d'origine.
  for (const v of FONDS) vars[v] = hslVersHex(teinter(v));
  vars["--border-0"] = hslVersHex(teinter("--border-0"));
  vars["--border-1"] = hslVersHex(teinter("--border-1"));

  // Accents : contraste ≥ 4,5:1 sur --bg-1.
  const candidats = accentsDeLaPalette(palette);
  ACCENTS.forEach(({ nom, variable }, i) => {
    const origine = THEME_ORIGINE[variable];
    const ajuste = candidats[i] ? eclaircirJusqua(candidats[i], [vars["--bg-1"]], CONTRASTE_ACCENT) : null;
    const hex = ajuste ?? origine;
    vars[variable] = hex;
    vars[`${variable}-dim`] = `${hex}66`;
    vars[`--border-${nom}`] = `${hex}40`;
  });
  vars["--gradient-neon"] = `linear-gradient(90deg, ${vars["--neon-magenta"]}, ${vars["--neon-violet"]}, ${vars["--neon-cyan"]})`;

  // Textes : luminosité d'origine, teinte légère (≤ 10 % de saturation). --text-0 ≥ 7:1 partout.
  const fonds = FONDS.map((v) => vars[v]);
  const t0 = teinter("--text-0", SATURATION_TEXTE_MAX);
  const texte0 = hslVersHex(t0);
  vars["--text-0"] =
    contrasteMin(texte0, fonds) >= CONTRASTE_TEXTE ? texte0 : (eclaircirJusqua(t0, fonds, CONTRASTE_TEXTE) ?? THEME_ORIGINE["--text-0"]);
  vars["--text-1"] = hslVersHex(teinter("--text-1", SATURATION_TEXTE_MAX));
  vars["--text-2"] = hslVersHex(teinter("--text-2", SATURATION_TEXTE_MAX));
  return vars;
}

const contrasteMin = (hex: string, fonds: readonly string[]): number => Math.min(...fonds.map((f) => contraste(hex, f)));

/** Lecture défensive d'une palette lue du disque. */
export function lirePalette(raw: unknown): Palette | null {
  if (!Array.isArray(raw)) return null;
  const p = raw.flatMap((c): CouleurPoids[] => {
    const x = c as { hex?: unknown; poids?: unknown } | null;
    return x && typeof x.hex === "string" && /^#[0-9a-f]{6}$/i.test(x.hex) && typeof x.poids === "number" && x.poids > 0
      ? [{ hex: x.hex.toLowerCase(), poids: x.poids }]
      : [];
  });
  return p.length > 0 ? p : null;
}
