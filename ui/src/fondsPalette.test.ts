/*
 * T-237 §9.2 — critères 8 et 9 : contrastes garantis pour toute palette, aucune
 * variable `--status-*` écrite. Sans DOM.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  contraste,
  hexVersHsl,
  hslVersHex,
  lirePalette,
  quantifier,
  THEME_ORIGINE,
  variablesPourPalette,
  type Palette,
} from "./fondsPalette";

const palette = (...hex: string[]): Palette => hex.map((h, i) => ({ hex: h, poids: (hex.length - i) / ((hex.length * (hex.length + 1)) / 2) }));

const PALETTES: Record<string, Palette> = {
  "très claire": palette("#ffffff", "#f8f4e8", "#fdf6e3", "#eeeeee", "#fffaf0"),
  "très sombre": palette("#000000", "#050505", "#0a0a0a", "#101010", "#020202"),
  monochrome: palette("#808080", "#999999", "#666666", "#b3b3b3", "#4d4d4d"),
  saturée: palette("#ff0000", "#0000ff", "#00ff00", "#ffff00", "#ff00ff"),
  "bleu pur": palette("#0000ff", "#0000cc", "#000099", "#3333ff", "#0000ee"),
  "jaune pâle": palette("#fff8c4", "#ffe97a", "#fff3a0", "#fffbe0", "#ffd84d"),
  vide: [],
};

describe("critère 8 — contrastes", () => {
  for (const [nom, p] of Object.entries(PALETTES)) {
    it(`palette ${nom} : accents ≥ 4,5:1 sur --bg-1, --text-0 ≥ 7:1 sur les quatre fonds`, () => {
      const v = variablesPourPalette(p);
      for (const accent of ["--neon-cyan", "--neon-magenta", "--neon-violet"]) {
        expect(contraste(v[accent], v["--bg-1"])).toBeGreaterThanOrEqual(4.5);
      }
      for (const fond of ["--bg-0", "--bg-1", "--bg-2", "--bg-inset"]) {
        expect(contraste(v["--text-0"], v[fond])).toBeGreaterThanOrEqual(7);
      }
    });
  }

  it("les fonds restent très sombres, les textes ne prennent qu'une légère teinte", () => {
    for (const p of Object.values(PALETTES)) {
      const v = variablesPourPalette(p);
      for (const fond of ["--bg-0", "--bg-1", "--bg-2", "--bg-inset"]) expect(hexVersHsl(v[fond]).l).toBeLessThan(0.2);
      for (const t of ["--text-0", "--text-1", "--text-2"]) expect(hexVersHsl(v[t]).s).toBeLessThanOrEqual(0.1);
    }
  });

  it("la teinte du fond suit la couleur dominante (rouge → teinte rouge)", () => {
    const v = variablesPourPalette(palette("#cc2222", "#222222"));
    const h = hexVersHsl(v["--bg-1"]).h;
    expect(Math.min(h, 360 - h)).toBeLessThan(8);
  });

  it("œuvre terne : les accents manquants reprennent leur valeur d'origine", () => {
    const v = variablesPourPalette(PALETTES.monochrome);
    expect(v["--neon-cyan"]).toBe(THEME_ORIGINE["--neon-cyan"]);
    expect(v["--neon-magenta"]).toBe(THEME_ORIGINE["--neon-magenta"]);
    expect(v["--neon-violet"]).toBe(THEME_ORIGINE["--neon-violet"]);
  });

  it("deux couleurs saturées sur trois : la troisième reprend l'origine", () => {
    const v = variablesPourPalette(palette("#ff3300", "#0066ff", "#777777"));
    expect(v["--neon-violet"]).toBe(THEME_ORIGINE["--neon-violet"]);
    expect(v["--neon-cyan"]).not.toBe(THEME_ORIGINE["--neon-cyan"]);
  });
});

describe("critère 9 — --status-* jamais écrites", () => {
  it("aucune variable de statut (ni ses halos) dans le résultat, quelle que soit la palette", () => {
    for (const p of Object.values(PALETTES)) {
      for (const cle of Object.keys(variablesPourPalette(p))) {
        expect(cle).not.toMatch(/^--status-/);
        expect(cle).not.toMatch(/^--glow-(ok|warn|error)$/);
      }
    }
  });

  it("n'écrit que des variables connues de theme.css", () => {
    const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
    for (const cle of Object.keys(variablesPourPalette(PALETTES.saturée))) expect(css).toContain(`${cle}:`);
  });
});

describe("garde-fous", () => {
  it("THEME_ORIGINE reflète theme.css (une dérive casserait le retour « exact » au thème)", () => {
    const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");
    for (const [cle, valeur] of Object.entries(THEME_ORIGINE)) expect(css).toMatch(new RegExp(`${cle}:\\s*${valeur}`, "i"));
  });

  it("quantification : deux aplats donnent deux couleurs pondérées", () => {
    const px: number[] = [];
    for (let i = 0; i < 300; i++) px.push(200, 30, 30, 255);
    for (let i = 0; i < 100; i++) px.push(20, 20, 200, 255);
    px.push(0, 255, 0, 0); // transparent : ignoré
    const p = quantifier(px, 5);
    expect(p[0].hex).toBe("#c81e1e");
    expect(p[0].poids).toBeCloseTo(0.75);
    expect(p.reduce((s, c) => s + c.poids, 0)).toBeCloseTo(1);
    expect(quantifier([], 5)).toEqual([]);
  });

  it("HSL aller-retour et lecture défensive", () => {
    expect(hslVersHex(hexVersHsl("#a855f7"))).toBe("#a855f7");
    expect(lirePalette([{ hex: "#ABCDEF", poids: 0.5 }, { hex: "zz", poids: 1 }])).toEqual([{ hex: "#abcdef", poids: 0.5 }]);
    expect(lirePalette("x")).toBeNull();
  });
});
