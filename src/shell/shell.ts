import { Context } from "grammy";
import { getFirestoreDb, FIRESTORE_COLLECTIONS } from "../firebase/firestore.js";
import {
  getBotSettings,
  GroupShellMode,
  isValidGroupMode,
  getAdminContactUrl,
  resolveTrackIdFromGroupMode,
} from "../settings/botSettings.js";
import {
  ALL_KURS_TRACK_IDS,
  KursTrackId,
  normalizeKursTracksArray,
} from "../kurs/kursCatalog.js";

export type ShellResolution =
  | { shell: "asosiy" }
  | { shell: "kurs"; context: "group" | "private" }
  | {
      shell: "yopiq";
      reason: "group_disabled" | "not_participant" | "blocked" | "check_error";
    };

export type TrackShellResolution =
  | { shell: "asosiy" }
  | {
      shell: "kurs";
      context: "group" | "private";
      trackId: KursTrackId;
      allowedTracks: KursTrackId[];
    }
  | {
      shell: "yopiq";
      reason: "group_disabled" | "not_participant" | "blocked" | "check_error";
    };

export interface KursParticipantRecord {
  userId: number;
  ism: string;
  qoshilgan: string;
  qoshgan: string;
  bloklangan: boolean;
  tracks: KursTrackId[];
  updatedAt?: string;
}

const GROUP_MODE_CACHE_TTL_MS = 60_000; // 60 soniya
const PARTICIPANT_CACHE_TTL_MS = 10 * 60_000; // 10 daqiqa
const CHECK_ERROR_CACHE_TTL_MS = 30_000; // 30 soniya (vaqtinchalik xatolar uchun)

const groupModeCache = new Map<number, { mode: GroupShellMode; expiresAt: number }>();
const participantCache = new Map<
  number,
  {
    status: "participant" | "not_participant" | "blocked" | "check_error";
    tracks: KursTrackId[];
    expiresAt: number;
  }
>();

// Guruh o'chirilgan (ochiq_emas) bo'lganda faqat bir marta ogohlantirish yuborish uchun
const disabledNoticeSentGroups = new Set<number>();
// Ishlamaydigan (o'lik) kurs guruhlarini logga faqat bir marta yozish uchun
const loggedDeadKursGroups = new Set<number>();

// Lokal/test muhiti uchun xotiradagi zaxira
const memoryGroupModes = new Map<number, GroupShellMode>();
const memoryParticipants = new Map<number, KursParticipantRecord>();

const KURS_GROUP_MODES: readonly GroupShellMode[] = [
  "kurs",
  "kurs_k0_ch1",
  "kurs_k0_ch2",
  "kurs_org_0",
] as const;

export function invalidateGroupModeCache(chatId?: number): void {
  if (chatId !== undefined) {
    groupModeCache.delete(chatId);
    disabledNoticeSentGroups.delete(chatId);
    loggedDeadKursGroups.delete(chatId);
  } else {
    groupModeCache.clear();
    disabledNoticeSentGroups.clear();
    loggedDeadKursGroups.clear();
  }
  // Guruh rejimi o'zgarganda kurs guruhlari ro'yxati o'zgarishi mumkin, shuning uchun ishtirokchi keshini ham tozalaymiz
  participantCache.clear();
}

export function invalidateParticipantCache(userId?: number): void {
  if (userId !== undefined) {
    participantCache.delete(userId);
  } else {
    participantCache.clear();
  }
}

export function resetShellStateForTest(): void {
  groupModeCache.clear();
  participantCache.clear();
  disabledNoticeSentGroups.clear();
  loggedDeadKursGroups.clear();
  memoryGroupModes.clear();
  memoryParticipants.clear();
}

export async function getGroupShellMode(chatId: number): Promise<GroupShellMode> {
  const now = Date.now();
  const cached = groupModeCache.get(chatId);
  if (cached && now < cached.expiresAt) {
    return cached.mode;
  }

  const db = getFirestoreDb();
  if (!db) {
    const memMode = memoryGroupModes.get(chatId);
    if (memMode) {
      groupModeCache.set(chatId, { mode: memMode, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
      return memMode;
    }
    const settings = await getBotSettings();
    const fallbackMode: GroupShellMode = settings.defaultGroupMode || "asosiy";
    groupModeCache.set(chatId, { mode: fallbackMode, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
    return fallbackMode;
  }

  const docSnap = await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc(String(chatId)).get();
  if (!docSnap.exists) {
    const settings = await getBotSettings();
    const defaultMode: GroupShellMode = settings.defaultGroupMode || "asosiy";
    groupModeCache.set(chatId, { mode: defaultMode, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
    return defaultMode;
  }

  const data = docSnap.data() || {};
  const mode: GroupShellMode = isValidGroupMode(data.mode) ? data.mode : "asosiy";
  groupModeCache.set(chatId, { mode, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
  return mode;
}

export async function setGroupShellMode(
  chatId: number,
  mode: GroupShellMode
): Promise<{ chatId: number; mode: GroupShellMode; updatedAt: string }> {
  if (!isValidGroupMode(mode)) {
    throw new Error(
      "Noto'g'ri mode qiymati. Ruxsat etilgan: 'asosiy' | 'kurs' | 'kurs_k0_ch1' | 'kurs_k0_ch2' | 'kurs_org_0' | 'ochiq_emas'."
    );
  }

  const updatedAt = new Date().toISOString();
  const db = getFirestoreDb();
  if (db) {
    await db
      .collection(FIRESTORE_COLLECTIONS.GROUPS)
      .doc(String(chatId))
      .set(
        {
          chatId,
          mode,
          updatedAt,
        },
        { merge: true }
      );
  } else {
    memoryGroupModes.set(chatId, mode);
  }

  invalidateGroupModeCache(chatId);
  groupModeCache.set(chatId, { mode, expiresAt: Date.now() + GROUP_MODE_CACHE_TTL_MS });
  return { chatId, mode, updatedAt };
}

function isActiveChatMemberStatus(member: any): boolean {
  if (!member || typeof member.status !== "string") return false;
  if (
    member.status === "creator" ||
    member.status === "administrator" ||
    member.status === "member"
  ) {
    return true;
  }
  if (member.status === "restricted" && member.is_member !== false) {
    return true;
  }
  return false;
}

function classifyDeadGroupError(err: any): "kicked" | "left" | "unknown" | null {
  const desc = String(err?.description || err?.message || "").toLowerCase();
  if (desc.includes("bot was kicked")) {
    return "kicked";
  }
  if (desc.includes("bot is not a member")) {
    return "left";
  }
  if (
    desc.includes("chat not found") ||
    desc.includes("group chat was upgraded to a supergroup")
  ) {
    return "unknown";
  }
  return null;
}

async function getKursGroupsByTrack(): Promise<Map<KursTrackId, number[]>> {
  const byTrack = new Map<KursTrackId, number[]>();
  const add = (trackId: KursTrackId, chatId: number) => {
    const arr = byTrack.get(trackId) ?? [];
    if (!arr.includes(chatId)) arr.push(chatId);
    byTrack.set(trackId, arr);
  };

  const db = getFirestoreDb();
  if (!db) {
    for (const [chatId, mode] of memoryGroupModes.entries()) {
      const trackId = resolveTrackIdFromGroupMode(mode);
      if (trackId) add(trackId, chatId);
    }
    return byTrack;
  }

  const snaps = await Promise.all(
    KURS_GROUP_MODES.map((m) =>
      db.collection(FIRESTORE_COLLECTIONS.GROUPS).where("mode", "==", m).get()
    )
  );

  for (const snap of snaps) {
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      if (data.status === "kicked" || data.status === "left" || data.status === "unknown") {
        continue;
      }
      const trackId = resolveTrackIdFromGroupMode(data.mode);
      const id = Number(data.chatId ?? doc.id);
      if (trackId && Number.isFinite(id) && id < 0) {
        add(trackId, id);
      }
    }
  }

  return byTrack;
}

function parseParticipantRecord(userId: number, d: Record<string, any>): KursParticipantRecord {
  const tracks =
    d.tracks !== undefined ? normalizeKursTracksArray(d.tracks, []) : (["k0_ch1"] as KursTrackId[]);
  return {
    userId: Number(d.userId ?? userId),
    ism: typeof d.ism === "string" ? d.ism : "",
    qoshilgan: typeof d.qoshilgan === "string" ? d.qoshilgan : "",
    qoshgan: typeof d.qoshgan === "string" ? d.qoshgan : "admin",
    bloklangan: Boolean(d.bloklangan),
    tracks,
    updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : undefined,
  };
}

export async function resolvePrivateTrackAccess(
  ctx: Context,
  userId: number
): Promise<{
  status: "participant" | "not_participant" | "blocked" | "check_error";
  tracks: KursTrackId[];
}> {
  const now = Date.now();
  const cached = participantCache.get(userId);
  if (cached && now < cached.expiresAt) {
    return { status: cached.status, tracks: [...cached.tracks] };
  }

  const db = getFirestoreDb();
  if (!db && process.env.NODE_ENV === "production") {
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return { status: "check_error", tracks: [] };
  }

  const grantedTracks = new Set<KursTrackId>();

  // 1-qadam: kurs_ishtirokchilari/{userId} ni tekshirish (bloklangan: true barcha kurslardan bloklaydi!)
  try {
    let record: KursParticipantRecord | undefined;
    if (db) {
      const docSnap = await db
        .collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS)
        .doc(String(userId))
        .get();
      if (docSnap.exists) {
        const d = docSnap.data() || {};
        if (!d.deleted) {
          record = parseParticipantRecord(userId, d);
        }
      }
    } else {
      record = memoryParticipants.get(userId);
    }

    if (record) {
      if (record.bloklangan) {
        participantCache.set(userId, {
          status: "blocked",
          tracks: [],
          expiresAt: now + PARTICIPANT_CACHE_TTL_MS,
        });
        return { status: "blocked", tracks: [] };
      }
      for (const tr of record.tracks) {
        grantedTracks.add(tr);
      }
    }
  } catch (err) {
    console.error(`[Shell] kurs_ishtirokchilari tekshirishda xatolik (userId: ${userId}):`, err);
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return { status: "check_error", tracks: [] };
  }

  // Agar foydalanuvchi barcha mavjud tracklarga allaqachon ega bo'lsa, Telegram API chaqiruvisiz qaytaramiz
  const missingTracks = ALL_KURS_TRACK_IDS.filter((id) => !grantedTracks.has(id));
  if (missingTracks.length === 0) {
    const tracks = ALL_KURS_TRACK_IDS.filter((id) => grantedTracks.has(id));
    participantCache.set(userId, {
      status: "participant",
      tracks,
      expiresAt: now + PARTICIPANT_CACHE_TTL_MS,
    });
    return { status: "participant", tracks };
  }

  // 2-qadam: Yetishmagan tracklar uchun yopiq guruhlarda getChatMember orqali a'zolikni tekshirish
  let groupsByTrack: Map<KursTrackId, number[]>;
  try {
    groupsByTrack = await getKursGroupsByTrack();
  } catch (err) {
    console.error(`[Shell] Kurs guruhlarini olishda xatolik (userId: ${userId}):`, err);
    if (grantedTracks.size > 0) {
      const tracks = ALL_KURS_TRACK_IDS.filter((id) => grantedTracks.has(id));
      return { status: "participant", tracks };
    }
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return { status: "check_error", tracks: [] };
  }

  let hadApiError = false;
  for (const trackId of missingTracks) {
    const groupIds = groupsByTrack.get(trackId) ?? [];
    for (const groupChatId of groupIds) {
      try {
        if (typeof ctx.api?.getChatMember !== "function") {
          hadApiError = true;
          continue;
        }
        const member = await ctx.api.getChatMember(groupChatId, userId);
        if (isActiveChatMemberStatus(member)) {
          grantedTracks.add(trackId);
          break;
        }
      } catch (err: any) {
        const desc = String(err?.description || err?.message || "").toLowerCase();
        if (desc.includes("user not found") || desc.includes("participant_id_invalid")) {
          continue;
        }

        const deadStatus = classifyDeadGroupError(err);
        if (deadStatus) {
          if (!loggedDeadKursGroups.has(groupChatId)) {
            loggedDeadKursGroups.add(groupChatId);
            console.warn(
              `[Shell] Kurs guruhi (${groupChatId}) faol emas (${deadStatus}): ${err?.description || err?.message || err}`
            );
          }
          if (db) {
            const nowIso = new Date().toISOString();
            await db
              .collection(FIRESTORE_COLLECTIONS.GROUPS)
              .doc(String(groupChatId))
              .set(
                {
                  status: deadStatus,
                  statusUpdatedAt: nowIso,
                  updatedAt: nowIso,
                },
                { merge: true }
              )
              .catch((updateErr) => {
                console.warn(
                  `[Shell] Guruh (${groupChatId}) statusini yangilashda xatolik:`,
                  updateErr
                );
              });
          }
          continue;
        }

        console.error(
          `[Shell] getChatMember xatoligi (group: ${groupChatId}, user: ${userId}):`,
          err
        );
        hadApiError = true;
      }
    }
  }

  const tracks = ALL_KURS_TRACK_IDS.filter((id) => grantedTracks.has(id));
  if (tracks.length > 0) {
    participantCache.set(userId, {
      status: "participant",
      tracks,
      expiresAt: now + (hadApiError ? CHECK_ERROR_CACHE_TTL_MS : PARTICIPANT_CACHE_TTL_MS),
    });
    return { status: "participant", tracks };
  }

  if (hadApiError) {
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return { status: "check_error", tracks: [] };
  }

  participantCache.set(userId, {
    status: "not_participant",
    tracks: [],
    expiresAt: now + PARTICIPANT_CACHE_TTL_MS,
  });
  return { status: "not_participant", tracks: [] };
}

export async function checkPrivateKursParticipation(
  ctx: Context,
  userId: number
): Promise<"participant" | "not_participant" | "blocked" | "check_error"> {
  const res = await resolvePrivateTrackAccess(ctx, userId);
  return res.status;
}

/**
 * Inline query (@jdakimyoquizbot ...) uchun foydalanuvchiga ruxsat etilgan kurs bo'limlari.
 * Fail-closed: xatolik bo'lsa [] qaytaradi.
 */
export async function getUserAllowedKursTracksInInlineQuery(
  ctx: Context,
  userId?: number,
  adminTelegramId?: string
): Promise<KursTrackId[]> {
  if (!userId || !Number.isInteger(userId) || userId <= 0) {
    return [];
  }

  const configuredAdminId = (adminTelegramId ?? process.env.ADMIN_TELEGRAM_ID ?? "").trim();
  if (configuredAdminId && String(userId) === configuredAdminId) {
    return [...ALL_KURS_TRACK_IDS];
  }

  try {
    const res = await resolvePrivateTrackAccess(ctx, userId);
    return res.status === "participant" ? res.tracks : [];
  } catch (err) {
    console.error(`[Shell] Inline query ruxsat tekshiruvida xatolik (userId: ${userId}):`, err);
    return [];
  }
}

/**
 * Eski boolean yordamchi — foydalanuvchi kamida bitta kursga ruxsati bormi.
 */
export async function canUserAccessKursInInlineQuery(
  ctx: Context,
  userId?: number,
  adminTelegramId?: string
): Promise<boolean> {
  const tracks = await getUserAllowedKursTracksInInlineQuery(ctx, userId, adminTelegramId);
  return tracks.length > 0;
}

/**
 * Har qanday buyruq yoki callback kelganda qobiq va aniq kurs track'ini aniqlash:
 * - Guruhda: guruhning mode qiymatiga qarab ("asosiy" | "kurs*" | "ochiq_emas")
 * - Shaxsiy chatda: foydalanuvchining ruxsati bor kurs track'lariga qarab
 */
export async function resolveTrackShell(ctx: Context): Promise<TrackShellResolution> {
  const chatType = ctx.chat?.type;
  const chatId = ctx.chat?.id;

  if (chatType === "group" || chatType === "supergroup") {
    if (!chatId) {
      return { shell: "asosiy" };
    }
    try {
      const mode = await getGroupShellMode(chatId);
      const trackId = resolveTrackIdFromGroupMode(mode);
      if (trackId) {
        return {
          shell: "kurs",
          context: "group",
          trackId,
          allowedTracks: [trackId],
        };
      }
      if (mode === "ochiq_emas") {
        return { shell: "yopiq", reason: "group_disabled" };
      }
      return { shell: "asosiy" };
    } catch (err) {
      console.error(`[Shell] Guruh rejimini aniqlashda xatolik (chatId: ${chatId}):`, err);
      return { shell: "yopiq", reason: "check_error" };
    }
  }

  if (chatType === "private") {
    const userId = ctx.from?.id;
    if (!userId) {
      return { shell: "yopiq", reason: "not_participant" };
    }
    const access = await resolvePrivateTrackAccess(ctx, userId);
    if (access.status === "participant" && access.tracks.length > 0) {
      return {
        shell: "kurs",
        context: "private",
        trackId: access.tracks[0],
        allowedTracks: access.tracks,
      };
    }
    return {
      shell: "yopiq",
      reason: access.status === "participant" ? "not_participant" : access.status,
    };
  }

  return { shell: "yopiq", reason: "not_participant" };
}

/**
 * Qat'iy eski ShellResolution ko'rinishi (mavjud testlar bilan to'liq moslik uchun).
 */
export async function resolveShell(ctx: Context): Promise<ShellResolution> {
  const resolved = await resolveTrackShell(ctx);
  if (resolved.shell === "kurs") {
    return { shell: "kurs", context: resolved.context };
  }
  return resolved;
}

/**
 * mode === "ochiq_emas" bo'lgan guruhda spam qilmasdan bir marta ogohlantirish xabarini yuborish
 */
export async function replyGroupDisabledOnce(ctx: Context): Promise<void> {
  const chatId = ctx.chat?.id;
  const settings = await getBotSettings();
  const msg = `⚠️ Bu guruhda bot faol emas. Adminga murojaat: ${settings.adminContact}`;

  if (ctx.callbackQuery) {
    try {
      await ctx.answerCallbackQuery({ text: msg, show_alert: true });
    } catch {
      // ignore
    }
    return;
  }

  if (chatId !== undefined) {
    if (disabledNoticeSentGroups.has(chatId)) {
      return;
    }
    disabledNoticeSentGroups.add(chatId);
  }

  await ctx.reply(msg);
}

/**
 * Shaxsiy chatda kurs a'zosi bo'lmagan yoki bloklangan foydalanuvchiga javob
 */
export async function replyPrivateNotParticipant(
  ctx: Context,
  reason: "not_participant" | "blocked" | "check_error"
): Promise<void> {
  if (reason === "check_error") {
    const errText = "⚠️ Hozir tekshirib bo‘lmadi, birozdan so‘ng urinib ko‘ring.";
    if (ctx.callbackQuery) {
      try {
        await ctx.answerCallbackQuery({ text: errText, show_alert: true });
      } catch {
        // ignore
      }
      return;
    }
    await ctx.reply(errText);
    return;
  }

  const settings = await getBotSettings();
  const adminContact = settings.adminContact;
  const adminUrl = getAdminContactUrl(adminContact);

  if (ctx.callbackQuery) {
    try {
      await ctx.answerCallbackQuery({
        text: `Bu bot shaxsiy chatda faqat «Kimyo 0 dan» kursi ishtirokchilari uchun ishlaydi. Murojaat: ${adminContact}`,
        show_alert: true,
      });
    } catch {
      // ignore
    }
    return;
  }

  const firstName = ctx.from?.first_name ? `, ${ctx.from.first_name}` : "";
  const text =
    `👋 Assalomu alaykum${firstName}!\n` +
    `Bu bot shaxsiy chatda faqat «Kimyo 0 dan» kursi ishtirokchilari uchun ishlaydi.\n` +
    `Kursga qo‘shilish yoki savollar bo‘yicha adminga murojaat qiling: ${adminContact}`;

  await ctx.reply(text, {
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "✉️ Adminga yozish",
            url: adminUrl,
          },
        ],
      ],
    },
  });
}

// ============================================================================
// Kurs ishtirokchilari CRUD (Admin API va testlar uchun)
// ============================================================================

export async function listKursParticipants(options?: {
  search?: string;
  trackId?: KursTrackId;
  page?: number;
  limit?: number;
}): Promise<{
  items: KursParticipantRecord[];
  total: number;
  page: number;
  limit: number;
}> {
  const page = Math.max(1, Number(options?.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(options?.limit) || 50));
  const search = (options?.search || "").trim().toLowerCase();

  const db = getFirestoreDb();
  let all: KursParticipantRecord[] = [];

  if (db) {
    const snap = await db.collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS).get();
    all = snap.docs
      .filter((doc) => {
        const d = doc.data() || {};
        return !d.deleted;
      })
      .map((doc) => parseParticipantRecord(Number(doc.id), doc.data() || {}));
  } else {
    all = Array.from(memoryParticipants.values()).map((r) => ({ ...r, tracks: [...r.tracks] }));
  }

  all.sort((a, b) => (b.qoshilgan || "").localeCompare(a.qoshilgan || ""));

  let filtered = search
    ? all.filter(
        (item) =>
          String(item.userId).includes(search) ||
          (item.ism || "").toLowerCase().includes(search)
      )
    : all;

  if (options?.trackId) {
    filtered = filtered.filter((item) => item.tracks.includes(options.trackId!));
  }

  const total = filtered.length;
  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);

  return { items, total, page, limit };
}

export async function addKursParticipant(params: {
  userId: number;
  ism?: string;
  qoshgan?: string;
  tracks?: KursTrackId[];
}): Promise<KursParticipantRecord> {
  const userId = Number(params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error("userId musbat butun son bo'lishi shart.");
  }

  const ism = typeof params.ism === "string" ? params.ism.trim().slice(0, 120) : "";
  const tracks = normalizeKursTracksArray(params.tracks, ["k0_ch1"]);
  const nowIso = new Date().toISOString();

  const record: KursParticipantRecord = {
    userId,
    ism,
    qoshilgan: nowIso,
    qoshgan: params.qoshgan || "admin",
    bloklangan: false,
    tracks,
    updatedAt: nowIso,
  };

  const db = getFirestoreDb();
  if (db) {
    await db
      .collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS)
      .doc(String(userId))
      .set(record, { merge: true });
  } else {
    memoryParticipants.set(userId, record);
  }

  invalidateParticipantCache(userId);
  return { ...record, tracks: [...record.tracks] };
}

export async function updateKursParticipant(
  userId: number,
  patch: { bloklangan?: boolean; tracks?: KursTrackId[]; ism?: string }
): Promise<KursParticipantRecord> {
  const numId = Number(userId);
  if (!Number.isInteger(numId) || numId <= 0) {
    throw new Error("userId musbat butun son bo'lishi shart.");
  }

  const nowIso = new Date().toISOString();
  const db = getFirestoreDb();

  if (db) {
    const docRef = db.collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS).doc(String(numId));
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data() || {} : {};
    const existingTracks =
      existing.tracks !== undefined
        ? normalizeKursTracksArray(existing.tracks, [])
        : (["k0_ch1"] as KursTrackId[]);
    const record: KursParticipantRecord = {
      userId: numId,
      ism:
        typeof patch.ism === "string"
          ? patch.ism.trim().slice(0, 120)
          : typeof existing.ism === "string"
          ? existing.ism
          : "",
      qoshilgan: typeof existing.qoshilgan === "string" ? existing.qoshilgan : nowIso,
      qoshgan: typeof existing.qoshgan === "string" ? existing.qoshgan : "admin",
      bloklangan:
        patch.bloklangan !== undefined ? Boolean(patch.bloklangan) : Boolean(existing.bloklangan),
      tracks:
        patch.tracks !== undefined ? normalizeKursTracksArray(patch.tracks, []) : existingTracks,
      updatedAt: nowIso,
    };
    await docRef.set(record, { merge: true });
    invalidateParticipantCache(numId);
    return { ...record, tracks: [...record.tracks] };
  }

  const existing = memoryParticipants.get(numId);
  const record: KursParticipantRecord = {
    userId: numId,
    ism: typeof patch.ism === "string" ? patch.ism.trim().slice(0, 120) : existing?.ism || "",
    qoshilgan: existing?.qoshilgan || nowIso,
    qoshgan: existing?.qoshgan || "admin",
    bloklangan:
      patch.bloklangan !== undefined ? Boolean(patch.bloklangan) : Boolean(existing?.bloklangan),
    tracks:
      patch.tracks !== undefined
        ? normalizeKursTracksArray(patch.tracks, [])
        : existing?.tracks || ["k0_ch1"],
    updatedAt: nowIso,
  };
  memoryParticipants.set(numId, record);
  invalidateParticipantCache(numId);
  return { ...record, tracks: [...record.tracks] };
}

export async function updateKursParticipantBlockStatus(
  userId: number,
  bloklangan: boolean
): Promise<KursParticipantRecord> {
  return updateKursParticipant(userId, { bloklangan });
}

export async function deleteKursParticipant(userId: number): Promise<boolean> {
  const numId = Number(userId);
  if (!Number.isInteger(numId) || numId <= 0) {
    throw new Error("userId musbat butun son bo'lishi shart.");
  }

  const db = getFirestoreDb();
  if (db) {
    const docRef = db.collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS).doc(String(numId));
    if (typeof (docRef as any).delete === "function") {
      await (docRef as any).delete();
    } else {
      await docRef.set({ deleted: true, bloklangan: false }, { merge: false });
    }
  } else {
    memoryParticipants.delete(numId);
  }

  invalidateParticipantCache(numId);
  return true;
}
