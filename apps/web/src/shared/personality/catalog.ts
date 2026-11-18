/**
 * The ONLY sprites and stickers NEXUS may show (contracts/personality.md allowlist). A build check (`scripts/check-personality-bundle.mjs`)
 * fails when the bundle holds sticker components outside this list. Pixel mascots (Nori, Pip, Kuro, Mochi) match Piixpal; nothing here
 * references third-party IP.
 */
export const SPRITES = {
  /** Empty list pages and the empty canvas. */
  empty: { name: "mochi", size: 72 },
  /** The first-run guide on the empty canvas. */
  firstRun: { name: "prompty", size: 96 },
  /** A wait after a form was submitted ("Creating your machine…"). */
  wait: { name: "loaf", size: 56 },
} as const;
export type SpriteSlot = keyof typeof SPRITES;

export const STICKER_NAMES = ["NoriHeartSticker", "PipRocketSticker", "NoriCoffeeSticker", "PipThinkingSticker"] as const;
export type StickerName = (typeof STICKER_NAMES)[number];

/** Which sticker celebrates which moment. */
export const CELEBRATIONS = {
  environment: "PipRocketSticker",
  task: "NoriHeartSticker",
  access: "NoriCoffeeSticker",
  agent: "PipThinkingSticker",
} as const satisfies Record<string, StickerName>;
export type CelebrationKind = keyof typeof CELEBRATIONS;
