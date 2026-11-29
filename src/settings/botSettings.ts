import { getFirestoreDb, FIRESTORE_COLLECTIONS } from "../firebase/firestore.js";
import {
  ALL_KURS_TRACK_IDS,
  getKursTrackMeta,
  isValidKursTrackId,
  KursTrackId,
} from "../kurs/kursCatalog.js";

export type DefaultGroupMode = "asosiy" | "ochiq_emas";
export type GroupShellMode =
  | "asosiy"
  | "kurs"
  | "kurs_k0_ch1"
  | "kurs_k0_ch2"
  | "kurs_org_0"
  | "ochiq_emas";

export interface TrackSettings {
  enabled: boolean;
  questionTimeSeconds: number;
  passThresholdPercent: number;
}

export type TrackSettingsMap = Record<KursTrackId, TrackSettings>;

export interface BotSettingsData {
  adminContact: string;
  defaultGroupMode: DefaultGroupMode;
  kursQuestionTimeSeconds: number;
  tracks: TrackSettingsMap;
  updatedAt?: string;
}

export function buildDefaultTrackSettings(k0Ch1Time = 25): TrackSettingsMap {
  return {
    k0_ch1: {
      enabled: true,
      questionTimeSeconds: k0Ch1Time,
      passThresholdPercent: getKursTrackMeta("k0_ch1").defaultPassPercent,
    },
    k0_ch2: {
      enabled: true,
      questionTimeSeconds: getKursTrackMeta("k0_ch2").defaultTimeSeconds,
      passThresholdPercent: getKursTrackMeta("k0_ch2").defaultPassPercent,
    },
    org_0: {
      enabled: true,
      questionTimeSeconds: getKursTrackMeta("org_0").defaultTimeSeconds,
      passThresholdPercent: getKursTrackMeta("org_0").defaultPassPercent,
    },
  };
}

export const DEFAULT_BOT_SETTINGS: BotSettingsData = {
  adminContact: "@diyorbek_jabborov",
  defaultGroupMode: "asosiy",
  kursQuestionTimeSeconds: 25,
  tracks: buildDefaultTrackSettings(25),
};

const SETTINGS_DOC_ID = "global";
const CACHE_TTL_MS = 60_000;

let cachedSettings: BotSettingsData | null = null;
let cacheExpiresAt = 0;
let memoryFallbackSettings: BotSettingsData = cloneBotSettings(DEFAULT_BOT_SETTINGS);

function cloneBotSettings(src: BotSettingsData): BotSettingsData {
  return {
    ...src,
    tracks: {
      k0_ch1: { ...src.tracks.k0_ch1 },
      k0_ch2: { ...src.tracks.k0_ch2 },
      org_0: { ...src.tracks.org_0 },
    },
  };
}

export function normalizeAdminContact(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withoutAt = trimmed.replace(/^@/, "");
  if (!/^[a-zA-Z0-9_]{3,64}$/.test(withoutAt)) {
    return null;
  }
  return `@${withoutAt}`;
}

export function isValidDefaultGroupMode(mode: unknown): mode is DefaultGroupMode {
  return mode === "asosiy" || mode === "ochiq_emas";
}

export function isValidGroupMode(mode: unknown): mode is GroupShellMode {
  return (
    mode === "asosiy" ||
    mode === "kurs" ||
    mode === "kurs_k0_ch1" ||
    mode === "kurs_k0_ch2" ||
    mode === "kurs_org_0" ||
    mode === "ochiq_emas"
  );
}

export function resolveTrackIdFromGroupMode(mode: unknown): KursTrackId | null {
  if (mode === "kurs" || mode === "kurs_k0_ch1") return "k0_ch1";
  if (mode === "kurs_k0_ch2") return "k0_ch2";
  if (mode === "kurs_org_0") return "org_0";
  return null;
}

export function isKursGroupMode(mode: unknown): boolean {
  return resolveTrackIdFromGroupMode(mode) !== null;
}

export function groupModeFromTrackId(trackId: KursTrackId): GroupShellMode {
  if (trackId === "k0_ch2") return "kurs_k0_ch2";
  if (trackId === "org_0") return "kurs_org_0";
  return "kurs_k0_ch1";
}

export function isValidKursQuestionTimeSeconds(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && val >= 20 && val <= 25;
}

export function isValidTrackQuestionTimeSeconds(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && val >= 15 && val <= 60;
}

export function isValidPassThresholdPercent(val: unknown): val is number {
  return typeof val === "number" && Number.isInteger(val) && val >= 50 && val <= 100;
}

export function getAdminContactUrl(adminContact: string): string {
  const clean = adminContact.replace(/^@/, "").trim() || "diyorbek_jabborov";
  return `https://t.me/${clean}`;
}

export function invalidateBotSettingsCache(): void {
  cachedSettings = null;
  cacheExpiresAt = 0;
}

export function resetBotSettingsState(): void {
  cachedSettings = null;
  cacheExpiresAt = 0;
  memoryFallbackSettings = cloneBotSettings(DEFAULT_BOT_SETTINGS);
}

function parseTrackSettingsMap(rawTracks: any, fallbackK0Ch1Time: number): TrackSettingsMap {
  const base = buildDefaultTrackSettings(fallbackK0Ch1Time);
  if (!rawTracks || typeof rawTracks !== "object") {
    return base;
  }

  for (const trackId of ALL_KURS_TRACK_IDS) {
    const raw = rawTracks[trackId];
    if (!raw || typeof raw !== "object") continue;
    const enabled = typeof raw.enabled === "boolean" ? raw.enabled : base[trackId].enabled;
    const rawTime =
      typeof raw.questionTimeSeconds === "number"
        ? raw.questionTimeSeconds
        : typeof raw.questionTimeSeconds === "string" && raw.questionTimeSeconds.trim() !== ""
        ? Number(raw.questionTimeSeconds)
        : undefined;
    const questionTimeSeconds = isValidTrackQuestionTimeSeconds(rawTime)
      ? rawTime
      : base[trackId].questionTimeSeconds;
    const rawPass =
      typeof raw.passThresholdPercent === "number"
        ? raw.passThresholdPercent
        : typeof raw.passThresholdPercent === "string" && raw.passThresholdPercent.trim() !== ""
        ? Number(raw.passThresholdPercent)
        : undefined;
    const passThresholdPercent = isValidPassThresholdPercent(rawPass)
      ? rawPass
      : base[trackId].passThresholdPercent;

    base[trackId] = {
      enabled,
      questionTimeSeconds,
      passThresholdPercent,
    };
  }

  return base;
}

export function getTrackEffectiveSettings(
  settings: BotSettingsData,
  trackId: KursTrackId
): TrackSettings {
  const track = settings.tracks?.[trackId];
  if (track) return { ...track };
  const meta = getKursTrackMeta(trackId);
  return {
    enabled: true,
    questionTimeSeconds:
      trackId === "k0_ch1" ? settings.kursQuestionTimeSeconds || 25 : meta.defaultTimeSeconds,
    passThresholdPercent: meta.defaultPassPercent,
  };
}

export async function getBotSettings(): Promise<BotSettingsData> {
  const now = Date.now();
  if (cachedSettings && now < cacheExpiresAt) {
    return cloneBotSettings(cachedSettings);
  }

  const db = getFirestoreDb();
  if (!db) {
    cachedSettings = cloneBotSettings(memoryFallbackSettings);
    cacheExpiresAt = now + CACHE_TTL_MS;
    return cloneBotSettings(cachedSettings);
  }

  try {
    const docSnap = await db.collection(FIRESTORE_COLLECTIONS.SETTINGS).doc(SETTINGS_DOC_ID).get();
    if (!docSnap.exists) {
      cachedSettings = cloneBotSettings(DEFAULT_BOT_SETTINGS);
      cacheExpiresAt = now + CACHE_TTL_MS;
      return cloneBotSettings(cachedSettings);
    }
    const data = docSnap.data() || {};
    const adminContact =
      normalizeAdminContact(data.adminContact) || DEFAULT_BOT_SETTINGS.adminContact;
    const defaultGroupMode: DefaultGroupMode = isValidDefaultGroupMode(data.defaultGroupMode)
      ? data.defaultGroupMode
      : DEFAULT_BOT_SETTINGS.defaultGroupMode;
    const rawKursTime =
      typeof data.kursQuestionTimeSeconds === "number"
        ? data.kursQuestionTimeSeconds
        : typeof data.kursQuestionTimeSeconds === "string" &&
          data.kursQuestionTimeSeconds.trim() !== ""
        ? Number(data.kursQuestionTimeSeconds)
        : undefined;
    const kursQuestionTimeSeconds = isValidKursQuestionTimeSeconds(rawKursTime)
      ? rawKursTime
      : DEFAULT_BOT_SETTINGS.kursQuestionTimeSeconds;

    const tracks = parseTrackSettingsMap(data.tracks, kursQuestionTimeSeconds);

    cachedSettings = {
      adminContact,
      defaultGroupMode,
      kursQuestionTimeSeconds,
      tracks,
      updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : undefined,
    };
    cacheExpiresAt = now + CACHE_TTL_MS;
    return cloneBotSettings(cachedSettings);
  } catch (err) {
    console.error("[BotSettings] Sozlamalarni o'qishda xatolik:", err);
    return cachedSettings
      ? cloneBotSettings(cachedSettings)
      : cloneBotSettings(DEFAULT_BOT_SETTINGS);
  }
}

export async function updateBotSettings(patch: {
  adminContact?: string;
  defaultGroupMode?: DefaultGroupMode;
  kursQuestionTimeSeconds?: number;
  tracks?: Partial<Record<KursTrackId, Partial<TrackSettings>>>;
}): Promise<BotSettingsData> {
  const current = await getBotSettings();
  const nextAdminContact =
    patch.adminContact !== undefined
      ? normalizeAdminContact(patch.adminContact)
      : current.adminContact;
  if (!nextAdminContact) {
    throw new Error("adminContact noto'g'ri formatda (masalan: @diyorbek_jabborov).");
  }

  const nextDefaultGroupMode =
    patch.defaultGroupMode !== undefined ? patch.defaultGroupMode : current.defaultGroupMode;
  if (!isValidDefaultGroupMode(nextDefaultGroupMode)) {
    throw new Error("defaultGroupMode faqat 'asosiy' yoki 'ochiq_emas' bo'lishi mumkin.");
  }

  let nextKursQuestionTimeSeconds =
    patch.kursQuestionTimeSeconds !== undefined
      ? patch.kursQuestionTimeSeconds
      : current.kursQuestionTimeSeconds;
  if (!isValidKursQuestionTimeSeconds(nextKursQuestionTimeSeconds)) {
    throw new Error("kursQuestionTimeSeconds 20 dan 25 gacha butun son bo'lishi kerak.");
  }

  const nextTracks = cloneBotSettings(current).tracks;

  if (patch.kursQuestionTimeSeconds !== undefined) {
    nextTracks.k0_ch1.questionTimeSeconds = nextKursQuestionTimeSeconds;
  }

  if (patch.tracks && typeof patch.tracks === "object") {
    for (const [rawTrackId, trackPatch] of Object.entries(patch.tracks)) {
      if (!isValidKursTrackId(rawTrackId)) {
        throw new Error(`Noto'g'ri trackId: '${rawTrackId}'.`);
      }
      if (!trackPatch || typeof trackPatch !== "object") continue;

      if (trackPatch.enabled !== undefined) {
        if (typeof trackPatch.enabled !== "boolean") {
          throw new Error(`${rawTrackId}.enabled boolean bo'lishi kerak.`);
        }
        nextTracks[rawTrackId].enabled = trackPatch.enabled;
      }

      if (trackPatch.questionTimeSeconds !== undefined) {
        const val = Number(trackPatch.questionTimeSeconds);
        if (!isValidTrackQuestionTimeSeconds(val)) {
          throw new Error(
            `${rawTrackId}.questionTimeSeconds 15 dan 60 gacha butun son bo'lishi kerak.`
          );
        }
        nextTracks[rawTrackId].questionTimeSeconds = val;
        if (
          rawTrackId === "k0_ch1" &&
          patch.kursQuestionTimeSeconds === undefined &&
          isValidKursQuestionTimeSeconds(val)
        ) {
          nextKursQuestionTimeSeconds = val;
        }
      }

      if (trackPatch.passThresholdPercent !== undefined) {
        const val = Number(trackPatch.passThresholdPercent);
        if (!isValidPassThresholdPercent(val)) {
          throw new Error(
            `${rawTrackId}.passThresholdPercent 50 dan 100 gacha butun son bo'lishi kerak.`
          );
        }
        nextTracks[rawTrackId].passThresholdPercent = val;
      }
    }
  }

  const updated: BotSettingsData = {
    adminContact: nextAdminContact,
    defaultGroupMode: nextDefaultGroupMode,
    kursQuestionTimeSeconds: nextKursQuestionTimeSeconds,
    tracks: nextTracks,
    updatedAt: new Date().toISOString(),
  };

  const db = getFirestoreDb();
  if (db) {
    await db
      .collection(FIRESTORE_COLLECTIONS.SETTINGS)
      .doc(SETTINGS_DOC_ID)
      .set(updated, { merge: true });
  } else {
    memoryFallbackSettings = cloneBotSettings(updated);
  }

  cachedSettings = cloneBotSettings(updated);
  cacheExpiresAt = Date.now() + CACHE_TTL_MS;
  return cloneBotSettings(updated);
}
