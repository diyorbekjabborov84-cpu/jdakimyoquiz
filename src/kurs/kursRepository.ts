import { Quiz, QuizQuestion } from "../quiz/types.js";
import { getFirestoreDb, FIRESTORE_COLLECTIONS } from "../firebase/firestore.js";
import {
  ALL_KURS_CONTENT_TYPES,
  ALL_KURS_TRACK_IDS,
  formatKursQuizId,
  getAllKursTracksMeta,
  getKursFirestoreDocId,
  getKursTrackMeta,
  isValidKursContentType,
  isValidKursTrackId,
  KursContentType,
  KursTrackId,
  normalizeKursTrackId,
  parseKursQuizId,
} from "./kursCatalog.js";

export {
  ALL_KURS_CONTENT_TYPES,
  ALL_KURS_TRACK_IDS,
  formatKursQuizId,
  getAllKursTracksMeta,
  getKursFirestoreDocId,
  getKursTrackMeta,
  isValidKursContentType,
  isValidKursTrackId,
  normalizeKursTrackId,
  parseKursQuizId,
};
export type { KursContentType, KursTrackId };

export interface RawKursTestItem {
  id: string;
  savol: string;
  variantlar: {
    A: string;
    B: string;
    C: string;
    D: string;
  };
  javob: "A" | "B" | "C" | "D";
  yechim?: string;
  qiyinlik?: string;
}

export interface RawKursMashqItem {
  id: string;
  savol: string;
  yechim?: string;
}

export interface RawKursDars {
  dars: number;
  trackId?: KursTrackId;
  tur?: KursContentType;
  quizId?: string;
  mavzu: string;
  papka?: string;
  faol?: boolean;
  otishChegarasiFoiz?: number;
  testlar: RawKursTestItem[];
  mashqlar?: RawKursMashqItem[];
  updatedAt?: string;
}

export interface LoadedKursLesson {
  quizId: string;
  trackId: KursTrackId;
  tur: KursContentType;
  dars: number;
  mavzu: string;
  papka?: string;
  faol: boolean;
  otishChegarasiFoiz: number;
  hasCustomPassThreshold?: boolean;
  testlarSoni: number;
  mashqlarSoni: number;
  mashqlar: RawKursMashqItem[];
  updatedAt: string | null;
  quiz: Quiz | null;
}

export interface KursDarsAdminMeta {
  quizId: string;
  trackId: KursTrackId;
  tur: KursContentType;
  dars: number;
  mavzu: string;
  papka: string | null;
  faol: boolean;
  otishChegarasiFoiz: number;
  testlarSoni: number;
  mashqlarSoni: number;
  updatedAt: string | null;
}

export interface KursDarsSafePreview {
  lesson: KursDarsAdminMeta;
  savollar: Array<{
    index: number;
    id: string;
    savol: string;
    variantlar: [string, string, string, string];
  }>;
  mashqlar: Array<{
    index: number;
    id: string;
    savol: string;
  }>;
}

export interface KursTrackSummary {
  trackId: KursTrackId;
  groupTitle: string;
  title: string;
  shortTitle: string;
  quizPrefix: string;
  itemsCount: number;
  activeQuizzesCount: number;
  questionsCount: number;
  countsByType: Record<KursContentType, number>;
}

const VALID_ANSWERS = ["A", "B", "C", "D"] as const;
const MAX_EXPLANATION_LENGTH = 200;
export const KURS_AUTO_REFRESH_TTL_MS = 15 * 60 * 1000;

let loadedItemsByQuizId = new Map<string, LoadedKursLesson>();
let lastLoadedAt: string | null = null;
let lastLoadedFromFirestoreMs = 0;
let reloadInFlight: Promise<{ lessonsCount: number; quizzesCount: number }> | null = null;
let autoRefreshTimer: NodeJS.Timeout | null = null;

export function parseKursDarsNumberFromQuizId(rawId: string): number | null {
  const parsed = parseKursQuizId(rawId);
  return parsed ? parsed.dars : null;
}

export function isKursQuizId(rawId: string): boolean {
  return parseKursQuizId(rawId) !== null;
}

export function getKursTrackIdFromQuizId(rawId: string): KursTrackId | null {
  const parsed = parseKursQuizId(rawId);
  return parsed ? parsed.trackId : null;
}

function truncateExplanation(raw: string): string {
  const clean = (raw || "").trim();
  if (clean.length <= MAX_EXPLANATION_LENGTH) {
    return clean;
  }
  return `${clean.slice(0, MAX_EXPLANATION_LENGTH - 1).trimEnd()}…`;
}

export function formatKursExplanation(
  dars: number,
  mavzu: string,
  trackId: KursTrackId = "k0_ch1",
  tur: KursContentType = "dars"
): string {
  const trackMeta = getKursTrackMeta(trackId);
  let prefix: string;
  let suffix = "";
  if (tur === "masala") {
    prefix = `🧮 ${trackMeta.shortTitle} · ${dars}-masala: `;
  } else if (tur === "nazorat") {
    prefix = `📝 ${trackMeta.shortTitle} · ${dars}-nazorat: `;
  } else {
    prefix =
      trackId === "k0_ch1"
        ? `📺 ${dars}-dars: `
        : `📺 ${trackMeta.shortTitle} · ${dars}-dars: `;
    suffix = ` — videoni qayta ko‘ring.`;
  }

  const cleanMavzu = (mavzu || "").trim();
  const full = `${prefix}${cleanMavzu}${suffix}`;
  if (full.length <= MAX_EXPLANATION_LENGTH) {
    return full;
  }
  const maxMavzuLen = Math.max(10, MAX_EXPLANATION_LENGTH - prefix.length - suffix.length - 1);
  return `${prefix}${cleanMavzu.slice(0, maxMavzuLen).trimEnd()}…${suffix}`;
}

const SUBSCRIPT_MAP: Record<string, string> = {
  ...Object.fromEntries(
    [..."0123456789+-=()aehijklmnoprstuvx"].map((ch, i) => [
      ch,
      [..."₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ"][i],
    ])
  ),
  "\u2212": "₋",
};
const SUPERSCRIPT_MAP: Record<string, string> = {
  ...Object.fromEntries(
    [..."0123456789+-=()n"].map((ch, i) => [ch, [..."⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿ"][i]])
  ),
  "\u2212": "⁻",
};
const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  minus: "−",
  middot: "·",
  rarr: "→",
};

/**
 * Qo'llanma HTML'idan kelgan matnni Telegram poll uchun toza matnga aylantiradi:
 * <sub>/<sup> → Unicode indekslar (H<sub>2</sub>O → H₂O, A<sub>r</sub> → Aᵣ),
 * qolgan teglar olib tashlanadi, HTML entity'lar ochiladi.
 */
export function cleanKursText(raw: string): string {
  const mapChars = (s: string, map: Record<string, string>) =>
    [...s].map((ch) => map[ch] ?? ch).join("");
  return raw
    .replace(/<sub>([\s\S]*?)<\/sub>/gi, (_, s: string) => mapChars(s, SUBSCRIPT_MAP))
    .replace(/<sup>([\s\S]*?)<\/sup>/gi, (_, s: string) => mapChars(s, SUPERSCRIPT_MAP))
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return HTML_ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function normalizeKursMashqlar(rawMashqlar: unknown, darsNum: number): RawKursMashqItem[] {
  if (!Array.isArray(rawMashqlar)) return [];
  const darsPrefix = `d${String(darsNum).padStart(2, "0")}`;
  const result: RawKursMashqItem[] = [];

  for (let idx = 0; idx < rawMashqlar.length; idx++) {
    const m = rawMashqlar[idx];
    const fallbackId = `${darsPrefix}_m${String(idx + 1).padStart(2, "0")}`;
    if (typeof m === "string") {
      const trimmed = cleanKursText(m);
      if (trimmed) {
        result.push({
          id: fallbackId,
          savol: trimmed,
        });
      }
    } else if (m && typeof m === "object") {
      const obj = m as Record<string, unknown>;
      const savol = typeof obj.savol === "string" ? cleanKursText(obj.savol) : "";
      if (!savol) continue;
      const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : fallbackId;
      const yechim = typeof obj.yechim === "string" ? cleanKursText(obj.yechim) : "";
      result.push({
        id,
        savol,
        ...(yechim ? { yechim } : {}),
      });
    }
  }

  return result;
}

function normalizeVariantlar(
  rawVariantlar: unknown
): { A: string; B: string; C: string; D: string } | null {
  if (Array.isArray(rawVariantlar)) {
    if (rawVariantlar.length < 4) return null;
    const opts = rawVariantlar.slice(0, 4).map((x) => (typeof x === "string" ? cleanKursText(x) : ""));
    if (opts.some((o) => !o)) return null;
    return { A: opts[0], B: opts[1], C: opts[2], D: opts[3] };
  }

  if (rawVariantlar && typeof rawVariantlar === "object") {
    const v = rawVariantlar as Record<string, unknown>;
    const A = typeof v.A === "string" ? cleanKursText(v.A) : "";
    const B = typeof v.B === "string" ? cleanKursText(v.B) : "";
    const C = typeof v.C === "string" ? cleanKursText(v.C) : "";
    const D = typeof v.D === "string" ? cleanKursText(v.D) : "";
    if (!A || !B || !C || !D) return null;
    return { A, B, C, D };
  }

  return null;
}

function normalizeAnswerLetter(rawItem: Record<string, unknown>): "A" | "B" | "C" | "D" | null {
  if (typeof rawItem.javob === "string") {
    const upper = rawItem.javob.trim().toUpperCase();
    if (VALID_ANSWERS.includes(upper as any)) {
      return upper as "A" | "B" | "C" | "D";
    }
  }
  const numericIdx =
    typeof rawItem.togri === "number"
      ? rawItem.togri
      : typeof rawItem.correctOptionId === "number"
      ? rawItem.correctOptionId
      : null;
  if (numericIdx !== null && Number.isInteger(numericIdx) && numericIdx >= 0 && numericIdx < 4) {
    return VALID_ANSWERS[numericIdx];
  }
  return null;
}

/**
 * Tashqi JSON fayllarni (`test_bank.json`, `masalalar/*.json`, `nazorat/*.json`)
 * yagona `darslar` massiviga keltirish yordamchisi.
 */
export function normalizeExternalKursBankInput(
  rawInput: unknown,
  defaults?: {
    trackId?: KursTrackId;
    tur?: KursContentType;
    dars?: number;
    mavzu?: string;
    papka?: string;
    otishChegarasiFoiz?: number;
  }
): { trackId: KursTrackId; tur: KursContentType; darslar: unknown[] } {
  if (!rawInput || typeof rawInput !== "object") {
    throw new Error("Noto'g'ri JSON format: obyekt kutilgan edi.");
  }

  const obj = rawInput as Record<string, unknown>;
  const rootTrackId = isValidKursTrackId(obj.trackId)
    ? obj.trackId
    : defaults?.trackId ?? "k0_ch1";
  const rootTur = isValidKursContentType(obj.tur) ? obj.tur : defaults?.tur ?? "dars";

  if (Array.isArray(obj.darslar)) {
    return {
      trackId: rootTrackId,
      tur: rootTur,
      darslar: obj.darslar,
    };
  }

  // Yassi format: masalalar/*.json yoki nazorat/*.json (`savollar` yoki `masalalar` massivi)
  const rawQuestions = Array.isArray(obj.savollar)
    ? obj.savollar
    : Array.isArray(obj.masalalar)
    ? obj.masalalar
    : null;

  if (!rawQuestions) {
    throw new Error("Noto'g'ri JSON format: 'darslar', 'savollar' yoki 'masalalar' massivi topilmadi.");
  }

  const inferredDars = Number(obj.dars ?? defaults?.dars ?? 1);
  const rawTitle =
    defaults?.mavzu ||
    (typeof obj.nomi === "string" && obj.nomi.trim()) ||
    (typeof obj.toplam === "string" && obj.toplam.trim()) ||
    (typeof obj.mavzu === "string" && obj.mavzu.trim()) ||
    `${inferredDars}-to'plam`;
  const passPercent =
    typeof obj.otish_chegarasi_foiz === "number"
      ? obj.otish_chegarasi_foiz
      : typeof obj.otishChegarasiFoiz === "number"
      ? obj.otishChegarasiFoiz
      : defaults?.otishChegarasiFoiz;

  return {
    trackId: rootTrackId,
    tur: rootTur,
    darslar: [
      {
        dars: inferredDars,
        trackId: rootTrackId,
        tur: rootTur,
        mavzu: rawTitle,
        ...(defaults?.papka ? { papka: defaults.papka } : {}),
        ...(passPercent !== undefined ? { otishChegarasiFoiz: passPercent } : {}),
        testlar: rawQuestions,
        mashqlar: Array.isArray(obj.mashqlar) ? obj.mashqlar : [],
      },
    ],
  };
}

export function validateKursDarslarPayload(
  darslar: unknown[],
  defaults?: {
    trackId?: KursTrackId;
    tur?: KursContentType;
  }
): {
  valid: boolean;
  errors: string[];
  validated: RawKursDars[];
} {
  const errors: string[] = [];
  const validated: RawKursDars[] = [];
  const seenKeys = new Set<string>();
  const seenTestIds = new Set<string>();

  if (!Array.isArray(darslar)) {
    return { valid: false, errors: ["darslar massivi topilmadi"], validated: [] };
  }

  const defaultTrackId = defaults?.trackId ?? "k0_ch1";
  const defaultTur = defaults?.tur ?? "dars";

  for (let i = 0; i < darslar.length; i++) {
    const item = darslar[i] as any;
    if (!item || typeof item !== "object") {
      errors.push(`darslar[${i}] obyekt emas`);
      continue;
    }

    const trackId: KursTrackId =
      item.trackId !== undefined
        ? isValidKursTrackId(item.trackId)
          ? item.trackId
          : (errors.push(`darslar[${i}].trackId noto'g'ri: '${item.trackId}'`), defaultTrackId)
        : defaultTrackId;

    const tur: KursContentType =
      item.tur !== undefined
        ? isValidKursContentType(item.tur)
          ? item.tur
          : (errors.push(`darslar[${i}].tur noto'g'ri: '${item.tur}'`), defaultTur)
        : defaultTur;

    const darsNum = Number(item.dars);
    if (!Number.isInteger(darsNum) || darsNum <= 0) {
      errors.push(`darslar[${i}].dars musbat butun son bo'lishi kerak`);
      continue;
    }

    const itemKey = `${trackId}:${tur}:${darsNum}`;
    if (seenKeys.has(itemKey)) {
      errors.push(`${trackId} (${tur}) ${darsNum}-element takrorlangan`);
      continue;
    }
    seenKeys.add(itemKey);

    const mavzu = typeof item.mavzu === "string" ? cleanKursText(item.mavzu) : "";
    if (!mavzu) {
      errors.push(`${trackId}/${tur} #${darsNum} uchun mavzu bo'sh`);
      continue;
    }

    const rawTests = Array.isArray(item.testlar) ? item.testlar : [];
    const cleanTests: RawKursTestItem[] = [];

    for (let j = 0; j < rawTests.length; j++) {
      const t = rawTests[j];
      const prefix = `${trackId}/${tur}/${darsNum} testlar[${j}]`;
      if (!t || typeof t !== "object") {
        errors.push(`${prefix} obyekt emas`);
        continue;
      }

      const tObj = t as Record<string, unknown>;
      const testId = typeof tObj.id === "string" ? tObj.id.trim() : "";
      if (!testId) {
        errors.push(`${prefix}: id bo'sh`);
        continue;
      }
      const uniqueTestKey = `${trackId}:${tur}:${testId}`;
      if (seenTestIds.has(uniqueTestKey)) {
        errors.push(`${prefix}: id '${testId}' takrorlangan`);
        continue;
      }
      seenTestIds.add(uniqueTestKey);

      const savol = typeof tObj.savol === "string" ? cleanKursText(tObj.savol) : "";
      if (!savol) {
        errors.push(`${prefix} (${testId}): savol matni bo'sh`);
        continue;
      }

      const normalizedVariantlar = normalizeVariantlar(tObj.variantlar);
      if (!normalizedVariantlar) {
        errors.push(`${prefix} (${testId}): 4 ta variant (A, B, C, D) to'liq bo'lishi shart`);
        continue;
      }

      const javob = normalizeAnswerLetter(tObj);
      if (!javob) {
        errors.push(`${prefix} (${testId}): javob faqat A, B, C yoki D bo'lishi kerak`);
        continue;
      }

      const rawExp =
        typeof tObj.yechim === "string"
          ? cleanKursText(tObj.yechim)
          : typeof tObj.izoh === "string"
          ? cleanKursText(tObj.izoh)
          : "";

      cleanTests.push({
        id: testId,
        savol,
        variantlar: normalizedVariantlar,
        javob,
        ...(rawExp ? { yechim: rawExp } : {}),
        ...(typeof tObj.qiyinlik === "string" ? { qiyinlik: tObj.qiyinlik } : {}),
      });
    }

    const mashqlar = normalizeKursMashqlar(item.mashqlar, darsNum);
    const passPercentRaw =
      typeof item.otishChegarasiFoiz === "number"
        ? item.otishChegarasiFoiz
        : typeof item.otish_chegarasi_foiz === "number"
        ? item.otish_chegarasi_foiz
        : undefined;
    const passPercent =
      passPercentRaw !== undefined && Number.isFinite(passPercentRaw) && passPercentRaw >= 1 && passPercentRaw <= 100
        ? Math.round(passPercentRaw)
        : undefined;

    validated.push({
      dars: darsNum,
      trackId,
      tur,
      quizId: formatKursQuizId(darsNum, trackId, tur),
      mavzu,
      papka: typeof item.papka === "string" ? item.papka.trim() : undefined,
      ...(typeof item.faol === "boolean" ? { faol: item.faol } : {}),
      ...(passPercent !== undefined ? { otishChegarasiFoiz: passPercent } : {}),
      testlar: cleanTests,
      mashqlar,
      updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : undefined,
    });
  }

  validated.sort((a, b) => {
    const orderA = getKursTrackMeta(a.trackId ?? "k0_ch1").order;
    const orderB = getKursTrackMeta(b.trackId ?? "k0_ch1").order;
    if (orderA !== orderB) return orderA - orderB;
    const turOrderA = ALL_KURS_CONTENT_TYPES.indexOf(a.tur ?? "dars");
    const turOrderB = ALL_KURS_CONTENT_TYPES.indexOf(b.tur ?? "dars");
    if (turOrderA !== turOrderB) return turOrderA - turOrderB;
    return a.dars - b.dars;
  });

  return {
    valid: errors.length === 0,
    errors,
    validated,
  };
}

export function buildQuizFromKursDars(
  darsObj: RawKursDars,
  timeLimitSeconds?: number,
  defaultPassPercent?: number
): Quiz | null {
  if (!Array.isArray(darsObj.testlar) || darsObj.testlar.length === 0) {
    return null;
  }

  const trackId = darsObj.trackId ?? "k0_ch1";
  const tur = darsObj.tur ?? "dars";
  const trackMeta = getKursTrackMeta(trackId);
  const resolvedTime = timeLimitSeconds ?? trackMeta.defaultTimeSeconds;
  const resolvedPass = darsObj.otishChegarasiFoiz ?? defaultPassPercent ?? trackMeta.defaultPassPercent;
  const fallbackExplanation = formatKursExplanation(darsObj.dars, darsObj.mavzu, trackId, tur);
  const questions: QuizQuestion[] = [];

  for (const t of darsObj.testlar) {
    const answerIndex = VALID_ANSWERS.indexOf(t.javob);
    if (answerIndex === -1) continue;
    if (!t.variantlar?.A || !t.variantlar?.B || !t.variantlar?.C || !t.variantlar?.D) continue;

    questions.push({
      id: t.id,
      question: t.savol,
      options: [t.variantlar.A, t.variantlar.B, t.variantlar.C, t.variantlar.D],
      correctOptionId: answerIndex,
      explanation: t.yechim ? truncateExplanation(t.yechim) : fallbackExplanation,
      timeLimitSeconds: resolvedTime,
    });
  }

  if (questions.length === 0) {
    return null;
  }

  const quizId = formatKursQuizId(darsObj.dars, trackId, tur);
  const title =
    tur === "dars"
      ? `${darsObj.dars}-dars bo‘yicha test`
      : darsObj.mavzu;
  const description =
    trackId === "k0_ch1" && tur === "dars"
      ? `📚 «Kimyo 0 dan» — ${darsObj.dars}-dars: ${darsObj.mavzu}`
      : tur === "dars"
      ? `📚 «${trackMeta.shortTitle}» — ${darsObj.dars}-dars: ${darsObj.mavzu}`
      : tur === "masala"
      ? `🧮 «${trackMeta.shortTitle}» — Masala to‘plami: ${darsObj.mavzu}`
      : `📝 «${trackMeta.shortTitle}» — Nazorat testi: ${darsObj.mavzu}`;

  return {
    id: quizId,
    title,
    description,
    source: trackId === "k0_ch1" ? "JDA Kimyo — Kimyo 0 dan" : `JDA Kimyo — ${trackMeta.title}`,
    groupOnly: false,
    shuffle: true,
    trackId,
    tur,
    darsNumber: darsObj.dars,
    passThresholdPercent: resolvedPass,
    questions,
  };
}

function buildLoadedLessonEntry(d: RawKursDars): LoadedKursLesson {
  const trackId: KursTrackId = d.trackId && isValidKursTrackId(d.trackId) ? d.trackId : "k0_ch1";
  const tur: KursContentType = d.tur && isValidKursContentType(d.tur) ? d.tur : "dars";
  const trackMeta = getKursTrackMeta(trackId);
  const normalizedMashqlar = normalizeKursMashqlar(d.mashqlar, d.dars);
  const hasCustomPassThreshold =
    typeof d.otishChegarasiFoiz === "number" && Number.isFinite(d.otishChegarasiFoiz);
  const passPercent = hasCustomPassThreshold ? d.otishChegarasiFoiz! : trackMeta.defaultPassPercent;
  const normalizedRaw: RawKursDars = {
    ...d,
    trackId,
    tur,
    otishChegarasiFoiz: passPercent,
  };
  const quiz = buildQuizFromKursDars(normalizedRaw);
  const quizId = formatKursQuizId(d.dars, trackId, tur);

  return {
    quizId,
    trackId,
    tur,
    dars: d.dars,
    mavzu: d.mavzu,
    papka: d.papka,
    faol: d.faol !== false,
    otishChegarasiFoiz: passPercent,
    hasCustomPassThreshold,
    testlarSoni: quiz ? quiz.questions.length : 0,
    mashqlarSoni: normalizedMashqlar.length,
    mashqlar: normalizedMashqlar,
    updatedAt: d.updatedAt || null,
    quiz,
  };
}

export function populateKursMemory(
  rawDarslar: RawKursDars[],
  options?: { mergeExisting?: boolean }
): number {
  const nextMap = options?.mergeExisting
    ? new Map<string, LoadedKursLesson>(loadedItemsByQuizId)
    : new Map<string, LoadedKursLesson>();

  for (const d of rawDarslar) {
    const entry = buildLoadedLessonEntry(d);
    nextMap.set(entry.quizId, entry);
  }

  loadedItemsByQuizId = nextMap;
  lastLoadedAt = new Date().toISOString();
  return loadedItemsByQuizId.size;
}

export async function loadKursDarslarFromFirestore(): Promise<{
  lessonsCount: number;
  quizzesCount: number;
}> {
  if (reloadInFlight) {
    return reloadInFlight;
  }

  const db = getFirestoreDb();
  if (!db) {
    return {
      lessonsCount: loadedItemsByQuizId.size,
      quizzesCount: getKursQuizzes().length,
    };
  }

  reloadInFlight = (async () => {
    const snap = await db.collection(FIRESTORE_COLLECTIONS.KURS_LESSONS).get();
    const rawList: RawKursDars[] = [];

    for (const doc of snap.docs) {
      const data = doc.data();
      if (!data || typeof data.dars !== "number" || typeof data.mavzu !== "string") {
        continue;
      }
      const trackId: KursTrackId = isValidKursTrackId(data.trackId) ? data.trackId : "k0_ch1";
      const tur: KursContentType = isValidKursContentType(data.tur) ? data.tur : "dars";
      rawList.push({
        dars: data.dars,
        trackId,
        tur,
        mavzu: data.mavzu,
        papka: typeof data.papka === "string" ? data.papka : undefined,
        faol: typeof data.faol === "boolean" ? data.faol : true,
        otishChegarasiFoiz:
          typeof data.otishChegarasiFoiz === "number" ? data.otishChegarasiFoiz : undefined,
        testlar: Array.isArray(data.testlar) ? data.testlar : [],
        mashqlar: normalizeKursMashqlar(data.mashqlar, data.dars),
        updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : undefined,
      });
    }

    populateKursMemory(rawList);
    lastLoadedFromFirestoreMs = Date.now();
    const quizzesCount = getKursQuizzes().length;
    console.log(
      `[KursRepository] Firestore'dan ${loadedItemsByQuizId.size} ta dars (${quizzesCount} ta faol test) xotiraga yuklandi.`
    );
    return {
      lessonsCount: loadedItemsByQuizId.size,
      quizzesCount,
    };
  })().finally(() => {
    reloadInFlight = null;
  });

  return reloadInFlight;
}

export function startKursAutoRefreshTimer(intervalMs = KURS_AUTO_REFRESH_TTL_MS): void {
  stopKursAutoRefreshTimer();
  const safeInterval = Math.max(1000, Math.floor(intervalMs));
  autoRefreshTimer = setInterval(() => {
    if (!getFirestoreDb()) return;
    void loadKursDarslarFromFirestore().catch((err) => {
      console.warn("[KursRepository] Avtomatik kesh yangilashda xatolik:", err);
    });
  }, safeInterval);
  if (typeof autoRefreshTimer.unref === "function") {
    autoRefreshTimer.unref();
  }
}

export function stopKursAutoRefreshTimer(): void {
  if (autoRefreshTimer) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
}

export function isKursAutoRefreshActive(): boolean {
  return autoRefreshTimer !== null;
}

export function getKursLastLoadedFromFirestoreMs(): number {
  return lastLoadedFromFirestoreMs;
}

export async function reloadKursDarslar(): Promise<{
  lessonsCount: number;
  quizzesCount: number;
  reloadedAt: string;
}> {
  const res = await loadKursDarslarFromFirestore();
  return {
    ...res,
    reloadedAt: lastLoadedAt || new Date().toISOString(),
  };
}

function sortLoadedKursLessons(items: LoadedKursLesson[]): LoadedKursLesson[] {
  return [...items].sort((a, b) => {
    const orderA = getKursTrackMeta(a.trackId).order;
    const orderB = getKursTrackMeta(b.trackId).order;
    if (orderA !== orderB) return orderA - orderB;
    const turA = ALL_KURS_CONTENT_TYPES.indexOf(a.tur);
    const turB = ALL_KURS_CONTENT_TYPES.indexOf(b.tur);
    if (turA !== turB) return turA - turB;
    return a.dars - b.dars;
  });
}

export function getKursLessons(filter?: {
  trackId?: KursTrackId;
  tur?: KursContentType;
}): LoadedKursLesson[] {
  const items = Array.from(loadedItemsByQuizId.values()).filter((item) => {
    if (filter?.trackId && item.trackId !== filter.trackId) return false;
    if (filter?.tur && item.tur !== filter.tur) return false;
    return true;
  });
  return sortLoadedKursLessons(items);
}

export function getActiveKursLessons(filter?: {
  trackId?: KursTrackId;
  tur?: KursContentType;
}): LoadedKursLesson[] {
  return getKursLessons(filter).filter(
    (l) => l.faol !== false && l.quiz !== null && l.testlarSoni > 0
  );
}

export function getKursLessonByNumber(
  dars: number,
  trackId: KursTrackId = "k0_ch1",
  tur: KursContentType = "dars"
): LoadedKursLesson | undefined {
  return loadedItemsByQuizId.get(formatKursQuizId(dars, trackId, tur));
}

export function getKursItemByQuizId(rawId: string): LoadedKursLesson | undefined {
  const parsed = parseKursQuizId(rawId);
  if (!parsed) return undefined;
  return loadedItemsByQuizId.get(parsed.quizId);
}

export function getKursQuizzes(filter?: {
  trackId?: KursTrackId;
  tur?: KursContentType;
}): Quiz[] {
  return getActiveKursLessons(filter).map((l) => l.quiz!);
}

export function getKursQuizById(rawId: string): Quiz | undefined {
  return getKursItemByQuizId(rawId)?.quiz || undefined;
}

export function getKursTracksSummary(): KursTrackSummary[] {
  const allItems = Array.from(loadedItemsByQuizId.values());
  return getAllKursTracksMeta().map((meta) => {
    const trackItems = allItems.filter((i) => i.trackId === meta.id);
    const countsByType: Record<KursContentType, number> = {
      dars: 0,
      masala: 0,
      nazorat: 0,
    };
    let activeQuizzesCount = 0;
    let questionsCount = 0;
    for (const item of trackItems) {
      countsByType[item.tur] += 1;
      if (item.faol !== false && item.quiz && item.testlarSoni > 0) {
        activeQuizzesCount += 1;
      }
      questionsCount += item.testlarSoni;
    }
    return {
      trackId: meta.id,
      groupTitle: meta.groupTitle,
      title: meta.title,
      shortTitle: meta.shortTitle,
      quizPrefix: meta.quizPrefix,
      itemsCount: trackItems.length,
      activeQuizzesCount,
      questionsCount,
      countsByType,
    };
  });
}

function toKursDarsAdminMeta(l: LoadedKursLesson): KursDarsAdminMeta {
  return {
    quizId: l.quizId,
    trackId: l.trackId,
    tur: l.tur,
    dars: l.dars,
    mavzu: l.mavzu,
    papka: l.papka || null,
    faol: l.faol !== false,
    otishChegarasiFoiz: l.otishChegarasiFoiz,
    testlarSoni: l.testlarSoni,
    mashqlarSoni: l.mashqlarSoni,
    updatedAt: l.updatedAt,
  };
}

/**
 * Admin API uchun darslar metama'lumoti (javob kalitlari aslo qaytarilmaydi!)
 */
export async function getKursDarslarAdminMeta(filter?: {
  trackId?: KursTrackId;
  tur?: KursContentType;
}): Promise<{
  darslar: KursDarsAdminMeta[];
  lastLoadedAt: string | null;
  tracksSummary: KursTrackSummary[];
}> {
  const isCacheStale =
    lastLoadedFromFirestoreMs > 0 &&
    Date.now() - lastLoadedFromFirestoreMs > KURS_AUTO_REFRESH_TTL_MS;
  if ((loadedItemsByQuizId.size === 0 || isCacheStale) && getFirestoreDb()) {
    try {
      await loadKursDarslarFromFirestore();
    } catch (err) {
      console.error("[KursRepository] Admin meta uchun yuklashda xatolik:", err);
    }
  }

  const darslar: KursDarsAdminMeta[] = getKursLessons(filter).map(toKursDarsAdminMeta);

  return {
    darslar,
    lastLoadedAt,
    tracksSummary: getKursTracksSummary(),
  };
}

/**
 * Admin Panel ko'zdan kechirish oynasi uchun xavfsiz ko'rinish (javob kalitlari va yechimlar ASLO qaytarilmaydi!)
 */
export async function getKursLessonSafePreview(rawId: string): Promise<KursDarsSafePreview | null> {
  if (loadedItemsByQuizId.size === 0 && getFirestoreDb()) {
    try {
      await loadKursDarslarFromFirestore();
    } catch (err) {
      console.error("[KursRepository] Preview uchun yuklashda xatolik:", err);
    }
  }
  const lesson = getKursItemByQuizId(rawId);
  if (!lesson) return null;

  const savollar = (lesson.quiz?.questions || []).map((q, idx) => ({
    index: idx + 1,
    id: q.id,
    savol: q.question,
    variantlar: [
      q.options[0] || "",
      q.options[1] || "",
      q.options[2] || "",
      q.options[3] || "",
    ] as [string, string, string, string],
  }));

  const mashqlar = (lesson.mashqlar || []).map((m, idx) => ({
    index: idx + 1,
    id: m.id,
    savol: m.savol,
  }));

  return {
    lesson: toKursDarsAdminMeta(lesson),
    savollar,
    mashqlar,
  };
}

/**
 * Admin Paneldan alohida kurs darsi holatini (faol/yashirin) yoki o'tish foizini yangilash
 */
export async function updateKursLessonConfig(
  rawId: string,
  patch: { faol?: boolean; otishChegarasiFoiz?: number; mavzu?: string }
): Promise<KursDarsAdminMeta> {
  if (loadedItemsByQuizId.size === 0 && getFirestoreDb()) {
    await loadKursDarslarFromFirestore();
  }
  const parsed = parseKursQuizId(rawId);
  if (!parsed) {
    throw new Error("Noto'g'ri kurs test ID formati.");
  }
  const existing = loadedItemsByQuizId.get(parsed.quizId);
  if (!existing) {
    throw new Error("Ushbu kurs darsi topilmadi.");
  }

  const nextFaol = patch.faol !== undefined ? Boolean(patch.faol) : existing.faol !== false;
  let nextPass = existing.otishChegarasiFoiz;
  let nextHasCustomPass = Boolean(existing.hasCustomPassThreshold);
  if (patch.otishChegarasiFoiz !== undefined) {
    const num = Number(patch.otishChegarasiFoiz);
    if (!Number.isInteger(num) || num < 1 || num > 100) {
      throw new Error("otishChegarasiFoiz 1 va 100 orasidagi butun son bo'lishi shart.");
    }
    nextPass = num;
    nextHasCustomPass = true;
  }

  let nextMavzu = existing.mavzu;
  if (patch.mavzu !== undefined) {
    const cleaned = cleanKursText(String(patch.mavzu));
    if (!cleaned) {
      throw new Error("Mavzu nomi bo'sh bo'lishi mumkin emas.");
    }
    nextMavzu = cleaned;
  }

  const nowIso = new Date().toISOString();
  const db = getFirestoreDb();
  if (db) {
    const docId = getKursFirestoreDocId(existing.trackId, existing.tur, existing.dars);
    const firestorePatch: Record<string, any> = {
      faol: nextFaol,
      updatedAt: nowIso,
    };
    if (patch.otishChegarasiFoiz !== undefined) {
      firestorePatch.otishChegarasiFoiz = nextPass;
    }
    if (patch.mavzu !== undefined) {
      firestorePatch.mavzu = nextMavzu;
    }
    await db
      .collection(FIRESTORE_COLLECTIONS.KURS_LESSONS)
      .doc(docId)
      .set(firestorePatch, { merge: true });
  }

  const trackMeta = getKursTrackMeta(existing.trackId);
  const nextTitle = existing.tur === "dars" ? `${existing.dars}-dars bo‘yicha test` : nextMavzu;
  const nextDescription =
    existing.trackId === "k0_ch1" && existing.tur === "dars"
      ? `📚 «Kimyo 0 dan» — ${existing.dars}-dars: ${nextMavzu}`
      : existing.tur === "dars"
      ? `📚 «${trackMeta.shortTitle}» — ${existing.dars}-dars: ${nextMavzu}`
      : existing.tur === "masala"
      ? `🧮 «${trackMeta.shortTitle}» — Masala to‘plami: ${nextMavzu}`
      : `📝 «${trackMeta.shortTitle}» — Nazorat testi: ${nextMavzu}`;

  const updatedQuiz = existing.quiz
    ? {
        ...existing.quiz,
        title: nextTitle,
        description: nextDescription,
        passThresholdPercent: nextPass,
      }
    : null;

  const updatedLesson: LoadedKursLesson = {
    ...existing,
    mavzu: nextMavzu,
    faol: nextFaol,
    otishChegarasiFoiz: nextPass,
    hasCustomPassThreshold: nextHasCustomPass,
    updatedAt: nowIso,
    quiz: updatedQuiz,
  };
  loadedItemsByQuizId.set(existing.quizId, updatedLesson);
  lastLoadedAt = nowIso;
  return toKursDarsAdminMeta(updatedLesson);
}

export function clearKursDarslarForTest(): void {
  stopKursAutoRefreshTimer();
  loadedItemsByQuizId.clear();
  lastLoadedAt = null;
  lastLoadedFromFirestoreMs = 0;
  reloadInFlight = null;
}
