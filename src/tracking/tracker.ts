import { getFirestoreDb, FIRESTORE_COLLECTIONS } from "../firebase/firestore.js";
import { allQuizzes } from "../quiz/questions.js";
import { getBotSettings, GroupShellMode, isValidGroupMode } from "../settings/botSettings.js";

export interface TrackGroupPayload {
  title?: string;
  type?: string;
  status?: "active" | "left" | "kicked";
  mode?: GroupShellMode;
  memberCount?: number | null;
  eventTimestamp?: number;
}

export interface TrackUserPayload {
  firstName?: string;
  lastName?: string | null;
  username?: string | null;
  privateChatActive?: boolean;
  eventTimestamp?: number;
}

export interface GroupRecord {
  chatId: number | string;
  title: string;
  type: string;
  status: "active" | "left" | "kicked" | "unknown";
  mode: GroupShellMode;
  cohortLabel?: string | null;
  unlockedQuizIds?: string[] | null;
  memberCount: number | null;
  lastActivity: string;
  updatedAt: string;
  statusUpdatedAt?: string;
  createdAt?: string;
  eventTimestamp?: number;
}

export interface BotUserRecord {
  userId: number | string;
  firstName: string;
  lastName: string | null;
  username: string | null;
  privateChatActive: boolean;
  publicPrivateAccess?: boolean;
  publicPrivateExpiresAt?: string | null;
  publicPrivateGrantedAt?: string | null;
  publicPrivateGrantedBy?: string | null;
  lastActivity: string;
  updatedAt: string;
  createdAt?: string;
  eventTimestamp?: number;
}

export interface GetGroupsOptions {
  query?: string;
  mode?: GroupShellMode;
  limit?: number;
  cursor?: string;
}

export interface GroupModeCounts {
  asosiy: number;
  kurs: number;
  ochiq_emas: number;
  trackCounts?: {
    k0_ch1: number;
    k0_ch2: number;
    org_0: number;
  };
}

export interface GroupsResult {
  groups: GroupRecord[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
  modeCounts: GroupModeCounts;
}

export interface MigrateGroupModesResult {
  scanned: number;
  migrated: number;
  alreadyCompleted: boolean;
}

export interface GetUsersOptions {
  query?: string;
  vipOnly?: boolean;
  limit?: number;
  cursor?: string;
}

export interface UsersResult {
  users: BotUserRecord[];
  nextCursor: string | null;
  hasMore: boolean;
  total?: number | null;
  vipCount?: number | null;
}

export class InvalidCursorError extends Error {
  constructor(message = "Cursor parametri yaroqsiz yoki noto'g'ri formatda") {
    super(message);
    this.name = "InvalidCursorError";
  }
}

// In-memory cache for overview stats (30s TTL)
let cachedStats: { data: any; expiresAt: number } | null = null;

// Firestore yozuv portlashining oldini olish uchun yengil throttle (10 daqiqa, max 5000 yozuv)
const TRACKER_THROTTLE_TTL_MS = 10 * 60_000;
const TRACKER_THROTTLE_MAX_SIZE = 5000;
let lastTrackedDbRef: unknown = null;
const recentGroupWrites = new Map<string, { sig: string; expiresAt: number }>();
const recentUserWrites = new Map<string, { sig: string; expiresAt: number }>();

function ensureTrackerThrottleDb(db: unknown): void {
  if (lastTrackedDbRef !== db) {
    lastTrackedDbRef = db;
    recentGroupWrites.clear();
    recentUserWrites.clear();
  }
}

function setBoundedThrottleEntry(
  map: Map<string, { sig: string; expiresAt: number }>,
  key: string,
  sig: string,
  nowMs: number
): void {
  if (map.size >= TRACKER_THROTTLE_MAX_SIZE && !map.has(key)) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) map.delete(oldestKey);
  }
  map.set(key, { sig, expiresAt: nowMs + TRACKER_THROTTLE_TTL_MS });
}

export function resetTrackerThrottleForTest(): void {
  recentGroupWrites.clear();
  recentUserWrites.clear();
  lastTrackedDbRef = null;
}

// Cursor encode/decode yordamchilari
export function encodeCursor(payload: Record<string, any>): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

export function decodeCursor(cursorStr: string): Record<string, any> {
  if (!cursorStr || typeof cursorStr !== "string") {
    throw new InvalidCursorError();
  }
  try {
    const jsonStr = Buffer.from(cursorStr, "base64url").toString("utf-8");
    const data = JSON.parse(jsonStr);
    if (!data || typeof data !== "object") {
      throw new InvalidCursorError();
    }
    return data;
  } catch {
    throw new InvalidCursorError();
  }
}

/**
 * Guruh ma'lumotlarini Firestore'ga ehtiyotkor va asinxron tarzda upsert qilish.
 * Race condition va tartibsiz yetib kelgan hodisalardan transaction orqali himoyalangan.
 */
export async function trackGroupEvent(chatId: number | string, payload: TrackGroupPayload = {}): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;
  ensureTrackerThrottleDb(db);

  const nowMs = Date.now();
  const key = String(chatId);
  const isCriticalGroupUpdate =
    payload.status !== undefined ||
    payload.mode !== undefined ||
    payload.memberCount !== undefined ||
    payload.eventTimestamp !== undefined;
  const groupSig = `${payload.title ?? ""}|${payload.type ?? ""}`;
  if (!isCriticalGroupUpdate) {
    const prev = recentGroupWrites.get(key);
    if (prev && nowMs < prev.expiresAt && prev.sig === groupSig) {
      return;
    }
  }

  const now = new Date(nowMs).toISOString();
  const eventTimestamp = payload.eventTimestamp || nowMs;
  const settings = await getBotSettings().catch(() => ({ defaultGroupMode: "asosiy" as const }));

  try {
    const docRef = db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc(String(chatId));
    await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(docRef);
      const existing = doc.exists ? (doc.data() as Record<string, any>) : null;

      if (existing) {
        const existingEventTime = existing.eventTimestamp || 0;
        // 1. Agar kelgan hodisa bazadagi eng so'nggi hodisadan eskiroq bo'lsa (out-of-order arrival):
        if (eventTimestamp < existingEventTime) {
          return;
        }

        // 2. Agar guruh holati allaqachon left yoki kicked bo'lsa va bu hodisa kechikkan active bo'lsa:
        if (
          (existing.status === "left" || existing.status === "kicked") &&
          payload.status === "active" &&
          eventTimestamp <= existingEventTime
        ) {
          return;
        }
      }

      const updateData: Record<string, any> = {
        chatId: Number(chatId),
        lastActivity: now,
        updatedAt: now,
        eventTimestamp,
      };

      if (payload.title !== undefined) {
        updateData.title = payload.title || "Guruh";
        updateData.titleLower = (payload.title || "Guruh").toLowerCase().trim();
      }
      if (payload.type !== undefined) updateData.type = payload.type;
      if (payload.status !== undefined) {
        updateData.status = payload.status;
        updateData.statusUpdatedAt = now;
      }
      if (payload.mode !== undefined && isValidGroupMode(payload.mode)) {
        updateData.mode = payload.mode;
      }
      if (payload.memberCount !== undefined) updateData.memberCount = payload.memberCount;

      if (!existing) {
        updateData.createdAt = now;
        if (!updateData.title) {
          updateData.title = "Guruh";
          updateData.titleLower = "guruh";
        }
        if (!updateData.status) updateData.status = "active";
        if (!updateData.mode) updateData.mode = settings.defaultGroupMode || "asosiy";
        if (updateData.memberCount === undefined) updateData.memberCount = null;
        transaction.set(docRef, updateData);
      } else {
        if (!isValidGroupMode(existing.mode) && !updateData.mode) {
          updateData.mode = "asosiy";
        }
        transaction.set(docRef, updateData, { merge: true });
      }
    });
    if (payload.title !== undefined || payload.type !== undefined) {
      setBoundedThrottleEntry(recentGroupWrites, key, groupSig, nowMs);
    }
  } catch (err: any) {
    console.error(`[Tracker] Guruh ma'lumotini saqlashda xatolik (chatId: ${chatId}):`, err?.message || err);
  }
}

/**
 * Bot foydalanuvchisi ma'lumotlarini Firestore'ga ehtiyotkor va asinxron tarzda upsert qilish.
 */
export async function trackUserEvent(userId: number | string, payload: TrackUserPayload = {}): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;
  ensureTrackerThrottleDb(db);

  const nowMs = Date.now();
  const key = String(userId);
  const isCriticalUserUpdate =
    payload.privateChatActive !== undefined || payload.eventTimestamp !== undefined;
  const userSig = `${payload.firstName ?? ""}|${payload.lastName ?? ""}|${payload.username ?? ""}`;
  if (!isCriticalUserUpdate) {
    const prev = recentUserWrites.get(key);
    if (prev && nowMs < prev.expiresAt && prev.sig === userSig) {
      return;
    }
  }

  const now = new Date(nowMs).toISOString();
  const eventTimestamp = payload.eventTimestamp || nowMs;

  try {
    const docRef = db.collection(FIRESTORE_COLLECTIONS.USERS).doc(String(userId));
    await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(docRef);
      const existing = doc.exists ? (doc.data() as Record<string, any>) : null;

      if (existing) {
        const existingEventTime = existing.eventTimestamp || 0;
        if (eventTimestamp < existingEventTime) {
          return;
        }
      }

      const updateData: Record<string, any> = {
        userId: Number(userId),
        lastActivity: now,
        updatedAt: now,
        eventTimestamp,
      };

      if (payload.firstName !== undefined) {
        updateData.firstName = payload.firstName;
        updateData.nameLower = (payload.firstName || "").toLowerCase().trim();
      }
      if (payload.lastName !== undefined) updateData.lastName = payload.lastName;
      if (payload.username !== undefined) {
        updateData.username = payload.username;
        updateData.usernameLower = (payload.username || "").toLowerCase().trim();
      }
      if (payload.privateChatActive !== undefined) updateData.privateChatActive = payload.privateChatActive;

      if (!existing) {
        updateData.createdAt = now;
        if (!updateData.firstName) {
          updateData.firstName = "Foydalanuvchi";
          updateData.nameLower = "foydalanuvchi";
        }
        if (updateData.privateChatActive === undefined) updateData.privateChatActive = false;
        transaction.set(docRef, updateData);
      } else {
        transaction.set(docRef, updateData, { merge: true });
      }
    });
    if (payload.firstName !== undefined || payload.username !== undefined || payload.lastName !== undefined) {
      setBoundedThrottleEntry(recentUserWrites, key, userSig, nowMs);
    }
  } catch (err: any) {
    console.error(`[Tracker] Foydalanuvchi ma'lumotini saqlashda xatolik (userId: ${userId}):`, err?.message || err);
  }
}

/**
 * Admin bosh sahifasi uchun qisqacha ko'rsatkichlar (kpi / overview).
 * Xatolar keshlanmaydi; xatolik yuz bersa istisno tashlanadi.
 */
export async function getOverviewStats(forceRefresh = false): Promise<{
  groupsCount: number;
  activeGroupsCount: number;
  totalGroupsCount: number;
  usersCount: number;
  quizzesCount: number;
  resultsCount: number;
  cached: boolean;
}> {
  const now = Date.now();
  if (!forceRefresh && cachedStats && cachedStats.expiresAt > now) {
    return { ...cachedStats.data, cached: true };
  }

  const db = getFirestoreDb();
  if (!db) {
    throw new Error("DATABASE_NOT_INITIALIZED");
  }

  // Firestore count() aggregatsiyalari
  const [activeGroupsSnap, totalGroupsSnap, usersSnap, resultsSnap] = await Promise.all([
    db.collection(FIRESTORE_COLLECTIONS.GROUPS).where("status", "==", "active").count().get(),
    db.collection(FIRESTORE_COLLECTIONS.GROUPS).count().get(),
    db.collection(FIRESTORE_COLLECTIONS.USERS).count().get(),
    db.collection(FIRESTORE_COLLECTIONS.RESULTS).count().get(),
  ]);

  const activeGroupsCount = activeGroupsSnap.data().count;
  const totalGroupsCount = totalGroupsSnap.data().count;
  const usersCount = usersSnap.data().count;
  const resultsCount = resultsSnap.data().count;

  const data = {
    groupsCount: activeGroupsCount, // Faol guruhlar
    activeGroupsCount,
    totalGroupsCount, // Barcha tarixiy guruhlar
    usersCount,
    quizzesCount: allQuizzes.length,
    resultsCount,
  };

  // Faqat barcha so'rovlar muvaffaqiyatli bo'lsagina 30 soniyalik keshga qo'yiladi
  cachedStats = {
    data,
    expiresAt: now + 30_000,
  };

  return { ...data, cached: false };
}

/**
 * Bir martalik, qayta ishga tushirsa ham xavfsiz migratsiya:
 * `mode` maydoni yo'q `groups` hujjatlariga `mode: "asosiy"` qo'yadi.
 */
export async function migrateGroupModes(
  db: any = getFirestoreDb()
): Promise<MigrateGroupModesResult> {
  if (!db) {
    throw new Error("DATABASE_NOT_INITIALIZED");
  }
  const marker = db.collection("admin_migrations").doc("group_modes_v1");
  const result: MigrateGroupModesResult = {
    scanned: 0,
    migrated: 0,
    alreadyCompleted: false,
  };
  if ((await marker.get()).data()?.completed === true) {
    return { ...result, alreadyCompleted: true };
  }

  const groupsCol = db.collection(FIRESTORE_COLLECTIONS.GROUPS);
  let after: string | undefined;
  while (true) {
    let query: any = groupsCol.orderBy("__name__").limit(200);
    if (after && typeof query.startAfter === "function") {
      query = query.startAfter(after);
    }
    const page = await query.get();
    for (const doc of page.docs) {
      result.scanned++;
      const data = doc.data() || {};
      if (!isValidGroupMode(data.mode)) {
        await groupsCol.doc(String(doc.id)).set({ mode: "asosiy" }, { merge: true });
        result.migrated++;
      }
    }
    if (page.docs.length < 200 || typeof query.startAfter !== "function") break;
    after = page.docs[page.docs.length - 1].id;
  }

  await marker.set({
    completed: true,
    completedAt: new Date().toISOString(),
    ...result,
  });
  return result;
}

function isMissingFirestoreIndexError(err: any): boolean {
  if (!err) return false;
  const code = err.code;
  if (code === 9 || code === "failed-precondition" || code === "FAILED_PRECONDITION") {
    return true;
  }
  const msg = String(err.message || err.details || "");
  return /requires an index/i.test(msg);
}

async function scanCollectionDocsById(col: any, maxDocs = 5000): Promise<any[]> {
  const chunkSize = 500;
  const docMap = new Map<string, any>();
  let afterId: string | undefined;

  while (docMap.size < maxDocs) {
    let qRef: any = typeof col.orderBy === "function" ? col.orderBy("__name__") : col;
    const supportsStartAfter = typeof qRef.startAfter === "function";
    if (afterId && supportsStartAfter) {
      qRef = qRef.startAfter(afterId);
    }
    if (typeof qRef.limit === "function") {
      qRef = qRef.limit(chunkSize);
    }
    const snap = await qRef.get();
    const batchDocs: any[] = snap?.docs || [];
    if (batchDocs.length === 0) break;

    for (const d of batchDocs) {
      docMap.set(String(d.id), d);
    }

    if (typeof col.orderBy !== "function" || !supportsStartAfter || batchDocs.length < chunkSize) {
      break;
    }
    afterId = String(batchDocs[batchDocs.length - 1].id);
  }

  return Array.from(docMap.values());
}

/**
 * Firestore kompozit indeksi hali yaratilmagan holatda (`FAILED_PRECONDITION`)
 * `__name__` bo'yicha xavfsiz skan qilib, xotirada filtrlaydi va sahifalaydi.
 */
async function scanGroupsFallback(params: {
  groupsCol: any;
  limit: number;
  offset: number;
  modeFilter?: GroupShellMode;
  qLower?: string;
  modeCounts: GroupModeCounts;
  cursorType: "group_fallback_list" | "group_fallback_search";
  mapGroupDoc: (doc: any) => GroupRecord;
}): Promise<GroupsResult> {
  const { groupsCol, limit, offset, modeFilter, qLower, modeCounts, cursorType, mapGroupDoc } = params;
  const allDocs = await scanCollectionDocsById(groupsCol);

  const matched: any[] = [];
  for (const d of allDocs) {
    const data = d.data() || {};
    const docMode: GroupShellMode = isValidGroupMode(data.mode) ? data.mode : "asosiy";
    const modeMatches =
      !modeFilter ||
      docMode === modeFilter ||
      (modeFilter === "kurs_k0_ch1" && docMode === "kurs");
    if (!modeMatches) continue;

    if (qLower) {
      const titleLower = String(data.titleLower ?? data.title ?? "").toLowerCase();
      if (!titleLower.startsWith(qLower)) continue;
    }
    matched.push(d);
  }

  if (qLower) {
    matched.sort((a, b) => {
      const ta = String(a.data()?.titleLower ?? a.data()?.title ?? "").toLowerCase();
      const tb = String(b.data()?.titleLower ?? b.data()?.title ?? "").toLowerCase();
      if (ta !== tb) return ta < tb ? -1 : 1;
      return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
    });
  } else {
    matched.sort((a, b) => {
      const da = a.data() || {};
      const dbData = b.data() || {};
      const la = String(da.lastActivity || da.updatedAt || "");
      const lb = String(dbData.lastActivity || dbData.updatedAt || "");
      if (la !== lb) return lb < la ? -1 : 1;
      return String(b.id) < String(a.id) ? -1 : String(b.id) > String(a.id) ? 1 : 0;
    });
  }

  const sliced = matched.slice(offset, offset + limit);
  const hasMore = matched.length > offset + limit;
  return {
    groups: sliced.map(mapGroupDoc),
    nextCursor: hasMore
      ? encodeCursor({
          type: cursorType,
          ...(qLower ? { q: qLower } : {}),
          ...(modeFilter ? { mode: modeFilter } : {}),
          offset: offset + sliced.length,
        })
      : null,
    hasMore,
    total: matched.length,
    modeCounts,
  };
}

/**
 * Guruhlarning ro'yxatini olish (server qidiruvi, Firestore mode filtri, barqaror cursor va limit+1 sahifalash)
 */
export async function getGroupsList(options: GetGroupsOptions = {}): Promise<GroupsResult> {
  const parsedCursor = options.cursor ? decodeCursor(options.cursor) : null;

  const db = getFirestoreDb();
  if (!db) {
    throw new Error("DATABASE_NOT_INITIALIZED");
  }

  // Bir martalik mode migratsiyasi (eski guruhlarda mode yo'q bo'lsa mode: "asosiy" qo'yadi)
  await migrateGroupModes(db);

  const limit = Math.min(Math.max(options.limit || 50, 1), 100);
  const groupsCol = db.collection(FIRESTORE_COLLECTIONS.GROUPS);
  const modeFilter = options.mode && isValidGroupMode(options.mode) ? options.mode : undefined;

  // Har bir rejim bo'yicha guruhlar sonini count() aggregation orqali hisoblash
  const [
    asosiyCountSnap,
    kursLegacySnap,
    kursCh1Snap,
    kursCh2Snap,
    kursOrgSnap,
    ochiqEmasCountSnap,
  ] = await Promise.all([
    groupsCol.where("mode", "==", "asosiy").count().get(),
    groupsCol.where("mode", "==", "kurs").count().get(),
    groupsCol.where("mode", "==", "kurs_k0_ch1").count().get(),
    groupsCol.where("mode", "==", "kurs_k0_ch2").count().get(),
    groupsCol.where("mode", "==", "kurs_org_0").count().get(),
    groupsCol.where("mode", "==", "ochiq_emas").count().get(),
  ]);
  const mapGroupDoc = (doc: any): GroupRecord => {
    const data = doc.data();
    const cohortLabel =
      typeof data.cohortLabel === "string" && data.cohortLabel.trim()
        ? data.cohortLabel.trim()
        : null;
    const unlockedQuizIds = Array.isArray(data.unlockedQuizIds)
      ? data.unlockedQuizIds.filter((x: unknown) => typeof x === "string" && x.trim())
      : null;
    return {
      chatId: data.chatId ?? doc.id,
      title: data.title || "Nomsiz guruh",
      type: data.type || "group",
      status: data.status || "active",
      mode: isValidGroupMode(data.mode) ? data.mode : "asosiy",
      cohortLabel,
      unlockedQuizIds,
      memberCount: data.memberCount ?? null,
      lastActivity: data.lastActivity || data.updatedAt || "",
      updatedAt: data.updatedAt || "",
      statusUpdatedAt: data.statusUpdatedAt,
      createdAt: data.createdAt,
    };
  };

  const k0Ch1Count = kursLegacySnap.data().count + kursCh1Snap.data().count;
  const k0Ch2Count = kursCh2Snap.data().count;
  const org0Count = kursOrgSnap.data().count;
  const legacyKursCount = kursLegacySnap.data().count;
  const modeCounts: GroupModeCounts = {
    asosiy: asosiyCountSnap.data().count,
    kurs: k0Ch1Count + k0Ch2Count + org0Count,
    ochiq_emas: ochiqEmasCountSnap.data().count,
    trackCounts: {
      k0_ch1: k0Ch1Count,
      k0_ch2: k0Ch2Count,
      org_0: org0Count,
    },
  };

  const q = options.query?.trim();
  const shouldMergeLegacyCh1 = modeFilter === "kurs_k0_ch1" && legacyKursCount > 0;

  // 1. Aniq sonli Chat ID bo'yicha qidiruv (masalan: -10012345678 yoki 123456)
  if (q && /^-?\d+$/.test(q)) {
    const idDoc = await groupsCol.doc(q).get();
    if (idDoc.exists) {
      const data = idDoc.data()!;
      const docMode: GroupShellMode = isValidGroupMode(data.mode) ? data.mode : "asosiy";
      const modeMatches =
        !modeFilter ||
        docMode === modeFilter ||
        (modeFilter === "kurs_k0_ch1" && docMode === "kurs");
      if (!modeMatches) {
        return {
          groups: [],
          nextCursor: null,
          hasMore: false,
          total: 0,
          modeCounts,
        };
      }
      return {
        groups: [mapGroupDoc(idDoc)],
        nextCursor: null,
        hasMore: false,
        total: 1,
        modeCounts,
      };
    }
    return {
      groups: [],
      nextCursor: null,
      hasMore: false,
      total: 0,
      modeCounts,
    };
  }

  // 2. Matnli qidiruv (guruh sarlavhasi prefixi + ixtiyoriy mode filtri)
  if (q) {
    const qLower = q.toLowerCase();

    if (parsedCursor?.type === "group_fallback_search") {
      if (
        parsedCursor.q !== qLower ||
        (parsedCursor.mode || undefined) !== modeFilter ||
        typeof parsedCursor.offset !== "number" ||
        parsedCursor.offset < 0
      ) {
        throw new InvalidCursorError();
      }
      return scanGroupsFallback({
        groupsCol,
        limit,
        offset: parsedCursor.offset,
        modeFilter,
        qLower,
        modeCounts,
        cursorType: "group_fallback_search",
        mapGroupDoc,
      });
    }

    if (shouldMergeLegacyCh1) {
      let offset = 0;
      if (parsedCursor) {
        if (
          parsedCursor.type !== "group_merged_search" ||
          parsedCursor.q !== qLower ||
          parsedCursor.mode !== modeFilter ||
          typeof parsedCursor.offset !== "number" ||
          parsedCursor.offset < 0
        ) {
          throw new InvalidCursorError();
        }
        offset = parsedCursor.offset;
      }

      try {
        const fetchWindow = Math.min(offset + limit + 1, 500);
        const buildSearchQ = (targetMode: "kurs_k0_ch1" | "kurs") =>
          groupsCol
            .where("mode", "==", targetMode)
            .where("titleLower", ">=", qLower)
            .where("titleLower", "<=", qLower + "\uf8ff");

        const q1 = buildSearchQ("kurs_k0_ch1");
        const q2 = buildSearchQ("kurs");
        const [c1, c2, s1, s2] = await Promise.all([
          q1.count().get(),
          q2.count().get(),
          q1.orderBy("titleLower", "asc").orderBy("__name__", "asc").limit(fetchWindow).get(),
          q2.orderBy("titleLower", "asc").orderBy("__name__", "asc").limit(fetchWindow).get(),
        ]);

        const mergedMap = new Map<string, any>();
        for (const d of [...s1.docs, ...s2.docs]) {
          if (!mergedMap.has(String(d.id))) mergedMap.set(String(d.id), d);
        }
        const sortedDocs = Array.from(mergedMap.values()).sort((a, b) => {
          const ta = String(a.data().titleLower || "");
          const tb = String(b.data().titleLower || "");
          if (ta !== tb) return ta < tb ? -1 : 1;
          return String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
        });

        const sliced = sortedDocs.slice(offset, offset + limit);
        const hasMore = sortedDocs.length > offset + limit;
        return {
          groups: sliced.map(mapGroupDoc),
          nextCursor: hasMore
            ? encodeCursor({
                type: "group_merged_search",
                q: qLower,
                mode: modeFilter,
                offset: offset + sliced.length,
              })
            : null,
          hasMore,
          total: c1.data().count + c2.data().count,
          modeCounts,
        };
      } catch (err) {
        if (!isMissingFirestoreIndexError(err)) throw err;
        return scanGroupsFallback({
          groupsCol,
          limit,
          offset,
          modeFilter,
          qLower,
          modeCounts,
          cursorType: "group_fallback_search",
          mapGroupDoc,
        });
      }
    }

    if (parsedCursor) {
      if (
        parsedCursor.type !== "group_search" ||
        parsedCursor.q !== qLower ||
        (parsedCursor.mode || undefined) !== modeFilter ||
        typeof parsedCursor.titleLower !== "string" ||
        !parsedCursor.id
      ) {
        throw new InvalidCursorError();
      }
    }

    try {
      let queryBase: any = modeFilter ? groupsCol.where("mode", "==", modeFilter) : groupsCol;
      queryBase = queryBase
        .where("titleLower", ">=", qLower)
        .where("titleLower", "<=", qLower + "\uf8ff");

      // Aniq qidiruv natijalarining umumiy soni
      const countSnap = await queryBase.count().get();
      const totalMatching = countSnap.data().count;

      let queryRef = queryBase
        .orderBy("titleLower", "asc")
        .orderBy("__name__", "asc");

      if (parsedCursor) {
        queryRef = queryRef.startAfter(parsedCursor.titleLower, parsedCursor.id);
      }

      // Sahifa mavjudligini limit + 1 yozuv orqali aniqlash
      const snapshot = await queryRef.limit(limit + 1).get();
      const hasMore = snapshot.docs.length > limit;
      const docs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;

      const items: GroupRecord[] = docs.map(mapGroupDoc);

      const lastDoc = docs[docs.length - 1];
      const nextCursor =
        hasMore && lastDoc
          ? encodeCursor({
              type: "group_search",
              q: qLower,
              ...(modeFilter ? { mode: modeFilter } : {}),
              titleLower: lastDoc.data().titleLower ?? "",
              id: lastDoc.id,
            })
          : null;

      return {
        groups: items,
        nextCursor,
        hasMore,
        total: totalMatching,
        modeCounts,
      };
    } catch (err) {
      if (!isMissingFirestoreIndexError(err)) throw err;
      return scanGroupsFallback({
        groupsCol,
        limit,
        offset: 0,
        modeFilter,
        qLower,
        modeCounts,
        cursorType: "group_fallback_search",
        mapGroupDoc,
      });
    }
  }

  // 3. Standart tartiblangan ro'yxat (Firestore mode filtri + lastActivity desc + __name__ desc)
  if (parsedCursor?.type === "group_fallback_list") {
    if (
      (parsedCursor.mode || undefined) !== modeFilter ||
      typeof parsedCursor.offset !== "number" ||
      parsedCursor.offset < 0
    ) {
      throw new InvalidCursorError();
    }
    return scanGroupsFallback({
      groupsCol,
      limit,
      offset: parsedCursor.offset,
      modeFilter,
      modeCounts,
      cursorType: "group_fallback_list",
      mapGroupDoc,
    });
  }

  if (shouldMergeLegacyCh1) {
    let offset = 0;
    if (parsedCursor) {
      if (
        parsedCursor.type !== "group_merged_list" ||
        parsedCursor.mode !== modeFilter ||
        typeof parsedCursor.offset !== "number" ||
        parsedCursor.offset < 0
      ) {
        throw new InvalidCursorError();
      }
      offset = parsedCursor.offset;
    }

    try {
      const fetchWindow = Math.min(offset + limit + 1, 500);
      const [s1, s2] = await Promise.all([
        groupsCol
          .where("mode", "==", "kurs_k0_ch1")
          .orderBy("lastActivity", "desc")
          .orderBy("__name__", "desc")
          .limit(fetchWindow)
          .get(),
        groupsCol
          .where("mode", "==", "kurs")
          .orderBy("lastActivity", "desc")
          .orderBy("__name__", "desc")
          .limit(fetchWindow)
          .get(),
      ]);

      const mergedMap = new Map<string, any>();
      for (const d of [...s1.docs, ...s2.docs]) {
        if (!mergedMap.has(String(d.id))) mergedMap.set(String(d.id), d);
      }
      const sortedDocs = Array.from(mergedMap.values()).sort((a, b) => {
        const la = String(a.data().lastActivity || "");
        const lb = String(b.data().lastActivity || "");
        if (la !== lb) return lb < la ? -1 : 1;
        return String(b.id) < String(a.id) ? -1 : String(b.id) > String(a.id) ? 1 : 0;
      });

      const sliced = sortedDocs.slice(offset, offset + limit);
      const hasMore = sortedDocs.length > offset + limit;
      return {
        groups: sliced.map(mapGroupDoc),
        nextCursor: hasMore
          ? encodeCursor({
              type: "group_merged_list",
              mode: modeFilter,
              offset: offset + sliced.length,
            })
          : null,
        hasMore,
        total: k0Ch1Count,
        modeCounts,
      };
    } catch (err) {
      if (!isMissingFirestoreIndexError(err)) throw err;
      return scanGroupsFallback({
        groupsCol,
        limit,
        offset,
        modeFilter,
        modeCounts,
        cursorType: "group_fallback_list",
        mapGroupDoc,
      });
    }
  }

  if (parsedCursor) {
    if (
      parsedCursor.type !== "group_list" ||
      (parsedCursor.mode || undefined) !== modeFilter ||
      typeof parsedCursor.lastActivity !== "string" ||
      !parsedCursor.id
    ) {
      throw new InvalidCursorError();
    }
  }

  try {
    const baseRef: any = modeFilter ? groupsCol.where("mode", "==", modeFilter) : groupsCol;
    const totalSnap = await baseRef.count().get();
    const totalCount = totalSnap.data().count;

    let queryRef = baseRef
      .orderBy("lastActivity", "desc")
      .orderBy("__name__", "desc");

    if (parsedCursor) {
      queryRef = queryRef.startAfter(parsedCursor.lastActivity, parsedCursor.id);
    }

    // limit + 1 orqali aniq hasMore aniqlash
    const snapshot = await queryRef.limit(limit + 1).get();
    const hasMore = snapshot.docs.length > limit;
    const docs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;

    const items: GroupRecord[] = docs.map(mapGroupDoc);

    const lastDoc = docs[docs.length - 1];
    const nextCursor =
      hasMore && lastDoc
        ? encodeCursor({
            type: "group_list",
            ...(modeFilter ? { mode: modeFilter } : {}),
            lastActivity: lastDoc.data().lastActivity ?? "",
            id: lastDoc.id,
          })
        : null;

    return {
      groups: items,
      nextCursor,
      hasMore,
      total: totalCount,
      modeCounts,
    };
  } catch (err) {
    if (!isMissingFirestoreIndexError(err)) throw err;
    return scanGroupsFallback({
      groupsCol,
      limit,
      offset: 0,
      modeFilter,
      modeCounts,
      cursorType: "group_fallback_list",
      mapGroupDoc,
    });
  }
}

function mapUserDoc(doc: any): BotUserRecord {
  const data = doc.data() || {};
  const rawAccess = Boolean(data.publicPrivateAccess);
  const rawExpires =
    typeof data.publicPrivateExpiresAt === "string" && data.publicPrivateExpiresAt.trim()
      ? data.publicPrivateExpiresAt.trim()
      : null;
  const expiresMs = rawExpires ? Date.parse(rawExpires) : NaN;
  const isExpired = rawAccess && Number.isFinite(expiresMs) && expiresMs <= Date.now();
  return {
    userId: data.userId ?? doc.id,
    firstName: data.firstName || "Foydalanuvchi",
    lastName: data.lastName ?? null,
    username: data.username ?? null,
    privateChatActive: Boolean(data.privateChatActive),
    publicPrivateAccess: rawAccess && !isExpired,
    publicPrivateExpiresAt: rawExpires,
    publicPrivateGrantedAt:
      typeof data.publicPrivateGrantedAt === "string" ? data.publicPrivateGrantedAt : null,
    publicPrivateGrantedBy:
      typeof data.publicPrivateGrantedBy === "string" ? data.publicPrivateGrantedBy : null,
    lastActivity: data.lastActivity || data.updatedAt || "",
    updatedAt: data.updatedAt || "",
    createdAt: data.createdAt,
  };
}

async function scanUsersFallback(params: {
  usersCol: any;
  limit: number;
  offset: number;
  qLower?: string;
  isExplicitUsername?: boolean;
  vipOnly?: boolean;
  vipCount?: number | null;
  cursorType: "user_fallback_list" | "user_fallback_username" | "user_fallback_multi";
}): Promise<UsersResult> {
  const { usersCol, limit, offset, qLower, isExplicitUsername, vipOnly, vipCount, cursorType } = params;
  const allDocs = await scanCollectionDocsById(usersCol);
  const compareAsc = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

  let sourceDocs = allDocs;
  if (vipOnly) {
    sourceDocs = allDocs.filter((d) => mapUserDoc(d).publicPrivateAccess === true);
  }

  let matched: any[] = [];
  if (cursorType === "user_fallback_username") {
    const cleanQ = qLower || "";
    matched = sourceDocs
      .filter((d) => {
        const data = d.data() || {};
        return typeof data.usernameLower === "string" && data.usernameLower.startsWith(cleanQ);
      })
      .sort((a, b) => {
        const ua = String(a.data()?.usernameLower ?? "");
        const ub = String(b.data()?.usernameLower ?? "");
        return ua !== ub ? compareAsc(ua, ub) : compareAsc(String(a.id), String(b.id));
      });
  } else if (cursorType === "user_fallback_multi" && qLower) {
    const usernameHits = sourceDocs
      .filter((d) => {
        const data = d.data() || {};
        return typeof data.usernameLower === "string" && data.usernameLower.startsWith(qLower);
      })
      .sort((a, b) => {
        const ua = String(a.data()?.usernameLower ?? "");
        const ub = String(b.data()?.usernameLower ?? "");
        return ua !== ub ? compareAsc(ua, ub) : compareAsc(String(a.id), String(b.id));
      });
    const usernameIds = new Set(usernameHits.map((d) => String(d.id)));
    const nameHits = sourceDocs
      .filter((d) => {
        if (usernameIds.has(String(d.id))) return false;
        const data = d.data() || {};
        const nl = String(data.nameLower ?? data.firstName ?? "").toLowerCase();
        return nl.startsWith(qLower);
      })
      .sort((a, b) => {
        const na = String(a.data()?.nameLower ?? a.data()?.firstName ?? "").toLowerCase();
        const nb = String(b.data()?.nameLower ?? b.data()?.firstName ?? "").toLowerCase();
        return na !== nb ? compareAsc(na, nb) : compareAsc(String(a.id), String(b.id));
      });
    matched = [...usernameHits, ...nameHits];
  } else {
    matched = [...sourceDocs].sort((a, b) => {
      const da = a.data() || {};
      const dbData = b.data() || {};
      const la = String(da.lastActivity || da.updatedAt || "");
      const lb = String(dbData.lastActivity || dbData.updatedAt || "");
      if (la !== lb) return lb < la ? -1 : 1;
      return String(b.id) < String(a.id) ? -1 : String(b.id) > String(a.id) ? 1 : 0;
    });
  }

  const sliced = matched.slice(offset, offset + limit);
  const hasMore = matched.length > offset + limit;
  return {
    users: sliced.map(mapUserDoc),
    nextCursor: hasMore
      ? encodeCursor({
          type: cursorType,
          ...(qLower !== undefined && cursorType !== "user_fallback_list" ? { q: qLower } : {}),
          ...(isExplicitUsername ? { explicit: true } : {}),
          ...(vipOnly ? { vipOnly: true } : {}),
          offset: offset + sliced.length,
        })
      : null,
    hasMore,
    total: cursorType === "user_fallback_multi" ? null : matched.length,
    ...(vipCount !== undefined ? { vipCount } : {}),
  };
}

/**
 * Ma'lum foydalanuvchilar ro'yxatini olish (server qidiruvi, barqaror cursor va limit+1 sahifalash)
 */
export async function getUsersList(options: GetUsersOptions = {}): Promise<UsersResult> {
  const parsedCursor = options.cursor ? decodeCursor(options.cursor) : null;

  const db = getFirestoreDb();
  if (!db) {
    throw new Error("DATABASE_NOT_INITIALIZED");
  }

  const limit = Math.min(Math.max(options.limit || 50, 1), 100);
  const usersCol = db.collection(FIRESTORE_COLLECTIONS.USERS);
  const vipOnly = Boolean(options.vipOnly);
  const q = options.query?.trim();

  let vipCount: number | null = null;
  try {
    const vipSnap = await usersCol.where("publicPrivateAccess", "==", true).get();
    vipCount = (vipSnap.docs || []).filter((d: any) => mapUserDoc(d).publicPrivateAccess === true).length;
  } catch {
    vipCount = null;
  }

  if (vipOnly) {
    let offset = 0;
    if (parsedCursor) {
      if (
        parsedCursor.type !== "user_fallback_list" ||
        !parsedCursor.vipOnly ||
        typeof parsedCursor.offset !== "number" ||
        parsedCursor.offset < 0
      ) {
        throw new InvalidCursorError();
      }
      offset = parsedCursor.offset;
    }
    if (q && /^\d+$/.test(q)) {
      const idDoc = await usersCol.doc(q).get();
      if (idDoc.exists) {
        const mapped = mapUserDoc(idDoc);
        if (mapped.publicPrivateAccess) {
          return { users: [mapped], nextCursor: null, hasMore: false, total: 1, vipCount };
        }
      }
      return { users: [], nextCursor: null, hasMore: false, total: 0, vipCount };
    }
    const cleanQ = q ? q.toLowerCase().replace(/^@/, "") : undefined;
    const isExplicit = Boolean(q && q.trim().startsWith("@"));
    return scanUsersFallback({
      usersCol,
      limit,
      offset,
      qLower: cleanQ,
      isExplicitUsername: isExplicit,
      vipOnly: true,
      vipCount,
      cursorType: cleanQ ? (isExplicit ? "user_fallback_username" : "user_fallback_multi") : "user_fallback_list",
    });
  }

  // 1. Aniq Telegram raqamli ID bo'yicha qidiruv
  if (q && /^\d+$/.test(q)) {
    const idDoc = await usersCol.doc(q).get();
    if (idDoc.exists) {
      return {
        users: [mapUserDoc(idDoc)],
        nextCursor: null,
        hasMore: false,
        total: 1,
        vipCount,
      };
    }
    return {
      users: [],
      nextCursor: null,
      hasMore: false,
      total: 0,
      vipCount,
    };
  }

  // 2. Username yoki ism prefixi bo'yicha qidiruv
  if (q) {
    let cleanQ = q.toLowerCase();
    const isExplicitUsername = cleanQ.startsWith("@");
    if (isExplicitUsername) cleanQ = cleanQ.substring(1);

    if (isExplicitUsername) {
      if (parsedCursor?.type === "user_fallback_username") {
        if (parsedCursor.q !== cleanQ || typeof parsedCursor.offset !== "number" || parsedCursor.offset < 0) {
          throw new InvalidCursorError();
        }
        return scanUsersFallback({
          usersCol,
          limit,
          offset: parsedCursor.offset,
          qLower: cleanQ,
          isExplicitUsername: true,
          cursorType: "user_fallback_username",
        });
      }

      if (parsedCursor) {
        if (
          parsedCursor.type !== "user_search_username" ||
          parsedCursor.q !== cleanQ ||
          typeof parsedCursor.usernameLower !== "string" ||
          !parsedCursor.id
        ) {
          throw new InvalidCursorError();
        }
      }

      try {
        // Faqat username bo'yicha qidiruv
        const queryBase = usersCol
          .where("usernameLower", ">=", cleanQ)
          .where("usernameLower", "<=", cleanQ + "\uf8ff");

        const countSnap = await queryBase.count().get();
        const totalMatching = countSnap.data().count;

        let queryRef = queryBase
          .orderBy("usernameLower", "asc")
          .orderBy("__name__", "asc");

        if (parsedCursor) {
          queryRef = queryRef.startAfter(parsedCursor.usernameLower, parsedCursor.id);
        }

        const snapshot = await queryRef.limit(limit + 1).get();
        const hasMore = snapshot.docs.length > limit;
        const docs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;

        const items: BotUserRecord[] = docs.map(mapUserDoc);

        const lastDoc = docs[docs.length - 1];
        const nextCursor =
          hasMore && lastDoc
            ? encodeCursor({
                type: "user_search_username",
                q: cleanQ,
                usernameLower: lastDoc.data().usernameLower ?? "",
                id: lastDoc.id,
              })
            : null;

        return {
          users: items,
          nextCursor,
          hasMore,
          total: totalMatching,
        };
      } catch (err) {
        if (!isMissingFirestoreIndexError(err)) throw err;
        return scanUsersFallback({
          usersCol,
          limit,
          offset: 0,
          qLower: cleanQ,
          isExplicitUsername: true,
          cursorType: "user_fallback_username",
        });
      }
    }

    if (parsedCursor?.type === "user_fallback_multi") {
      if (parsedCursor.q !== cleanQ || typeof parsedCursor.offset !== "number" || parsedCursor.offset < 0) {
        throw new InvalidCursorError();
      }
      return scanUsersFallback({
        usersCol,
        limit,
        offset: parsedCursor.offset,
        qLower: cleanQ,
        cursorType: "user_fallback_multi",
      });
    }

    // Username mosliklari avval, faqat ismga moslar keyin. Har ikkala oqimni
    // limit+1 ta UNIKAL yozuv topilguncha o'qiymiz; dublikatlar sahifani yemaydi.
    if (parsedCursor && (
      parsedCursor.type !== "user_search_multi" || parsedCursor.q !== cleanQ ||
      !["username", "name"].includes(parsedCursor.stage) ||
      typeof parsedCursor.val !== "string" ||
      typeof parsedCursor.id !== "string" || !parsedCursor.id
    )) {
      throw new InvalidCursorError();
    }

    try {
      type SearchHit = { doc: any; stage: "username" | "name"; val: string };
      const hits: SearchHit[] = [];
      const batchSize = Math.max(limit + 1, 100);

      for (const stage of ["username", "name"] as const) {
        if (parsedCursor?.stage === "name" && stage === "username") continue;

        const field = stage === "username" ? "usernameLower" : "nameLower";
        let afterVal = parsedCursor?.stage === stage ? parsedCursor.val : undefined;
        let afterId = parsedCursor?.stage === stage ? parsedCursor.id : undefined;

        while (hits.length <= limit) {
          let queryRef = usersCol
            .where(field, ">=", cleanQ)
            .where(field, "<=", cleanQ + "\uf8ff")
            .orderBy(field, "asc")
            .orderBy("__name__", "asc");
          if (afterVal !== undefined && afterId) queryRef = queryRef.startAfter(afterVal, afterId);

          const snap = await queryRef.limit(batchSize).get();
          if (snap.docs.length === 0) break;

          for (const doc of snap.docs) {
            const data = doc.data();
            afterVal = data[field];
            afterId = doc.id;
            if (stage === "name") {
              const username = data.usernameLower || "";
              if (username >= cleanQ && username <= cleanQ + "\uf8ff") continue;
            }
            hits.push({ doc, stage, val: data[field] });
            if (hits.length > limit) break;
          }

          if (hits.length > limit || snap.docs.length < batchSize) break;
        }
        if (hits.length > limit) break;
      }

      const hasMore = hits.length > limit;
      const pageHits = hits.slice(0, limit);
      const users: BotUserRecord[] = pageHits.map(({ doc }) => mapUserDoc(doc));
      const lastHit = pageHits[pageHits.length - 1];
      const nextCursor = hasMore && lastHit ? encodeCursor({
        type: "user_search_multi",
        q: cleanQ,
        stage: lastHit.stage,
        val: lastHit.val ?? "",
        id: lastHit.doc.id,
      }) : null;

      return { users, nextCursor, hasMore, total: null };
    } catch (err) {
      if (!isMissingFirestoreIndexError(err)) throw err;
      return scanUsersFallback({
        usersCol,
        limit,
        offset: 0,
        qLower: cleanQ,
        cursorType: "user_fallback_multi",
      });
    }
  }

  // 3. Standart tartiblangan ro'yxat (lastActivity desc + __name__ desc)
  if (parsedCursor?.type === "user_fallback_list") {
    if (typeof parsedCursor.offset !== "number" || parsedCursor.offset < 0) {
      throw new InvalidCursorError();
    }
    return scanUsersFallback({
      usersCol,
      limit,
      offset: parsedCursor.offset,
      cursorType: "user_fallback_list",
    });
  }

  if (parsedCursor) {
    if (
      parsedCursor.type !== "user_list" ||
      typeof parsedCursor.lastActivity !== "string" ||
      !parsedCursor.id
    ) {
      throw new InvalidCursorError();
    }
  }

  try {
    const totalSnap = await usersCol.count().get();
    const totalCount = totalSnap.data().count;

    let queryRef = usersCol
      .orderBy("lastActivity", "desc")
      .orderBy("__name__", "desc");

    if (parsedCursor) {
      queryRef = queryRef.startAfter(parsedCursor.lastActivity, parsedCursor.id);
    }

    const snapshot = await queryRef.limit(limit + 1).get();
    const hasMore = snapshot.docs.length > limit;
    const docs = hasMore ? snapshot.docs.slice(0, limit) : snapshot.docs;

    const items: BotUserRecord[] = docs.map(mapUserDoc);

    const lastDoc = docs[docs.length - 1];
    const nextCursor =
      hasMore && lastDoc
        ? encodeCursor({
            type: "user_list",
            lastActivity: lastDoc.data().lastActivity ?? "",
            id: lastDoc.id,
          })
        : null;

    return {
      users: items,
      nextCursor,
      hasMore,
      total: totalCount,
      vipCount,
    };
  } catch (err) {
    if (!isMissingFirestoreIndexError(err)) throw err;
    return scanUsersFallback({
      usersCol,
      limit,
      offset: 0,
      cursorType: "user_fallback_list",
    });
  }
}
