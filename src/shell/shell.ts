import { Context } from "grammy";
import { getFirestoreDb, FIRESTORE_COLLECTIONS } from "../firebase/firestore.js";
import { escapeHtml } from "../quiz/quizManager.js";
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
  parseKursQuizId,
} from "../kurs/kursCatalog.js";

export type TrackAccessRestrictions = Partial<Record<KursTrackId, string[] | null>>;

export interface GroupAccessConfig {
  mode: GroupShellMode;
  cohortLabel: string | null;
  unlockedQuizIds: string[] | null;
  status?: "active" | "left" | "kicked" | "unknown";
}

export type ShellResolution =
  | { shell: "asosiy" }
  | { shell: "kurs"; context: "group" | "private" }
  | {
      shell: "yopiq";
      reason: "group_disabled" | "not_participant" | "blocked" | "check_error";
    };

export type TrackShellResolution =
  | {
      shell: "asosiy";
      context?: "group" | "private";
      hasPublicPrivateAccess?: boolean;
      publicPrivateExpiresAt?: string | null;
    }
  | {
      shell: "kurs";
      context: "group" | "private";
      trackId: KursTrackId;
      allowedTracks: KursTrackId[];
      allowedQuizIdsByTrack?: TrackAccessRestrictions;
      cohortLabel?: string | null;
      memberGroupChatIds?: number[];
      hasPublicPrivateAccess?: boolean;
      publicPrivateExpiresAt?: string | null;
    }
  | {
      shell: "yopiq";
      reason: "group_disabled" | "not_participant" | "blocked" | "check_error";
    };

export interface PublicPrivateAccessInfo {
  enabled: boolean;
  expiresAt: string | null;
  expired: boolean;
  grantedAt: string | null;
  grantedBy: string | null;
}

export interface KursParticipantRecord {
  userId: number;
  ism: string;
  qoshilgan: string;
  qoshgan: string;
  bloklangan: boolean;
  tracks: KursTrackId[];
  cohortGroupId?: number | null;
  unlockedQuizIds?: string[] | null;
  updatedAt?: string;
}

export function normalizeUnlockedQuizIds(
  raw: unknown,
  filterTrackId?: KursTrackId
): string[] | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw)) {
    return null;
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const parsed = parseKursQuizId(item.trim());
    if (!parsed) continue;
    if (filterTrackId && parsed.trackId !== filterTrackId) continue;
    if (!seen.has(parsed.quizId)) {
      seen.add(parsed.quizId);
      out.push(parsed.quizId);
    }
  }
  return out;
}

export function isKursQuizUnlocked(
  rawQuizId: string,
  allowedQuizIdsByTrack?: TrackAccessRestrictions
): boolean {
  if (!allowedQuizIdsByTrack) return true;
  const parsed = parseKursQuizId(rawQuizId);
  if (!parsed) return true;
  const trackRestriction = allowedQuizIdsByTrack[parsed.trackId];
  if (trackRestriction === null || trackRestriction === undefined) {
    return true;
  }
  return trackRestriction.includes(parsed.quizId);
}

export function filterUnlockedKursLessons<
  T extends { quizId: string; trackId: KursTrackId },
>(lessons: T[], allowedQuizIdsByTrack?: TrackAccessRestrictions): T[] {
  if (!allowedQuizIdsByTrack) return lessons;
  return lessons.filter((item) => isKursQuizUnlocked(item.quizId, allowedQuizIdsByTrack));
}

const GROUP_MODE_CACHE_TTL_MS = 60_000; // 60 soniya
const PARTICIPANT_CACHE_TTL_MS = 10 * 60_000; // 10 daqiqa
const CHECK_ERROR_CACHE_TTL_MS = 30_000; // 30 soniya (vaqtinchalik xatolar uchun)
const MAX_SHELL_CACHE_SIZE = 5000;

class BoundedMap<K, V> extends Map<K, V> {
  constructor(private readonly maxSize: number) {
    super();
  }
  override set(key: K, value: V): this {
    if (!this.has(key) && this.size >= this.maxSize) {
      const oldestKey = this.keys().next().value;
      if (oldestKey !== undefined) this.delete(oldestKey);
    }
    return super.set(key, value);
  }
}

const groupModeCache = new BoundedMap<number, { config: GroupAccessConfig; expiresAt: number }>(MAX_SHELL_CACHE_SIZE);
const participantCache = new BoundedMap<
  number,
  {
    status: "participant" | "not_participant" | "blocked" | "check_error";
    tracks: KursTrackId[];
    allowedQuizIdsByTrack: TrackAccessRestrictions;
    memberGroupChatIds: number[];
    expiresAt: number;
  }
>(MAX_SHELL_CACHE_SIZE);

// Guruh o'chirilgan (ochiq_emas) bo'lganda faqat bir marta ogohlantirish yuborish uchun
const disabledNoticeSentGroups = new Set<number>();
// Ishlamaydigan (o'lik) kurs guruhlarini logga faqat bir marta yozish uchun
const loggedDeadKursGroups = new Set<number>();

// Lokal/test muhiti uchun xotiradagi zaxira
const memoryGroupConfigs = new Map<number, GroupAccessConfig>();
const memoryParticipants = new Map<number, KursParticipantRecord>();
const memoryPublicPrivateAccess = new Map<number, PublicPrivateAccessInfo>();
const publicPrivateCache = new BoundedMap<number, { info: PublicPrivateAccessInfo; expiresAtMs: number }>(MAX_SHELL_CACHE_SIZE);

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
  // Guruh rejimi yoki ochiq testlari o'zgarganda ishtirokchi keshini ham tozalaymiz
  participantCache.clear();
}

export function invalidateParticipantCache(userId?: number): void {
  if (userId !== undefined) {
    participantCache.delete(userId);
    publicPrivateCache.delete(userId);
  } else {
    participantCache.clear();
    publicPrivateCache.clear();
  }
}

export function resetShellStateForTest(): void {
  groupModeCache.clear();
  participantCache.clear();
  publicPrivateCache.clear();
  disabledNoticeSentGroups.clear();
  loggedDeadKursGroups.clear();
  memoryGroupConfigs.clear();
  memoryParticipants.clear();
  memoryPublicPrivateAccess.clear();
}

export async function getGroupAccessConfig(chatId: number): Promise<GroupAccessConfig> {
  const now = Date.now();
  const cached = groupModeCache.get(chatId);
  if (cached && now < cached.expiresAt) {
    return {
      mode: cached.config.mode,
      cohortLabel: cached.config.cohortLabel,
      unlockedQuizIds: cached.config.unlockedQuizIds
        ? [...cached.config.unlockedQuizIds]
        : null,
      status: cached.config.status || "active",
    };
  }

  const db = getFirestoreDb();
  if (!db) {
    const memCfg = memoryGroupConfigs.get(chatId);
    if (memCfg) {
      groupModeCache.set(chatId, { config: memCfg, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
      return {
        mode: memCfg.mode,
        cohortLabel: memCfg.cohortLabel,
        unlockedQuizIds: memCfg.unlockedQuizIds ? [...memCfg.unlockedQuizIds] : null,
      };
    }
    const settings = await getBotSettings();
    const fallbackConfig: GroupAccessConfig = {
      mode: settings.defaultGroupMode || "asosiy",
      cohortLabel: null,
      unlockedQuizIds: null,
    };
    groupModeCache.set(chatId, { config: fallbackConfig, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
    return fallbackConfig;
  }

  const docSnap = await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc(String(chatId)).get();
  if (!docSnap.exists) {
    const settings = await getBotSettings();
    const defaultConfig: GroupAccessConfig = {
      mode: settings.defaultGroupMode || "asosiy",
      cohortLabel: null,
      unlockedQuizIds: null,
    };
    groupModeCache.set(chatId, { config: defaultConfig, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
    return defaultConfig;
  }

  const data = docSnap.data() || {};
  const mode: GroupShellMode = isValidGroupMode(data.mode) ? data.mode : "asosiy";
  const trackId = resolveTrackIdFromGroupMode(mode) ?? undefined;
  const cohortLabel =
    typeof data.cohortLabel === "string" && data.cohortLabel.trim()
      ? data.cohortLabel.trim().slice(0, 80)
      : null;
  const unlockedQuizIds = Array.isArray(data.unlockedQuizIds)
    ? normalizeUnlockedQuizIds(data.unlockedQuizIds, trackId)
    : null;
  const status: GroupAccessConfig["status"] =
    data.status === "left" || data.status === "kicked" || data.status === "unknown"
      ? data.status
      : "active";
  const config: GroupAccessConfig = { mode, cohortLabel, unlockedQuizIds, status };
  groupModeCache.set(chatId, { config, expiresAt: now + GROUP_MODE_CACHE_TTL_MS });
  return {
    mode,
    cohortLabel,
    unlockedQuizIds: unlockedQuizIds ? [...unlockedQuizIds] : null,
    status,
  };
}

export async function getGroupShellMode(chatId: number): Promise<GroupShellMode> {
  const cfg = await getGroupAccessConfig(chatId);
  return cfg.mode;
}

export async function setGroupAccessConfig(
  chatId: number,
  patch: {
    mode?: GroupShellMode;
    cohortLabel?: string | null;
    unlockedQuizIds?: string[] | null;
  }
): Promise<{
  chatId: number;
  mode: GroupShellMode;
  cohortLabel: string | null;
  unlockedQuizIds: string[] | null;
  updatedAt: string;
}> {
  if (patch.mode !== undefined && !isValidGroupMode(patch.mode)) {
    throw new Error(
      "Noto'g'ri mode qiymati. Ruxsat etilgan: 'asosiy' | 'kurs' | 'kurs_k0_ch1' | 'kurs_k0_ch2' | 'kurs_org_0' | 'ochiq_emas'."
    );
  }

  const existing: GroupAccessConfig = await getGroupAccessConfig(chatId).catch(() => ({
    mode: "asosiy" as GroupShellMode,
    cohortLabel: null,
    unlockedQuizIds: null,
    status: "active" as const,
  }));

  const nextMode: GroupShellMode = patch.mode !== undefined ? patch.mode : existing.mode;
  const nextTrack = resolveTrackIdFromGroupMode(nextMode);
  const prevTrack = resolveTrackIdFromGroupMode(existing.mode);

  const nextCohortLabel =
    patch.cohortLabel !== undefined
      ? typeof patch.cohortLabel === "string" && patch.cohortLabel.trim()
        ? patch.cohortLabel.trim().slice(0, 80)
        : null
      : existing.cohortLabel;

  let nextUnlockedQuizIds: string[] | null;
  if (!nextTrack) {
    nextUnlockedQuizIds = null;
  } else if (patch.unlockedQuizIds !== undefined) {
    nextUnlockedQuizIds =
      patch.unlockedQuizIds === null
        ? null
        : normalizeUnlockedQuizIds(patch.unlockedQuizIds, nextTrack);
  } else if (prevTrack && prevTrack !== nextTrack) {
    // Boshqa kurs bo'limiga o'tkazilganda eski bo'lim testlari bilan qulflanib qolmasligi uchun ochiq holatga qaytadi
    nextUnlockedQuizIds = null;
  } else {
    nextUnlockedQuizIds = existing.unlockedQuizIds;
  }

  const updatedAt = new Date().toISOString();
  const db = getFirestoreDb();
  if (db) {
    const docRef = db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc(String(chatId));
    const snap = await docRef.get().catch(() => null);
    const prevData = snap && snap.exists ? snap.data() || {} : null;
    await docRef.set(
      {
        chatId,
        ...(!prevData?.title
          ? { title: `Guruh ${chatId}`, titleLower: `guruh ${chatId}` }
          : {}),
        ...(!prevData?.type ? { type: "supergroup" } : {}),
        ...(!prevData?.status ? { status: "active" } : {}),
        ...(!prevData?.lastActivity ? { lastActivity: updatedAt } : {}),
        mode: nextMode,
        cohortLabel: nextCohortLabel,
        unlockedQuizIds: nextUnlockedQuizIds,
        updatedAt,
      },
      { merge: true }
    );
  } else {
    memoryGroupConfigs.set(chatId, {
      mode: nextMode,
      cohortLabel: nextCohortLabel,
      unlockedQuizIds: nextUnlockedQuizIds ? [...nextUnlockedQuizIds] : null,
    });
  }

  const savedConfig: GroupAccessConfig = {
    mode: nextMode,
    cohortLabel: nextCohortLabel,
    unlockedQuizIds: nextUnlockedQuizIds ? [...nextUnlockedQuizIds] : null,
    status: existing.status || "active",
  };
  invalidateGroupModeCache(chatId);
  groupModeCache.set(chatId, { config: savedConfig, expiresAt: Date.now() + GROUP_MODE_CACHE_TTL_MS });
  return {
    chatId,
    mode: nextMode,
    cohortLabel: nextCohortLabel,
    unlockedQuizIds: nextUnlockedQuizIds ? [...nextUnlockedQuizIds] : null,
    updatedAt,
  };
}

export async function setGroupShellMode(
  chatId: number,
  mode: GroupShellMode
): Promise<{ chatId: number; mode: GroupShellMode; updatedAt: string }> {
  const res = await setGroupAccessConfig(chatId, { mode });
  return { chatId: res.chatId, mode: res.mode, updatedAt: res.updatedAt };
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

interface KursGroupEntry {
  chatId: number;
  trackId: KursTrackId;
  unlockedQuizIds: string[] | null;
}

async function getKursGroupsByTrack(): Promise<Map<KursTrackId, KursGroupEntry[]>> {
  const byTrack = new Map<KursTrackId, KursGroupEntry[]>();
  const add = (entry: KursGroupEntry) => {
    const arr = byTrack.get(entry.trackId) ?? [];
    if (!arr.some((x) => x.chatId === entry.chatId)) arr.push(entry);
    byTrack.set(entry.trackId, arr);
  };

  const db = getFirestoreDb();
  if (!db) {
    for (const [chatId, cfg] of memoryGroupConfigs.entries()) {
      const trackId = resolveTrackIdFromGroupMode(cfg.mode);
      if (trackId) {
        add({
          chatId,
          trackId,
          unlockedQuizIds: cfg.unlockedQuizIds ? [...cfg.unlockedQuizIds] : null,
        });
      }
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
        const unlockedQuizIds = Array.isArray(data.unlockedQuizIds)
          ? normalizeUnlockedQuizIds(data.unlockedQuizIds, trackId)
          : null;
        add({ chatId: id, trackId, unlockedQuizIds });
      }
    }
  }

  return byTrack;
}

function parseParticipantRecord(userId: number, d: Record<string, any>): KursParticipantRecord {
  const tracks =
    d.tracks !== undefined ? normalizeKursTracksArray(d.tracks, []) : (["k0_ch1"] as KursTrackId[]);
  const rawCohort = d.cohortGroupId !== undefined && d.cohortGroupId !== null ? Number(d.cohortGroupId) : null;
  const cohortGroupId =
    rawCohort !== null && Number.isInteger(rawCohort) && rawCohort < 0 ? rawCohort : null;
  const unlockedQuizIds = Array.isArray(d.unlockedQuizIds)
    ? normalizeUnlockedQuizIds(d.unlockedQuizIds)
    : null;
  return {
    userId: Number(d.userId ?? userId),
    ism: typeof d.ism === "string" ? d.ism : "",
    qoshilgan: typeof d.qoshilgan === "string" ? d.qoshilgan : "",
    qoshgan: typeof d.qoshgan === "string" ? d.qoshgan : "admin",
    bloklangan: Boolean(d.bloklangan),
    tracks,
    ...(cohortGroupId !== null ? { cohortGroupId } : {}),
    ...(unlockedQuizIds !== null ? { unlockedQuizIds } : {}),
    updatedAt: typeof d.updatedAt === "string" ? d.updatedAt : undefined,
  };
}

function mergeTrackRestriction(
  map: TrackAccessRestrictions,
  trackId: KursTrackId,
  incoming: string[] | null
): void {
  if (incoming === null) {
    map[trackId] = null;
    return;
  }
  const current = map[trackId];
  if (current === null) {
    // Allaqachon cheklovsiz ruxsati bor
    return;
  }
  const filtered = incoming.filter((qid) => parseKursQuizId(qid)?.trackId === trackId);
  if (current === undefined) {
    map[trackId] = [...filtered];
    return;
  }
  const merged = new Set<string>([...current, ...filtered]);
  map[trackId] = Array.from(merged);
}

function cloneRestrictions(src: TrackAccessRestrictions): TrackAccessRestrictions {
  const out: TrackAccessRestrictions = {};
  for (const key of ALL_KURS_TRACK_IDS) {
    if (key in src) {
      const val = src[key];
      out[key] = Array.isArray(val) ? [...val] : val ?? null;
    }
  }
  return out;
}

export async function resolvePrivateTrackAccess(
  ctx: Context,
  userId: number
): Promise<{
  status: "participant" | "not_participant" | "blocked" | "check_error";
  tracks: KursTrackId[];
  allowedQuizIdsByTrack: TrackAccessRestrictions;
  memberGroupChatIds: number[];
}> {
  const now = Date.now();
  const cached = participantCache.get(userId);
  if (cached && now < cached.expiresAt) {
    return {
      status: cached.status,
      tracks: [...cached.tracks],
      allowedQuizIdsByTrack: cloneRestrictions(cached.allowedQuizIdsByTrack),
      memberGroupChatIds: [...cached.memberGroupChatIds],
    };
  }

  const db = getFirestoreDb();
  if (!db && process.env.NODE_ENV === "production") {
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
    };
  }

  const grantedTracks = new Set<KursTrackId>();
  const allowedQuizIdsByTrack: TrackAccessRestrictions = {};
  const memberGroupChatIds: number[] = [];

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
          allowedQuizIdsByTrack: {},
          memberGroupChatIds: [],
          expiresAt: now + PARTICIPANT_CACHE_TTL_MS,
        });
        return {
          status: "blocked",
          tracks: [],
          allowedQuizIdsByTrack: {},
          memberGroupChatIds: [],
        };
      }

      let cohortRestrictionByTrack: TrackAccessRestrictions | null = null;
      if (record.cohortGroupId) {
        memberGroupChatIds.push(record.cohortGroupId);
        const cohortCfg = await getGroupAccessConfig(record.cohortGroupId).catch(() => null);
        const cohortTrack = cohortCfg ? resolveTrackIdFromGroupMode(cohortCfg.mode) : null;
        if (cohortCfg && cohortTrack && Array.isArray(cohortCfg.unlockedQuizIds)) {
          cohortRestrictionByTrack = { [cohortTrack]: cohortCfg.unlockedQuizIds };
        }
      }

      for (const tr of record.tracks) {
        grantedTracks.add(tr);
        if (Array.isArray(record.unlockedQuizIds)) {
          const trackSpecific = record.unlockedQuizIds.filter(
            (qid) => parseKursQuizId(qid)?.trackId === tr
          );
          if (trackSpecific.length > 0 || record.tracks.length === 1) {
            mergeTrackRestriction(allowedQuizIdsByTrack, tr, trackSpecific);
          } else if (cohortRestrictionByTrack && tr in cohortRestrictionByTrack) {
            mergeTrackRestriction(allowedQuizIdsByTrack, tr, cohortRestrictionByTrack[tr] ?? null);
          } else {
            mergeTrackRestriction(allowedQuizIdsByTrack, tr, null);
          }
        } else if (cohortRestrictionByTrack && tr in cohortRestrictionByTrack) {
          mergeTrackRestriction(allowedQuizIdsByTrack, tr, cohortRestrictionByTrack[tr] ?? null);
        } else {
          mergeTrackRestriction(allowedQuizIdsByTrack, tr, null);
        }
      }
    }
  } catch (err) {
    console.error(`[Shell] kurs_ishtirokchilari tekshirishda xatolik (userId: ${userId}):`, err);
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
    };
  }

  // Agar foydalanuvchi barcha mavjud tracklarga cheklovsiz ega bo'lsa, Telegram API chaqiruvisiz qaytaramiz
  const tracksNeedingGroupCheck = ALL_KURS_TRACK_IDS.filter(
    (id) => !grantedTracks.has(id) || allowedQuizIdsByTrack[id] !== null
  );
  if (tracksNeedingGroupCheck.length === 0) {
    const tracks = ALL_KURS_TRACK_IDS.filter((id) => grantedTracks.has(id));
    participantCache.set(userId, {
      status: "participant",
      tracks,
      allowedQuizIdsByTrack: cloneRestrictions(allowedQuizIdsByTrack),
      memberGroupChatIds: [...memberGroupChatIds],
      expiresAt: now + PARTICIPANT_CACHE_TTL_MS,
    });
    return {
      status: "participant",
      tracks,
      allowedQuizIdsByTrack: cloneRestrictions(allowedQuizIdsByTrack),
      memberGroupChatIds: [...memberGroupChatIds],
    };
  }

  // 2-qadam: Yetishmagan yoki cheklangan tracklar uchun yopiq guruhlarda getChatMember orqali a'zolikni tekshirish
  let groupsByTrack: Map<KursTrackId, KursGroupEntry[]>;
  try {
    groupsByTrack = await getKursGroupsByTrack();
  } catch (err) {
    console.error(`[Shell] Kurs guruhlarini olishda xatolik (userId: ${userId}):`, err);
    if (grantedTracks.size > 0) {
      const tracks = ALL_KURS_TRACK_IDS.filter((id) => grantedTracks.has(id));
      return {
        status: "participant",
        tracks,
        allowedQuizIdsByTrack: cloneRestrictions(allowedQuizIdsByTrack),
        memberGroupChatIds: [...memberGroupChatIds],
      };
    }
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
    };
  }

  let hadApiError = false;
  for (const trackId of tracksNeedingGroupCheck) {
    const groupEntries = groupsByTrack.get(trackId) ?? [];
    // Cheklovsiz (null) guruhlarni oldin tekshirsak, a'zo bo'lsa birinchi urinishdayoq break qiladi!
    const orderedEntries = [...groupEntries].sort((a, b) => {
      const aUnlim = a.unlockedQuizIds === null ? 0 : 1;
      const bUnlim = b.unlockedQuizIds === null ? 0 : 1;
      return aUnlim - bUnlim;
    });
    for (const entry of orderedEntries) {
      const groupChatId = entry.chatId;
      try {
        if (typeof ctx.api?.getChatMember !== "function") {
          hadApiError = true;
          continue;
        }
        const member = await ctx.api.getChatMember(groupChatId, userId);
        if (isActiveChatMemberStatus(member)) {
          grantedTracks.add(trackId);
          if (!memberGroupChatIds.includes(groupChatId)) {
            memberGroupChatIds.push(groupChatId);
          }
          mergeTrackRestriction(allowedQuizIdsByTrack, trackId, entry.unlockedQuizIds);
          if (allowedQuizIdsByTrack[trackId] === null) {
            break;
          }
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
      allowedQuizIdsByTrack: cloneRestrictions(allowedQuizIdsByTrack),
      memberGroupChatIds: [...memberGroupChatIds],
      expiresAt: now + (hadApiError ? CHECK_ERROR_CACHE_TTL_MS : PARTICIPANT_CACHE_TTL_MS),
    });
    return {
      status: "participant",
      tracks,
      allowedQuizIdsByTrack: cloneRestrictions(allowedQuizIdsByTrack),
      memberGroupChatIds: [...memberGroupChatIds],
    };
  }

  if (hadApiError) {
    participantCache.set(userId, {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
      expiresAt: now + CHECK_ERROR_CACHE_TTL_MS,
    });
    return {
      status: "check_error",
      tracks: [],
      allowedQuizIdsByTrack: {},
      memberGroupChatIds: [],
    };
  }

  participantCache.set(userId, {
    status: "not_participant",
    tracks: [],
    allowedQuizIdsByTrack: {},
    memberGroupChatIds: [],
    expiresAt: now + PARTICIPANT_CACHE_TTL_MS,
  });
  return {
    status: "not_participant",
    tracks: [],
    allowedQuizIdsByTrack: {},
    memberGroupChatIds: [],
  };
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
export async function getUserKursAccessInInlineQuery(
  ctx: Context,
  userId?: number,
  adminTelegramId?: string
): Promise<{
  allowedTracks: KursTrackId[];
  allowedQuizIdsByTrack: TrackAccessRestrictions;
}> {
  if (!userId || !Number.isInteger(userId) || userId <= 0) {
    return { allowedTracks: [], allowedQuizIdsByTrack: {} };
  }

  const configuredAdminId = (adminTelegramId ?? process.env.ADMIN_TELEGRAM_ID ?? "").trim();
  if (configuredAdminId && String(userId) === configuredAdminId) {
    const unlimited: TrackAccessRestrictions = {};
    for (const tr of ALL_KURS_TRACK_IDS) unlimited[tr] = null;
    return { allowedTracks: [...ALL_KURS_TRACK_IDS], allowedQuizIdsByTrack: unlimited };
  }

  try {
    const res = await resolvePrivateTrackAccess(ctx, userId);
    if (res.status !== "participant") {
      return { allowedTracks: [], allowedQuizIdsByTrack: {} };
    }
    return {
      allowedTracks: res.tracks,
      allowedQuizIdsByTrack: res.allowedQuizIdsByTrack,
    };
  } catch (err) {
    console.error(`[Shell] Inline query ruxsat tekshiruvida xatolik (userId: ${userId}):`, err);
    return { allowedTracks: [], allowedQuizIdsByTrack: {} };
  }
}

export async function getUserAllowedKursTracksInInlineQuery(
  ctx: Context,
  userId?: number,
  adminTelegramId?: string
): Promise<KursTrackId[]> {
  const res = await getUserKursAccessInInlineQuery(ctx, userId, adminTelegramId);
  return res.allowedTracks;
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
function parsePublicPrivateDoc(d: Record<string, any> | undefined): PublicPrivateAccessInfo {
  if (!d || d.publicPrivateAccess !== true) {
    return {
      enabled: false,
      expiresAt: null,
      expired: false,
      grantedAt: null,
      grantedBy: null,
    };
  }
  const rawExpires =
    typeof d.publicPrivateExpiresAt === "string" && d.publicPrivateExpiresAt.trim()
      ? d.publicPrivateExpiresAt.trim()
      : null;
  const expiresMs = rawExpires ? Date.parse(rawExpires) : NaN;
  const expired = Boolean(rawExpires && Number.isFinite(expiresMs) && expiresMs <= Date.now());
  return {
    enabled: !expired,
    expiresAt: rawExpires,
    expired,
    grantedAt: typeof d.publicPrivateGrantedAt === "string" ? d.publicPrivateGrantedAt : null,
    grantedBy: typeof d.publicPrivateGrantedBy === "string" ? d.publicPrivateGrantedBy : null,
  };
}

export async function getPublicPrivateAccess(userId: number): Promise<PublicPrivateAccessInfo> {
  if (!Number.isInteger(userId) || userId <= 0) {
    return { enabled: false, expiresAt: null, expired: false, grantedAt: null, grantedBy: null };
  }
  const now = Date.now();
  const cached = publicPrivateCache.get(userId);
  if (cached && now < cached.expiresAtMs) {
    const info = cached.info;
    if (info.enabled && info.expiresAt) {
      const expMs = Date.parse(info.expiresAt);
      if (Number.isFinite(expMs) && expMs <= now) {
        const expiredInfo: PublicPrivateAccessInfo = { ...info, enabled: false, expired: true };
        publicPrivateCache.set(userId, { info: expiredInfo, expiresAtMs: now + 60_000 });
        return { ...expiredInfo };
      }
    }
    return { ...info };
  }

  const db = getFirestoreDb();
  let info: PublicPrivateAccessInfo;
  if (!db) {
    const mem = memoryPublicPrivateAccess.get(userId);
    if (!mem) {
      info = { enabled: false, expiresAt: null, expired: false, grantedAt: null, grantedBy: null };
    } else {
      const expMs = mem.expiresAt ? Date.parse(mem.expiresAt) : NaN;
      const expired = Boolean(mem.enabled && mem.expiresAt && Number.isFinite(expMs) && expMs <= now);
      info = expired ? { ...mem, enabled: false, expired: true } : { ...mem };
    }
  } else {
    try {
      const docSnap = await db.collection(FIRESTORE_COLLECTIONS.USERS).doc(String(userId)).get();
      info = parsePublicPrivateDoc(docSnap.exists ? docSnap.data() || {} : undefined);
    } catch (err) {
      console.error(`[Shell] publicPrivateAccess o'qishda xatolik (userId: ${userId}):`, err);
      return { enabled: false, expiresAt: null, expired: false, grantedAt: null, grantedBy: null };
    }
  }

  publicPrivateCache.set(userId, { info, expiresAtMs: now + 5 * 60_000 });
  return { ...info };
}

export async function setPublicPrivateAccess(
  userId: number,
  patch: {
    enabled: boolean;
    durationDays?: number | null;
    firstName?: string;
    grantedBy?: string;
  }
): Promise<PublicPrivateAccessInfo & { userId: number }> {
  const numId = Number(userId);
  if (!Number.isInteger(numId) || numId <= 0) {
    throw new Error("userId musbat butun son bo'lishi shart.");
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const enabled = Boolean(patch.enabled);

  let expiresAt: string | null = null;
  if (enabled && patch.durationDays !== undefined && patch.durationDays !== null) {
    const days = Number(patch.durationDays);
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      throw new Error("durationDays 1 dan 3650 kungacha butun son yoki null bo'lishi kerak.");
    }
    expiresAt = new Date(now + days * 86_400_000).toISOString();
  }

  const info: PublicPrivateAccessInfo = {
    enabled,
    expiresAt,
    expired: false,
    grantedAt: enabled ? nowIso : null,
    grantedBy: enabled ? patch.grantedBy || "admin" : null,
  };

  const db = getFirestoreDb();
  if (db) {
    const docRef = db.collection(FIRESTORE_COLLECTIONS.USERS).doc(String(numId));
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data() || {} : null;
    const cleanName = typeof patch.firstName === "string" ? patch.firstName.trim().slice(0, 120) : "";

    const payload: Record<string, any> = {
      userId: numId,
      publicPrivateAccess: enabled,
      publicPrivateExpiresAt: expiresAt,
      publicPrivateGrantedAt: info.grantedAt,
      publicPrivateGrantedBy: info.grantedBy,
      updatedAt: nowIso,
    };

    if (!existing) {
      const displayName = cleanName || `Foydalanuvchi ${numId}`;
      payload.firstName = displayName;
      payload.nameLower = displayName.toLowerCase();
      payload.lastName = null;
      payload.username = null;
      payload.usernameLower = "";
      payload.privateChatActive = false;
      payload.lastActivity = nowIso;
      payload.createdAt = nowIso;
      payload.eventTimestamp = now;
      await docRef.set(payload);
    } else {
      if (cleanName && (!existing.firstName || existing.firstName.startsWith("Foydalanuvchi"))) {
        payload.firstName = cleanName;
        payload.nameLower = cleanName.toLowerCase();
      }
      await docRef.set(payload, { merge: true });
    }
  } else {
    memoryPublicPrivateAccess.set(numId, info);
  }

  publicPrivateCache.set(numId, { info, expiresAtMs: now + 5 * 60_000 });
  return { userId: numId, ...info };
}

export async function resolveTrackShell(ctx: Context): Promise<TrackShellResolution> {
  const chatType = ctx.chat?.type;
  const chatId = ctx.chat?.id;

  if (chatType === "group" || chatType === "supergroup") {
    if (!chatId) {
      return { shell: "asosiy" };
    }
    try {
      const cfg = await getGroupAccessConfig(chatId);
      const trackId = resolveTrackIdFromGroupMode(cfg.mode);
      if (trackId) {
        const hasRestriction = Array.isArray(cfg.unlockedQuizIds);
        return {
          shell: "kurs",
          context: "group",
          trackId,
          allowedTracks: [trackId],
          ...(hasRestriction
            ? { allowedQuizIdsByTrack: { [trackId]: [...cfg.unlockedQuizIds!] } }
            : {}),
          ...(cfg.cohortLabel ? { cohortLabel: cfg.cohortLabel } : {}),
        };
      }
      if (cfg.mode === "ochiq_emas") {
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
    const [access, vip] = await Promise.all([
      resolvePrivateTrackAccess(ctx, userId),
      getPublicPrivateAccess(userId),
    ]);
    if (access.status === "blocked") {
      return { shell: "yopiq", reason: "blocked" };
    }
    if (access.status === "participant" && access.tracks.length > 0) {
      const hasAnyRestriction = Object.values(access.allowedQuizIdsByTrack).some((v) =>
        Array.isArray(v)
      );
      return {
        shell: "kurs",
        context: "private",
        trackId: access.tracks[0],
        allowedTracks: access.tracks,
        ...(hasAnyRestriction ? { allowedQuizIdsByTrack: access.allowedQuizIdsByTrack } : {}),
        ...(vip.enabled
          ? { hasPublicPrivateAccess: true, publicPrivateExpiresAt: vip.expiresAt }
          : {}),
      };
    }
    if (vip.enabled) {
      return {
        shell: "asosiy",
        context: "private",
        hasPublicPrivateAccess: true,
        publicPrivateExpiresAt: vip.expiresAt,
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
  if (resolved.shell === "asosiy") {
    return { shell: "asosiy" };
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
        text:
          reason === "blocked"
            ? `Shaxsiy chat huquqingiz cheklangan. Murojaat: ${adminContact}`
            : `Bu bot asosan guruhlarda test yechish uchun mo‘ljallangan (@jdaquiz). VIP olish: ${adminContact}`,
        show_alert: true,
      });
    } catch {
      // ignore
    }
    return;
  }

  const rawFirstName = ctx.from?.first_name?.trim();
  const safeNameSuffix = rawFirstName ? `, ${escapeHtml(rawFirstName)}` : "";

  if (reason === "blocked") {
    await ctx.reply(
      `⛔ <b>Shaxsiy chatdan foydalanish huquqingiz vaqtincha cheklangan.</b>\n\n` +
        `Savollar bo‘yicha adminga murojaat qiling: ${escapeHtml(adminContact)}`,
      {
        parse_mode: "HTML",
        reply_markup: {
          inline_keyboard: [[{ text: "✉️ Adminga yozish", url: adminUrl }]],
        },
      }
    );
    return;
  }

  const text =
    `👋 <b>Assalomu alaykum${safeNameSuffix}!</b>\n\n` +
    `🧪 <b>JDA Kimyo Quiz</b> — asosan <b>Telegram guruhlarida</b> do‘stlar va tanishlar bilan birga kimyo testlarini yechish uchun mo‘ljallangan bot!\n\n` +
    `<b>Qanday foydalanasiz?</b>\n` +
    `1️⃣ Botni o‘z guruhingizga qo‘shing (admin qiling) va @jdaquizkod kanalidan test kodini olib, tanishlaringiz bilan jonli bellashing <i>(guruhda kamida 7 kishi bo‘lishi kerak)</i>.\n` +
    `2️⃣ Guruhingiz bo‘lmasa — umumiy test guruhimiz <b>@jdaquiz</b> ga qo‘shilib, boshqalar bilan birga yeching!\n\n` +
    `🔒 <i>Shaxsiy chatda yakka yechish yopiq kurslar ishtirokchilari hamda VIP olganlar uchun ochiq. Murojaat: ${escapeHtml(adminContact)}</i>`;

  await ctx.reply(text, {
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "➕ Botni guruhga qo‘shish",
            url: "https://t.me/jdakimyoquizbot?startgroup=true&admin=delete_messages",
          },
        ],
        [
          {
            text: "💬 Umumiy test guruhi (@jdaquiz)",
            url: "https://t.me/jdaquiz",
          },
        ],
        [
          {
            text: "📢 Test kodlari (@jdaquizkod)",
            url: "https://t.me/jdaquizkod",
          },
        ],
        [
          {
            text: "✉️ Kursga yozilish / VIP olish",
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
  cohortGroupId?: number | null;
  unlockedQuizIds?: string[] | null;
}): Promise<KursParticipantRecord> {
  const userId = Number(params.userId);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw new Error("userId musbat butun son bo'lishi shart.");
  }

  const ism = typeof params.ism === "string" ? params.ism.trim().slice(0, 120) : "";
  const tracks = normalizeKursTracksArray(params.tracks, ["k0_ch1"]);
  const rawCohort =
    params.cohortGroupId !== undefined && params.cohortGroupId !== null
      ? Number(params.cohortGroupId)
      : null;
  const cohortGroupId =
    rawCohort !== null && Number.isInteger(rawCohort) && rawCohort < 0 ? rawCohort : null;
  const unlockedQuizIds = Array.isArray(params.unlockedQuizIds)
    ? normalizeUnlockedQuizIds(params.unlockedQuizIds)
    : null;
  const nowIso = new Date().toISOString();

  const record: KursParticipantRecord = {
    userId,
    ism,
    qoshilgan: nowIso,
    qoshgan: params.qoshgan || "admin",
    bloklangan: false,
    tracks,
    ...(cohortGroupId !== null ? { cohortGroupId } : {}),
    ...(unlockedQuizIds !== null ? { unlockedQuizIds } : {}),
    updatedAt: nowIso,
  };

  const db = getFirestoreDb();
  if (db) {
    await db
      .collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS)
      .doc(String(userId))
      .set(
        {
          ...record,
          cohortGroupId,
          unlockedQuizIds,
        },
        { merge: true }
      );
  } else {
    memoryParticipants.set(userId, record);
  }

  invalidateParticipantCache(userId);
  return { ...record, tracks: [...record.tracks] };
}

export async function updateKursParticipant(
  userId: number,
  patch: {
    bloklangan?: boolean;
    tracks?: KursTrackId[];
    ism?: string;
    cohortGroupId?: number | null;
    unlockedQuizIds?: string[] | null;
  }
): Promise<KursParticipantRecord> {
  const numId = Number(userId);
  if (!Number.isInteger(numId) || numId <= 0) {
    throw new Error("userId musbat butun son bo'lishi shart.");
  }

  const nowIso = new Date().toISOString();
  const db = getFirestoreDb();

  const resolveNextCohort = (prevCohort: unknown): number | null => {
    if (patch.cohortGroupId !== undefined) {
      if (patch.cohortGroupId === null) return null;
      const c = Number(patch.cohortGroupId);
      return Number.isInteger(c) && c < 0 ? c : null;
    }
    const prev = prevCohort !== undefined && prevCohort !== null ? Number(prevCohort) : null;
    return prev !== null && Number.isInteger(prev) && prev < 0 ? prev : null;
  };

  const resolveNextUnlocked = (prevUnlocked: unknown): string[] | null => {
    if (patch.unlockedQuizIds !== undefined) {
      return patch.unlockedQuizIds === null
        ? null
        : normalizeUnlockedQuizIds(patch.unlockedQuizIds);
    }
    return Array.isArray(prevUnlocked) ? normalizeUnlockedQuizIds(prevUnlocked) : null;
  };

  if (db) {
    const docRef = db.collection(FIRESTORE_COLLECTIONS.KURS_PARTICIPANTS).doc(String(numId));
    const snap = await docRef.get();
    const existing = snap.exists ? snap.data() || {} : {};
    const existingTracks =
      existing.tracks !== undefined
        ? normalizeKursTracksArray(existing.tracks, [])
        : (["k0_ch1"] as KursTrackId[]);
    const nextCohort = resolveNextCohort(existing.cohortGroupId);
    const nextUnlocked = resolveNextUnlocked(existing.unlockedQuizIds);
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
      ...(nextCohort !== null ? { cohortGroupId: nextCohort } : {}),
      ...(nextUnlocked !== null ? { unlockedQuizIds: nextUnlocked } : {}),
      updatedAt: nowIso,
    };
    await docRef.set(
      {
        ...record,
        cohortGroupId: nextCohort,
        unlockedQuizIds: nextUnlocked,
      },
      { merge: true }
    );
    invalidateParticipantCache(numId);
    return { ...record, tracks: [...record.tracks] };
  }

  const existing = memoryParticipants.get(numId);
  const nextCohort = resolveNextCohort(existing?.cohortGroupId);
  const nextUnlocked = resolveNextUnlocked(existing?.unlockedQuizIds);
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
    ...(nextCohort !== null ? { cohortGroupId: nextCohort } : {}),
    ...(nextUnlocked !== null ? { unlockedQuizIds: nextUnlocked } : {}),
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
