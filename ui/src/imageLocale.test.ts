import { describe, expect, it } from "vitest";
import { cheminImageLocale, estSourceLocale } from "./imageLocale";

const CWD = "/data/projet";
const HOME = "/data/moi";

describe("cheminImageLocale", () => {
  it("laisse les URL distantes et data: au navigateur", () => {
    expect(cheminImageLocale("https://exemple.fr/a.png", CWD, HOME)).toBeNull();
    expect(cheminImageLocale("data:image/png;base64,AAAA", CWD, HOME)).toBeNull();
    expect(cheminImageLocale("javascript:alert(1)", CWD, HOME)).toBeNull();
  });

  it("garde un chemin absolu", () => {
    expect(cheminImageLocale("/data/moi/x/capture.png", CWD, HOME)).toBe("/data/moi/x/capture.png");
    expect(cheminImageLocale("C:\\Travail\\a.png", CWD, HOME)).toBe("C:\\Travail\\a.png");
  });

  it("résout un chemin relatif depuis la racine du projet", () => {
    expect(cheminImageLocale("rapports/graphe.png", CWD, HOME)).toBe("/data/projet/rapports/graphe.png");
    expect(cheminImageLocale("./.playwright-mcp/a.png", `${CWD}/`, HOME)).toBe("/data/projet/.playwright-mcp/a.png");
    expect(cheminImageLocale("a.png", null, HOME)).toBeNull();
  });

  it("développe ~ seulement si le dossier personnel est connu", () => {
    expect(cheminImageLocale("~/Images/a.png", CWD, HOME)).toBe("/data/moi/Images/a.png");
    expect(cheminImageLocale("~/Images/a.png", CWD, null)).toBeNull();
  });

  it("décode une URL file://", () => {
    expect(cheminImageLocale("file:///data/moi/mes%20images/a.png", CWD, HOME)).toBe("/data/moi/mes images/a.png");
    expect(cheminImageLocale("file:///C:/Travail/a.png", CWD, HOME)).toBe("C:/Travail/a.png");
  });
});

describe("estSourceLocale", () => {
  it("reconnaît file:// et un lecteur Windows, pas le reste", () => {
    expect(estSourceLocale("file:///a.png")).toBe(true);
    expect(estSourceLocale("D:/a.png")).toBe(true);
    expect(estSourceLocale("https://a/b.png")).toBe(false);
    expect(estSourceLocale("/a.png")).toBe(false);
  });
});
