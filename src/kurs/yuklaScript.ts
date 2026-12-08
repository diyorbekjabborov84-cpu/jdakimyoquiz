import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { initFirestore, getFirestoreDb, FIRESTORE_COLLECTIONS } from "../firebase/firestore.js";
import {
  getKursFirestoreDocId,
  isValidKursContentType,
  isValidKursTrackId,
  KursContentType,
  KursTrackId,
  normalizeExternalKursBankInput,
  normalizeKursTrackId,
  RawKursDars,
  validateKursDarslarPayload,
} from "./kursRepository.js";

export interface KursBankFile {
  kurs?: string;
  yangilangan?: string;
  trackId?: KursTrackId;
  tur?: KursContentType;
  darslar?: unknown[];
  nomi?: string;
  toplam?: string;
  savollar?: unknown[];
  masalalar?: unknown[];
  otish_chegarasi_foiz?: number;
  otishChegarasiFoiz?: number;
}

export async function uploadKursBankToFirestore(
  bank: KursBankFile | unknown,
  defaults?: {
    trackId?: KursTrackId;
    tur?: KursContentType;
    dars?: number;
    mavzu?: string;
    papka?: string;
    otishChegarasiFoiz?: number;
  }
): Promise<{
  uploadedLessons: number;
  totalQuestions: number;
  totalExercises: number;
  validated: RawKursDars[];
}> {
  const normalizedInput = normalizeExternalKursBankInput(bank, defaults);
  const validation = validateKursDarslarPayload(normalizedInput.darslar, {
    trackId: normalizedInput.trackId,
    tur: normalizedInput.tur,
  });

  if (!validation.valid) {
    throw new Error(`Test banki validatsiyadan o'tmadi:\n- ${validation.errors.join("\n- ")}`);
  }

  const db = getFirestoreDb();
  if (!db) {
    throw new Error(
      "Firestore bazasiga ulanib bo'lmadi. FIREBASE_SERVICE_ACCOUNT sozlamalarini tekshiring."
    );
  }

  const nowIso = new Date().toISOString();
  let totalQuestions = 0;
  let totalExercises = 0;

  for (const dars of validation.validated) {
    const trackId = dars.trackId ?? "k0_ch1";
    const tur = dars.tur ?? "dars";
    const docId = getKursFirestoreDocId(trackId, tur, dars.dars);
    totalQuestions += dars.testlar.length;
    totalExercises += dars.mashqlar?.length || 0;

    await db
      .collection(FIRESTORE_COLLECTIONS.KURS_LESSONS)
      .doc(docId)
      .set(
        {
          quizId: dars.quizId || null,
          trackId,
          tur,
          dars: dars.dars,
          mavzu: dars.mavzu,
          papka: dars.papka || null,
          ...(typeof dars.faol === "boolean" ? { faol: dars.faol } : {}),
          ...(dars.otishChegarasiFoiz !== undefined
            ? { otishChegarasiFoiz: dars.otishChegarasiFoiz }
            : {}),
          testlar: dars.testlar,
          mashqlar: dars.mashqlar || [],
          updatedAt: nowIso,
        },
        { merge: true }
      );
  }

  return {
    uploadedLessons: validation.validated.length,
    totalQuestions,
    totalExercises,
    validated: validation.validated,
  };
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const prefix = `${flag}=`;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1] && !args[i + 1].startsWith("--")) {
      return args[i + 1];
    }
    if (args[i].startsWith(prefix)) {
      return args[i].slice(prefix.length);
    }
  }
  return undefined;
}

export function buildK0Ch1AllBatchSources(kursDir: string): Array<{
  filePath: string;
  trackId: KursTrackId;
  tur: KursContentType;
  dars?: number;
}> {
  return [
    { filePath: path.join(kursDir, "test_bank.json"), trackId: "k0_ch1", tur: "dars" },
    { filePath: path.join(kursDir, "masalalar", "atom_30_masala.json"), trackId: "k0_ch1", tur: "masala", dars: 1 },
    { filePath: path.join(kursDir, "masalalar", "mr_6_10_50_masala.json"), trackId: "k0_ch1", tur: "masala", dars: 2 },
    { filePath: path.join(kursDir, "masalalar", "mrmol_11_16_50_masala.json"), trackId: "k0_ch1", tur: "masala", dars: 3 },
    { filePath: path.join(kursDir, "masalalar", "chorak1_yakuni_70_masala.json"), trackId: "k0_ch1", tur: "masala", dars: 4 },
    { filePath: path.join(kursDir, "nazorat", "nazorat_1-5_darslar.json"), trackId: "k0_ch1", tur: "nazorat", dars: 1 },
    { filePath: path.join(kursDir, "nazorat", "1-chorak", "savollar.json"), trackId: "k0_ch1", tur: "nazorat", dars: 2 },
  ];
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const k0Ch1All = args.includes("--k0-ch1-all");

  if (k0Ch1All) {
    const kursRoot = path.resolve(
      getFlagValue(args, "--dir") || process.env.KURS_DIR_PATH || "D:\\Projects\\JDA_Kimyo_Kurs"
    );
    const sources = buildK0Ch1AllBatchSources(kursRoot).filter((s) => fs.existsSync(s.filePath));
    if (sources.length === 0) {
      throw new Error(`Hech qanday kurs fayli topilmadi: ${kursRoot}`);
    }

    if (!dryRun) {
      initFirestore();
    }

    let totalItems = 0;
    let totalQuestions = 0;
    let totalExercises = 0;

    for (const src of sources) {
      const parsed = JSON.parse(fs.readFileSync(src.filePath, "utf8"));
      if (dryRun) {
        const norm = normalizeExternalKursBankInput(parsed, {
          trackId: src.trackId,
          tur: src.tur,
          dars: src.dars,
        });
        const val = validateKursDarslarPayload(norm.darslar, {
          trackId: norm.trackId,
          tur: norm.tur,
        });
        if (!val.valid) {
          throw new Error(`${path.basename(src.filePath)} validatsiya xatosi:\n- ${val.errors.join("\n- ")}`);
        }
        totalItems += val.validated.length;
        totalQuestions += val.validated.reduce((s, d) => s + d.testlar.length, 0);
        totalExercises += val.validated.reduce((s, d) => s + (d.mashqlar?.length || 0), 0);
      } else {
        const res = await uploadKursBankToFirestore(parsed, {
          trackId: src.trackId,
          tur: src.tur,
          dars: src.dars,
        });
        totalItems += res.uploadedLessons;
        totalQuestions += res.totalQuestions;
        totalExercises += res.totalExercises;
      }
    }

    console.log(
      `${dryRun ? "✅ [DRY-RUN]" : "✅"} Kimyo 0 dan (1-bo‘lim to‘plami, ${sources.length} ta fayl): ${totalItems} ta modul, ${totalQuestions} ta test, ${totalExercises} ta mashq.`
    );
    return;
  }

  const rawTrack = getFlagValue(args, "--track");
  const rawTur = getFlagValue(args, "--tur");
  const rawDars = getFlagValue(args, "--dars");
  const rawMavzu = getFlagValue(args, "--mavzu");

  if (rawTrack && !isValidKursTrackId(normalizeKursTrackId(rawTrack))) {
    throw new Error(`Noto'g'ri --track: ${rawTrack}`);
  }
  const trackId = rawTrack ? normalizeKursTrackId(rawTrack) : undefined;
  const tur = rawTur && isValidKursContentType(rawTur) ? rawTur : undefined;
  if (rawTur && !tur) {
    throw new Error(`Noto'g'ri --tur: ${rawTur} (dars | masala | nazorat bo'lishi kerak)`);
  }
  const darsNum = rawDars ? Number(rawDars) : undefined;

  let positionalFile: string | undefined;
  const valueFlags = new Set(["--track", "--tur", "--dars", "--mavzu", "--dir"]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      if (valueFlags.has(a) && !a.includes("=")) i++;
      continue;
    }
    positionalFile = a;
    break;
  }

  const argPath =
    positionalFile ||
    process.env.KURS_TEST_BANK_PATH ||
    "D:\\Projects\\JDA_Kimyo_Kurs\\test_bank.json";
  const resolvedPath = path.resolve(argPath);

  if (!fs.existsSync(resolvedPath)) {
    console.error(`❌ Fayl topilmadi: ${resolvedPath}`);
    process.exit(1);
  }

  const rawText = fs.readFileSync(resolvedPath, "utf8");
  const parsed = JSON.parse(rawText);

  if (dryRun) {
    const norm = normalizeExternalKursBankInput(parsed, {
      trackId,
      tur,
      dars: darsNum,
      mavzu: rawMavzu,
    });
    const validation = validateKursDarslarPayload(norm.darslar, {
      trackId: norm.trackId,
      tur: norm.tur,
    });
    if (!validation.valid) {
      throw new Error(`Test banki validatsiyadan o'tmadi:\n- ${validation.errors.join("\n- ")}`);
    }
    const totalQuestions = validation.validated.reduce((sum, d) => sum + d.testlar.length, 0);
    const totalExercises = validation.validated.reduce(
      (sum, d) => sum + (d.mashqlar?.length || 0),
      0
    );
    console.log(
      `✅ [DRY-RUN] Kurs test banki (${norm.trackId}/${norm.tur}) tekshiruvdan o'tdi: ${validation.validated.length} ta dars/to'plam, ${totalQuestions} ta test, ${totalExercises} ta mashq.`
    );
    return;
  }

  initFirestore();
  const result = await uploadKursBankToFirestore(parsed, {
    trackId,
    tur,
    dars: darsNum,
    mavzu: rawMavzu,
  });
  console.log(
    `✅ Kurs darslari Firestore (${FIRESTORE_COLLECTIONS.KURS_LESSONS}) ga muvaffaqiyatli yuklandi: ` +
      `${result.uploadedLessons} ta modul, ${result.totalQuestions} ta test, ${result.totalExercises} ta mashq.`
  );
}

if (process.argv[1] && /yuklaScript\.(ts|js)$/i.test(process.argv[1])) {
  runCli().catch((err) => {
    console.error("❌ Yuklashda xatolik:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
