import { Router, Request, Response, NextFunction } from "express";
import { EnvConfig } from "../config/env.js";
import {
  verifyTelegramAuth,
  createAdminSessionToken,
  verifyAdminSessionToken,
  shouldRenewAdminSession,
  MAX_ADMIN_SESSION_SECONDS,
  TelegramAuthPayload,
  AdminSession,
} from "./adminAuth.js";
import { getOverviewStats, getGroupsList, getUsersList } from "../tracking/tracker.js";
import {
  verifyGoogleAdmin,
  verifyGoogleOneTapToken,
  ADMIN_GOOGLE_EMAIL,
} from "./googleAuth.js";
import {
  BroadcastInProgressError,
  executeBroadcast,
  getBroadcastHistory,
  getBroadcastJobStatus,
  isBroadcastRunning,
  startBackgroundBroadcast,
} from "./broadcastService.js";
import { FIRESTORE_COLLECTIONS, getFirestoreDb } from "../firebase/firestore.js";
import {
  getDashboardChartsData,
  getQuizResultsList,
  getSessionLeaderboard,
} from "./resultsService.js";
import { getAuditLogs, recordAuditLog } from "./auditService.js";
import {
  getBotSettings,
  updateBotSettings,
  isValidGroupMode,
  isValidDefaultGroupMode,
  isValidKursQuestionTimeSeconds,
  isValidTrackQuestionTimeSeconds,
  isValidPassThresholdPercent,
  getTrackEffectiveSettings,
  groupModeFromTrackId,
  resolveTrackIdFromGroupMode,
  normalizeAdminContact,
  GroupShellMode,
  TrackSettings,
} from "../settings/botSettings.js";
import {
  getGroupAccessConfig,
  setGroupAccessConfig,
  setGroupShellMode,
  setPublicPrivateAccess,
  listKursParticipants,
  addKursParticipant,
  updateKursParticipant,
  deleteKursParticipant,
  TrackAccessRestrictions,
} from "../shell/shell.js";
import { applyRestrictionsToStudentReport } from "../bot/handlers/stats.js";
import {
  getActiveKursLessons,
  getKursDarslarAdminMeta,
  getKursItemByQuizId,
  getKursLessonSafePreview,
  getKursTrackMeta,
  getKursTracksSummary,
  isValidKursContentType,
  isValidKursTrackId,
  KursContentType,
  KursTrackId,
  loadKursDarslarFromFirestore,
  parseKursQuizId,
  reloadKursDarslar,
  updateKursLessonConfig,
} from "../kurs/kursRepository.js";
import { allQuizzes, getQuizById } from "../quiz/questions.js";
import { escapeHtml, quizManager } from "../quiz/quizManager.js";
import { Quiz } from "../quiz/types.js";
import { uploadKursBankToFirestore } from "../kurs/yuklaScript.js";
import {
  buildKursResultsCsvExport,
  getCourseAnalyticsSummary,
  getStudentProgressReport,
  ResultScope,
  ResultTrackId,
} from "../kurs/progressService.js";

/**
 * Render kabi reverse proxy ortida mijozning haqiqiy IP manzilini xavfsiz olish:
 * Mijoz X-Forwarded-For boshiga soxta IP qo'shib yuborsa ham, ishonchli proxy
 * eng oxiriga haqiqiy IP ni yozadi (yoki trust proxy=1 bo'lganda req.ip shu qiymatni oladi).
 */
export function extractClientIpForRateLimit(req: Request): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const parts = xff
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  } else if (Array.isArray(xff) && xff.length > 0) {
    const lastHeader = xff[xff.length - 1];
    const parts = String(lastHeader)
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  return String(req.ip || req.socket?.remoteAddress || "local").trim();
}

export function createAdminRouter(
  config: EnvConfig,
  telegramApi?: any,
  oneTapVerifyOptions?: Parameters<typeof verifyGoogleOneTapToken>[2]
): Router {
  const router = Router();
  const loginAttempts = new Map<string, { count: number; resetAt: number }>();

  const checkLoginRateLimit = (req: Request, res: Response): boolean => {
    const ip = extractClientIpForRateLimit(req);
    const now = Date.now();
    if (loginAttempts.size > 500) {
      for (const [k, v] of loginAttempts.entries()) {
        if (now >= v.resetAt) loginAttempts.delete(k);
      }
    }
    const entry = loginAttempts.get(ip);
    if (!entry || now >= entry.resetAt) {
      loginAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    if (entry.count > 25) {
      res.status(429).json({
        ok: false,
        error: "TOO_MANY_ATTEMPTS",
        message: "Juda ko'p kirish urinishlari. Birozdan so'ng qayta urinib ko'ring.",
      });
      return false;
    }
    return true;
  };

  // Qat'iy CORS middleware
  router.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    const allowedOrigin = config.ADMIN_CORS_ORIGIN?.trim();

    if (origin) {
      let isAllowed = false;

      if (config.NODE_ENV === "production") {
        // Productionda: Faqat va faqat aniq konfiguratsiya qilingan origin!
        // Wildcard '*', substring yoki blanket *.vercel.app domenlari mutlaqo taqiqlanadi!
        if (allowedOrigin && allowedOrigin !== "*" && origin === allowedOrigin) {
          isAllowed = true;
        }
      } else {
        // Development yoki test muhitida:
        if (allowedOrigin && (allowedOrigin === "*" || origin === allowedOrigin)) {
          isAllowed = true;
        } else if (
          origin === "http://localhost:3000" ||
          origin === "http://localhost:3001" ||
          origin === "http://127.0.0.1:3000" ||
          origin === "http://127.0.0.1:3001"
        ) {
          isAllowed = true;
        }
      }

      if (isAllowed) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
      }
    }

    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    next();
  });

  // 1. Telegram Login Widget orqali autentifikatsiya
  router.post("/auth/telegram", async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (!checkLoginRateLimit(req, res)) return;
    const body: TelegramAuthPayload = req.body;

    if (!body || !body.id || !body.hash || !body.auth_date) {
      return res.status(400).json({
        ok: false,
        error: "MISSING_FIELDS",
        message: "Telegram login ma'lumotlari to'liq emas.",
      });
    }

    const verification = verifyTelegramAuth(body, config.BOT_TOKEN, config.ADMIN_TELEGRAM_ID);

    if (!verification.success) {
      const status =
        verification.error === "ADMIN_NOT_CONFIGURED" ||
        verification.error === "BOT_TOKEN_NOT_CONFIGURED"
          ? 503
          : 403;
      return res.status(status).json({
        ok: false,
        error: verification.error,
        message:
          verification.error === "ADMIN_NOT_CONFIGURED"
            ? "Serverda admin hisobi (ADMIN_TELEGRAM_ID) hali sozlanmagan."
            : verification.error === "UNAUTHORIZED_ADMIN"
            ? "Ushbu Telegram akkaunt admin paneliga kirish huquqiga ega emas."
            : "Telegram ma'lumotlari tekshiruvdan o'tmadi yoki eskirgan.",
      });
    }

    // Muvaffaqiyatli: xavfsiz sessiya tokeni yaratiladi
    try {
      const token = createAdminSessionToken(
        verification.user.id,
        verification.user.username || undefined,
        config.ADMIN_SESSION_SECRET
      );

      return res.status(200).json({
        ok: true,
        token,
        user: verification.user,
      });
    } catch (err: any) {
      return res.status(503).json({
        ok: false,
        error: "SECRET_NOT_CONFIGURED",
        message: "Serverda admin sessiyasi siri (ADMIN_SESSION_SECRET) to'g'ri sozlanmagan.",
      });
    }
  });

  router.post("/auth/google", async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (!checkLoginRateLimit(req, res)) return;
    if (!config.ADMIN_SESSION_SECRET || config.ADMIN_SESSION_SECRET.length < 32) {
      return res.status(503).json({ ok: false, error: "SECRET_NOT_CONFIGURED" });
    }
    const idToken = req.body?.idToken;
    if (typeof idToken !== "string" || !idToken || idToken.length > 10000) {
      return res.status(400).json({ ok: false, error: "INVALID_PAYLOAD" });
    }
    if (!(await verifyGoogleAdmin(idToken))) {
      return res.status(403).json({
        ok: false,
        error: "UNAUTHORIZED_ADMIN",
        message: "Bu hisobga ruxsat yo'q",
      });
    }
    try {
      const adminId = config.ADMIN_TELEGRAM_ID?.trim() || ADMIN_GOOGLE_EMAIL;
      const token = createAdminSessionToken(
        adminId,
        ADMIN_GOOGLE_EMAIL,
        config.ADMIN_SESSION_SECRET,
        MAX_ADMIN_SESSION_SECONDS
      );
      return res.json({
        ok: true,
        token,
        user: { id: adminId, username: ADMIN_GOOGLE_EMAIL, firstName: "Diyorbek" },
      });
    } catch {
      return res.status(503).json({ ok: false, error: "SECRET_NOT_CONFIGURED" });
    }
  });

  // 1.2. Google Identity Services (One Tap / FedCM) ID tokeni orqali avtomatik kirish (4.1)
  router.post("/auth/google-onetap", async (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (!checkLoginRateLimit(req, res)) return;
    if (!config.ADMIN_SESSION_SECRET || config.ADMIN_SESSION_SECRET.length < 32) {
      return res.status(503).json({ ok: false, error: "SECRET_NOT_CONFIGURED" });
    }

    const credential = req.body?.credential || req.body?.idToken;
    if (typeof credential !== "string" || !credential || credential.length > 10000) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_PAYLOAD",
        message: "Google ID token yuborilmadi.",
      });
    }

    const clientId = config.GOOGLE_OAUTH_CLIENT_ID || process.env.GOOGLE_OAUTH_CLIENT_ID;
    const verifyRes = await verifyGoogleOneTapToken(credential, clientId, oneTapVerifyOptions);

    if (!verifyRes.valid) {
      const status =
        verifyRes.error === "CLIENT_ID_NOT_CONFIGURED"
          ? 503
          : verifyRes.error === "UNAUTHORIZED_EMAIL"
          ? 403
          : 401;
      return res.status(status).json({
        ok: false,
        error: verifyRes.error === "UNAUTHORIZED_EMAIL" ? "UNAUTHORIZED_ADMIN" : verifyRes.error,
        message:
          verifyRes.error === "UNAUTHORIZED_EMAIL"
            ? "Bu hisobga ruxsat yo'q"
            : verifyRes.message || "Google One Tap tekshiruvidan o'tmadi.",
      });
    }

    try {
      const adminId = config.ADMIN_TELEGRAM_ID?.trim() || ADMIN_GOOGLE_EMAIL;
      const token = createAdminSessionToken(
        adminId,
        ADMIN_GOOGLE_EMAIL,
        config.ADMIN_SESSION_SECRET,
        MAX_ADMIN_SESSION_SECONDS
      );
      return res.status(200).json({
        ok: true,
        token,
        user: { id: adminId, username: ADMIN_GOOGLE_EMAIL, firstName: "Diyorbek" },
      });
    } catch {
      return res.status(503).json({ ok: false, error: "SECRET_NOT_CONFIGURED" });
    }
  });

  // Autentifikatsiyani tekshiruvchi middleware
  const requireAdminAuth = (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        ok: false,
        error: "AUTH_REQUIRED",
        message: "Avtorizatsiya talab qilinadi.",
      });
    }

    const token = authHeader.substring(7).trim();
    const result = verifyAdminSessionToken(
      token,
      config.ADMIN_TELEGRAM_ID,
      config.ADMIN_SESSION_SECRET
    );

    if (!result.valid || !result.session) {
      const status = result.error === "ADMIN_NOT_CONFIGURED" || result.error === "SECRET_NOT_CONFIGURED" ? 503 : 401;
      return res.status(status).json({
        ok: false,
        error: result.error || "INVALID_SESSION",
        message: "Sessiya yaroqsiz yoki muddati o'tgan.",
      });
    }

    (req as any).adminSession = result.session as AdminSession;
    next();
  };

  // 1.3. Sessiyani tekshirish va sirpanuvchi (sliding) yangilash (30 kun, < 7 kun qolganda yangilanadi)
  router.get("/admin/me", requireAdminAuth, (req: Request, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const session = (req as any).adminSession as AdminSession;
    let renewedToken: string | undefined;

    if (shouldRenewAdminSession(session)) {
      try {
        renewedToken = createAdminSessionToken(
          session.adminId,
          session.username,
          config.ADMIN_SESSION_SECRET,
          MAX_ADMIN_SESSION_SECONDS
        );
      } catch {
        // ignore renewal failure
      }
    }

    return res.status(200).json({
      ok: true,
      user: {
        id: session.adminId,
        username: session.username,
      },
      exp: session.exp,
      ...(renewedToken ? { renewedToken } : {}),
    });
  });

  // 2. Bosh sahifa (Overview / KPI + Jonli sessiyalar + Kurs oqimlari)
  router.get("/admin/overview", requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const stats = await getOverviewStats();
      const [kursMeta, groupsRes, charts] = await Promise.all([
        getKursDarslarAdminMeta().catch(() => null),
        getGroupsList({ limit: 100 }).catch(() => null),
        getDashboardChartsData().catch(() => null),
      ]);
      const liveSessions = quizManager.getActiveSessionsOverview();
      const courseCohorts = (groupsRes?.groups || [])
        .filter((g) => resolveTrackIdFromGroupMode(g.mode) !== null && g.status === "active")
        .map((g) => {
          const trackId = resolveTrackIdFromGroupMode(g.mode)!;
          const totalTrackLessons = kursMeta
            ? kursMeta.darslar.filter((d) => d.trackId === trackId && d.faol !== false).length
            : 0;
          return {
            chatId: g.chatId,
            title: g.title,
            mode: g.mode,
            trackId,
            cohortLabel: g.cohortLabel ?? null,
            unlockedCount: Array.isArray(g.unlockedQuizIds) ? g.unlockedQuizIds.length : null,
            totalTrackLessons,
            memberCount: g.memberCount,
            lastActivity: g.lastActivity,
          };
        });

      return res.status(200).json({
        ok: true,
        stats,
        liveSessions,
        courseCohorts,
        charts,
        kursCacheLoadedAt: kursMeta?.lastLoadedAt ?? null,
        health: {
          service: "jda-kimyo-quiz",
          status: "ok",
          uptime: Math.floor(process.uptime()),
          timestamp: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      return res.status(503).json({
        ok: false,
        error: "DATABASE_UNAVAILABLE",
        message: "Ma'lumotlar bazasi bilan bog'lanishda xatolik yuz berdi.",
      });
    }
  });

  // 3. Guruhlar ro'yxati
  router.get("/admin/groups", requireAdminAuth, async (req: Request, res: Response) => {
    const q = typeof req.query.q === "string" ? req.query.q : undefined;
    const mode = typeof req.query.mode === "string" && isValidGroupMode(req.query.mode)
      ? req.query.mode
      : undefined;
    const limit = typeof req.query.limit === "string" ? parseInt(req.query.limit, 10) : 50;
    const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;

    try {
      const result = await getGroupsList({ query: q, mode, limit, cursor });
      return res.status(200).json({
        ok: true,
        groups: result.groups,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
        total: result.total,
        modeCounts: result.modeCounts,
      });
    } catch (err: any) {
      if (err.name === "InvalidCursorError" || err.message?.includes("INVALID_CURSOR")) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_CURSOR",
          message: "Cursor parametri yaroqsiz yoki noto'g'ri formatda.",
        });
      }
      return res.status(503).json({
        ok: false,
        error: "DATABASE_UNAVAILABLE",
        message: "Guruhlar ma'lumotini olishda xatolik yuz berdi.",
      });
    }
  });

  // 3.1. Guruh qobig'i rejimini o'zgartirish (asosiy | kurs | ochiq_emas)
  router.patch("/admin/groups/:chatId/mode", requireAdminAuth, async (req: Request, res: Response) => {
    const rawChatId = String(req.params.chatId || "").trim();
    const chatId = Number(rawChatId);
    if (!rawChatId || !Number.isInteger(chatId)) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_CHAT_ID",
        message: "Guruh chatId butun son bo'lishi kerak.",
      });
    }

    const mode = req.body?.mode;
    if (!isValidGroupMode(mode)) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_GROUP_MODE",
        message: "mode faqat 'asosiy', 'kurs', 'kurs_k0_ch1', 'kurs_k0_ch2', 'kurs_org_0' yoki 'ochiq_emas' bo'lishi mumkin.",
      });
    }

    const hasCohortLabel = req.body?.cohortLabel !== undefined;
    const hasUnlocked = req.body?.unlockedQuizIds !== undefined;
    if (
      hasCohortLabel &&
      req.body.cohortLabel !== null &&
      typeof req.body.cohortLabel !== "string"
    ) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_COHORT_LABEL",
        message: "cohortLabel matn yoki null bo'lishi kerak.",
      });
    }
    if (
      hasUnlocked &&
      req.body.unlockedQuizIds !== null &&
      (!Array.isArray(req.body.unlockedQuizIds) ||
        req.body.unlockedQuizIds.some((id: unknown) => typeof id !== "string"))
    ) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_UNLOCKED_QUIZ_IDS",
        message: "unlockedQuizIds string massiv yoki null bo'lishi kerak.",
      });
    }

    try {
      const updated =
        hasCohortLabel || hasUnlocked
          ? await setGroupAccessConfig(chatId, {
              mode,
              ...(hasCohortLabel ? { cohortLabel: req.body.cohortLabel } : {}),
              ...(hasUnlocked ? { unlockedQuizIds: req.body.unlockedQuizIds } : {}),
            })
          : await setGroupShellMode(chatId, mode);
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      await recordAuditLog({
        admin: adminName,
        action: "GROUP_MODE_CHANGE",
        details: { chatId, mode },
      });
      return res.status(200).json({ ok: true, ...updated });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "GROUP_MODE_UPDATE_FAILED",
        message: err?.message || "Guruh rejimini yangilashda xatolik yuz berdi.",
      });
    }
  });

  // 3.2. Guruh oqim nomi (cohortLabel) va ochiq testlar ro'yxatini (unlockedQuizIds) boshqarish
  router.patch("/admin/groups/:chatId/access", requireAdminAuth, async (req: Request, res: Response) => {
    const rawChatId = String(req.params.chatId || "").trim();
    const chatId = Number(rawChatId);
    if (!rawChatId || !Number.isInteger(chatId)) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_CHAT_ID",
        message: "Guruh chatId butun son bo'lishi kerak.",
      });
    }

    const body = req.body || {};
    const hasMode = body.mode !== undefined;
    const hasCohortLabel = body.cohortLabel !== undefined;
    const hasUnlocked = body.unlockedQuizIds !== undefined;

    if (!hasMode && !hasCohortLabel && !hasUnlocked) {
      return res.status(400).json({
        ok: false,
        error: "EMPTY_ACCESS_PATCH",
        message: "mode, cohortLabel yoki unlockedQuizIds maydonlaridan kamida bittasi yuborilishi shart.",
      });
    }

    if (hasMode && !isValidGroupMode(body.mode)) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_GROUP_MODE",
        message: "mode qiymati noto'g'ri.",
      });
    }

    if (hasCohortLabel && body.cohortLabel !== null && typeof body.cohortLabel !== "string") {
      return res.status(400).json({
        ok: false,
        error: "INVALID_COHORT_LABEL",
        message: "cohortLabel matn yoki null bo'lishi kerak.",
      });
    }

    if (
      hasUnlocked &&
      body.unlockedQuizIds !== null &&
      (!Array.isArray(body.unlockedQuizIds) ||
        body.unlockedQuizIds.some((id: unknown) => typeof id !== "string"))
    ) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_UNLOCKED_QUIZ_IDS",
        message: "unlockedQuizIds test ID laridan iborat massiv yoki null bo'lishi kerak.",
      });
    }

    try {
      const updated = await setGroupAccessConfig(chatId, {
        ...(hasMode ? { mode: body.mode as GroupShellMode } : {}),
        ...(hasCohortLabel ? { cohortLabel: body.cohortLabel } : {}),
        ...(hasUnlocked ? { unlockedQuizIds: body.unlockedQuizIds } : {}),
      });
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      await recordAuditLog({
        admin: adminName,
        action: "GROUP_ACCESS_UPDATE",
        details: {
          chatId,
          mode: updated.mode,
          cohortLabel: updated.cohortLabel,
          unlockedCount: updated.unlockedQuizIds ? updated.unlockedQuizIds.length : "all",
        },
      });
      return res.status(200).json({ ok: true, ...updated });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "GROUP_ACCESS_UPDATE_FAILED",
        message: err?.message || "Guruh ochiq testlar sozlamasini saqlashda xatolik yuz berdi.",
      });
    }
  });

  // 3.3. Admin Paneldan tanlangan guruhda testni 1-klikda boshlash yoki e'lon kartochkasini yuborish
  router.post("/admin/groups/:chatId/start-quiz", requireAdminAuth, async (req: Request, res: Response) => {
    const rawChatId = String(req.params.chatId || "").trim();
    const chatId = Number(rawChatId);
    if (!rawChatId || !Number.isInteger(chatId) || chatId >= 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_CHAT_ID",
        message: "Telegram guruh chatId manfiy butun son bo'lishi kerak.",
      });
    }

    const rawQuizId = typeof req.body?.quizId === "string" ? req.body.quizId.trim() : "";
    if (!rawQuizId) {
      return res.status(400).json({
        ok: false,
        error: "QUIZ_ID_REQUIRED",
        message: "Boshlanadigan test ID (quizId) ko'rsatilishi shart.",
      });
    }

    const actionRaw = req.body?.action !== undefined ? String(req.body.action).trim() : "start";
    if (actionRaw !== "start" && actionRaw !== "announce") {
      return res.status(400).json({
        ok: false,
        error: "INVALID_ACTION",
        message: "action faqat 'start' yoki 'announce' bo'lishi mumkin.",
      });
    }
    const action: "start" | "announce" = actionRaw;
    const autoUnlock = Boolean(req.body?.autoUnlock);

    if (!telegramApi || typeof telegramApi.sendMessage !== "function") {
      return res.status(503).json({
        ok: false,
        error: "TELEGRAM_API_UNAVAILABLE",
        message: "Telegram bot ulanishi faol emas.",
      });
    }

    try {
      const groupCfg = await getGroupAccessConfig(chatId);
      if (groupCfg.status === "kicked" || groupCfg.status === "left") {
        return res.status(400).json({
          ok: false,
          error: "GROUP_BOT_NOT_ACTIVE",
          message: "Bot ushbu guruhda hozirda faol a'zo emas (guruhdan chiqarilgan yoki tark etgan).",
        });
      }
      if (groupCfg.mode === "ochiq_emas") {
        return res.status(400).json({
          ok: false,
          error: "GROUP_DISABLED",
          message: "Bu guruhda bot faol emas (ochiq_emas). Avval guruh rejimini yoqing.",
        });
      }

      const groupTrackId = resolveTrackIdFromGroupMode(groupCfg.mode);
      const parsedKurs = parseKursQuizId(rawQuizId);
      let quiz: Quiz;
      let isCourseQuiz = false;

      if (parsedKurs) {
        isCourseQuiz = true;
        if (!groupTrackId) {
          return res.status(400).json({
            ok: false,
            error: "INCOMPATIBLE_GROUP_MODE",
            message: "Kurs testini ommaviy (asosiy) guruhda boshlab bo'lmaydi. Avval guruhni mos kurs rejimiga o'tkazing.",
          });
        }
        if (groupTrackId !== parsedKurs.trackId) {
          return res.status(400).json({
            ok: false,
            error: "INCOMPATIBLE_GROUP_MODE",
            message: `Bu guruh «${getKursTrackMeta(groupTrackId).shortTitle}» bo'limiga biriktirilgan, tanlangan test esa boshqa bo'limga tegishli.`,
          });
        }

        await getKursDarslarAdminMeta();
        const loadedItem = getKursItemByQuizId(parsedKurs.quizId);
        if (!loadedItem || !loadedItem.quiz) {
          return res.status(404).json({
            ok: false,
            error: "QUIZ_NOT_FOUND",
            message: `Kurs testi topilmadi: ${parsedKurs.quizId}`,
          });
        }
        if (loadedItem.faol === false) {
          return res.status(400).json({
            ok: false,
            error: "QUIZ_INACTIVE",
            message: "Ushbu kurs testi hozirda yashirilgan (faol emas). Avval uni faollashtiring.",
          });
        }

        if (
          Array.isArray(groupCfg.unlockedQuizIds) &&
          !groupCfg.unlockedQuizIds.includes(parsedKurs.quizId)
        ) {
          if (autoUnlock) {
            await setGroupAccessConfig(chatId, {
              unlockedQuizIds: [...groupCfg.unlockedQuizIds, parsedKurs.quizId],
            });
          } else {
            return res.status(400).json({
              ok: false,
              error: "QUIZ_LOCKED_FOR_GROUP",
              message: "Ushbu test bu guruh (oqim) uchun hali ochilmagan. «Avtomatik ochib yuborish» katakchasini belgilang yoki Ochiq testlar oynasidan qo'shing.",
            });
          }
        }

        const settings = await getBotSettings();
        const trackSettings = getTrackEffectiveSettings(settings, parsedKurs.trackId);
        const kursTimeSec = trackSettings.questionTimeSeconds || 25;
        const passThresholdPercent = loadedItem.hasCustomPassThreshold
          ? loadedItem.otishChegarasiFoiz
          : trackSettings.passThresholdPercent;

        quiz = {
          ...loadedItem.quiz,
          trackId: parsedKurs.trackId,
          tur: parsedKurs.tur,
          darsNumber: parsedKurs.dars,
          passThresholdPercent,
          questions: loadedItem.quiz.questions.map((q) => ({
            ...q,
            timeLimitSeconds: kursTimeSec,
          })),
        };
      } else {
        if (groupTrackId) {
          return res.status(400).json({
            ok: false,
            error: "INCOMPATIBLE_GROUP_MODE",
            message: "Yopiq kurs guruhida ommaviy (asosiy) testlarni boshlab bo'lmaydi.",
          });
        }
        const found = getQuizById(rawQuizId);
        if (!found) {
          return res.status(404).json({
            ok: false,
            error: "QUIZ_NOT_FOUND",
            message: `Bunday ommaviy test topilmadi: ${rawQuizId}`,
          });
        }
        quiz = found;
      }

      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";

      if (action === "announce") {
        const timeSec = quiz.questions[0]?.timeLimitSeconds || (isCourseQuiz ? 25 : 20);
        const text = isCourseQuiz
          ? `📣 <b>Yangi test e’loni!</b>\n\n` +
            `📘 <b>${escapeHtml(quiz.title)}</b>\n` +
            `${escapeHtml(quiz.description)}\n\n` +
            `📊 Savollar: <b>${quiz.questions.length} ta</b>\n` +
            `⏱ Har bir savolga: <b>${timeSec} soniya</b>\n` +
            `🎯 O‘tish chegarasi: <b>${quiz.passThresholdPercent ?? 75}%</b>\n\n` +
            `👇 Tayyor bo‘lsangiz, pastdagi tugmani bosing:`
          : `📣 <b>Guruh viktorinasi e’loni!</b>\n\n` +
            `🧪 <b>${escapeHtml(quiz.title)}</b>\n` +
            `${escapeHtml(quiz.description)}\n\n` +
            `📊 Savollar: <b>${quiz.questions.length} ta</b>\n` +
            `⏱ Har bir savolga: <b>${timeSec} soniya</b>\n` +
            `💻 Buyruq: <code>/quiz_${escapeHtml(quiz.id)}</code>\n\n` +
            `👇 Viktorinani boshlash uchun tugmani bosing:`;

        const callbackData = isCourseQuiz ? `m:k:run:${quiz.id}` : `m:a:run:${quiz.id}`;
        await telegramApi.sendMessage(chatId, text, {
          parse_mode: "HTML",
          reply_markup: {
            inline_keyboard: [[{ text: "▶️ Testni boshlash", callback_data: callbackData }]],
          },
        });

        await recordAuditLog({
          admin: adminName,
          action: "ADMIN_GROUP_QUIZ_LAUNCH",
          details: { chatId, quizId: quiz.id, launchType: "announce", autoUnlock },
        });

        return res.status(200).json({
          ok: true,
          action: "announce",
          queued: false,
          quizId: quiz.id,
          quizTitle: quiz.title,
          message: "Test e'lon kartochkasi guruhga muvaffaqiyatli yuborildi!",
        });
      }

      const startRes = await quizManager.startQuiz(chatId, quiz, telegramApi, true);
      if (!startRes.success) {
        return res.status(409).json({
          ok: false,
          error: "QUIZ_SESSION_CONFLICT",
          message: startRes.message,
        });
      }

      await recordAuditLog({
        admin: adminName,
        action: "ADMIN_GROUP_QUIZ_LAUNCH",
        details: {
          chatId,
          quizId: quiz.id,
          launchType: "start",
          queued: Boolean(startRes.queued),
          autoUnlock,
        },
      });

      return res.status(200).json({
        ok: true,
        action: "start",
        queued: Boolean(startRes.queued),
        quizId: quiz.id,
        quizTitle: quiz.title,
        message: startRes.queued
          ? startRes.message
          : "Test guruhda muvaffaqiyatli boshlandi!",
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "GROUP_QUIZ_LAUNCH_FAILED",
        message: err?.message || "Guruhda testni boshlashda xatolik yuz berdi.",
      });
    }
  });

  // 4. Foydalanuvchilar ro'yxati
  router.get("/admin/users", requireAdminAuth, async (req: Request, res: Response) => {
    const q = typeof req.query.q === "string" ? req.query.q : undefined;
    const vipOnly = req.query.vipOnly === "true" || req.query.vipOnly === "1";
    const limit = typeof req.query.limit === "string" ? parseInt(req.query.limit, 10) : 50;
    const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;

    try {
      const result = await getUsersList({ query: q, vipOnly, limit, cursor });
      return res.status(200).json({
        ok: true,
        users: result.users,
        nextCursor: result.nextCursor,
        hasMore: result.hasMore,
        total: result.total,
        vipCount: result.vipCount ?? null,
      });
    } catch (err: any) {
      if (err.name === "InvalidCursorError" || err.message?.includes("INVALID_CURSOR")) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_CURSOR",
          message: "Cursor parametri yaroqsiz yoki noto'g'ri formatda.",
        });
      }
      return res.status(503).json({
        ok: false,
        error: "DATABASE_UNAVAILABLE",
        message: "Foydalanuvchilar ma'lumotini olishda xatolik yuz berdi.",
      });
    }
  });

  // 4.1. Foydalanuvchiga barcha ommaviy testlarni shaxsiyda yechish uchun maxsus ruxsat berish/bekor qilish
  router.patch("/admin/users/:userId/public-access", requireAdminAuth, async (req: Request, res: Response) => {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_USER_ID",
        message: "Foydalanuvchi Telegram ID raqami musbat butun son bo'lishi kerak.",
      });
    }

    const body = req.body || {};
    if (typeof body.enabled !== "boolean") {
      return res.status(400).json({
        ok: false,
        error: "INVALID_ENABLED",
        message: "enabled maydoni boolean bo'lishi shart.",
      });
    }

    let durationDays: number | null | undefined = undefined;
    if (body.durationDays !== undefined) {
      if (body.durationDays === null) {
        durationDays = null;
      } else {
        const parsedDays = Number(body.durationDays);
        if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 3650) {
          return res.status(400).json({
            ok: false,
            error: "INVALID_DURATION_DAYS",
            message: "durationDays 1 dan 3650 kungacha butun son yoki null bo'lishi kerak.",
          });
        }
        durationDays = parsedDays;
      }
    }

    const firstName =
      typeof body.firstName === "string" && body.firstName.trim()
        ? body.firstName.trim().slice(0, 100)
        : undefined;

    try {
      const adminSession = (req as any).adminSession;
      const adminUser = adminSession?.username || adminSession?.adminId || "admin";
      const updated = await setPublicPrivateAccess(userId, {
        enabled: body.enabled,
        durationDays,
        firstName,
        grantedBy: adminUser,
      });

      void recordAuditLog({
        admin: adminUser,
        action: "USER_PUBLIC_ACCESS_UPDATE",
        details: {
          targetUserId: userId,
          enabled: updated.enabled,
          durationDays: durationDays ?? null,
          expiresAt: updated.expiresAt,
          firstName: firstName ?? null,
        },
        ip: req.ip,
      });

      return res.status(200).json({
        ok: true,
        ...updated,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "PUBLIC_ACCESS_UPDATE_FAILED",
        message: err?.message || "Maxsus ruxsatni yangilashda xatolik yuz berdi.",
      });
    }
  });

  // 4.2. Muayyan foydalanuvchiga bot nomidan shaxsiy xabar (DM) yuborish
  router.post("/admin/users/:userId/message", requireAdminAuth, async (req: Request, res: Response) => {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_USER_ID",
        message: "Foydalanuvchi ID musbat butun son bo'lishi kerak.",
      });
    }

    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message || message.length > 4000) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_MESSAGE",
        message: "Xabar matni bo'sh bo'lmasligi va 4000 belgidan oshmasligi kerak.",
      });
    }

    if (!telegramApi) {
      return res.status(503).json({
        ok: false,
        error: "TELEGRAM_API_UNAVAILABLE",
        message: "Telegram API ulanmagan.",
      });
    }

    try {
      try {
        await telegramApi.sendMessage(userId, message, { parse_mode: "HTML" });
      } catch (err: any) {
        const desc = String(err?.description || err?.message || "");
        if (desc.includes("can't parse entities") || desc.includes("parsing error")) {
          await telegramApi.sendMessage(userId, message);
        } else {
          throw err;
        }
      }

      const adminSession = (req as any).adminSession;
      const adminUser = adminSession?.username || adminSession?.adminId || "admin";
      await recordAuditLog({
        admin: adminUser,
        action: "ADMIN_DIRECT_MESSAGE",
        details: { targetUserId: userId, length: message.length },
        ip: req.ip,
      });

      return res.status(200).json({ ok: true, userId });
    } catch (err: any) {
      return res.status(502).json({
        ok: false,
        error: "DIRECT_MESSAGE_FAILED",
        message:
          err?.description || err?.message || "Foydalanuvchiga xabar yuborib bo'lmadi (botni bloklagan bo'lishi mumkin).",
      });
    }
  });

  // 4.3. Kurs guruhida navbatdagi bitta yopiq darsni (+1) tezkor ochish
  router.post("/admin/groups/:chatId/unlock-next", requireAdminAuth, async (req: Request, res: Response) => {
    const chatId = Number(req.params.chatId);
    if (!Number.isInteger(chatId) || chatId >= 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_CHAT_ID",
        message: "Guruh chatId manfiy butun son bo'lishi kerak.",
      });
    }

    try {
      const accessCfg = await getGroupAccessConfig(chatId);
      const trackId = resolveTrackIdFromGroupMode(accessCfg.mode);
      if (!trackId) {
        return res.status(400).json({
          ok: false,
          error: "NOT_A_COURSE_GROUP",
          message: "Bu guruh kurs rejimiga biriktirilmagan.",
        });
      }

      if (getActiveKursLessons({ trackId }).length === 0 && getFirestoreDb()) {
        await loadKursDarslarFromFirestore();
      }
      const activeLessons = getActiveKursLessons({ trackId });
      if (activeLessons.length === 0) {
        return res.status(400).json({
          ok: false,
          error: "NO_TRACK_LESSONS",
          message: "Ushbu kurs bo'limida faol darslar topilmadi.",
        });
      }

      if (accessCfg.unlockedQuizIds === null) {
        return res.status(200).json({
          ok: true,
          chatId,
          trackId,
          alreadyAllUnlocked: true,
          unlockedCount: null,
          totalTrackLessons: activeLessons.length,
          message: "Bu guruhda barcha darslar allaqachon ochiq.",
        });
      }

      const unlockedSet = new Set(accessCfg.unlockedQuizIds);
      const nextLesson = activeLessons.find((l) => !unlockedSet.has(l.quizId));
      if (!nextLesson) {
        return res.status(200).json({
          ok: true,
          chatId,
          trackId,
          alreadyAllUnlocked: true,
          unlockedCount: accessCfg.unlockedQuizIds.length,
          totalTrackLessons: activeLessons.length,
          message: "Barcha mavjud darslar allaqachon ochib bo'lingan.",
        });
      }

      const nextUnlocked = [...accessCfg.unlockedQuizIds, nextLesson.quizId];
      await setGroupAccessConfig(chatId, {
        unlockedQuizIds: nextUnlocked,
        cohortLabel: accessCfg.cohortLabel,
      });

      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      await recordAuditLog({
        admin: adminName,
        action: "GROUP_UNLOCK_NEXT_LESSON",
        details: {
          chatId,
          trackId,
          unlockedQuizId: nextLesson.quizId,
          unlockedCount: nextUnlocked.length,
          totalTrackLessons: activeLessons.length,
        },
        ip: req.ip,
      });

      return res.status(200).json({
        ok: true,
        chatId,
        trackId,
        alreadyAllUnlocked: false,
        unlockedQuizId: nextLesson.quizId,
        unlockedTitle: `${nextLesson.dars}-dars: ${nextLesson.mavzu}`,
        unlockedCount: nextUnlocked.length,
        totalTrackLessons: activeLessons.length,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "UNLOCK_NEXT_FAILED",
        message: err?.message || "Navbatdagi darsni ochishda xatolik yuz berdi.",
      });
    }
  });

  // 4.4. Passiv kurs o'quvchilariga aqlli eslatma (Smart Nudge) yuborish
  router.post("/admin/kurs/nudge", requireAdminAuth, async (req: Request, res: Response) => {
    const rawIds = req.body?.userIds;
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";

    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({
        ok: false,
        error: "USER_IDS_REQUIRED",
        message: "Kamida bitta o'quvchi tanlanishi kerak.",
      });
    }

    const userIds = Array.from(
      new Set(
        rawIds
          .map((id: unknown) => Number(id))
          .filter((id: number) => Number.isInteger(id) && id > 0)
      )
    ).slice(0, 100);

    if (userIds.length === 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_USER_IDS",
        message: "Yaroqli foydalanuvchi ID lari topilmadi.",
      });
    }

    if (!message || message.length > 4000) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_MESSAGE",
        message: "Eslatma matni bo'sh bo'lmasligi va 4000 belgidan oshmasligi kerak.",
      });
    }

    let successful = 0;
    let failed = 0;

    if (telegramApi) {
      for (const uid of userIds) {
        try {
          await telegramApi.sendMessage(uid, message, { parse_mode: "HTML" });
          successful += 1;
        } catch (err: any) {
          const desc = String(err?.description || err?.message || "");
          if (desc.includes("can't parse entities") || desc.includes("parsing error")) {
            try {
              await telegramApi.sendMessage(uid, message);
              successful += 1;
            } catch {
              failed += 1;
            }
          } else {
            failed += 1;
          }
        }
        await new Promise((r) => setTimeout(r, 45));
      }
    } else {
      successful = userIds.length;
    }

    const adminSession = (req as any).adminSession;
    const adminName = adminSession?.username || adminSession?.adminId || "admin";
    await recordAuditLog({
      admin: adminName,
      action: "KURS_PASSIVE_NUDGE",
      details: { total: userIds.length, successful, failed },
      ip: req.ip,
    });

    return res.status(200).json({
      ok: true,
      total: userIds.length,
      successful,
      failed,
    });
  });

  // 5. Umumiy xabarnoma (Broadcast) yuborish
  router.post("/admin/broadcast", requireAdminAuth, async (req: Request, res: Response) => {
    const body = req.body;
    if (!body || !body.message || typeof body.message !== "string" || !body.message.trim()) {
      return res.status(400).json({
        ok: false,
        error: "MESSAGE_REQUIRED",
        message: "Xabar matni kiritilishi shart.",
      });
    }

    if (!["all_groups", "private_users", "selected_groups"].includes(body.target)) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_TARGET",
        message: "Auditoriya turi noto'g'ri tanlangan.",
      });
    }

    try {
      const adminSession = (req as any).adminSession;
      const adminUser = adminSession?.username || adminSession?.adminId || "admin";
      const broadcastPayload = {
        target: body.target,
        selectedChatIds: body.selectedChatIds,
        message: body.message.trim(),
        imageUrl: body.imageUrl,
        buttons: body.buttons,
        adminUser,
      };

      if (body.async === true) {
        const job = await startBackgroundBroadcast(broadcastPayload, telegramApi);
        return res.status(202).json({ ok: true, async: true, job });
      }

      const result = await executeBroadcast(broadcastPayload, telegramApi);

      return res.status(200).json({ ok: true, result });
    } catch (err: any) {
      if (err instanceof BroadcastInProgressError || err?.name === "BroadcastInProgressError") {
        return res.status(409).json({
          ok: false,
          error: "BROADCAST_IN_PROGRESS",
          message: err.message,
        });
      }
      return res.status(500).json({
        ok: false,
        error: "BROADCAST_FAILED",
        message: err?.message || "Xabar yuborishda kutilmagan xatolik yuz berdi.",
      });
    }
  });

  // 5.1. Fon (async) xabarnoma holatini kuzatish
  const handleBroadcastStatus = (req: Request, res: Response) => {
    const rawJobId =
      typeof req.params.jobId === "string" && req.params.jobId.trim()
        ? req.params.jobId.trim()
        : typeof req.query.jobId === "string" && req.query.jobId.trim()
        ? req.query.jobId.trim()
        : undefined;
    const job = getBroadcastJobStatus(rawJobId);
    if (rawJobId && !job) {
      return res.status(404).json({
        ok: false,
        error: "JOB_NOT_FOUND",
        message: "Ushbu xabarnoma jarayoni topilmadi.",
      });
    }
    return res.status(200).json({
      ok: true,
      running: isBroadcastRunning(),
      job,
    });
  };
  router.get("/admin/broadcast/status", requireAdminAuth, handleBroadcastStatus);
  router.get("/admin/broadcast/status/:jobId", requireAdminAuth, handleBroadcastStatus);

  // 5.2. Jonli (faol / pauzadagi) test sessiyalarini kuzatish va masofadan to'xtatish
  router.get("/admin/live-sessions", requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const raw = quizManager.getActiveSessionsOverview();
      const db = getFirestoreDb();
      const titleMap = new Map<number, string>();

      if (db && raw.length > 0) {
        await Promise.all(
          raw.map(async (s) => {
            try {
              const col =
                s.chatId < 0 ? FIRESTORE_COLLECTIONS.GROUPS : FIRESTORE_COLLECTIONS.USERS;
              const snap = await db.collection(col).doc(String(s.chatId)).get();
              if (!snap.exists) return;
              const data = snap.data() as Record<string, any> | undefined;
              if (!data) return;
              if (s.chatId < 0 && typeof data.title === "string" && data.title.trim()) {
                titleMap.set(s.chatId, data.title.trim());
              } else if (s.chatId > 0) {
                const name = [data.firstName, data.lastName]
                  .filter((v) => typeof v === "string" && v.trim())
                  .join(" ")
                  .trim();
                const label = name || (data.username ? `@${data.username}` : "");
                if (label) titleMap.set(s.chatId, label);
              }
            } catch {
              // ignore individual lookup errors
            }
          })
        );
      }

      const sessions = raw.map((s) => ({
        ...s,
        chatTitle: titleMap.get(s.chatId) ?? null,
      }));

      return res.status(200).json({
        ok: true,
        count: sessions.length,
        sessions,
        fetchedAt: new Date().toISOString(),
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "LIVE_SESSIONS_FETCH_FAILED",
        message: err?.message || "Jonli sessiyalarni olishda xatolik yuz berdi.",
      });
    }
  });

  router.post(
    "/admin/live-sessions/:chatId/stop",
    requireAdminAuth,
    async (req: Request, res: Response) => {
      const chatId = Number(req.params.chatId);
      if (!Number.isInteger(chatId) || chatId === 0) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_CHAT_ID",
          message: "chatId noldan farqli butun son bo'lishi kerak.",
        });
      }

      const expectedSessionId =
        typeof req.body?.sessionId === "string" && req.body.sessionId.trim()
          ? req.body.sessionId.trim()
          : undefined;

      try {
        const stopped = await quizManager.stopQuiz(chatId, telegramApi, expectedSessionId);
        if (!stopped) {
          return res.status(404).json({
            ok: false,
            error: "SESSION_NOT_FOUND",
            message: "Ushbu chatda faol test topilmadi yoki allaqachon yakunlangan.",
          });
        }

        const adminSession = (req as any).adminSession;
        const adminName = adminSession?.username || adminSession?.adminId || "admin";
        await recordAuditLog({
          admin: adminName,
          action: "ADMIN_LIVE_SESSION_STOP",
          details: {
            chatId,
            sessionId: expectedSessionId || null,
          },
          ip: req.ip,
        });

        return res.status(200).json({ ok: true, chatId, stopped: true });
      } catch (err: any) {
        return res.status(500).json({
          ok: false,
          error: "LIVE_SESSION_STOP_FAILED",
          message: err?.message || "Testni to'xtatishda xatolik yuz berdi.",
        });
      }
    }
  );

  // 6. Xabarnomalar tarixi
  router.get("/admin/broadcast/history", requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const history = await getBroadcastHistory(30);
      return res.status(200).json({ ok: true, history });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "HISTORY_FETCH_FAILED",
        message: "Xabarnomalar tarixini olishda xatolik yuz berdi.",
      });
    }
  });

  const parseResultScopeQuery = (
    raw: unknown
  ): { ok: true; value: ResultScope | "all" } | { ok: false; error: string; message: string } => {
    if (typeof raw !== "string" || !raw.trim()) {
      return { ok: true, value: "all" };
    }
    const s = raw.trim();
    if (s !== "all" && s !== "private" && s !== "group") {
      return {
        ok: false,
        error: "INVALID_SCOPE",
        message: "scope faqat all, private yoki group bo'lishi mumkin.",
      };
    }
    return { ok: true, value: s };
  };

  const parseTrackFilterQuery = <AllowAsosiy extends boolean>(
    raw: unknown,
    allowAsosiy: AllowAsosiy
  ):
    | { ok: true; value: (AllowAsosiy extends true ? ResultTrackId : KursTrackId) | "all" }
    | { ok: false; error: string; message: string } => {
    if (typeof raw !== "string" || !raw.trim()) {
      return { ok: true, value: "all" };
    }
    const t = raw.trim();
    if (t === "all" || isValidKursTrackId(t) || (allowAsosiy && t === "asosiy")) {
      return { ok: true, value: t as any };
    }
    return {
      ok: false,
      error: "INVALID_TRACK_ID",
      message: allowAsosiy
        ? "trackId noto'g'ri qiymatda."
        : "trackId faqat all, k0_ch1, k0_ch2 yoki org_0 bo'lishi mumkin.",
    };
  };

  // 7. O'tkazilgan quizlar natijalari ro'yxati (shaxsiy/guruh va kurs bo'limi filtrlari bilan)
  router.get("/admin/results", requireAdminAuth, async (req: Request, res: Response) => {
    const quizId = typeof req.query.quizId === "string" && req.query.quizId.trim()
      ? req.query.quizId.trim()
      : undefined;
    let chatId: number | undefined;
    if (typeof req.query.chatId === "string" && req.query.chatId.trim()) {
      const parsedChatId = Number(req.query.chatId.trim());
      if (!Number.isInteger(parsedChatId) || parsedChatId === 0) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_CHAT_ID",
          message: "chatId noldan farqli butun son bo'lishi kerak.",
        });
      }
      chatId = parsedChatId;
    }
    const limitRaw = typeof req.query.limit === "string" ? parseInt(req.query.limit, 10) : 50;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 50;

    const scopeParsed = parseResultScopeQuery(req.query.scope);
    if (!scopeParsed.ok) {
      return res.status(400).json({ ok: false, error: scopeParsed.error, message: scopeParsed.message });
    }
    const trackParsed = parseTrackFilterQuery(req.query.trackId, true);
    if (!trackParsed.ok) {
      return res.status(400).json({ ok: false, error: trackParsed.error, message: trackParsed.message });
    }

    let userId: number | undefined;
    if (typeof req.query.userId === "string" && req.query.userId.trim()) {
      const parsedUserId = Number(req.query.userId.trim());
      if (!Number.isInteger(parsedUserId) || parsedUserId <= 0) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_USER_ID",
          message: "userId musbat butun son bo'lishi kerak.",
        });
      }
      userId = parsedUserId;
    }

    try {
      const data = await getQuizResultsList({
        quizId,
        chatId,
        userId,
        scope: scopeParsed.value,
        trackId: trackParsed.value,
        limit,
      });
      return res.status(200).json({ ok: true, ...data });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "RESULTS_FETCH_FAILED",
        message: "Quiz natijalarini olishda xatolik yuz berdi.",
      });
    }
  });

  // 8. Muayyan sessiya reyting jadvali (Leaderboard)
  router.get("/admin/results/:sessionId", requireAdminAuth, async (req: Request, res: Response) => {
    const sessionId = typeof req.params.sessionId === "string" ? req.params.sessionId : String(req.params.sessionId || "");
    if (!sessionId) {
      return res.status(400).json({
        ok: false,
        error: "SESSION_ID_REQUIRED",
        message: "Sessiya ID ko'rsatilishi shart.",
      });
    }

    try {
      const data = await getSessionLeaderboard(sessionId);
      return res.status(200).json({ ok: true, ...data });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "SESSION_LEADERBOARD_FAILED",
        message: "Sessiya reytingini olishda xatolik yuz berdi.",
      });
    }
  });

  // 9. Sozlamalar
  router.get("/admin/settings", requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const botSettings = await getBotSettings();
      return res.status(200).json({
        ok: true,
        settings: {
          adminContact: botSettings.adminContact,
          defaultGroupMode: botSettings.defaultGroupMode,
          kursQuestionTimeSeconds: botSettings.kursQuestionTimeSeconds,
          tracks: botSettings.tracks,
          updatedAt: botSettings.updatedAt || null,
          defaultQuestionTimeSeconds: 20,
          botUsername: "jdakimyoquizbot",
          adminGoogleEmail: ADMIN_GOOGLE_EMAIL,
          adminTelegramId: config.ADMIN_TELEGRAM_ID || null,
          environment: config.NODE_ENV,
        },
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "SETTINGS_FETCH_FAILED",
        message: "Sozlamalarni olishda xatolik yuz berdi.",
      });
    }
  });

  router.patch("/admin/settings", requireAdminAuth, async (req: Request, res: Response) => {
    const body = req.body || {};
    const patch: {
      adminContact?: string;
      defaultGroupMode?: "asosiy" | "ochiq_emas";
      kursQuestionTimeSeconds?: number;
      tracks?: Partial<Record<KursTrackId, Partial<TrackSettings>>>;
    } = {};

    if (body.adminContact !== undefined) {
      const normalized = normalizeAdminContact(body.adminContact);
      if (!normalized) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_ADMIN_CONTACT",
          message: "adminContact to'g'ri Telegram username bo'lishi kerak (masalan: @diyorbek_jabborov).",
        });
      }
      patch.adminContact = normalized;
    }

    if (body.defaultGroupMode !== undefined) {
      if (!isValidDefaultGroupMode(body.defaultGroupMode)) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_DEFAULT_GROUP_MODE",
          message: "defaultGroupMode faqat 'asosiy' yoki 'ochiq_emas' bo'lishi mumkin.",
        });
      }
      patch.defaultGroupMode = body.defaultGroupMode;
    }

    if (body.kursQuestionTimeSeconds !== undefined) {
      const parsedTime =
        typeof body.kursQuestionTimeSeconds === "number"
          ? body.kursQuestionTimeSeconds
          : typeof body.kursQuestionTimeSeconds === "string" &&
            body.kursQuestionTimeSeconds.trim() !== ""
          ? Number(body.kursQuestionTimeSeconds)
          : NaN;
      if (!isValidKursQuestionTimeSeconds(parsedTime)) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_KURS_QUESTION_TIME",
          message: "kursQuestionTimeSeconds 20 dan 25 gacha butun son bo'lishi kerak.",
        });
      }
      patch.kursQuestionTimeSeconds = parsedTime;
    }

    if (body.tracks !== undefined) {
      if (!body.tracks || typeof body.tracks !== "object" || Array.isArray(body.tracks)) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_TRACK_SETTINGS",
          message: "tracks obyekti noto'g'ri formatda.",
        });
      }
      const tracksPatch: Partial<Record<KursTrackId, Partial<TrackSettings>>> = {};
      for (const [trackKey, trackVal] of Object.entries(body.tracks)) {
        if (!isValidKursTrackId(trackKey)) {
          return res.status(400).json({
            ok: false,
            error: "INVALID_TRACK_ID",
            message: `Noto'g'ri kurs bo'limi ID: ${trackKey}`,
          });
        }
        if (!trackVal || typeof trackVal !== "object") continue;
        const tv = trackVal as Record<string, unknown>;
        const tp: Partial<TrackSettings> = {};
        if (tv.enabled !== undefined) {
          if (typeof tv.enabled !== "boolean") {
            return res.status(400).json({
              ok: false,
              error: "INVALID_TRACK_SETTINGS",
              message: `${trackKey}.enabled boolean bo'lishi kerak.`,
            });
          }
          tp.enabled = tv.enabled;
        }
        if (tv.questionTimeSeconds !== undefined) {
          const qt = Number(tv.questionTimeSeconds);
          if (!isValidTrackQuestionTimeSeconds(qt)) {
            return res.status(400).json({
              ok: false,
              error: "INVALID_TRACK_SETTINGS",
              message: `${trackKey}.questionTimeSeconds 15 dan 60 gacha butun son bo'lishi kerak.`,
            });
          }
          tp.questionTimeSeconds = qt;
        }
        if (tv.passThresholdPercent !== undefined) {
          const pt = Number(tv.passThresholdPercent);
          if (!isValidPassThresholdPercent(pt)) {
            return res.status(400).json({
              ok: false,
              error: "INVALID_TRACK_SETTINGS",
              message: `${trackKey}.passThresholdPercent 50 dan 100 gacha butun son bo'lishi kerak.`,
            });
          }
          tp.passThresholdPercent = pt;
        }
        tracksPatch[trackKey] = tp;
      }
      patch.tracks = tracksPatch;
    }

    try {
      const updated = await updateBotSettings(patch);
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      await recordAuditLog({
        admin: adminName,
        action: "BOT_SETTINGS_UPDATE",
        details: patch,
      });

      return res.status(200).json({
        ok: true,
        settings: {
          ...updated,
          defaultQuestionTimeSeconds: 20,
          botUsername: "jdakimyoquizbot",
          adminGoogleEmail: ADMIN_GOOGLE_EMAIL,
          adminTelegramId: config.ADMIN_TELEGRAM_ID || null,
          environment: config.NODE_ENV,
        },
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: "SETTINGS_UPDATE_FAILED",
        message: err?.message || "Sozlamalarni yangilashda xatolik yuz berdi.",
      });
    }
  });

  // 9.1. Kurs ishtirokchilari CRUD
  router.get("/admin/kurs/ishtirokchilar", requireAdminAuth, async (req: Request, res: Response) => {
    const search = typeof req.query.q === "string"
      ? req.query.q
      : typeof req.query.search === "string"
      ? req.query.search
      : undefined;
    const trackId =
      typeof req.query.trackId === "string" && isValidKursTrackId(req.query.trackId)
        ? req.query.trackId
        : undefined;
    const pageFromQuery = typeof req.query.page === "string" ? parseInt(req.query.page, 10) : NaN;
    const pageFromCursor =
      typeof req.query.cursor === "string" ? parseInt(req.query.cursor, 10) : NaN;
    const page =
      Number.isFinite(pageFromQuery) && pageFromQuery > 0
        ? pageFromQuery
        : Number.isFinite(pageFromCursor) && pageFromCursor > 0
        ? pageFromCursor
        : 1;
    const limit = typeof req.query.limit === "string" ? parseInt(req.query.limit, 10) : 50;

    try {
      const data = await listKursParticipants({ search, trackId, page, limit });
      const hasMore = data.page * data.limit < data.total;
      const nextCursor = hasMore ? String(data.page + 1) : null;
      return res.status(200).json({ ok: true, ...data, hasMore, nextCursor });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_PARTICIPANTS_FETCH_FAILED",
        message: "Kurs ishtirokchilarini olishda xatolik yuz berdi.",
      });
    }
  });

  router.post("/admin/kurs/ishtirokchilar", requireAdminAuth, async (req: Request, res: Response) => {
    const rawUserId = req.body?.userId;
    const userId = Number(rawUserId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_USER_ID",
        message: "userId musbat butun son bo'lishi kerak.",
      });
    }

    const ism = typeof req.body?.ism === "string" ? req.body.ism.trim() : "";
    let tracks: KursTrackId[] | undefined;
    if (req.body?.tracks !== undefined) {
      if (
        !Array.isArray(req.body.tracks) ||
        req.body.tracks.length === 0 ||
        req.body.tracks.some((t: unknown) => !isValidKursTrackId(t))
      ) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_TRACKS",
          message: "tracks kamida bitta ruxsat etilgan bo'lim ID sidan iborat massiv bo'lishi kerak (k0_ch1, k0_ch2, org_0).",
        });
      }
      tracks = req.body.tracks;
    }

    let cohortGroupId: number | null | undefined;
    if (req.body?.cohortGroupId !== undefined) {
      if (req.body.cohortGroupId === null || req.body.cohortGroupId === "") {
        cohortGroupId = null;
      } else {
        const parsedCohort = Number(req.body.cohortGroupId);
        if (!Number.isInteger(parsedCohort) || parsedCohort >= 0) {
          return res.status(400).json({
            ok: false,
            error: "INVALID_COHORT_GROUP_ID",
            message: "cohortGroupId manfiy butun son (guruh chatId) yoki null bo'lishi kerak.",
          });
        }
        cohortGroupId = parsedCohort;
      }
    }

    let unlockedQuizIds: string[] | null | undefined;
    if (req.body?.unlockedQuizIds !== undefined) {
      if (req.body.unlockedQuizIds === null) {
        unlockedQuizIds = null;
      } else if (
        Array.isArray(req.body.unlockedQuizIds) &&
        req.body.unlockedQuizIds.every((id: unknown) => typeof id === "string")
      ) {
        unlockedQuizIds = req.body.unlockedQuizIds;
      } else {
        return res.status(400).json({
          ok: false,
          error: "INVALID_UNLOCKED_QUIZ_IDS",
          message: "unlockedQuizIds string massiv yoki null bo'lishi kerak.",
        });
      }
    }

    try {
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      const participant = await addKursParticipant({
        userId,
        ism,
        qoshgan: "admin",
        tracks,
        ...(cohortGroupId !== undefined ? { cohortGroupId } : {}),
        ...(unlockedQuizIds !== undefined ? { unlockedQuizIds } : {}),
      });
      await recordAuditLog({
        admin: adminName,
        action: "KURS_PARTICIPANT_ADD",
        details: {
          userId,
          ism,
          tracks: participant.tracks,
          ...(participant.cohortGroupId ? { cohortGroupId: participant.cohortGroupId } : {}),
        },
      });
      return res.status(200).json({ ok: true, participant });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: "KURS_PARTICIPANT_ADD_FAILED",
        message: err?.message || "Ishtirokchini qo'shishda xatolik yuz berdi.",
      });
    }
  });

  router.patch("/admin/kurs/ishtirokchilar/:userId", requireAdminAuth, async (req: Request, res: Response) => {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_USER_ID",
        message: "userId musbat butun son bo'lishi kerak.",
      });
    }

    const body = req.body || {};
    const hasBloklangan = body.bloklangan !== undefined;
    const hasTracks = body.tracks !== undefined;
    const hasIsm = body.ism !== undefined;
    const hasCohortGroupId = body.cohortGroupId !== undefined;
    const hasUnlockedQuizIds = body.unlockedQuizIds !== undefined;

    if (!hasBloklangan && !hasTracks && !hasIsm && !hasCohortGroupId && !hasUnlockedQuizIds) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_BLOKLANGAN",
        message: "Yangilash uchun bloklangan, tracks, ism yoki cohortGroupId maydonlaridan biri yuborilishi shart.",
      });
    }

    if (hasBloklangan && typeof body.bloklangan !== "boolean") {
      return res.status(400).json({
        ok: false,
        error: "INVALID_BLOKLANGAN",
        message: "bloklangan boolean (true yoki false) bo'lishi shart.",
      });
    }

    if (
      hasTracks &&
      (!Array.isArray(body.tracks) ||
        body.tracks.length === 0 ||
        body.tracks.some((t: unknown) => !isValidKursTrackId(t)))
    ) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_TRACKS",
        message: "tracks kamida bitta ruxsat etilgan bo'limdan iborat bo'lishi kerak.",
      });
    }

    if (hasIsm && typeof body.ism !== "string") {
      return res.status(400).json({
        ok: false,
        error: "INVALID_ISM",
        message: "ism matn bo'lishi kerak.",
      });
    }

    let cohortGroupIdPatch: number | null | undefined;
    if (hasCohortGroupId) {
      if (body.cohortGroupId === null || body.cohortGroupId === "") {
        cohortGroupIdPatch = null;
      } else {
        const parsedCohort = Number(body.cohortGroupId);
        if (!Number.isInteger(parsedCohort) || parsedCohort >= 0) {
          return res.status(400).json({
            ok: false,
            error: "INVALID_COHORT_GROUP_ID",
            message: "cohortGroupId manfiy butun son (guruh chatId) yoki null bo'lishi kerak.",
          });
        }
        cohortGroupIdPatch = parsedCohort;
      }
    }

    let unlockedQuizIdsPatch: string[] | null | undefined;
    if (hasUnlockedQuizIds) {
      if (body.unlockedQuizIds === null) {
        unlockedQuizIdsPatch = null;
      } else if (
        Array.isArray(body.unlockedQuizIds) &&
        body.unlockedQuizIds.every((id: unknown) => typeof id === "string")
      ) {
        unlockedQuizIdsPatch = body.unlockedQuizIds;
      } else {
        return res.status(400).json({
          ok: false,
          error: "INVALID_UNLOCKED_QUIZ_IDS",
          message: "unlockedQuizIds string massiv yoki null bo'lishi kerak.",
        });
      }
    }

    try {
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      const participant = await updateKursParticipant(userId, {
        ...(hasBloklangan ? { bloklangan: body.bloklangan } : {}),
        ...(hasTracks ? { tracks: body.tracks } : {}),
        ...(hasIsm ? { ism: body.ism } : {}),
        ...(hasCohortGroupId ? { cohortGroupId: cohortGroupIdPatch } : {}),
        ...(hasUnlockedQuizIds ? { unlockedQuizIds: unlockedQuizIdsPatch } : {}),
      });
      await recordAuditLog({
        admin: adminName,
        action:
          hasTracks || hasCohortGroupId || hasUnlockedQuizIds
            ? "KURS_PARTICIPANT_UPDATE"
            : "KURS_PARTICIPANT_BLOCK_TOGGLE",
        details: {
          userId,
          ...(hasBloklangan ? { bloklangan: body.bloklangan } : {}),
          ...(hasTracks ? { tracks: participant.tracks } : {}),
          ...(hasCohortGroupId ? { cohortGroupId: participant.cohortGroupId ?? null } : {}),
        },
      });
      return res.status(200).json({ ok: true, participant });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_PARTICIPANT_UPDATE_FAILED",
        message: err?.message || "Ishtirokchi holatini yangilashda xatolik yuz berdi.",
      });
    }
  });

  router.delete("/admin/kurs/ishtirokchilar/:userId", requireAdminAuth, async (req: Request, res: Response) => {
    const userId = Number(req.params.userId);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_USER_ID",
        message: "userId musbat butun son bo'lishi kerak.",
      });
    }

    try {
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      await deleteKursParticipant(userId);
      await recordAuditLog({
        admin: adminName,
        action: "KURS_PARTICIPANT_DELETE",
        details: { userId },
      });
      return res.status(200).json({ ok: true, userId });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_PARTICIPANT_DELETE_FAILED",
        message: err?.message || "Ishtirokchini o'chirishda xatolik yuz berdi.",
      });
    }
  });

  // 9.2. Kurs bo'limlari, darslar ro'yxati (javob kalitlari aslo qaytarilmaydi!) va qayta yuklash/yuklash
  router.get("/admin/kurs/tracks", requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const [meta, settings] = await Promise.all([
        getKursDarslarAdminMeta(),
        getBotSettings(),
      ]);
      const tracks = getKursTracksSummary().map((summary) => ({
        ...summary,
        groupMode: groupModeFromTrackId(summary.trackId),
        settings: getTrackEffectiveSettings(settings, summary.trackId),
      }));
      return res.status(200).json({
        ok: true,
        tracks,
        lastLoadedAt: meta.lastLoadedAt,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_TRACKS_FETCH_FAILED",
        message: "Kurs bo'limlarini olishda xatolik yuz berdi.",
      });
    }
  });

  router.get("/admin/kurs/darslar", requireAdminAuth, async (req: Request, res: Response) => {
    const trackId: KursTrackId | undefined =
      typeof req.query.trackId === "string" && isValidKursTrackId(req.query.trackId)
        ? req.query.trackId
        : undefined;
    const tur: KursContentType | undefined =
      typeof req.query.tur === "string" && isValidKursContentType(req.query.tur)
        ? req.query.tur
        : undefined;

    try {
      const meta = await getKursDarslarAdminMeta({ trackId, tur });
      return res.status(200).json({ ok: true, ...meta });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_LESSONS_FETCH_FAILED",
        message: "Kurs darslarini olishda xatolik yuz berdi.",
      });
    }
  });

  // 9.2.1. Alohida kurs darsi xavfsiz ko'rinishi (savollar va mashqlar — javob kalitlarisiz!)
  router.get("/admin/kurs/darslar/:quizId", requireAdminAuth, async (req: Request, res: Response) => {
    const rawQuizId = String(req.params.quizId || "").trim();
    if (!rawQuizId || !parseKursQuizId(rawQuizId)) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_QUIZ_ID",
        message: "Noto'g'ri kurs darsi ID formati.",
      });
    }

    try {
      const preview = await getKursLessonSafePreview(rawQuizId);
      if (!preview) {
        return res.status(404).json({
          ok: false,
          error: "KURS_LESSON_NOT_FOUND",
          message: "Ushbu kurs darsi topilmadi.",
        });
      }
      return res.status(200).json({ ok: true, ...preview });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_LESSON_PREVIEW_FAILED",
        message: err?.message || "Kurs darsi savollarini olishda xatolik yuz berdi.",
      });
    }
  });

  // 9.2.2. Alohida kurs darsi holatini (faol/yashirin, o'tish chegarasi, mavzu) yangilash
  router.patch("/admin/kurs/darslar/:quizId", requireAdminAuth, async (req: Request, res: Response) => {
    const rawQuizId = String(req.params.quizId || "").trim();
    if (!rawQuizId || !parseKursQuizId(rawQuizId)) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_QUIZ_ID",
        message: "Noto'g'ri kurs darsi ID formati.",
      });
    }

    const body = req.body || {};
    const hasFaol = body.faol !== undefined;
    const hasPass = body.otishChegarasiFoiz !== undefined;
    const hasMavzu = body.mavzu !== undefined;

    if (!hasFaol && !hasPass && !hasMavzu) {
      return res.status(400).json({
        ok: false,
        error: "EMPTY_LESSON_PATCH",
        message: "faol, otishChegarasiFoiz yoki mavzu maydonlaridan kamida bittasi yuborilishi shart.",
      });
    }

    if (hasFaol && typeof body.faol !== "boolean") {
      return res.status(400).json({
        ok: false,
        error: "INVALID_FAOL",
        message: "faol boolean (true yoki false) bo'lishi kerak.",
      });
    }

    let parsedPass: number | undefined;
    if (hasPass) {
      parsedPass = Number(body.otishChegarasiFoiz);
      if (!Number.isInteger(parsedPass) || parsedPass < 1 || parsedPass > 100) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_PASS_THRESHOLD",
          message: "otishChegarasiFoiz 1 va 100 orasidagi butun son bo'lishi kerak.",
        });
      }
    }

    if (hasMavzu && (typeof body.mavzu !== "string" || !body.mavzu.trim())) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_MAVZU",
        message: "mavzu bo'sh bo'lmagan matn bo'lishi kerak.",
      });
    }

    try {
      const lesson = await updateKursLessonConfig(rawQuizId, {
        ...(hasFaol ? { faol: body.faol } : {}),
        ...(parsedPass !== undefined ? { otishChegarasiFoiz: parsedPass } : {}),
        ...(hasMavzu ? { mavzu: body.mavzu.trim() } : {}),
      });
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      await recordAuditLog({
        admin: adminName,
        action: "KURS_LESSON_CONFIG_UPDATE",
        details: {
          quizId: lesson.quizId,
          ...(hasFaol ? { faol: lesson.faol } : {}),
          ...(parsedPass !== undefined ? { otishChegarasiFoiz: lesson.otishChegarasiFoiz } : {}),
          ...(hasMavzu ? { mavzu: lesson.mavzu } : {}),
        },
      });
      return res.status(200).json({ ok: true, lesson });
    } catch (err: any) {
      const msg = String(err?.message || "");
      const status = msg.includes("topilmadi") ? 404 : 400;
      return res.status(status).json({
        ok: false,
        error: status === 404 ? "KURS_LESSON_NOT_FOUND" : "KURS_LESSON_UPDATE_FAILED",
        message: msg || "Kurs darsi sozlamasini yangilashda xatolik yuz berdi.",
      });
    }
  });

  router.post("/admin/kurs/yuklash", requireAdminAuth, async (req: Request, res: Response) => {
    const body = req.body || {};
    const trackId: KursTrackId | undefined =
      body.trackId !== undefined && isValidKursTrackId(body.trackId) ? body.trackId : undefined;
    const tur: KursContentType | undefined =
      body.tur !== undefined && isValidKursContentType(body.tur) ? body.tur : undefined;
    const darsNum = body.dars !== undefined ? Number(body.dars) : undefined;
    const mavzu = typeof body.mavzu === "string" ? body.mavzu : undefined;
    const papka = typeof body.papka === "string" ? body.papka : undefined;

    if (body.trackId !== undefined && !trackId) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_TRACK_ID",
        message: "trackId faqat k0_ch1, k0_ch2 yoki org_0 bo'lishi mumkin.",
      });
    }
    if (body.tur !== undefined && !tur) {
      return res.status(400).json({
        ok: false,
        error: "INVALID_CONTENT_TYPE",
        message: "tur faqat dars, masala yoki nazorat bo'lishi mumkin.",
      });
    }

    try {
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      const uploadRes = await uploadKursBankToFirestore(body, {
        trackId,
        tur,
        dars: Number.isFinite(darsNum) ? darsNum : undefined,
        mavzu,
        papka,
      });
      const reloadRes = await reloadKursDarslar();
      const quizIds = uploadRes.validated.map((d) => d.quizId).filter(Boolean);

      await recordAuditLog({
        admin: adminName,
        action: "KURS_LESSONS_UPLOAD",
        details: {
          uploadedLessons: uploadRes.uploadedLessons,
          totalQuestions: uploadRes.totalQuestions,
          totalExercises: uploadRes.totalExercises,
          quizIds,
        },
      });

      return res.status(200).json({
        ok: true,
        uploadedLessons: uploadRes.uploadedLessons,
        totalQuestions: uploadRes.totalQuestions,
        totalExercises: uploadRes.totalExercises,
        quizIds,
        lessonsCount: reloadRes.lessonsCount,
        quizzesCount: reloadRes.quizzesCount,
        reloadedAt: reloadRes.reloadedAt,
      });
    } catch (err: any) {
      return res.status(400).json({
        ok: false,
        error: "KURS_UPLOAD_FAILED",
        message: err?.message || "Kurs testlarini yuklashda xatolik yuz berdi.",
      });
    }
  });

  router.post("/admin/kurs/qayta-yuklash", requireAdminAuth, async (req: Request, res: Response) => {
    try {
      const adminSession = (req as any).adminSession;
      const adminName = adminSession?.username || adminSession?.adminId || "admin";
      const result = await reloadKursDarslar();
      await recordAuditLog({
        admin: adminName,
        action: "KURS_LESSONS_RELOAD",
        details: result,
      });
      return res.status(200).json({ ok: true, ...result });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_RELOAD_FAILED",
        message: err?.message || "Kurs darslarini qayta yuklashda xatolik yuz berdi.",
      });
    }
  });

  // 9.3. Talaba progress hisoboti, kurs analitikasi, passiv o'quvchilar va CSV eksport
  router.get(
    "/admin/kurs/ishtirokchilar/:userId/natijalar",
    requireAdminAuth,
    async (req: Request, res: Response) => {
      const userId = Number(req.params.userId);
      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(400).json({
          ok: false,
          error: "INVALID_USER_ID",
          message: "userId musbat butun son bo'lishi kerak.",
        });
      }

      const scopeParsed = parseResultScopeQuery(req.query.scope);
      if (!scopeParsed.ok) {
        return res.status(400).json({ ok: false, error: scopeParsed.error, message: scopeParsed.message });
      }
      const trackParsed = parseTrackFilterQuery(req.query.trackId, true);
      if (!trackParsed.ok) {
        return res.status(400).json({ ok: false, error: trackParsed.error, message: trackParsed.message });
      }

      const attemptsLimitRaw =
        typeof req.query.attemptsLimit === "string" ? parseInt(req.query.attemptsLimit, 10) : 50;
      const attemptsLimit =
        Number.isFinite(attemptsLimitRaw) && attemptsLimitRaw > 0
          ? Math.min(attemptsLimitRaw, 200)
          : 50;

      try {
        const rawReport = await getStudentProgressReport(userId, {
          scope: scopeParsed.value,
          trackId: trackParsed.value,
          attemptsLimit,
        });
        let restrictions: TrackAccessRestrictions | undefined;
        const partList = await listKursParticipants({ search: String(userId), limit: 20 }).catch(
          () => null
        );
        const partItem = partList?.items.find((p) => p.userId === userId);
        if (partItem) {
          if (Array.isArray(partItem.unlockedQuizIds)) {
            const map: TrackAccessRestrictions = {};
            for (const tr of partItem.tracks) {
              const specific = partItem.unlockedQuizIds.filter(
                (qid) => parseKursQuizId(qid)?.trackId === tr
              );
              if (specific.length > 0 || partItem.tracks.length === 1) {
                map[tr] = specific;
              }
            }
            if (Object.keys(map).length > 0) restrictions = map;
          } else if (partItem.cohortGroupId) {
            const grpCfg = await getGroupAccessConfig(partItem.cohortGroupId).catch(() => null);
            const grpTrack = grpCfg ? resolveTrackIdFromGroupMode(grpCfg.mode) : null;
            if (grpCfg && grpTrack && Array.isArray(grpCfg.unlockedQuizIds)) {
              restrictions = { [grpTrack]: grpCfg.unlockedQuizIds };
            }
          }
        }
        const report = applyRestrictionsToStudentReport(rawReport, restrictions);
        return res.status(200).json({ ok: true, ...report });
      } catch (err: any) {
        return res.status(500).json({
          ok: false,
          error: "STUDENT_PROGRESS_FETCH_FAILED",
          message: err?.message || "Talaba natijalarini olishda xatolik yuz berdi.",
        });
      }
    }
  );

  const parseOptionalCohortChatIdQuery = (
    raw: unknown
  ): { ok: true; value: number | undefined } | { ok: false; error: string; message: string } => {
    if (raw === undefined || raw === null) {
      return { ok: true, value: undefined };
    }
    const trimmed = String(raw).trim();
    if (!trimmed || trimmed === "all") {
      return { ok: true, value: undefined };
    }
    const num = Number(trimmed);
    if (!Number.isInteger(num) || num >= 0) {
      return {
        ok: false,
        error: "INVALID_CHAT_ID",
        message: "Guruh chatId manfiy butun son bo'lishi kerak.",
      };
    }
    return { ok: true, value: num };
  };

  router.get("/admin/kurs/analitika", requireAdminAuth, async (req: Request, res: Response) => {
    const trackParsed = parseTrackFilterQuery(req.query.trackId, false);
    if (!trackParsed.ok) {
      return res.status(400).json({ ok: false, error: trackParsed.error, message: trackParsed.message });
    }
    const scopeParsed = parseResultScopeQuery(req.query.scope);
    if (!scopeParsed.ok) {
      return res.status(400).json({ ok: false, error: scopeParsed.error, message: scopeParsed.message });
    }
    const chatParsed = parseOptionalCohortChatIdQuery(req.query.chatId);
    if (!chatParsed.ok) {
      return res.status(400).json({ ok: false, error: chatParsed.error, message: chatParsed.message });
    }

    const daysRaw = typeof req.query.days === "string" ? parseInt(req.query.days, 10) : undefined;
    const days = daysRaw !== undefined && Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : undefined;
    const passiveRaw =
      typeof req.query.passiveDays === "string" ? parseInt(req.query.passiveDays, 10) : undefined;
    const passiveDays =
      passiveRaw !== undefined && Number.isFinite(passiveRaw) && passiveRaw > 0 ? passiveRaw : undefined;

    try {
      const [summary, groupsRes] = await Promise.all([
        getCourseAnalyticsSummary({
          trackId: trackParsed.value,
          scope: scopeParsed.value,
          days,
          passiveDays,
          chatId: chatParsed.value,
        }),
        getGroupsList({ limit: 100 }).catch(() => null),
      ]);
      const courseGroups = (groupsRes?.groups || [])
        .filter((g) => resolveTrackIdFromGroupMode(g.mode) !== null)
        .map((g) => ({
          chatId: g.chatId,
          title: g.title,
          mode: g.mode,
          trackId: resolveTrackIdFromGroupMode(g.mode)!,
          cohortLabel: g.cohortLabel ?? null,
          unlockedCount: Array.isArray(g.unlockedQuizIds) ? g.unlockedQuizIds.length : null,
        }));
      return res.status(200).json({ ok: true, ...summary, courseGroups });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_ANALYTICS_FAILED",
        message: err?.message || "Kurs analitikasini olishda xatolik yuz berdi.",
      });
    }
  });

  router.get("/admin/kurs/passiv", requireAdminAuth, async (req: Request, res: Response) => {
    const trackParsed = parseTrackFilterQuery(req.query.trackId, false);
    if (!trackParsed.ok) {
      return res.status(400).json({ ok: false, error: trackParsed.error, message: trackParsed.message });
    }
    const chatParsed = parseOptionalCohortChatIdQuery(req.query.chatId);
    if (!chatParsed.ok) {
      return res.status(400).json({ ok: false, error: chatParsed.error, message: chatParsed.message });
    }

    const daysQuery = req.query.days ?? req.query.passiveDays;
    const daysRaw = typeof daysQuery === "string" ? parseInt(daysQuery, 10) : undefined;
    const passiveDays =
      daysRaw !== undefined && Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : undefined;

    try {
      const summary = await getCourseAnalyticsSummary({
        trackId: trackParsed.value,
        passiveDays,
        chatId: chatParsed.value,
      });
      return res.status(200).json({
        ok: true,
        trackId: summary.trackId,
        chatId: chatParsed.value ?? null,
        passiveDays: summary.passiveDays,
        count: summary.passiveParticipants.length,
        items: summary.passiveParticipants,
      });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_PASSIVE_FETCH_FAILED",
        message: err?.message || "Passiv ishtirokchilarni olishda xatolik yuz berdi.",
      });
    }
  });

  router.get("/admin/kurs/eksport", requireAdminAuth, async (req: Request, res: Response) => {
    const trackParsed = parseTrackFilterQuery(req.query.trackId, false);
    if (!trackParsed.ok) {
      return res.status(400).json({ ok: false, error: trackParsed.error, message: trackParsed.message });
    }
    const scopeParsed = parseResultScopeQuery(req.query.scope);
    if (!scopeParsed.ok) {
      return res.status(400).json({ ok: false, error: scopeParsed.error, message: scopeParsed.message });
    }
    const chatParsed = parseOptionalCohortChatIdQuery(req.query.chatId);
    if (!chatParsed.ok) {
      return res.status(400).json({ ok: false, error: chatParsed.error, message: chatParsed.message });
    }

    let exportType: "summary" | "attempts" = "summary";
    if (typeof req.query.type === "string" && req.query.type.trim()) {
      const rawType = req.query.type.trim();
      if (rawType !== "summary" && rawType !== "attempts") {
        return res.status(400).json({
          ok: false,
          error: "INVALID_EXPORT_TYPE",
          message: "type faqat summary yoki attempts bo'lishi mumkin.",
        });
      }
      exportType = rawType;
    }

    try {
      const csv = await buildKursResultsCsvExport({
        trackId: trackParsed.value,
        scope: scopeParsed.value,
        type: exportType,
        chatId: chatParsed.value,
      });
      const cohortSuffix = chatParsed.value ? `-g${Math.abs(chatParsed.value)}` : "";
      const filename = `kurs-natijalar-${trackParsed.value}-${scopeParsed.value}${cohortSuffix}-${exportType}.csv`;
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      return res.status(200).send(csv);
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "KURS_EXPORT_FAILED",
        message: err?.message || "CSV eksport qilishda xatolik yuz berdi.",
      });
    }
  });

  // 9.4. Ommaviy (asosiy) testlar katalogi va xavfsiz ko'rib chiqish (javob kalitlari qaytarilmaydi!)
  router.get("/admin/quizzes", requireAdminAuth, async (req: Request, res: Response) => {
    const toAdminQuizMeta = (q: Quiz) => ({
      id: q.id,
      title: q.title,
      description: q.description,
      bolim: q.bolim || "boshqalar",
      source: q.source || null,
      author: q.author || "@diyorbek_jabborov",
      groupOnly: Boolean(q.groupOnly),
      shuffle: Boolean(q.shuffle),
      questionsCount: q.questions.length,
      timeLimitSeconds: q.questions[0]?.timeLimitSeconds || 20,
      hasImages: q.questions.some((item) => Boolean(item.imagePath)),
      command: `/quiz_${q.id}`,
    });

    if (typeof req.query.quizId === "string" && req.query.quizId.trim()) {
      const rawId = req.query.quizId.trim();
      const found = getQuizById(rawId);
      if (!found || !allQuizzes.some((item) => item.id === found.id)) {
        return res.status(404).json({
          ok: false,
          error: "QUIZ_NOT_FOUND",
          message: `Bunday ommaviy test topilmadi: ${rawId}`,
        });
      }

      return res.status(200).json({
        ok: true,
        quiz: toAdminQuizMeta(found),
        savollar: found.questions.map((item, idx) => ({
          index: idx + 1,
          id: item.id,
          savol: item.question,
          variantlar: [...item.options],
          timeLimitSeconds: item.timeLimitSeconds,
          hasImage: Boolean(item.imagePath),
        })),
      });
    }

    const bolimFilter =
      typeof req.query.bolim === "string" && req.query.bolim.trim() && req.query.bolim.trim() !== "all"
        ? req.query.bolim.trim().toLowerCase()
        : undefined;
    const searchQuery =
      typeof req.query.q === "string" && req.query.q.trim()
        ? req.query.q.trim().toLowerCase()
        : undefined;

    const bolimCounts: Record<string, number> = {};
    for (const q of allQuizzes) {
      const key = (q.bolim || "boshqalar").toLowerCase();
      bolimCounts[key] = (bolimCounts[key] || 0) + 1;
    }

    const filtered = allQuizzes.filter((q) => {
      const qBolim = (q.bolim || "boshqalar").toLowerCase();
      if (bolimFilter && qBolim !== bolimFilter) return false;
      if (searchQuery) {
        const hay = `${q.id} ${q.title} ${q.description} ${q.source || ""} ${qBolim}`.toLowerCase();
        if (!hay.includes(searchQuery)) return false;
      }
      return true;
    });

    return res.status(200).json({
      ok: true,
      total: filtered.length,
      totalAll: allQuizzes.length,
      bolimCounts,
      quizzes: filtered.map(toAdminQuizMeta),
    });
  });

  // 10. Audit loglari
  router.get("/admin/audit-logs", requireAdminAuth, async (req: Request, res: Response) => {
    const limitRaw = typeof req.query.limit === "string" ? parseInt(req.query.limit, 10) : 50;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 200) : 50;
    try {
      const logs = await getAuditLogs(limit);
      return res.status(200).json({ ok: true, logs });
    } catch (err: any) {
      return res.status(500).json({
        ok: false,
        error: "LOGS_FETCH_FAILED",
        message: "Audit loglarini olishda xatolik yuz berdi.",
      });
    }
  });

  return router;
}
