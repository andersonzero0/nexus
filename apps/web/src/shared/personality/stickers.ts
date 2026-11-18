/**
 * Named imports ONLY — never `Sticker` / `StickerName` (they reference every sticker and defeat tree shaking). Each name here is in
 * `catalog.ts`; the bundle check enforces it. This module is loaded lazily, in the personality chunk.
 */
export { NoriHeartSticker, PipRocketSticker, NoriCoffeeSticker, PipThinkingSticker } from "stick-it-up";
