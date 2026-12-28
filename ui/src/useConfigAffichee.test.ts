/* T-223 — les réglages affichés ne vont qu'à la conversation dont ils viennent. */
import { describe, expect, it } from "vitest";
import { configPour } from "./useConfigAffichee";

describe("configPour", () => {
  const affichee = { sessionId: "b", config: { model: "claude-haiku-5-5" } };
  it("rend les réglages de la conversation affichée", () => {
    expect(configPour(affichee, "b")).toEqual({ model: "claude-haiku-5-5" });
  });
  it("ne rend rien pour une autre conversation, même si elle vient d'être quittée", () => {
    expect(configPour(affichee, "a")).toBeNull();
  });
});
