/** Model-name fragments of vision-capable open models (a name is only a guess: the owner has the last word). */
const VISION_NAME = /(^|[-_:./])(vl|vision|llava|pixtral|gemma3|moondream|minicpm-v)([-_:./\d]|$)/;

/**
 * Whether a model probably accepts images. Local servers (Ollama, LM Studio) do not say, so this guesses from the
 * name; Claude models always see images. A wrong guess is fixed by the owner in the models page (`vision_source = 'owner'`).
 */
export function guessVision(modelId: string, providerKind: string): boolean {
  if (providerKind === "anthropic") return true;
  return VISION_NAME.test(modelId.toLowerCase());
}
