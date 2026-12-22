import { describe, expect, it } from "vitest";
import { conversationsAFermer, messageFermetureAgent, type EtatFermeture } from "./fermetureDemandee";

const repos = (o: Partial<EtatFermeture> = {}): EtatFermeture => ({ fermetureDemandee: "demandé", streaming: false, queuedPrompts: [], ...o });

describe("conversationsAFermer (T-231)", () => {
  it("ferme les conversations ouvertes dont la fermeture est demandée et qui sont au repos", () => {
    const etats: Record<string, EtatFermeture> = { a: repos(), b: repos({ fermetureDemandee: null }), c: repos() };
    expect(conversationsAFermer(["a", "b", "c"], (id) => etats[id])).toEqual(["a", "c"]);
  });

  it("attend la fin du tour : tant que ça stream, rien", () => {
    expect(conversationsAFermer(["a"], () => repos({ streaming: true }))).toEqual([]);
  });

  it("attend que la file soit vide : un /compact en file passe avant la fermeture", () => {
    expect(conversationsAFermer(["a"], () => repos({ queuedPrompts: ["/compact"] }))).toEqual([]);
  });

  it("ignore les ids sans runtime et les conversations non ouvertes", () => {
    const etats: Record<string, EtatFermeture> = { a: repos(), fermee: repos() };
    expect(conversationsAFermer(["a", "inconnue"], (id) => etats[id])).toEqual(["a"]);
    expect(conversationsAFermer([], () => repos())).toEqual([]);
  });

  it("une raison vide reste une demande valable", () => {
    expect(conversationsAFermer(["a"], () => repos({ fermetureDemandee: "" }))).toEqual(["a"]);
  });
});

describe("messageFermetureAgent (T-231)", () => {
  it("singulier et pluriel", () => {
    expect(messageFermetureAgent(1)).toBe("L'agent a fermé la conversation — elle reste dans Sessions.");
    expect(messageFermetureAgent(3)).toBe("L'agent a fermé 3 conversations — elles restent dans Sessions.");
  });
});
