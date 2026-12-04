export const lightBackgrounds = [
  { id: "white", name: "纯白", color: "#ffffff" },
  { id: "warm", name: "暖白", color: "#fffefa" },
  { id: "gray", name: "浅灰", color: "#f7f8fa" },
] as const;
export const darkBackgrounds = [
  { id: "charcoal", name: "炭灰", color: "#242424" },
  { id: "slate", name: "蓝灰", color: "#1e2632" },
  { id: "black", name: "近黑", color: "#111111" },
] as const;

export const foregrounds = [
  { id: "auto", name: "随背景" },
  { id: "neutral", name: "中性" },
  { id: "warm", name: "暖灰" },
  { id: "cool", name: "冷灰" },
] as const;

export type Appearance = {
  theme: "light" | "dark" | "system";
  lightBackground: (typeof lightBackgrounds)[number]["id"];
  darkBackground: (typeof darkBackgrounds)[number]["id"];
  foreground?: (typeof foregrounds)[number]["id"];
};

export const defaultAppearance: Appearance = {
  theme: "light",
  lightBackground: "white",
  darkBackground: "charcoal",
  foreground: "auto",
};

export function validAppearance(value: any): value is Appearance {
  return (
    !!value &&
    ["light", "dark", "system"].includes(value.theme) &&
    lightBackgrounds.some((item) => item.id === value.lightBackground) &&
    darkBackgrounds.some((item) => item.id === value.darkBackground) &&
    (value.foreground === undefined || foregrounds.some((item) => item.id === value.foreground))
  );
}
