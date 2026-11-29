export type KursTrackId = "k0_ch1" | "k0_ch2" | "org_0";
export type KursContentType = "dars" | "masala" | "nazorat";

export interface KursTrackMeta {
  id: KursTrackId;
  groupTitle: string;
  title: string;
  shortTitle: string;
  quizPrefix: "KURS" | "K02" | "ORG0";
  defaultTimeSeconds: number;
  defaultPassPercent: number;
  order: number;
}

export interface ParsedKursQuizId {
  quizId: string;
  trackId: KursTrackId;
  tur: KursContentType;
  dars: number;
}

export const ALL_KURS_TRACK_IDS: readonly KursTrackId[] = ["k0_ch1", "k0_ch2", "org_0"] as const;
export const ALL_KURS_CONTENT_TYPES: readonly KursContentType[] = [
  "dars",
  "masala",
  "nazorat",
] as const;

export const KURS_TRACKS: Record<KursTrackId, KursTrackMeta> = {
  k0_ch1: {
    id: "k0_ch1",
    groupTitle: "Kimyo 0 dan",
    title: "Kimyo 0 dan — 1-bo‘lim (1-chorak)",
    shortTitle: "Kimyo 0 dan · 1-bo‘lim",
    quizPrefix: "KURS",
    defaultTimeSeconds: 25,
    defaultPassPercent: 75,
    order: 1,
  },
  k0_ch2: {
    id: "k0_ch2",
    groupTitle: "Kimyo 0 dan",
    title: "Kimyo 0 dan — 2-bo‘lim (2-chorak)",
    shortTitle: "Kimyo 0 dan · 2-bo‘lim",
    quizPrefix: "K02",
    defaultTimeSeconds: 25,
    defaultPassPercent: 75,
    order: 2,
  },
  org_0: {
    id: "org_0",
    groupTitle: "Organik kimyo 0 dan",
    title: "Organik kimyo 0 dan",
    shortTitle: "Organik kimyo 0 dan",
    quizPrefix: "ORG0",
    defaultTimeSeconds: 25,
    defaultPassPercent: 75,
    order: 3,
  },
};

export function isValidKursTrackId(val: unknown): val is KursTrackId {
  return val === "k0_ch1" || val === "k0_ch2" || val === "org_0";
}

export function normalizeKursTrackId(val: unknown, fallback: KursTrackId = "k0_ch1"): KursTrackId {
  if (isValidKursTrackId(val)) return val;
  if (typeof val === "string") {
    const clean = val.trim().toLowerCase();
    if (clean === "kurs" || clean === "1" || clean === "k0_ch1") return "k0_ch1";
    if (clean === "2" || clean === "k0_ch2" || clean === "k02") return "k0_ch2";
    if (clean === "org" || clean === "org_0" || clean === "organik" || clean === "org0") {
      return "org_0";
    }
  }
  return fallback;
}

export function isValidKursContentType(val: unknown): val is KursContentType {
  return val === "dars" || val === "masala" || val === "nazorat";
}

export function getKursTrackMeta(trackId: KursTrackId): KursTrackMeta {
  return KURS_TRACKS[trackId] || KURS_TRACKS.k0_ch1;
}

export function getAllKursTracksMeta(): KursTrackMeta[] {
  return ALL_KURS_TRACK_IDS.map((id) => KURS_TRACKS[id]);
}

function contentTypeCode(tur: KursContentType): "D" | "M" | "N" {
  if (tur === "masala") return "M";
  if (tur === "nazorat") return "N";
  return "D";
}

function parseContentTypeCode(code: string): KursContentType {
  const upper = code.toUpperCase();
  if (upper === "M") return "masala";
  if (upper === "N") return "nazorat";
  return "dars";
}

/**
 * Standart kurs quiz ID yasash:
 * - k0_ch1: KURS_D01, KURS_M01, KURS_N01
 * - k0_ch2: K02_D17, K02_M01, K02_N01
 * - org_0:  ORG0_D01, ORG0_M01, ORG0_N01
 */
export function formatKursQuizId(
  dars: number,
  trackId: KursTrackId = "k0_ch1",
  tur: KursContentType = "dars"
): string {
  const meta = getKursTrackMeta(trackId);
  const typeLetter = contentTypeCode(tur);
  const padded = String(dars).padStart(2, "0");
  return `${meta.quizPrefix}_${typeLetter}${padded}`;
}

export function parseKursQuizId(rawId: string): ParsedKursQuizId | null {
  if (!rawId || typeof rawId !== "string") return null;
  const cleaned = rawId.trim().replace(/^(quiz_|start_)/i, "");
  const match = cleaned.match(/^(KURS|K02|ORG0)_([DMN])0*(\d+)$/i);
  if (!match) return null;

  const prefix = match[1].toUpperCase();
  const tur = parseContentTypeCode(match[2]);
  const num = Number(match[3]);
  if (!Number.isInteger(num) || num <= 0) return null;

  const trackId: KursTrackId =
    prefix === "K02" ? "k0_ch2" : prefix === "ORG0" ? "org_0" : "k0_ch1";

  return {
    quizId: formatKursQuizId(num, trackId, tur),
    trackId,
    tur,
    dars: num,
  };
}

export function isKursQuizId(rawId: string): boolean {
  return parseKursQuizId(rawId) !== null;
}

/**
 * Firestore `kurs_darslar` hujjat ID si:
 * Mavjud 1-bo'lim darslari (`k0_ch1` + `dars`) uchun eski `"1".."16"` formati saqlanadi;
 * yangi bo'lim va turlar uchun `${trackId}__${tur}__${dars}` ishlatiladi.
 */
export function getKursFirestoreDocId(
  trackId: KursTrackId,
  tur: KursContentType,
  dars: number
): string {
  if (trackId === "k0_ch1" && tur === "dars") {
    return String(dars);
  }
  return `${trackId}__${tur}__${dars}`;
}

export function normalizeKursTracksArray(
  rawTracks: unknown,
  defaultTracks: KursTrackId[] = ["k0_ch1"]
): KursTrackId[] {
  if (!Array.isArray(rawTracks)) {
    return [...defaultTracks];
  }
  const set = new Set<KursTrackId>();
  for (const item of rawTracks) {
    if (isValidKursTrackId(item)) {
      set.add(item);
    }
  }
  return ALL_KURS_TRACK_IDS.filter((id) => set.has(id));
}
