/*
 * T-237 §9.2 — critères 9 et 10 côté écriture : rien de `--status-*`, et le
 * retrait laisse l'élément exactement comme avant (aucune surcharge en ligne).
 */
import { describe, expect, it } from "vitest";
import { variablesPourPalette } from "./fondsPalette";
import { appliquerVariables, variablesPosees, type StyleLike } from "./fondsThemeDom";

function faussStyle(): StyleLike & { table: Map<string, string> } {
  const table = new Map<string, string>();
  return {
    table,
    setProperty: (n, v) => void table.set(n, v),
    removeProperty: (n) => table.delete(n),
  };
}

describe("fondsThemeDom", () => {
  it("critère 10 : poser puis retirer laisse le style strictement vide", () => {
    const style = faussStyle();
    appliquerVariables(style, variablesPourPalette([{ hex: "#cc3322", poids: 1 }]));
    expect(style.table.size).toBeGreaterThan(8);
    appliquerVariables(style, null);
    expect(style.table.size).toBe(0);
    expect(variablesPosees()).toEqual([]);
  });

  it("changer d'œuvre ne laisse pas de variable de l'œuvre précédente", () => {
    const style = faussStyle();
    appliquerVariables(style, { "--bg-0": "#111111", "--neon-cyan": "#00ffff" });
    appliquerVariables(style, { "--bg-0": "#222222" });
    expect([...style.table.keys()]).toEqual(["--bg-0"]);
    appliquerVariables(style, null);
  });

  it("critère 9 : refuse d'écrire une variable de statut", () => {
    const style = faussStyle();
    expect(() => appliquerVariables(style, { "--status-ok": "#ff0000" })).toThrow();
    expect(style.table.size).toBe(0);
  });
});
