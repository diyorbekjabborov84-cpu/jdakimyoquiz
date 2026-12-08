export type KursTrackId = "k0_ch1" | "k0_ch2" | "org_0";
export type KursContentType = "dars" | "masala" | "nazorat";
export type ResultScope = "private" | "group";
export type ResultTrackId = KursTrackId | "asosiy";
export type GroupShellMode =
  | "asosiy"
  | "kurs"
  | "kurs_k0_ch1"
  | "kurs_k0_ch2"
  | "kurs_org_0"
  | "ochiq_emas";

export const KURS_TRACKS_UI: Array<{
  id: KursTrackId;
  title: string;
  shortTitle: string;
  icon: string;
  badgeColor: string;
  quizPrefix: string;
  groupMode: GroupShellMode;
}> = [
  {
    id: "k0_ch1",
    title: "Kimyo 0 dan — 1-bo'lim (1-chorak)",
    shortTitle: "0 dan (1-ch)",
    icon: "📘",
    badgeColor: "#38bdf8",
    quizPrefix: "KURS",
    groupMode: "kurs_k0_ch1",
  },
  {
    id: "k0_ch2",
    title: "Kimyo 0 dan — 2-bo'lim (2-chorak)",
    shortTitle: "0 dan (2-ch)",
    icon: "📗",
    badgeColor: "#34d399",
    quizPrefix: "K02",
    groupMode: "kurs_k0_ch2",
  },
  {
    id: "org_0",
    title: "Organik kimyo 0 dan",
    shortTitle: "Organik 0 dan",
    icon: "🧪",
    badgeColor: "#a78bfa",
    quizPrefix: "ORG0",
    groupMode: "kurs_org_0",
  },
];

export const KURS_CONTENT_TYPES_UI: Array<{
  id: KursContentType;
  label: string;
  icon: string;
}> = [
  { id: "dars", label: "Dars testlari", icon: "📖" },
  { id: "masala", label: "Masalalar", icon: "🧮" },
  { id: "nazorat", label: "Nazoratlar", icon: "📝" },
];

export function getTrackUiMeta(trackId: string) {
  return (
    KURS_TRACKS_UI.find((t) => t.id === trackId) || {
      id: "k0_ch1" as KursTrackId,
      title: "Asosiy / Umumiy",
      shortTitle: trackId === "asosiy" ? "Asosiy" : trackId,
      icon: trackId === "asosiy" ? "🟢" : "📘",
      badgeColor: "#9ca3af",
      quizPrefix: "",
      groupMode: "asosiy" as GroupShellMode,
    }
  );
}

export function getContentTypeUiMeta(tur: string | null | undefined) {
  return (
    KURS_CONTENT_TYPES_UI.find((t) => t.id === tur) || {
      id: "dars" as KursContentType,
      label: "Dars",
      icon: "📖",
    }
  );
}

export const GROUP_MODE_LABELS: Record<GroupShellMode, string> = {
  asosiy: "🟢 Asosiy (@jdaquizkod ommaviy)",
  kurs: "📘 Kurs (1-bo'lim eski)",
  kurs_k0_ch1: "📘 Kurs: Kimyo 0 dan (1-bo'lim)",
  kurs_k0_ch2: "📗 Kurs: Kimyo 0 dan (2-bo'lim)",
  kurs_org_0: "🧪 Kurs: Organik kimyo 0 dan",
  ochiq_emas: "⚪ O'chirilgan (javob bermaydi)",
};

export const QUIZ_BOLIM_LABELS: Record<string, string> = {
  kolloid: "🧪 Kolloid kimyo",
  organik: "🧬 Organik kimyo",
  kimyo_8: "📘 8-sinf kimyo",
  kimyo_9: "📗 9-sinf kimyo",
  "8_sinf": "📘 8-sinf kimyo",
  "9_sinf": "📗 9-sinf kimyo",
  rus_tili: "🇷🇺 Rus tili",
  tarix: "🏛 Tarix",
  dinshunoslik: "📖 Dinshunoslik",
  boshqalar: "📚 Boshqa fanlar",
};

export function getQuizBolimLabel(bolim: string): string {
  const key = (bolim || "boshqalar").toLowerCase();
  return QUIZ_BOLIM_LABELS[key] || `📂 ${bolim}`;
}
