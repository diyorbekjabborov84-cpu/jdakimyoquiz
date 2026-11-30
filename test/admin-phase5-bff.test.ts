import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { createAdminRouter } from "../src/server/adminRoutes.js";
import { createApp } from "../src/server/app.js";
import { createAdminSessionToken } from "../src/server/adminAuth.js";
import { ADMIN_GOOGLE_EMAIL } from "../src/server/googleAuth.js";
import { getGroupsList, getUsersList } from "../src/tracking/tracker.js";
import { POST as bffLoginPost } from "../admin/app/api/auth/login/route.js";
import { EnvConfig } from "../src/config/env.js";
import {
  setCustomFirestoreDb,
  resetFirestoreState,
  FIRESTORE_COLLECTIONS,
} from "../src/firebase/firestore.js";
import { clearKursDarslarForTest } from "../src/kurs/kursRepository.js";
import { resetBotSettingsState } from "../src/settings/botSettings.js";
import { addKursParticipant, resetShellStateForTest } from "../src/shell/shell.js";
import { GET as bffGroupsGet } from "../admin/app/api/groups/route.js";
import { GET as bffResultsGet } from "../admin/app/api/results/route.js";
import { GET as bffAuditLogsGet } from "../admin/app/api/audit-logs/route.js";
import { GET as bffKursTracksGet } from "../admin/app/api/kurs/tracks/route.js";
import { GET as bffKursDarslarGet } from "../admin/app/api/kurs/darslar/route.js";
import { POST as bffKursYuklashPost } from "../admin/app/api/kurs/yuklash/route.js";
import {
  GET as bffKursPartGet,
  POST as bffKursPartPost,
} from "../admin/app/api/kurs/ishtirokchilar/route.js";
import { GET as bffStudentNatijalarGet } from "../admin/app/api/kurs/ishtirokchilar/[userId]/natijalar/route.js";
import { GET as bffAnalitikaGet } from "../admin/app/api/kurs/analitika/route.js";
import { GET as bffPassivGet } from "../admin/app/api/kurs/passiv/route.js";
import { GET as bffEksportGet } from "../admin/app/api/kurs/eksport/route.js";

function createInMemoryFirestore() {
  const collections = new Map<string, Map<string, any>>();
  const getCol = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name)!;
  };

  const executeQuery = (
    colMap: Map<string, any>,
    filters: Array<{ field: string; op: string; val: any }>,
    sorts: Array<{ field: string; dir: "asc" | "desc" }>,
    cursorVals?: any[],
    limitCount?: number
  ) => {
    let items = Array.from(colMap.entries()).map(([id, d]) => ({
      id,
      data: () => JSON.parse(JSON.stringify(d)),
    }));

    for (const flt of filters) {
      items = items.filter((item) => {
        const d = item.data();
        if (flt.op === "==") return d[flt.field] === flt.val;
        if (flt.op === ">=") return d[flt.field] >= flt.val;
        if (flt.op === "<=") return d[flt.field] <= flt.val;
        return true;
      });
    }

    if (sorts.length > 0) {
      items.sort((a, b) => {
        for (const s of sorts) {
          const va = s.field === "__name__" ? String(a.id) : String(a.data()[s.field] ?? "");
          const vb = s.field === "__name__" ? String(b.id) : String(b.data()[s.field] ?? "");
          if (va !== vb) {
            return s.dir === "desc" ? (va < vb ? 1 : -1) : va > vb ? 1 : -1;
          }
        }
        return 0;
      });
    }

    if (cursorVals && cursorVals.length > 0) {
      const idx = items.findIndex((it) => {
        if (cursorVals.length === 1) {
          const s = sorts[0] || { field: "__name__" };
          const val = s.field === "__name__" ? String(it.id) : String(it.data()[s.field] ?? "");
          return val === String(cursorVals[0]) || String(it.id) === String(cursorVals[0]);
        }
        if (cursorVals.length >= 2) {
          const s0 = sorts[0];
          const val0 = s0.field === "__name__" ? String(it.id) : String(it.data()[s0.field] ?? "");
          return val0 === String(cursorVals[0]) && String(it.id) === String(cursorVals[1]);
        }
        return false;
      });
      if (idx !== -1) items = items.slice(idx + 1);
    }

    if (limitCount !== undefined) items = items.slice(0, limitCount);
    return items;
  };

  const createQueryObject = (
    colMap: Map<string, any>,
    filters: Array<{ field: string; op: string; val: any }> = [],
    sorts: Array<{ field: string; dir: "asc" | "desc" }> = [],
    cursorVals?: any[]
  ): any => ({
    where(field: string, op: string, val: any) {
      return createQueryObject(colMap, [...filters, { field, op, val }], [...sorts], cursorVals);
    },
    orderBy(field: string = "__name__", dir: "asc" | "desc" = "asc") {
      return createQueryObject(colMap, [...filters], [...sorts, { field, dir }], cursorVals);
    },
    startAfter(...vals: any[]) {
      return createQueryObject(colMap, [...filters], [...sorts], vals);
    },
    select(..._fields: string[]) {
      return createQueryObject(colMap, [...filters], [...sorts], cursorVals);
    },
    limit(n: number) {
      return {
        async get() {
          const docs = executeQuery(colMap, filters, sorts, cursorVals, n);
          return { empty: docs.length === 0, docs };
        },
      };
    },
    count() {
      return {
        async get() {
          const docs = executeQuery(colMap, filters, sorts);
          return { data: () => ({ count: docs.length }) };
        },
      };
    },
    async get() {
      const docs = executeQuery(colMap, filters, sorts, cursorVals);
      return { empty: docs.length === 0, docs };
    },
  });

  return {
    async runTransaction(fn: (tx: any) => Promise<any>) {
      return fn({
        async get(docRef: any) {
          return docRef.get();
        },
        set(docRef: any, data: any, options?: { merge?: boolean }) {
          return docRef.set(data, options);
        },
      });
    },
    collection(colName: string) {
      const colMap = getCol(colName);
      return {
        ...createQueryObject(colMap),
        doc(id: string) {
          return {
            id,
            async get() {
              const data = colMap.get(String(id));
              return {
                id,
                exists: data !== undefined,
                data: () => (data ? JSON.parse(JSON.stringify(data)) : undefined),
              };
            },
            async set(data: any, options?: { merge?: boolean }) {
              const existing = colMap.get(String(id)) || {};
              const toSave = options?.merge ? { ...existing, ...data } : data;
              colMap.set(String(id), JSON.parse(JSON.stringify(toSave)));
            },
            async delete() {
              colMap.delete(String(id));
            },
          };
        },
        async add(data: any) {
          const id = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          colMap.set(id, JSON.parse(JSON.stringify(data)));
          return { id };
        },
      };
    },
  };
}

function makeBffReq(
  url: string,
  method = "GET",
  body?: unknown,
  cookieToken?: string | null,
  extraHeaders?: Record<string, string>
) {
  const h = new Headers({
    origin: "http://localhost:3000",
    host: "localhost:3000",
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...(extraHeaders || {}),
  });
  return {
    url,
    method,
    headers: h,
    nextUrl: new URL(url),
    cookies: {
      get: (name: string) =>
        name === "admin_session" && cookieToken ? { value: cookieToken } : undefined,
    },
    json: async () => {
      if (body instanceof Error) throw body;
      return body;
    },
  } as any;
}

async function runTests() {
  console.log("🧪 5-BOSQICH ADMIN BFF & AUDIT REGRESSION TESTLARI BOSHLANDI...");

  resetFirestoreState();
  clearKursDarslarForTest();
  resetBotSettingsState();
  resetShellStateForTest();

  const db = createInMemoryFirestore();
  setCustomFirestoreDb(db);

  const secret = "phase5_test_admin_session_secret_1234567890";
  const token = createAdminSessionToken(ADMIN_GOOGLE_EMAIL, ADMIN_GOOGLE_EMAIL, secret);
  const config: EnvConfig = {
    BOT_TOKEN: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
    PORT: 0,
    NODE_ENV: "test",
    ADMIN_SESSION_SECRET: secret,
  };

  const app = express();
  app.use(express.json());
  app.use("/api", createAdminRouter(config));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as any).port;
  const prevRenderUrl = process.env.RENDER_API_URL;
  process.env.RENDER_API_URL = `http://127.0.0.1:${port}`;

  try {
    // 1. Auth & CSRF & 400 Invalid JSON tekshiruvlari
    const noAuthTracks = await bffKursTracksGet(makeBffReq("http://localhost:3000/api/kurs/tracks", "GET", undefined, null));
    assert.equal(noAuthTracks.status, 401);

    const noAuthExport = await bffEksportGet(makeBffReq("http://localhost:3000/api/kurs/eksport", "GET", undefined, null));
    assert.equal(noAuthExport.status, 401);

    const csrfCrossSite = await bffKursYuklashPost(
      makeBffReq(
        "http://localhost:3000/api/kurs/yuklash",
        "POST",
        { darslar: [] },
        token,
        { "sec-fetch-site": "cross-site" }
      )
    );
    assert.equal(csrfCrossSite.status, 403);

    const badJsonPost = await bffKursYuklashPost(
      makeBffReq("http://localhost:3000/api/kurs/yuklash", "POST", new SyntaxError("Bad JSON"), token)
    );
    assert.equal(badJsonPost.status, 400);
    const badJsonData = await badJsonPost.json();
    assert.equal(badJsonData.error, "INVALID_JSON");

    // 2. Kurs test yuklash (k0_ch2 / masala) + javob kaliti maxfiyligi
    const uploadRes = await bffKursYuklashPost(
      makeBffReq(
        "http://localhost:3000/api/kurs/yuklash",
        "POST",
        {
          trackId: "k0_ch2",
          tur: "masala",
          dars: 1,
          mavzu: "Konsentratsiya masalalari",
          savollar: [
            {
              id: "M01_Q1",
              savol: "10% li eritma tarkibida 100g eritmada necha gramm modda bor?",
              variantlar: { A: "10g", B: "20g", C: "5g", D: "15g" },
              javob: "A",
            },
          ],
        },
        token
      )
    );
    assert.equal(uploadRes.status, 200);
    const uploadJson = await uploadRes.json();
    assert.equal(uploadJson.ok, true);
    assert.equal(uploadJson.uploadedLessons, 1);
    assert.ok(uploadJson.quizIds.includes("K02_M01"));

    const darslarRes = await bffKursDarslarGet(
      makeBffReq("http://localhost:3000/api/kurs/darslar?trackId=k0_ch2&tur=masala", "GET", undefined, token)
    );
    assert.equal(darslarRes.status, 200);
    const darslarJson = await darslarRes.json();
    assert.equal(darslarJson.darslar.length, 1);
    assert.equal(darslarJson.darslar[0].quizId, "K02_M01");
    assert.equal(JSON.stringify(darslarJson).includes("variantlar"), false);
    assert.equal(JSON.stringify(darslarJson).includes('"javob"'), false);

    // 3. Tracks summary + BFF ishtirokchilar CRUD
    const tracksRes = await bffKursTracksGet(makeBffReq("http://localhost:3000/api/kurs/tracks", "GET", undefined, token));
    assert.equal(tracksRes.status, 200);
    const tracksJson = await tracksRes.json();
    assert.equal(tracksJson.tracks.length, 3);
    const ch2Track = tracksJson.tracks.find((t: any) => t.trackId === "k0_ch2");
    assert.equal(ch2Track.activeQuizzesCount, 1);

    await addKursParticipant({
      userId: 9001,
      ism: "Audit Talaba",
      tracks: ["k0_ch2"],
    });
    const postPartRes = await bffKursPartPost(
      makeBffReq(
        "http://localhost:3000/api/kurs/ishtirokchilar",
        "POST",
        { userId: 9002, ism: "Passiv Talaba", tracks: ["k0_ch1", "org_0"] },
        token
      )
    );
    assert.equal(postPartRes.status, 200);

    const listPartRes = await bffKursPartGet(
      makeBffReq("http://localhost:3000/api/kurs/ishtirokchilar?trackId=org_0&page=1", "GET", undefined, token)
    );
    assert.equal(listPartRes.status, 200);
    const listPartJson = await listPartRes.json();
    assert.equal(listPartJson.total, 1);
    assert.equal(listPartJson.items[0].userId, 9002);

    // 4. Natijalar ma'lumotlari + Bug B regessiyasi (trackId=asosiy -> moduleMatrix=[])
    const nowIso = new Date().toISOString();
    await db.collection(FIRESTORE_COLLECTIONS.RESULTS).add({
      sessionId: "sess_priv_1",
      chatId: 9001,
      userId: 9001,
      firstName: "Audit Talaba",
      quizId: "K02_M01",
      quizTitle: "Konsentratsiya masalalari",
      score: 1,
      totalQuestions: 1,
      percentage: 100,
      passed: true,
      totalTimeMs: 4200,
      answersCount: 1,
      createdAt: nowIso,
    });
    await db.collection(FIRESTORE_COLLECTIONS.RESULTS).add({
      sessionId: "sess_grp_asosiy",
      chatId: -100555,
      userId: 9001,
      firstName: "Audit Talaba",
      quizId: "KK1_1",
      quizTitle: "Kimyo kirish",
      score: 8,
      totalQuestions: 10,
      percentage: 80,
      totalTimeMs: 12000,
      answersCount: 10,
      createdAt: nowIso,
    });

    const natAsosiyRes = await bffStudentNatijalarGet(
      makeBffReq(
        "http://localhost:3000/api/kurs/ishtirokchilar/9001/natijalar?trackId=asosiy&scope=all",
        "GET",
        undefined,
        token
      ),
      { params: Promise.resolve({ userId: "9001" }) }
    );
    assert.equal(natAsosiyRes.status, 200);
    const natAsosiyJson = await natAsosiyRes.json();
    assert.equal(natAsosiyJson.moduleMatrix.length, 0, "trackId=asosiy da kurs moduleMatrix bo'sh bo'lishi shart!");
    assert.equal(natAsosiyJson.recentAttempts.length, 1);
    assert.equal(natAsosiyJson.recentAttempts[0].quizId, "KK1_1");

    const resultsPrivRes = await bffResultsGet(
      makeBffReq("http://localhost:3000/api/results?scope=private&trackId=k0_ch2&userId=9001", "GET", undefined, token)
    );
    assert.equal(resultsPrivRes.status, 200);
    const resultsPrivJson = await resultsPrivRes.json();
    assert.equal(resultsPrivJson.sessions.length, 1);
    assert.equal(resultsPrivJson.sessions[0].scope, "private");
    assert.equal(resultsPrivJson.scopeCounts.private, 1);

    // 5. Analitika, Passiv va CSV eksport
    const analitikaRes = await bffAnalitikaGet(
      makeBffReq("http://localhost:3000/api/kurs/analitika?trackId=all&scope=all&days=7&passiveDays=3", "GET", undefined, token)
    );
    assert.equal(analitikaRes.status, 200);
    const analitikaJson = await analitikaRes.json();
    assert.equal(analitikaJson.kpis.totalParticipants, 2);
    assert.equal(analitikaJson.kpis.passiveParticipantsCount, 1);

    const passivRes = await bffPassivGet(
      makeBffReq("http://localhost:3000/api/kurs/passiv?trackId=all&days=3", "GET", undefined, token)
    );
    assert.equal(passivRes.status, 200);
    const passivJson = await passivRes.json();
    assert.equal(passivJson.items.length, 1);
    assert.equal(passivJson.items[0].userId, 9002);

    const eksportRes = await bffEksportGet(
      makeBffReq("http://localhost:3000/api/kurs/eksport?trackId=all&scope=all&type=attempts", "GET", undefined, token)
    );
    assert.equal(eksportRes.status, 200);
    assert.ok((eksportRes.headers.get("content-type") || "").includes("text/csv"));
    assert.equal(eksportRes.headers.get("cache-control"), "no-store");
    const csvText = await eksportRes.text();
    assert.ok(csvText.includes("K02_M01"));

    // 6. Bug A regressiyasi: guruhlarda legacy mode='kurs' ham mode='kurs_k0_ch1' filtriga kirishi shart
    await db.collection("admin_migrations").doc("group_modes_v1").set({ completed: true });
    await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-1008001").set({
      chatId: -1008001,
      title: "Alpha Eski Kurs",
      titleLower: "alpha eski kurs",
      type: "supergroup",
      status: "active",
      mode: "kurs",
      lastActivity: "2026-11-30T10:00:00.000Z",
    });
    await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-1008002").set({
      chatId: -1008002,
      title: "Beta Yangi Ch1",
      titleLower: "beta yangi ch1",
      type: "supergroup",
      status: "active",
      mode: "kurs_k0_ch1",
      lastActivity: "2026-11-30T11:00:00.000Z",
    });

    const ch1GroupsRes = await bffGroupsGet(
      makeBffReq("http://localhost:3000/api/groups?mode=kurs_k0_ch1&limit=10", "GET", undefined, token)
    );
    assert.equal(ch1GroupsRes.status, 200);
    const ch1GroupsJson = await ch1GroupsRes.json();
    assert.equal(ch1GroupsJson.modeCounts.trackCounts.k0_ch1, 2);
    assert.equal(ch1GroupsJson.groups.length, 2, "kurs_k0_ch1 filtri legacy 'kurs' guruhni ham qaytarishi shart!");

    const ch1SearchRes = await bffGroupsGet(
      makeBffReq("http://localhost:3000/api/groups?mode=kurs_k0_ch1&q=alpha", "GET", undefined, token)
    );
    assert.equal(ch1SearchRes.status, 200);
    const ch1SearchJson = await ch1SearchRes.json();
    assert.equal(ch1SearchJson.groups.length, 1);
    assert.equal(ch1SearchJson.groups[0].chatId, -1008001);

    // 7. Audit logs BFF query encoding tekshiruvi
    const auditLogsRes = await bffAuditLogsGet(
      makeBffReq("http://localhost:3000/api/audit-logs?limit=10", "GET", undefined, token)
    );
    assert.equal(auditLogsRes.status, 200);
    const auditLogsJson = await auditLogsRes.json();
    assert.equal(auditLogsJson.ok, true);

    // 8. Regressiya: createApp >100KB JSON bank yuklashi (5MB limit) va 413/400 JSON xato javobi
    const fullApp = createApp({} as any, config);
    const fullServer = http.createServer(fullApp);
    await new Promise<void>((resolve) => fullServer.listen(0, "127.0.0.1", resolve));
    const fullPort = (fullServer.address() as any).port;
    try {
      const largePad = "Kimyoviy bog'lanish va kristall panjara energetikasi tahlili ".repeat(15);
      const largeQuestions = Array.from({ length: 180 }, (_, idx) => ({
        id: `K02_D09_Q${idx + 1}`,
        savol: `${idx + 1}-savol: ${largePad}`,
        variantlar: { A: "1-javob varianti", B: "2-javob varianti", C: "3-javob varianti", D: "4-javob varianti" },
        javob: "A",
      }));
      const largeBody = JSON.stringify({
        trackId: "k0_ch2",
        tur: "dars",
        dars: 9,
        mavzu: "Katta bank (>200KB)",
        savollar: largeQuestions,
      });
      assert.ok(Buffer.byteLength(largeBody) > 150 * 1024, "Sinov yuklamasi 100KB dan katta bo'lishi shart");

      const largeRes = await fetch(`http://127.0.0.1:${fullPort}/api/admin/kurs/yuklash`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: largeBody,
      });
      assert.equal(largeRes.status, 200, "createApp >100KB JSON kurs bankini qabul qilishi shart!");
      const largeJson = await largeRes.json();
      assert.equal(largeJson.ok, true);

      const oversizeBody = JSON.stringify({ pad: "x".repeat(5 * 1024 * 1024 + 50_000) });
      const oversizeRes = await fetch(`http://127.0.0.1:${fullPort}/api/admin/kurs/yuklash`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: oversizeBody,
      });
      assert.equal(oversizeRes.status, 413);
      const oversizeJson = await oversizeRes.json();
      assert.equal(oversizeJson.ok, false);
      assert.equal(oversizeJson.error, "PAYLOAD_TOO_LARGE");

      const malformedRes = await fetch(`http://127.0.0.1:${fullPort}/api/admin/kurs/yuklash`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: "{bad_json",
      });
      assert.equal(malformedRes.status, 400);
      const malformedJson = await malformedRes.json();
      assert.equal(malformedJson.ok, false);
      assert.equal(malformedJson.error, "INVALID_JSON");
    } finally {
      await new Promise<void>((resolve) => fullServer.close(() => resolve()));
    }

    // 9. Regressiya: Firestore kompozit indeksi bo'lmaganda (code: 9) getGroupsList fallback sahifalash & qidiruv
    const wrapMissingIndex = (q: any, hasModeFilter = false, hasTitleRange = false, hasLastActivitySort = false): any => ({
      where(field: string, op: string, val: any) {
        return wrapMissingIndex(
          q.where(field, op, val),
          hasModeFilter || field === "mode",
          hasTitleRange || field === "titleLower",
          hasLastActivitySort
        );
      },
      orderBy(field = "__name__", dir = "asc") {
        return wrapMissingIndex(
          q.orderBy(field, dir),
          hasModeFilter,
          hasTitleRange,
          hasLastActivitySort || field === "lastActivity"
        );
      },
      startAfter(...vals: any[]) {
        return wrapMissingIndex(q.startAfter(...vals), hasModeFilter, hasTitleRange, hasLastActivitySort);
      },
      limit(n: number) {
        const inner = q.limit(n);
        return {
          async get() {
            if ((hasModeFilter && hasLastActivitySort) || (hasModeFilter && hasTitleRange)) {
              const err: any = new Error("9 FAILED_PRECONDITION: The query requires an index.");
              err.code = 9;
              throw err;
            }
            return inner.get();
          },
        };
      },
      count() {
        return q.count();
      },
      async get() {
        if ((hasModeFilter && hasLastActivitySort) || (hasModeFilter && hasTitleRange)) {
          const err: any = new Error("9 FAILED_PRECONDITION: The query requires an index.");
          err.code = 9;
          throw err;
        }
        return q.get();
      },
    });

    const missingIndexDb = {
      ...db,
      collection(name: string) {
        const realCol = db.collection(name);
        if (name !== FIRESTORE_COLLECTIONS.GROUPS) return realCol;
        return {
          ...realCol,
          ...wrapMissingIndex(realCol),
          doc: realCol.doc.bind(realCol),
          add: realCol.add.bind(realCol),
        };
      },
    };

    setCustomFirestoreDb(missingIndexDb as any);
    try {
      const fbPage1 = await getGroupsList({ mode: "kurs_k0_ch1", limit: 1 });
      assert.equal(fbPage1.groups.length, 1);
      assert.equal(fbPage1.groups[0].chatId, -1008002);
      assert.equal(fbPage1.hasMore, true);
      assert.equal(fbPage1.total, 2);
      assert.ok(fbPage1.nextCursor);

      const fbPage2 = await getGroupsList({
        mode: "kurs_k0_ch1",
        limit: 1,
        cursor: fbPage1.nextCursor!,
      });
      assert.equal(fbPage2.groups.length, 1);
      assert.equal(fbPage2.groups[0].chatId, -1008001);
      assert.equal(fbPage2.hasMore, false);
      assert.equal(fbPage2.nextCursor, null);

      const fbSearch = await getGroupsList({ mode: "kurs_k0_ch1", query: "alpha", limit: 10 });
      assert.equal(fbSearch.groups.length, 1);
      assert.equal(fbSearch.groups[0].chatId, -1008001);
    } finally {
      setCustomFirestoreDb(db as any);
    }

    // 10. Regressiya: bo'sh lastActivity cursori, users fallback (code: 9), tracks=[], audit-logs limit=abc va login 400 JSON
    await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-1008003").set({
      chatId: -1008003,
      title: "Recovered Empty Ts 1",
      titleLower: "recovered empty ts 1",
      type: "group",
      status: "active",
      mode: "ochiq_emas",
      lastActivity: "",
    });
    await db.collection(FIRESTORE_COLLECTIONS.GROUPS).doc("-1008004").set({
      chatId: -1008004,
      title: "Recovered Empty Ts 2",
      titleLower: "recovered empty ts 2",
      type: "group",
      status: "active",
      mode: "ochiq_emas",
      lastActivity: "",
    });
    const emptyTsP1 = await getGroupsList({ mode: "ochiq_emas", limit: 1 });
    assert.equal(emptyTsP1.groups.length, 1);
    assert.ok(emptyTsP1.nextCursor);
    const emptyTsP2 = await getGroupsList({
      mode: "ochiq_emas",
      limit: 1,
      cursor: emptyTsP1.nextCursor!,
    });
    assert.equal(emptyTsP2.groups.length, 1);

    await db.collection(FIRESTORE_COLLECTIONS.USERS).doc("1101").set({
      userId: 1101,
      firstName: "Ali",
      nameLower: "ali",
      username: "ali_chem",
      usernameLower: "ali_chem",
      privateChatActive: true,
      lastActivity: "2026-11-30T10:00:00.000Z",
    });
    await db.collection(FIRESTORE_COLLECTIONS.USERS).doc("1102").set({
      userId: 1102,
      firstName: "Alisher",
      nameLower: "alisher",
      username: "alisher_chem",
      usernameLower: "alisher_chem",
      privateChatActive: true,
      lastActivity: "2026-11-30T11:00:00.000Z",
    });
    const usersIndexMissingDb = {
      ...db,
      collection(name: string) {
        const realCol = db.collection(name);
        if (name !== FIRESTORE_COLLECTIONS.USERS) return realCol;
        const wrapUserIdx = (q: any, hasFieldSortOrRange = false): any => ({
          where(field: string, op: string, val: any) {
            return wrapUserIdx(q.where(field, op, val), true);
          },
          orderBy(field = "__name__", dir = "asc") {
            return wrapUserIdx(q.orderBy(field, dir), hasFieldSortOrRange || field !== "__name__");
          },
          startAfter(...vals: any[]) {
            return wrapUserIdx(q.startAfter(...vals), hasFieldSortOrRange);
          },
          limit(n: number) {
            const inner = q.limit(n);
            return {
              async get() {
                if (hasFieldSortOrRange) {
                  const err: any = new Error("9 FAILED_PRECONDITION: The query requires an index.");
                  err.code = 9;
                  throw err;
                }
                return inner.get();
              },
            };
          },
          count() {
            return q.count();
          },
          async get() {
            if (hasFieldSortOrRange) {
              const err: any = new Error("9 FAILED_PRECONDITION: The query requires an index.");
              err.code = 9;
              throw err;
            }
            return q.get();
          },
        });
        return {
          ...realCol,
          ...wrapUserIdx(realCol),
          doc: realCol.doc.bind(realCol),
          add: realCol.add.bind(realCol),
        };
      },
    };
    setCustomFirestoreDb(usersIndexMissingDb as any);
    try {
      const uPage1 = await getUsersList({ limit: 1 });
      assert.equal(uPage1.users.length, 1);
      assert.equal(Number(uPage1.users[0].userId), 1102);
      assert.ok(uPage1.nextCursor);
      const uPage2 = await getUsersList({ limit: 1, cursor: uPage1.nextCursor! });
      assert.equal(uPage2.users.length, 1);
      assert.equal(Number(uPage2.users[0].userId), 1101);
      const uSearch = await getUsersList({ query: "@ali_", limit: 5 });
      assert.equal(uSearch.users.length, 1);
      assert.equal(Number(uSearch.users[0].userId), 1101);
    } finally {
      setCustomFirestoreDb(db as any);
    }

    const emptyTracksPatchRes = await fetch(`http://127.0.0.1:${port}/api/admin/kurs/ishtirokchilar/9001`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ tracks: [] }),
    });
    assert.equal(emptyTracksPatchRes.status, 400);
    const emptyTracksJson = await emptyTracksPatchRes.json();
    assert.equal(emptyTracksJson.error, "INVALID_TRACKS");

    const auditNanRes = await bffAuditLogsGet(
      makeBffReq("http://localhost:3000/api/audit-logs?limit=abc", "GET", undefined, token)
    );
    assert.equal(auditNanRes.status, 200);

    const badLoginReq = await bffLoginPost(
      makeBffReq("http://localhost:3000/api/auth/login", "POST", new SyntaxError("bad"), null)
    );
    assert.equal(badLoginReq.status, 400);
    const badLoginJson = await badLoginReq.json();
    assert.equal(badLoginJson.error, "INVALID_JSON");

    console.log("🎉 BARCHA 5-BOSQICH BFF VA AUDIT REGRESSIYA TESTLARI MUVAFFAQIYATLI O'TDI!");
  } finally {
    if (prevRenderUrl === undefined) {
      delete process.env.RENDER_API_URL;
    } else {
      process.env.RENDER_API_URL = prevRenderUrl;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetFirestoreState();
    clearKursDarslarForTest();
    resetBotSettingsState();
    resetShellStateForTest();
  }
}

runTests().catch((err) => {
  console.error("❌ TEST XATOLIGI:", err);
  process.exit(1);
});
