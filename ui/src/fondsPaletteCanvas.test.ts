import { describe, expect, it } from "vitest";
import { urlMiniature } from "./fondsPaletteCanvas";
import { HOTES } from "./fondsCatalogue";

describe("urlMiniature", () => {
  const rep = (u: unknown) => ({ query: { pages: { "1": { imageinfo: [{ thumburl: u }] } } } });
  it("accepte une miniature d'upload.wikimedia.org", () => {
    const u = `https://${HOTES.upload}/wikipedia/commons/thumb/a/ab/X.jpg/250px-X.jpg`;
    expect(urlMiniature(rep(u))).toBe(u);
  });
  it("accepte une miniature de thumb.wikimedia.org, paramètres utm_* compris", () => {
    const u = `https://${HOTES.miniatures}/wikipedia/commons/thumb/a/ab/X.jpg/250px-X.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail`;
    expect(urlMiniature(rep(u))).toBe(u);
  });
  it("refuse tout autre hôte, un schéma non sûr ou une réponse vide", () => {
    expect(urlMiniature(rep("https://exemple.org/x.jpg"))).toBeNull();
    expect(urlMiniature(rep(`http://${HOTES.upload}/x.jpg`))).toBeNull();
    expect(urlMiniature({})).toBeNull();
    expect(urlMiniature(null)).toBeNull();
  });
});
