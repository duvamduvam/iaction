/*
 * T-237 — catalogue de départ embarqué : 23 fiches réelles (QID Wikidata, image
 * Commons, crédit et licence relevés par l'API `extmetadata` de Commons), pour
 * que l'option fonctionne dès la première activation, avant tout accès réseau.
 * Le rafraîchissement hebdomadaire (fondsCatalogue.ts) l'enrichit ensuite.
 *
 * Forme compacte : `image` est le nom de fichier Commons (déjà encodé pour une
 * URL), `lien` un article préfixé `fr:`, `en:` ou `wd:` ; `developper` en fait
 * des URL complètes à partir des hôtes de fondsCatalogue.ts.
 */
import type { Fiche } from "./fondsChoix";
import { HOTES } from "./fondsCatalogue";

type FicheCompacte = Omit<Fiche, "image" | "lien"> & { image: string; lien: string };

function developper(f: FicheCompacte): Fiche {
  const [langue, article] = [f.lien.slice(0, 2), f.lien.slice(3)];
  const hote = langue === "fr" ? HOTES.wikipediaFr : langue === "en" ? HOTES.wikipediaEn : HOTES.wikidata;
  return {
    ...f,
    image: `https://${HOTES.commons}/wiki/Special:FilePath/${f.image}?width=1920`,
    lien: `https://${hote}/wiki/${article}`,
  };
}

const COMPACTES: readonly FicheCompacte[] = [
  {
    "id": "Q12418",
    "titre": "La Joconde",
    "createur": "Léonard de Vinci",
    "date": "1503",
    "lieu": "département des peintures du musée du Louvre",
    "image": "Mona%20Lisa%2C%20by%20Leonardo%20da%20Vinci%2C%20from%20C2RMF%20retouched.jpg",
    "lien": "fr:La_Joconde",
    "famille": "peinture",
    "epoque": "XVIe",
    "region": "Europe",
    "mouvement": "Renaissance italienne",
    "refs": {
      "mouvement": "Q1404472",
      "createur": "Q762",
      "region": "Q46"
    },
    "credit": "Leonardo da Vinci",
    "licence": "Public domain"
  },
  {
    "id": "Q29530",
    "titre": "La Liberté guidant le peuple",
    "createur": "Eugène Delacroix",
    "date": "1830",
    "lieu": "département des peintures du musée du Louvre",
    "image": "La%20Libert%C3%A9%20guidant%20le%20peuple%20-%20Eug%C3%A8ne%20Delacroix%20-%20Mus%C3%A9e%20du%20Louvre%20Peintures%20RF%20129%20-%20apr%C3%A8s%20restauration%202024.jpg",
    "lien": "fr:La_Libert%C3%A9_guidant_le_peuple",
    "famille": "peinture",
    "epoque": "XIXe",
    "region": "Europe",
    "mouvement": "romantisme",
    "refs": {
      "mouvement": "Q37068",
      "createur": "Q33477",
      "region": "Q46"
    },
    "credit": "Eugène Delacroix",
    "licence": "Public domain"
  },
  {
    "id": "Q151047",
    "titre": "La Naissance de Vénus",
    "createur": "Sandro Botticelli",
    "date": "1485",
    "lieu": "galerie des Offices",
    "image": "Sandro%20Botticelli%20-%20La%20nascita%20di%20Venere%20-%20Google%20Art%20Project%20-%20edited.jpg",
    "lien": "fr:La_Naissance_de_V%C3%A9nus_(Botticelli)",
    "famille": "peinture",
    "epoque": "XVe",
    "region": "Europe",
    "mouvement": "Première Renaissance",
    "refs": {
      "mouvement": "Q1472236",
      "createur": "Q5669",
      "region": "Q46"
    },
    "credit": "Sandro Botticelli",
    "licence": "Public domain"
  },
  {
    "id": "Q185372",
    "titre": "La Jeune Fille à la perle",
    "createur": "Johannes Vermeer",
    "date": "1665",
    "lieu": "Mauritshuis",
    "image": "1665%20Girl%20with%20a%20Pearl%20Earring.jpg",
    "lien": "fr:La_Jeune_Fille_%C3%A0_la_perle",
    "famille": "peinture",
    "epoque": "XVIIe",
    "region": "Europe",
    "mouvement": "âge d'or de la peinture néerlandaise",
    "refs": {
      "mouvement": "Q2352880",
      "createur": "Q41264",
      "region": "Q46"
    },
    "credit": "Johannes Vermeer",
    "licence": "Public domain"
  },
  {
    "id": "Q219831",
    "titre": "La Ronde de nuit",
    "createur": "Rembrandt",
    "date": "1642",
    "lieu": "Rijksmuseum",
    "image": "La%20ronda%20de%20noche%2C%20por%20Rembrandt%20van%20Rijn.jpg",
    "lien": "fr:La_Ronde_de_nuit",
    "famille": "peinture",
    "epoque": "XVIIe",
    "region": "Europe",
    "mouvement": "âge d'or de la peinture néerlandaise",
    "refs": {
      "mouvement": "Q2352880",
      "createur": "Q5598",
      "region": "Q46"
    },
    "credit": "Rembrandt",
    "licence": "Public domain"
  },
  {
    "id": "Q45585",
    "titre": "La Nuit étoilée",
    "createur": "Vincent van Gogh",
    "date": "1889",
    "lieu": "Museum of Modern Art",
    "image": "Vincent%20van%20Gogh%20-%20Starry%20Night%20-%20Google%20Art%20Project.jpg",
    "lien": "fr:La_Nuit_%C3%A9toil%C3%A9e_(1889)",
    "famille": "peinture",
    "epoque": "XIXe",
    "region": "Europe",
    "mouvement": "postimpressionnisme",
    "refs": {
      "mouvement": "Q166713",
      "createur": "Q5582",
      "region": "Q46"
    },
    "credit": "Vincent van Gogh",
    "licence": "Public domain"
  },
  {
    "id": "Q208758",
    "titre": "Les Ménines",
    "createur": "Diego Vélasquez",
    "date": "1656",
    "lieu": "musée du Prado",
    "image": "Las%20Meninas%2C%20by%20Diego%20Vel%C3%A1zquez%2C%20from%20Prado%20in%20Google%20Earth.jpg",
    "lien": "fr:Les_M%C3%A9nines",
    "famille": "peinture",
    "epoque": "XVIIe",
    "region": "Europe",
    "mouvement": "baroque",
    "refs": {
      "mouvement": "Q37853",
      "createur": "Q297",
      "region": "Q46"
    },
    "credit": "Diego Velázquez",
    "licence": "Public domain"
  },
  {
    "id": "Q212616",
    "titre": "Le Radeau de la Méduse",
    "createur": "Théodore Géricault",
    "date": "1819",
    "lieu": "département des peintures du musée du Louvre",
    "image": "JEAN%20LOUIS%20TH%C3%89ODORE%20G%C3%89RICAULT%20-%20La%20Balsa%20de%20la%20Medusa%20(Museo%20del%20Louvre%2C%201818-19).jpg",
    "lien": "fr:Le_Radeau_de_la_M%C3%A9duse",
    "famille": "peinture",
    "epoque": "XIXe",
    "region": "Europe",
    "mouvement": "romantisme",
    "refs": {
      "mouvement": "Q37068",
      "createur": "Q184212",
      "region": "Q46"
    },
    "credit": "Théodore Géricault",
    "licence": "Public domain"
  },
  {
    "id": "Q18891156",
    "titre": "Le Cri",
    "createur": "Edvard Munch",
    "date": "1893",
    "lieu": "Musée national de Norvège",
    "image": "Edvard%20Munch%20-%20The%20Scream.jpg",
    "lien": "wd:Q18891156",
    "famille": "peinture",
    "epoque": "XIXe",
    "region": "Europe",
    "mouvement": "expressionnisme",
    "refs": {
      "mouvement": "Q80113",
      "createur": "Q41406",
      "region": "Q46"
    },
    "credit": "Edvard Munch",
    "licence": "Public domain"
  },
  {
    "id": "Q131397",
    "titre": "Vénus de Willendorf",
    "lieu": "muséum d'histoire naturelle de Vienne",
    "image": "Venus%20von%20Willendorf%2001.jpg",
    "lien": "fr:V%C3%A9nus_de_Willendorf",
    "famille": "sculpture",
    "epoque": "inconnue",
    "region": "inconnue",
    "mouvement": "art du paléolithique",
    "refs": {
      "mouvement": "Q755548"
    },
    "credit": "User:MatthiasKabel",
    "licence": "CC BY 2.5"
  },
  {
    "id": "Q235242",
    "titre": "La Pietà",
    "createur": "Michel-Ange Buronarroti",
    "date": "1499",
    "lieu": "basilique Saint-Pierre",
    "image": "Michelangelo's%20Pieta%205450%20cropncleaned%20edit.jpg",
    "lien": "fr:Piet%C3%A0_(Michel-Ange)",
    "famille": "sculpture",
    "epoque": "XVe",
    "region": "Europe",
    "mouvement": "Haute Renaissance",
    "refs": {
      "mouvement": "Q1474884",
      "createur": "Q5592",
      "region": "Q46"
    },
    "credit": "Stanislav Traykov",
    "licence": "CC BY 2.5"
  },
  {
    "id": "Q465762",
    "titre": "Groupe du Laocoon",
    "createur": "Athénodore",
    "date": "1 av. J.-C.",
    "lieu": "musée Pio-Clementino",
    "image": "Laoco%C3%B6n%20and%20his%20sons%20group.jpg",
    "lien": "fr:Groupe_du_Laocoon",
    "famille": "sculpture",
    "epoque": "Ier av. J.-C.",
    "region": "inconnue",
    "mouvement": "sculpture hellénistique",
    "refs": {
      "mouvement": "Q1580145",
      "createur": "Q182235"
    },
    "credit": "Wilfredo Rodríguez (Wilfredor)",
    "licence": "CC0"
  },
  {
    "id": "Q582172",
    "titre": "Buste de la reine Néfertiti",
    "createur": "Thoutmôsis",
    "date": "1349 av. J.-C.",
    "lieu": "musée égyptien de Berlin",
    "image": "Nofretete%20Neues%20Museum.jpg",
    "lien": "fr:Buste_de_N%C3%A9fertiti",
    "famille": "sculpture",
    "epoque": "XIVe av. J.-C.",
    "region": "Afrique",
    "mouvement": "art de l'Égypte antique",
    "refs": {
      "mouvement": "Q318394",
      "createur": "Q281100",
      "region": "Q15"
    },
    "credit": "Philip Pikart",
    "licence": "CC BY-SA 3.0"
  },
  {
    "id": "Q5513",
    "titre": "lac Baïkal",
    "lieu": "Russie",
    "image": "Olkhon%20Island%20and%20Lake%20Baikal.jpg",
    "lien": "fr:Lac_Ba%C3%AFkal",
    "famille": "site naturel",
    "epoque": "atemporelle",
    "region": "Europe",
    "refs": {
      "region": "Q46"
    },
    "credit": "Jason Rogers",
    "licence": "CC BY 2.0"
  },
  {
    "id": "Q5788",
    "titre": "Pétra",
    "date": "799 av. J.-C.",
    "lieu": "Jordanie",
    "image": "The%20Treasury%2C%20Petra%2C%20Jordan5.jpg",
    "lien": "fr:P%C3%A9tra",
    "famille": "architecture",
    "epoque": "VIIIe av. J.-C.",
    "region": "Asie",
    "refs": {
      "region": "Q48"
    },
    "credit": "Diego Delso",
    "licence": "CC BY-SA 3.0"
  },
  {
    "id": "Q5859",
    "titre": "Chichén Itzá",
    "date": "455",
    "lieu": "Mexique",
    "image": "Chichen%20Itza%203.jpg",
    "lien": "fr:Chich%C3%A9n_Itz%C3%A1",
    "famille": "architecture",
    "epoque": "Ve",
    "region": "Amérique du Nord",
    "refs": {
      "region": "Q49"
    },
    "credit": "Daniel Schwen",
    "licence": "CC BY-SA 4.0"
  },
  {
    "id": "Q7343",
    "titre": "grande barrière de corail",
    "lieu": "Australie",
    "image": "GreatBarrierReef-EO.JPG",
    "lien": "fr:Grande_Barri%C3%A8re_de_corail",
    "famille": "site naturel",
    "epoque": "atemporelle",
    "region": "Océanie",
    "refs": {
      "region": "Q55643"
    },
    "credit": "NASA, by MISR",
    "licence": "Public domain"
  },
  {
    "id": "Q9141",
    "titre": "Taj Mahal",
    "date": "1631",
    "lieu": "Inde",
    "image": "Taj%20Mahal%2C%20Agra%2C%20India%20edit3.jpg",
    "lien": "fr:Taj_Mahal",
    "famille": "architecture",
    "epoque": "XVIIe",
    "region": "Asie",
    "refs": {
      "region": "Q48"
    },
    "credit": "Taj_Mahal,_Agra,_India_edit2.jpg : Yann ; edited by King of Hearts derivative work: Jbarta ( talk )",
    "licence": "CC BY-SA 3.0"
  },
  {
    "id": "Q43278",
    "titre": "chutes Victoria",
    "lieu": "Zambie",
    "image": "Cataratas%20Victoria%2C%20Zambia-Zimbabue%2C%202018-07-27%2C%20DD%2005.jpg",
    "lien": "fr:Chutes_Victoria",
    "famille": "site naturel",
    "epoque": "atemporelle",
    "region": "Afrique",
    "refs": {
      "region": "Q15"
    },
    "credit": "Diego Delso",
    "licence": "CC BY-SA 4.0"
  },
  {
    "id": "Q180402",
    "titre": "parc national de Yosemite",
    "date": "1890",
    "lieu": "États-Unis",
    "image": "Half%20Dome%20with%20Eastern%20Yosemite%20Valley%20(50MP).jpg",
    "lien": "fr:Parc_national_de_Yosemite",
    "famille": "site naturel",
    "epoque": "XIXe",
    "region": "Amérique du Nord",
    "refs": {
      "region": "Q49"
    },
    "credit": "Thomas Wolf , www.foto-tw.de",
    "licence": "CC BY-SA 3.0"
  },
  {
    "id": "Q48435",
    "titre": "Sagrada Família",
    "date": "1882",
    "lieu": "Espagne",
    "image": "SF%20maig%202026.jpg",
    "lien": "fr:Sagrada_Fam%C3%ADlia",
    "famille": "architecture",
    "epoque": "XIXe",
    "region": "Europe",
    "refs": {
      "region": "Q46"
    },
    "credit": "Canaan",
    "licence": "CC BY-SA 4.0"
  },
  {
    "id": "Q190128",
    "titre": "baie d'Along",
    "lieu": "Vietnam",
    "image": "Halong%20ensemble%20(colour%20corrected).jpg",
    "lien": "fr:Baie_d%27Along",
    "famille": "site naturel",
    "epoque": "atemporelle",
    "region": "Asie",
    "refs": {
      "region": "Q48"
    },
    "credit": "Thierry Borie colour adjusted by Lycaon",
    "licence": "Public domain"
  },
  {
    "id": "Q131013",
    "titre": "Acropole d'Athènes",
    "date": "500 av. J.-C.",
    "lieu": "Grèce",
    "image": "Attica%2006-13%20Athens%2050%20View%20from%20Philopappos%20-%20Acropolis%20Hill.jpg",
    "lien": "fr:Acropole_d%27Ath%C3%A8nes",
    "famille": "architecture",
    "epoque": "Ve av. J.-C.",
    "region": "Europe",
    "refs": {
      "region": "Q46"
    },
    "credit": "A.Savin",
    "licence": "CC BY-SA 3.0"
  }
];

export const FICHES_DEPART: readonly Fiche[] = COMPACTES.map(developper);
