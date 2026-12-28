/*
 * T-251 — interrupteur « compte perso désactivé » côté interface
 * (docs/spec-deux-comptes.md) : quand `claude.comptes` ne liste pas `perso`,
 * « Claude Teams » est la seule option et le compte résolu de toute session ;
 * Auto reste proposé. Interrupteur absent : les tests de `comptesClaude.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

import {
  autoPropose,
  comptesASonder,
  deuxComptesListes,
  modeleCompatibleCompte,
  optionsMoteurClaude,
  persoAbsent,
  resoudreCompteSession,
  VALEUR_MOTEUR_TEAMS,
  type CompteDecrit,
} from "./comptesClaude";
import { compteEffectif } from "./compteSupervision";

const PERSO: CompteDecrit = { id: "perso", label: "Claude Perso", connecte: true };
const TEAMS: CompteDecrit = { id: "teams", label: "Claude Teams", connecte: true };
const TEAMS_DECONNECTE: CompteDecrit = { ...TEAMS, connecte: false };

describe("persoAbsent", () => {
  it("vrai seulement si la liste est connue, non vide et sans perso", () => {
    expect(persoAbsent([TEAMS])).toBe(true);
    expect(persoAbsent([TEAMS_DECONNECTE])).toBe(true);
    expect(persoAbsent([PERSO, TEAMS])).toBe(false);
    expect(persoAbsent([PERSO])).toBe(false);
    expect(persoAbsent([])).toBe(false);
    expect(persoAbsent(null)).toBe(false);
  });
  it("deuxComptesListes : faux sous l'interrupteur, vrai avec perso et teams", () => {
    expect(deuxComptesListes([TEAMS])).toBe(false);
    expect(deuxComptesListes([PERSO, TEAMS])).toBe(true);
    expect(deuxComptesListes([PERSO])).toBe(false);
  });
});

describe("resoudreCompteSession sous l'interrupteur", () => {
  const teams = { compte: "teams", repli: false, attente: false };
  it("tout est teams : défaut, projet perso, choix explicite perso d'une session ancienne", () => {
    expect(resoudreCompteSession(null, undefined, [TEAMS])).toEqual(teams);
    expect(resoudreCompteSession(null, "perso", [TEAMS])).toEqual(teams);
    expect(resoudreCompteSession("perso", undefined, [TEAMS])).toEqual(teams);
    expect(resoudreCompteSession("perso", "teams", [TEAMS_DECONNECTE])).toEqual(teams);
    expect(resoudreCompteSession("teams", undefined, [TEAMS])).toEqual(teams);
  });
  it("jamais de repli sur perso ni d'attente", () => {
    expect(resoudreCompteSession(null, "teams", [TEAMS_DECONNECTE]).repli).toBe(false);
  });
  it("liste inconnue : comportement d'avant", () => {
    expect(resoudreCompteSession(null, undefined, null).compte).toBe("perso");
  });
});

describe("options Moteur sous l'interrupteur", () => {
  it("« Claude Teams » seul, avec la valeur Teams", () => {
    expect(optionsMoteurClaude([TEAMS], "")).toEqual([{ value: VALEUR_MOTEUR_TEAMS, label: "Claude Teams" }]);
    expect(optionsMoteurClaude([TEAMS], "claude-abonnement", "perso")).toEqual([{ value: VALEUR_MOTEUR_TEAMS, label: "Claude Teams" }]);
  });
  it("Teams déconnecté : signalé, toujours sélectionnable", () => {
    expect(optionsMoteurClaude([TEAMS_DECONNECTE], "")).toEqual([{ value: VALEUR_MOTEUR_TEAMS, label: "Claude Teams (déconnecté)" }]);
  });
});

describe("Auto, sondes et supervision sous l'interrupteur", () => {
  it("Auto reste proposé pour le compte teams quand perso est absent", () => {
    expect(autoPropose("teams", [TEAMS])).toBe(true);
    expect(autoPropose("teams", [PERSO, TEAMS])).toBe(false);
    expect(autoPropose("teams")).toBe(false);
    expect(modeleCompatibleCompte("auto", "teams", "auto", "claude-x", [TEAMS])).toBe("auto");
    expect(modeleCompatibleCompte("auto", "teams", "auto", "claude-x", [PERSO, TEAMS])).toBe("claude-x");
  });
  it("on ne sonde que teams, et seulement connecté", () => {
    expect(comptesASonder([TEAMS])).toEqual(["teams"]);
    expect(comptesASonder([TEAMS_DECONNECTE])).toEqual([]);
  });
  it("la supervision interroge teams, même avec un choix perso", () => {
    expect(compteEffectif("perso", [TEAMS])).toBe("teams");
    expect(compteEffectif("perso", [PERSO, TEAMS])).toBe("perso");
  });
});
