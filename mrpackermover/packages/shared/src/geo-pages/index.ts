import type { GeoPage, GeoPageOverrides } from './types.js';
import { delhi } from './cities/delhi.js';
import { noida } from './cities/noida.js';
import { gurgaon } from './cities/gurgaon.js';
import { ghaziabad } from './cities/ghaziabad.js';
import { faridabad } from './cities/faridabad.js';
import { greaterNoida } from './cities/greater-noida.js';
import { meerut } from './cities/meerut.js';
import { delhiCivilLines } from './localities/delhi--civil-lines-delhi.js';
import { delhiDelhiCantt } from './localities/delhi--delhi-cantt.js';
import { delhiDwarka } from './localities/delhi--dwarka.js';
import { delhiGreaterKailash } from './localities/delhi--greater-kailash.js';
import { delhiHauzKhas } from './localities/delhi--hauz-khas.js';
import { delhiJanakpuri } from './localities/delhi--janakpuri.js';
import { delhiKalkaji } from './localities/delhi--kalkaji.js';
import { delhiKarolBagh } from './localities/delhi--karol-bagh.js';
import { delhiLajpatNagar } from './localities/delhi--lajpat-nagar.js';
import { delhiLaxmiNagar } from './localities/delhi--laxmi-nagar.js';
import { delhiMalviyaNagar } from './localities/delhi--malviya-nagar.js';
import { delhiMayurVihar } from './localities/delhi--mayur-vihar.js';
import { delhiModelTown } from './localities/delhi--model-town-delhi.js';
import { delhiMukherjeeNagar } from './localities/delhi--mukherjee-nagar.js';
import { delhiPatparganj } from './localities/delhi--patparganj.js';
import { delhiPitampura } from './localities/delhi--pitampura.js';
import { delhiPreetVihar } from './localities/delhi--preet-vihar.js';
import { delhiPunjabiBagh } from './localities/delhi--punjabi-bagh.js';
import { delhiRajinderNagar } from './localities/delhi--rajinder-nagar.js';
import { delhiRohini } from './localities/delhi--rohini.js';
import { delhiSaket } from './localities/delhi--saket.js';
import { delhiShahdara } from './localities/delhi--shahdara.js';
import { delhiUttamNagar } from './localities/delhi--uttam-nagar.js';
import { delhiVasantKunj } from './localities/delhi--vasant-kunj.js';
import { noidaSector128 } from './localities/noida--sector-128.js';
import { noidaSector137 } from './localities/noida--sector-137.js';
import { noidaSector150 } from './localities/noida--sector-150.js';
import { noidaSector18 } from './localities/noida--sector-18.js';
import { noidaSector50 } from './localities/noida--sector-50.js';
import { noidaSector52 } from './localities/noida--sector-52.js';
import { noidaSector62 } from './localities/noida--sector-62.js';
import { noidaSector78 } from './localities/noida--sector-78.js';
import { noidaSector75 } from './localities/noida--sector-75.js';
import { noidaSector74 } from './localities/noida--sector-74.js';
import { noidaSector61 } from './localities/noida--sector-61.js';
import { noidaSector119 } from './localities/noida--sector-119.js';
import { noidaSector79 } from './localities/noida--sector-79.js';
import { noidaSector107 } from './localities/noida--sector-107.js';
import { noidaSector34 } from './localities/noida--sector-34.js';
import { noidaArunVihar } from './localities/noida--arun-vihar.js';
import { noidaJalvayuVihar } from './localities/noida--jalvayu-vihar.js';
import { noidaBaraula } from './localities/noida--baraula.js';
import { noidaSalarpurKhadar } from './localities/noida--salarpur-khadar.js';
import { delhiDwarkaSector10 } from './localities/delhi--dwarka--dwarka-sector-10.js';
import { delhiDwarkaSector6 } from './localities/delhi--dwarka--dwarka-sector-6.js';
import { delhiDwarkaSector12 } from './localities/delhi--dwarka--dwarka-sector-12.js';
import { delhiDwarkaSector11 } from './localities/delhi--dwarka--dwarka-sector-11.js';
import { delhiDwarkaSector22 } from './localities/delhi--dwarka--dwarka-sector-22.js';
import { delhiRohiniSector9 } from './localities/delhi--rohini--rohini-sector-9.js';
import { delhiRohiniSector13 } from './localities/delhi--rohini--rohini-sector-13.js';
import { delhiVasantKunjSectorC } from './localities/delhi--vasant-kunj--vasant-kunj-sector-c.js';
import { delhiAlaknanda } from './localities/delhi--alaknanda.js';
import { delhiVasundharaEnclave } from './localities/delhi--vasundhara-enclave.js';
import { faridabadSector88 } from './localities/faridabad--greater-faridabad--sector-88-faridabad.js';
import { faridabadSector86 } from './localities/faridabad--greater-faridabad--sector-86-faridabad.js';
import { faridabadCharmwoodVillage } from './localities/faridabad--surajkund--charmwood-village.js';
import { faridabadSector21C } from './localities/faridabad--badkhal--sector-21c-faridabad.js';
import { meerutSushantCity } from './localities/meerut--partapur--sushant-city.js';
import { gurgaonNirvanaCountry } from './localities/gurgaon--nirvana-country.js';
import { gurgaonSouthCity1 } from './localities/gurgaon--south-city-1.js';
import { gurgaonSushantLok1 } from './localities/gurgaon--sushant-lok-1.js';
import { gurgaonDlfPhase4 } from './localities/gurgaon--dlf-phase-4.js';
import { gurgaonSector57 } from './localities/gurgaon--sector-57-gurgaon.js';
import { gurgaonDlfPhase2 } from './localities/gurgaon--dlf-phase-2.js';
import { gurgaonSector15 } from './localities/gurgaon--sector-15-gurgaon.js';
import { gurgaonSector56 } from './localities/gurgaon--golf-course-extension-road--sector-56-gurgaon.js';
import { gurgaonSector109 } from './localities/gurgaon--dwarka-expressway--sector-109-gurgaon.js';
import { greaterNoidaTechzone4 } from './localities/greater-noida--greater-noida-west--techzone-4.js';
import { greaterNoidaWestSector1 } from './localities/greater-noida--greater-noida-west--sector-1-greater-noida-west.js';
import { delhiVikaspuri } from './localities/delhi--vikaspuri.js';
import { delhiVasantKunjSectorB } from './localities/delhi--vasant-kunj--vasant-kunj-sector-b.js';
import { delhiSaritaVihar } from './localities/delhi--sarita-vihar.js';
import { delhiVasantVihar } from './localities/delhi--vasant-vihar.js';
import { delhiChittaranjanPark } from './localities/delhi--chittaranjan-park.js';
import { delhiPaschimVihar } from './localities/delhi--paschim-vihar.js';
import { delhiShalimarBagh } from './localities/delhi--shalimar-bagh.js';
import { delhiAshokVihar } from './localities/delhi--ashok-vihar.js';
import { delhiRajouriGarden } from './localities/delhi--rajouri-garden.js';
import { gurgaonSector82 } from './localities/gurgaon--sector-82-gurgaon.js';
import { gurgaonSector65 } from './localities/gurgaon--golf-course-extension-road--sector-65-gurgaon.js';
import { faridabadSector82 } from './localities/faridabad--greater-faridabad--sector-82-faridabad.js';
import { ghaziabadRajendraNagarSector5 } from './localities/ghaziabad--rajendra-nagar--sector-5.js';
import { greaterNoidaZeta1 } from './localities/greater-noida--zeta-1.js';
import { noidaSector63 } from './localities/noida--sector-63.js';
import { greaterNoidaAlpha } from './localities/greater-noida--alpha.js';
import { greaterNoidaBeta } from './localities/greater-noida--beta.js';
import { greaterNoidaDelta } from './localities/greater-noida--delta.js';
import { greaterNoidaGamma } from './localities/greater-noida--gamma.js';
import { greaterNoidaGaurCity } from './localities/greater-noida--gaur-city.js';
import { greaterNoidaWest } from './localities/greater-noida--greater-noida-west.js';
import { greaterNoidaJaypeeGreens } from './localities/greater-noida--jaypee-greens.js';
import { greaterNoidaKnowledgePark } from './localities/greater-noida--knowledge-park.js';
import { greaterNoidaOmicron } from './localities/greater-noida--omicron.js';
import { greaterNoidaPariChowk } from './localities/greater-noida--pari-chowk.js';
import { greaterNoidaSwarnNagari } from './localities/greater-noida--swarn-nagari.js';
import { greaterNoidaYamunaExpressway } from './localities/greater-noida--yamuna-expressway.js';
import { ghaziabadCrossingsRepublik } from './localities/ghaziabad--crossings-republik.js';
import { ghaziabadGovindpuram } from './localities/ghaziabad--govindpuram.js';
import { ghaziabadIndirapuram } from './localities/ghaziabad--indirapuram.js';
import { ghaziabadIndirapuramAbhayKhand } from './localities/ghaziabad--indirapuram--abhay-khand.js';
import { ghaziabadIndirapuramAhinsaKhand } from './localities/ghaziabad--indirapuram--ahinsa-khand.js';
import { ghaziabadIndirapuramGyanKhand } from './localities/ghaziabad--indirapuram--gyan-khand.js';
import { ghaziabadIndirapuramNitiKhand } from './localities/ghaziabad--indirapuram--niti-khand.js';
import { ghaziabadIndirapuramNyayKhand } from './localities/ghaziabad--indirapuram--nyay-khand.js';
import { ghaziabadIndirapuramShaktiKhand } from './localities/ghaziabad--indirapuram--shakti-khand.js';
import { ghaziabadIndirapuramVaibhavKhand } from './localities/ghaziabad--indirapuram--vaibhav-khand.js';
import { ghaziabadKaushambi } from './localities/ghaziabad--kaushambi.js';
import { ghaziabadKaviNagar } from './localities/ghaziabad--kavi-nagar.js';
import { ghaziabadMohanNagar } from './localities/ghaziabad--mohan-nagar.js';
import { ghaziabadNehruNagar } from './localities/ghaziabad--nehru-nagar.js';
import { ghaziabadPratapVihar } from './localities/ghaziabad--pratap-vihar.js';
import { ghaziabadRajNagar } from './localities/ghaziabad--raj-nagar.js';
import { ghaziabadRajNagarExtension } from './localities/ghaziabad--raj-nagar-extension.js';
import { ghaziabadRajendraNagar } from './localities/ghaziabad--rajendra-nagar.js';
import { ghaziabadSahibabad } from './localities/ghaziabad--sahibabad.js';
import { ghaziabadShalimarGarden } from './localities/ghaziabad--shalimar-garden.js';
import { ghaziabadShalimarGardenExtension1 } from './localities/ghaziabad--shalimar-garden--extension-1.js';
import { ghaziabadShalimarGardenExtension2 } from './localities/ghaziabad--shalimar-garden--extension-2.js';
import { ghaziabadShastriNagar } from './localities/ghaziabad--shastri-nagar-ghaziabad.js';
import { ghaziabadSiddharthVihar } from './localities/ghaziabad--siddharth-vihar.js';
import { ghaziabadVaishali } from './localities/ghaziabad--vaishali.js';
import { ghaziabadVaishaliSector1 } from './localities/ghaziabad--vaishali--sector-1.js';
import { ghaziabadVaishaliSector2 } from './localities/ghaziabad--vaishali--sector-2.js';
import { ghaziabadVaishaliSector3 } from './localities/ghaziabad--vaishali--sector-3.js';
import { ghaziabadVaishaliSector4 } from './localities/ghaziabad--vaishali--sector-4.js';
import { ghaziabadVaishaliSector5 } from './localities/ghaziabad--vaishali--sector-5.js';
import { ghaziabadVaishaliSector6 } from './localities/ghaziabad--vaishali--sector-6.js';
import { ghaziabadVasundhara } from './localities/ghaziabad--vasundhara.js';
import { ghaziabadVasundharaSector2 } from './localities/ghaziabad--vasundhara--sector-2.js';
import { ghaziabadVasundharaSector3 } from './localities/ghaziabad--vasundhara--sector-3.js';
import { ghaziabadVasundharaSector4 } from './localities/ghaziabad--vasundhara--sector-4.js';
import { ghaziabadVasundharaSector5 } from './localities/ghaziabad--vasundhara--sector-5.js';
import { ghaziabadVasundharaSector6 } from './localities/ghaziabad--vasundhara--sector-6.js';
import { ghaziabadVasundharaSector10 } from './localities/ghaziabad--vasundhara--sector-10.js';
import { ghaziabadVasundharaSector14 } from './localities/ghaziabad--vasundhara--sector-14.js';
import { ghaziabadVijayNagar } from './localities/ghaziabad--vijay-nagar.js';
import { gurgaonCyberCity } from './localities/gurgaon--cyber-city.js';
import { gurgaonDlfPhase1 } from './localities/gurgaon--dlf-phase-1.js';
import { gurgaonDwarkaExpressway } from './localities/gurgaon--dwarka-expressway.js';
import { gurgaonGolfCourseExtensionRoad } from './localities/gurgaon--golf-course-extension-road.js';
import { gurgaonGolfCourseRoad } from './localities/gurgaon--golf-course-road.js';
import { gurgaonManesar } from './localities/gurgaon--manesar.js';
import { gurgaonMgRoad } from './localities/gurgaon--mg-road.js';
import { gurgaonPalamVihar } from './localities/gurgaon--palam-vihar.js';
import { gurgaonSohnaRoad } from './localities/gurgaon--sohna-road.js';
import { gurgaonUdyogVihar } from './localities/gurgaon--udyog-vihar.js';
import { faridabadBadkhal } from './localities/faridabad--badkhal.js';
import { faridabadBallabgarh } from './localities/faridabad--ballabgarh.js';
import { faridabadGreaterFaridabad } from './localities/faridabad--greater-faridabad.js';
import { faridabadNit } from './localities/faridabad--nit.js';
import { faridabadOldFaridabad } from './localities/faridabad--old-faridabad.js';
import { faridabadSainikColony } from './localities/faridabad--sainik-colony.js';
import { faridabadSector15 } from './localities/faridabad--sector-15.js';
import { faridabadSurajkund } from './localities/faridabad--surajkund.js';
import { meerutCivilLines } from './localities/meerut--civil-lines-meerut.js';
import { meerutGangaNagar } from './localities/meerut--ganga-nagar.js';
import { meerutGarhRoad } from './localities/meerut--garh-road.js';
import { meerutJagritiVihar } from './localities/meerut--jagriti-vihar.js';
import { meerutKankerKhera } from './localities/meerut--kanker-khera.js';
import { meerutLalkurti } from './localities/meerut--lalkurti.js';
import { meerutMeerutCantt } from './localities/meerut--meerut-cantt.js';
import { meerutModipuram } from './localities/meerut--modipuram.js';
import { meerutPallavpuram } from './localities/meerut--pallavpuram.js';
import { meerutPartapur } from './localities/meerut--partapur.js';
import { meerutSaket } from './localities/meerut--saket-meerut.js';
import { meerutShastriNagar } from './localities/meerut--shastri-nagar.js';

export type * from './types.js';
export * from './release.js';

/**
 * The built-in copy of the city pages, keyed by city slug - from the owner's FINAL city
 * briefs (9 October 2026). The CMS can replace any part (Locations → "Page content").
 */
export const CITY_PAGES: Record<string, GeoPage> = {
  delhi,
  noida,
  gurgaon,
  ghaziabad,
  faridabad,
  'greater-noida': greaterNoida,
  meerut,
};

/**
 * The built-in copy of the locality pages, keyed `<city>/<locality>` - written in the
 * city briefs' style from the live pages and certain public facts about each place.
 */
export const LOCALITY_PAGES: Record<string, GeoPage> = {
  'delhi/civil-lines-delhi': delhiCivilLines,
  'delhi/delhi-cantt': delhiDelhiCantt,
  'delhi/dwarka': delhiDwarka,
  'delhi/greater-kailash': delhiGreaterKailash,
  'delhi/hauz-khas': delhiHauzKhas,
  'delhi/janakpuri': delhiJanakpuri,
  'delhi/kalkaji': delhiKalkaji,
  'delhi/karol-bagh': delhiKarolBagh,
  'delhi/lajpat-nagar': delhiLajpatNagar,
  'delhi/laxmi-nagar': delhiLaxmiNagar,
  'delhi/malviya-nagar': delhiMalviyaNagar,
  'delhi/mayur-vihar': delhiMayurVihar,
  'delhi/model-town-delhi': delhiModelTown,
  'delhi/mukherjee-nagar': delhiMukherjeeNagar,
  'delhi/patparganj': delhiPatparganj,
  'delhi/pitampura': delhiPitampura,
  'delhi/preet-vihar': delhiPreetVihar,
  'delhi/punjabi-bagh': delhiPunjabiBagh,
  'delhi/rajinder-nagar': delhiRajinderNagar,
  'delhi/rohini': delhiRohini,
  'delhi/saket': delhiSaket,
  'delhi/shahdara': delhiShahdara,
  'delhi/uttam-nagar': delhiUttamNagar,
  'delhi/vasant-kunj': delhiVasantKunj,
  'noida/sector-128': noidaSector128,
  'noida/sector-137': noidaSector137,
  'noida/sector-150': noidaSector150,
  'noida/sector-18': noidaSector18,
  'noida/sector-50': noidaSector50,
  'noida/sector-52': noidaSector52,
  'noida/sector-62': noidaSector62,
  // More Noida sectors (13 Nov 2026), released one a day on the daily queue (release.ts).
  'noida/sector-78': noidaSector78,
  'noida/sector-75': noidaSector75,
  'noida/sector-74': noidaSector74,
  'noida/sector-61': noidaSector61,
  'noida/sector-119': noidaSector119,
  'noida/sector-79': noidaSector79,
  'noida/sector-107': noidaSector107,
  'noida/sector-34': noidaSector34,
  // Famous named places of Noida (16 Nov 2026), on the same daily queue.
  'noida/arun-vihar': noidaArunVihar,
  'noida/jalvayu-vihar': noidaJalvayuVihar,
  'noida/baraula': noidaBaraula,
  'noida/salarpur-khadar': noidaSalarpurKhadar,
  // Sectors, parts and named places of Delhi, Faridabad and Meerut (17 Nov 2026), daily queue.
  'delhi/dwarka/dwarka-sector-10': delhiDwarkaSector10,
  'delhi/dwarka/dwarka-sector-6': delhiDwarkaSector6,
  'delhi/dwarka/dwarka-sector-12': delhiDwarkaSector12,
  'delhi/dwarka/dwarka-sector-11': delhiDwarkaSector11,
  'delhi/dwarka/dwarka-sector-22': delhiDwarkaSector22,
  'delhi/rohini/rohini-sector-9': delhiRohiniSector9,
  'delhi/rohini/rohini-sector-13': delhiRohiniSector13,
  'delhi/vasant-kunj/vasant-kunj-sector-c': delhiVasantKunjSectorC,
  'delhi/alaknanda': delhiAlaknanda,
  'delhi/vasundhara-enclave': delhiVasundharaEnclave,
  'faridabad/greater-faridabad/sector-88-faridabad': faridabadSector88,
  'faridabad/greater-faridabad/sector-86-faridabad': faridabadSector86,
  'faridabad/surajkund/charmwood-village': faridabadCharmwoodVillage,
  'faridabad/badkhal/sector-21c-faridabad': faridabadSector21C,
  'meerut/partapur/sushant-city': meerutSushantCity,
  // Gurgaon and Greater Noida (17 Nov 2026), same daily queue.
  'gurgaon/nirvana-country': gurgaonNirvanaCountry,
  'gurgaon/sushant-lok-1': gurgaonSushantLok1,
  'gurgaon/dlf-phase-4': gurgaonDlfPhase4,
  'gurgaon/south-city-1': gurgaonSouthCity1,
  'gurgaon/sector-57-gurgaon': gurgaonSector57,
  'gurgaon/dlf-phase-2': gurgaonDlfPhase2,
  'gurgaon/sector-15-gurgaon': gurgaonSector15,
  'gurgaon/golf-course-extension-road/sector-56-gurgaon': gurgaonSector56,
  'gurgaon/dwarka-expressway/sector-109-gurgaon': gurgaonSector109,
  'greater-noida/greater-noida-west/techzone-4': greaterNoidaTechzone4,
  'greater-noida/greater-noida-west/sector-1-greater-noida-west': greaterNoidaWestSector1,
  'delhi/vikaspuri': delhiVikaspuri,
  // Fourth round (21 Nov 2026): more Delhi colonies and the best remaining sectors, daily queue.
  'delhi/vasant-kunj/vasant-kunj-sector-b': delhiVasantKunjSectorB,
  'delhi/sarita-vihar': delhiSaritaVihar,
  'delhi/vasant-vihar': delhiVasantVihar,
  'delhi/chittaranjan-park': delhiChittaranjanPark,
  'delhi/paschim-vihar': delhiPaschimVihar,
  'delhi/shalimar-bagh': delhiShalimarBagh,
  'delhi/ashok-vihar': delhiAshokVihar,
  'delhi/rajouri-garden': delhiRajouriGarden,
  'gurgaon/sector-82-gurgaon': gurgaonSector82,
  'gurgaon/golf-course-extension-road/sector-65-gurgaon': gurgaonSector65,
  'faridabad/greater-faridabad/sector-82-faridabad': faridabadSector82,
  'ghaziabad/rajendra-nagar/rajendra-nagar-sector-5': ghaziabadRajendraNagarSector5,
  'greater-noida/zeta-1': greaterNoidaZeta1,
  'noida/sector-63': noidaSector63,
  'greater-noida/alpha': greaterNoidaAlpha,
  'greater-noida/beta': greaterNoidaBeta,
  'greater-noida/delta': greaterNoidaDelta,
  'greater-noida/gamma': greaterNoidaGamma,
  'greater-noida/gaur-city': greaterNoidaGaurCity,
  'greater-noida/greater-noida-west': greaterNoidaWest,
  'greater-noida/jaypee-greens': greaterNoidaJaypeeGreens,
  'greater-noida/knowledge-park': greaterNoidaKnowledgePark,
  'greater-noida/omicron': greaterNoidaOmicron,
  'greater-noida/pari-chowk': greaterNoidaPariChowk,
  'greater-noida/swarn-nagari': greaterNoidaSwarnNagari,
  'greater-noida/yamuna-expressway': greaterNoidaYamunaExpressway,
  'ghaziabad/crossings-republik': ghaziabadCrossingsRepublik,
  'ghaziabad/govindpuram': ghaziabadGovindpuram,
  'ghaziabad/indirapuram': ghaziabadIndirapuram,
  // The Khands of Indirapuram: sub-areas, keyed city/locality/sub-area (release.ts,
  // SUBAREA_RELEASE_ORDER). Each page lives under Indirapuram's URL.
  'ghaziabad/indirapuram/abhay-khand': ghaziabadIndirapuramAbhayKhand,
  'ghaziabad/indirapuram/ahinsa-khand': ghaziabadIndirapuramAhinsaKhand,
  'ghaziabad/indirapuram/gyan-khand': ghaziabadIndirapuramGyanKhand,
  'ghaziabad/indirapuram/niti-khand': ghaziabadIndirapuramNitiKhand,
  'ghaziabad/indirapuram/nyay-khand': ghaziabadIndirapuramNyayKhand,
  'ghaziabad/indirapuram/shakti-khand': ghaziabadIndirapuramShaktiKhand,
  'ghaziabad/indirapuram/vaibhav-khand': ghaziabadIndirapuramVaibhavKhand,
  'ghaziabad/kaushambi': ghaziabadKaushambi,
  'ghaziabad/kavi-nagar': ghaziabadKaviNagar,
  'ghaziabad/mohan-nagar': ghaziabadMohanNagar,
  'ghaziabad/nehru-nagar': ghaziabadNehruNagar,
  'ghaziabad/pratap-vihar': ghaziabadPratapVihar,
  'ghaziabad/raj-nagar': ghaziabadRajNagar,
  'ghaziabad/raj-nagar-extension': ghaziabadRajNagarExtension,
  'ghaziabad/rajendra-nagar': ghaziabadRajendraNagar,
  'ghaziabad/sahibabad': ghaziabadSahibabad,
  'ghaziabad/shalimar-garden': ghaziabadShalimarGarden,
  // Shalimar Garden's two extensions, sub-areas like the Khands (release.ts).
  'ghaziabad/shalimar-garden/shalimar-garden-extension-1': ghaziabadShalimarGardenExtension1,
  'ghaziabad/shalimar-garden/shalimar-garden-extension-2': ghaziabadShalimarGardenExtension2,
  'ghaziabad/shastri-nagar-ghaziabad': ghaziabadShastriNagar,
  'ghaziabad/siddharth-vihar': ghaziabadSiddharthVihar,
  'ghaziabad/vaishali': ghaziabadVaishali,
  // The sectors of Vaishali: sub-areas like the Khands. Their slugs carry "vaishali-"
  // because a bare "sector-3" is already another city's area (slugs are site-wide).
  'ghaziabad/vaishali/vaishali-sector-1': ghaziabadVaishaliSector1,
  'ghaziabad/vaishali/vaishali-sector-2': ghaziabadVaishaliSector2,
  'ghaziabad/vaishali/vaishali-sector-3': ghaziabadVaishaliSector3,
  'ghaziabad/vaishali/vaishali-sector-4': ghaziabadVaishaliSector4,
  'ghaziabad/vaishali/vaishali-sector-5': ghaziabadVaishaliSector5,
  'ghaziabad/vaishali/vaishali-sector-6': ghaziabadVaishaliSector6,
  'ghaziabad/vasundhara': ghaziabadVasundhara,
  // The sectors of Vasundhara with enough real societies for a page (release.ts).
  'ghaziabad/vasundhara/vasundhara-sector-2': ghaziabadVasundharaSector2,
  'ghaziabad/vasundhara/vasundhara-sector-3': ghaziabadVasundharaSector3,
  'ghaziabad/vasundhara/vasundhara-sector-4': ghaziabadVasundharaSector4,
  'ghaziabad/vasundhara/vasundhara-sector-5': ghaziabadVasundharaSector5,
  'ghaziabad/vasundhara/vasundhara-sector-6': ghaziabadVasundharaSector6,
  'ghaziabad/vasundhara/vasundhara-sector-10': ghaziabadVasundharaSector10,
  'ghaziabad/vasundhara/vasundhara-sector-14': ghaziabadVasundharaSector14,
  'ghaziabad/vijay-nagar': ghaziabadVijayNagar,
  'gurgaon/cyber-city': gurgaonCyberCity,
  'gurgaon/dlf-phase-1': gurgaonDlfPhase1,
  'gurgaon/dwarka-expressway': gurgaonDwarkaExpressway,
  'gurgaon/golf-course-extension-road': gurgaonGolfCourseExtensionRoad,
  'gurgaon/golf-course-road': gurgaonGolfCourseRoad,
  'gurgaon/manesar': gurgaonManesar,
  'gurgaon/mg-road': gurgaonMgRoad,
  'gurgaon/palam-vihar': gurgaonPalamVihar,
  'gurgaon/sohna-road': gurgaonSohnaRoad,
  'gurgaon/udyog-vihar': gurgaonUdyogVihar,
  'faridabad/badkhal': faridabadBadkhal,
  'faridabad/ballabgarh': faridabadBallabgarh,
  'faridabad/greater-faridabad': faridabadGreaterFaridabad,
  'faridabad/nit': faridabadNit,
  'faridabad/old-faridabad': faridabadOldFaridabad,
  'faridabad/sainik-colony': faridabadSainikColony,
  'faridabad/sector-15': faridabadSector15,
  'faridabad/surajkund': faridabadSurajkund,
  'meerut/civil-lines-meerut': meerutCivilLines,
  'meerut/ganga-nagar': meerutGangaNagar,
  'meerut/garh-road': meerutGarhRoad,
  'meerut/jagriti-vihar': meerutJagritiVihar,
  'meerut/kanker-khera': meerutKankerKhera,
  'meerut/lalkurti': meerutLalkurti,
  'meerut/meerut-cantt': meerutMeerutCantt,
  'meerut/modipuram': meerutModipuram,
  'meerut/pallavpuram': meerutPallavpuram,
  'meerut/partapur': meerutPartapur,
  'meerut/saket-meerut': meerutSaket,
  'meerut/shastri-nagar': meerutShastriNagar,
};

/**
 * Locality pages that are the same place as another page, and permanently redirect to
 * it. Noida Extension is Greater Noida West (its official name); two pages for one place
 * split its search traffic, so the Greater Noida brief keeps one. The manifest builds no
 * page or link for a key here, and the Caddyfile sends its old URL to the new one.
 */
export const LOCALITY_REDIRECTS: Record<string, string> = {
  'noida/noida-extension': '/packers-and-movers/greater-noida/greater-noida-west',
};

const filled = (v: unknown): boolean =>
  typeof v === 'string' ? v.trim() !== '' : Array.isArray(v) ? v.length > 0 : v != null;

/** The page as it should render: each field an editor filled in, the brief for the rest. */
export function mergeGeoPage(
  base: GeoPage,
  overrides: GeoPageOverrides | null | undefined,
): GeoPage {
  if (!overrides) return base;
  const out: GeoPage = { ...base };
  for (const [key, value] of Object.entries(overrides)) {
    if (filled(value)) (out as unknown as Record<string, unknown>)[key] = value;
  }
  return out;
}

/** Every string of a page with `{count}` filled in. */
export function geoPageWithCount(page: GeoPage, count: number): GeoPage {
  const fill = (v: unknown): unknown =>
    typeof v === 'string'
      ? v.replaceAll('{count}', String(count))
      : Array.isArray(v)
        ? v.map(fill)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
          : v;
  return fill(page) as GeoPage;
}

/**
 * The page for a place with no brief yet: plain, short and true - the place's own notes
 * from the CMS and its FAQs, and nothing invented. A brief (or the CMS "Page content"
 * fields) replaces it.
 */
export function fallbackGeoPage(opts: {
  /** "Delhi", or "Dwarka". */
  place: string;
  /** The parent city, for a locality. */
  city?: string;
  /** The place's editorial notes from the CMS, as plain paragraphs. */
  notes?: string[];
  faqs?: { question: string; answer: string }[];
}): GeoPage {
  const { place, city, notes = [], faqs = [] } = opts;
  const where = city ? `${place}, ${city}` : place;
  return {
    title: `Packers and Movers in ${where}`,
    metaDescription: `Packers and movers in ${where}: one fixed, written price after a video survey, our own trained crews, and delivery anywhere in India.`,
    h1: `Packers and movers in ${place} with one fixed, written price`,
    subhead: `One fixed, written price after a short video survey, and our own trained crews. We pick up in ${place} and deliver anywhere in India.`,
    trust: [],
    sections: notes.length
      ? [
          {
            heading: `Moving in ${place}: what our crews plan for`,
            blocks: [{ kind: 'text', body: notes.join('\n\n') }],
          },
        ]
      : [],
    faqHeading: `Packers and movers in ${place}: questions`,
    faqs,
    servicesHeading: `Moving services in ${place}`,
    nearbyHeading: city ? `Other areas we cover in ${city}` : 'Other cities we serve',
    nearbyIntro: '',
    routes: [],
    ctaHeading: `Moving in or out of ${place}? Get one written price.`,
    ctaText: 'Tell us what you are moving and where. A real person calls you back.',
  };
}
