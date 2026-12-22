/*
 * Images dans la réponse de l'agent : où les chercher.
 *
 * `react-markdown` rend `![légende](src)` en `<img>`. Une URL `https://` se
 * charge telle quelle ; un fichier du disque, non : la webview Tauri n'a pas
 * accès au système de fichiers, `/home/…/capture.png` y désigne une ressource
 * de l'application et `file://` y est refusé. Il faut passer par le protocole
 * `asset` (`convertFileSrc`), ouvert dans `tauri.conf.json` aux seuls fichiers
 * image.
 *
 * Ce module décide, sans rien toucher, si une source désigne un fichier local
 * et lequel. Pur, donc testable sans webview.
 */
import { developperTilde } from "./refFichier";

/** Lecteur Windows en tête (`C:\…` ou `C:/…`) : un chemin, pas un schéma d'URL. */
function estCheminWindows(src: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(src);
}

/** Une source que le rendu doit garder intacte pour la convertir ensuite (et non la vider comme un schéma inconnu). */
export function estSourceLocale(src: string): boolean {
  return /^file:\/\//i.test(src) || estCheminWindows(src);
}

/**
 * Chemin absolu du fichier image désigné par `src`, ou `null` si `src` n'est
 * pas un fichier local (URL distante, `data:`) ou ne peut pas être résolu sans
 * deviner (chemin relatif sans racine de projet, `~` sans dossier personnel).
 */
export function cheminImageLocale(src: string, cwd: string | null, home: string | null): string | null {
  const s = src.trim();
  if (s === "") return null;
  if (/^file:\/\//i.test(s)) {
    let chemin: string;
    try {
      chemin = decodeURIComponent(new URL(s).pathname);
    } catch {
      return null;
    }
    // file:///C:/x → pathname « /C:/x »
    return /^\/[A-Za-z]:\//.test(chemin) ? chemin.slice(1) : chemin;
  }
  if (estCheminWindows(s) || s.startsWith("/")) return s;
  if (s === "~" || s.startsWith("~/")) return home === null ? null : developperTilde(s, home);
  // Tout autre schéma (https:, data:, blob:, mailto:…) : pas un fichier local.
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return null;
  if (cwd === null) return null;
  const relatif = s.replace(/^(\.\/)+/, "");
  return `${cwd.replace(/[\\/]+$/, "")}/${relatif}`;
}
