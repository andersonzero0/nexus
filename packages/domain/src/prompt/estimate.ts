/** Research R3: `estimateTokens(s) = ceil(s.length / 4)`. */
export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);

export { estimatePromptTokens, limitTokens } from "../conversations/context.js";
