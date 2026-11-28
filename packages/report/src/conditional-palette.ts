/** Colours for conditional formatting, by theme. The web's conditional.css is written from these. */
import { SCALE_SCHEMES, type ScaleScheme, TONES, type Tone } from "@quackui/shared";

export type ConditionalPalette = {
  /** A tone's fill, the text on that fill, and the tone as text on the page. */
  tones: Record<Tone, { fill: string; onFill: string; text: string }>;
  /** Each scheme's steps, low to high, with one text colour that reads on all of them. */
  scales: Record<ScaleScheme, string[]>;
  onScale: string;
};

export const CONDITIONAL_PALETTE: Record<"light" | "dark", ConditionalPalette> = {
  light: {
    tones: {
      positive: { fill: "#d7efdf", onFill: "#14532f", text: "#1a6b41" },
      negative: { fill: "#fbdcd8", onFill: "#7d1a12", text: "#a3261c" },
      warning: { fill: "#fdeab8", onFill: "#5c4300", text: "#7a5a00" },
      information: { fill: "#d8e9f6", onFill: "#174a6e", text: "#1d5a85" },
      neutral: { fill: "#e7e4dc", onFill: "#3a3832", text: "#57534a" },
      accent: { fill: "#e9e0f7", onFill: "#4b2a82", text: "#62399f" },
    },
    scales: {
      blue: [
        "#eef5fb",
        "#dae9f7",
        "#c6ddf3",
        "#b3d1ef",
        "#9fc5ea",
        "#8bb9e5",
        "#77ace0",
        "#63a0db",
        "#4d94d6",
      ],
      green: [
        "#edf7f0",
        "#d9ede0",
        "#c5e3d0",
        "#b1d8c0",
        "#9dceb1",
        "#89c4a1",
        "#74ba92",
        "#5eaf83",
        "#45a574",
      ],
      amber: [
        "#fff6de",
        "#fcebca",
        "#f8dfb6",
        "#f5d3a2",
        "#f1c88e",
        "#edbc79",
        "#e9b163",
        "#e4a54a",
        "#e0992b",
      ],
      "red-green": [
        "#e2726a",
        "#eb948b",
        "#f1b5ac",
        "#f5d5ce",
        "#f7f5f0",
        "#cde1d0",
        "#a3cdb1",
        "#77b992",
        "#45a574",
      ],
      "red-blue": [
        "#e2726a",
        "#eb948b",
        "#f1b5ac",
        "#f5d5ce",
        "#f7f5f0",
        "#cdddeb",
        "#a4c5e5",
        "#7aadde",
        "#4d94d6",
      ],
      "orange-blue": [
        "#dd8436",
        "#e6a16b",
        "#edbd98",
        "#f3d9c4",
        "#f7f5f0",
        "#cdddeb",
        "#a4c5e5",
        "#7aadde",
        "#4d94d6",
      ],
    },
    onScale: "#1c1b18",
  },
  dark: {
    tones: {
      positive: { fill: "#17402b", onFill: "#a6ebc6", text: "#6fd3a0" },
      negative: { fill: "#50211c", onFill: "#ffc4bc", text: "#f39a8f" },
      warning: { fill: "#4a3a0e", onFill: "#f8dd8a", text: "#f2cf57" },
      information: { fill: "#173c54", onFill: "#b5dcf7", text: "#8cc4ea" },
      neutral: { fill: "#3d3a36", onFill: "#ddd8cf", text: "#bab4ac" },
      accent: { fill: "#3b2a5c", onFill: "#dac8fb", text: "#c0a6f2" },
    },
    scales: {
      blue: [
        "#20282f",
        "#212f3c",
        "#233549",
        "#233c56",
        "#244363",
        "#244a71",
        "#23517f",
        "#22588d",
        "#215f9c",
      ],
      green: [
        "#1f2a24",
        "#203228",
        "#21392c",
        "#224130",
        "#224934",
        "#225238",
        "#215a3d",
        "#1f6241",
        "#1c6b45",
      ],
      amber: [
        "#2c271b",
        "#352c1b",
        "#3f321a",
        "#493719",
        "#533d18",
        "#5d4215",
        "#684811",
        "#724d0a",
        "#7d5300",
      ],
      "red-green": [
        "#963029",
        "#7a3129",
        "#603029",
        "#452d27",
        "#2a2825",
        "#2c382d",
        "#2b4935",
        "#275a3d",
        "#1c6b45",
      ],
      "red-blue": [
        "#963029",
        "#7a3129",
        "#603029",
        "#452d27",
        "#2a2825",
        "#2b3641",
        "#2b445e",
        "#28517d",
        "#215f9c",
      ],
      "orange-blue": [
        "#86470f",
        "#6e401b",
        "#573821",
        "#403024",
        "#2a2825",
        "#2b3641",
        "#2b445e",
        "#28517d",
        "#215f9c",
      ],
    },
    onScale: "#f1ede6",
  },
};

/** The theme tokens as CSS (paper is always light), so the stylesheet can be checked against the palette. */
export function conditionalCss(): string {
  const vars = (p: ConditionalPalette) => [
    ...TONES.flatMap((t) => [
      `--cf-${t}-fill: ${p.tones[t].fill};`,
      `--cf-${t}-on-fill: ${p.tones[t].onFill};`,
      `--cf-${t}-text: ${p.tones[t].text};`,
    ]),
    ...SCALE_SCHEMES.flatMap((s) => p.scales[s].map((c, i) => `--cf-${s}-${i}: ${c};`)),
    `--cf-on-scale: ${p.onScale};`,
  ];
  const block = (selector: string, lines: string[]) =>
    `${selector} {\n${lines.map((l) => `  ${l}`).join("\n")}\n}\n`;
  // Paper is inside the dark window when printing from it, so its own light values win.
  return [
    block(":root", vars(CONDITIONAL_PALETTE.light)),
    block(".dark", vars(CONDITIONAL_PALETTE.dark)),
    block(".quackui-print-root", vars(CONDITIONAL_PALETTE.light)),
  ].join("\n");
}
