# Pipeline de imagens do NEXUS: plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para executar este plano tarefa a tarefa. Os passos usam caixas `- [ ]`.

**Objetivo:** toda imagem que entra num turno (screenshot, resultado de MCP, futuramente upload) é guardada num único lugar, aparece inline no chat e chega ao modelo quando ele tem visão.

**Arquitetura:** `visual_captures` vira a "imagem do turno" (coluna `source`, `resource_id` opcional). O gateway guarda a imagem que o resultado da ferramenta já traz. `model_catalog_entries` ganha `supports_vision`; o claim passa essa flag ao engine, que escolhe `native` ou `placeholder`. O chat mostra as capturas fora do item expandido.

**Stack:** TypeScript, NestJS + Drizzle (Postgres), Vitest, React + HeroUI, pnpm workspaces (`packages/contracts`, `packages/domain`, `apps/control-plane`, `apps/agent-runtime`, `apps/web`).

**Spec:** `docs/superpowers/specs/2026-11-23-image-pipeline-design.md`

## Global Constraints

- Tipos de imagem aceitos: só `image/png` e `image/webp` (lista que `ToolResultContentSchema` e o adaptador MCP já impõem).
- Conteúdo de ferramenta/MCP é não confiável: não relaxar o teto de tamanho do MCP (`MAX_IMAGE_BASE64`).
- Retenção: `deleteAfter = agora + retentionVisualDays` (padrão 30), como já faz o gateway. Captura vencida segue mostrando "Capture expired".
- Só as **3 imagens mais recentes** vão ao modelo como imagem; as anteriores viram `[image: <mediaType>]`.
- Modelo desconhecido = `supports_vision=false`. O valor do dono (`vision_source='owner'`) nunca é sobrescrito pelo refresh do catálogo.
- Engine Mastra continua com placeholder. Fora de escopo: UI de upload, opção B (descrição por outro modelo).
- Manter `CAPTURE_PHASES` como está; fontes novas usam `phase='after_action'`.
- Migrações Drizzle novas seguem a numeração em `apps/control-plane/drizzle/` (próxima: `0011_…sql`).

## Review Focus

1. **Falha de captura não derruba a ação** e deixa rastro visível. Teste na Tarefa 1.
2. **Imagem sem `resource_id`** (MCP) é gravada e listada, e `GET /captures/:id/image` a serve. Teste na Tarefa 2.
3. **Mais de 3 imagens no transcript**: só as 3 mais recentes viram `image_url`. Teste na Tarefa 5.
4. **Refresh do catálogo não apaga a escolha do dono** de visão. Teste na Tarefa 3.
5. **Captura vencida / 404** continua mostrando "Capture expired" mesmo fora da parte expandida. Teste na Tarefa 6.

---

### Tarefa 1: Passo zero, diagnosticar e tornar visível a falha de captura

Contexto: em `gateway.service.ts` (bloco "After-action capture", `executeResource`, ~linha 679) `catch { shot = undefined; }` engole qualquer erro. O banco tinha 36 capturas inseridas no histórico, então a captura funcionou antes; nos 4 turnos do Mario Kart (browser) não houve linha. Esses dados foram apagados (`conversation.deleted` por `user`), então a causa precisa ser reproduzida ao vivo.

**Files:**
- Modify: `apps/control-plane/src/modules/gateway/gateway.service.ts` (bloco do `catch` de captura)
- Test: `apps/control-plane/test/integration/gateway-capture-failure.test.ts` (novo; seguir o padrão de `gateway-global-tools.test.ts`)

**Interfaces:**
- Produces: a falha de captura registra `logger.warn("capture failed", { executionId, invocationId, toolKey, error })` e emite um evento de execução `capture.failed` **ou** grava `details.captureError` no evento `tool.succeeded` (escolher o que o schema de eventos em `packages/contracts/src/ws/events.ts` já comporta com menos mudança; se criar tipo novo, registrar em `events.ts`).

- [ ] **Passo 1: teste que falha.** `it("a failing adapter.capture does not fail the tool call and leaves a trace")`: ferramenta de recurso com `producesVisual: true` cujo adapter lança em `capture`. Esperado: resposta `status: "succeeded"`, nenhuma linha em `visual_captures`, e o rastro (log capturado por spy ou evento) contém o texto do erro.
- [ ] **Passo 2:** rodar `pnpm --filter @nexus/control-plane exec vitest run -c vitest.integration.config.ts test/integration/gateway-capture-failure.test.ts`. Esperado: FALHA (rastro ausente).
- [ ] **Passo 3:** trocar `catch { shot = undefined }` por `catch (e)` que registra o rastro acima e mantém `shot = undefined`.
- [ ] **Passo 4:** rodar o teste. Esperado: PASSA.
- [ ] **Passo 5 (diagnóstico, systematic-debugging):** com control-plane e ambiente no ar, pedir ao agente `browser.navigate` + `browser.screenshot` numa conversa nova. Ler o rastro novo e registrar a causa em `docs/superpowers/specs/2026-11-23-image-pipeline-design.md`, seção "O que fica para o construtor". Se a causa estiver fora do escopo deste plano (por exemplo, `session.run` do CDP), abrir tarefa separada e seguir.
- [ ] **Passo 6: commit** `fix(gateway): leave a trace when an after-action capture fails`.

---

### Tarefa 2: Schema e contrato (`source`, `resource_id` opcional) e gravação da imagem do resultado

**Files:**
- Create: `apps/control-plane/drizzle/0011_image_pipeline.sql` (+ entrada em `drizzle/meta/_journal.json`, gerada pelo fluxo do projeto)
- Modify: `apps/control-plane/src/infra/db/schema/captures.ts`, `packages/contracts/src/rest/captures.ts`, `packages/contracts/src/ws/events.ts` (campo `resourceId` de `visual.captured` opcional), `apps/control-plane/src/modules/gateway/gateway.service.ts`, `apps/control-plane/src/modules/executions/captures.controller.ts`
- Test: `apps/control-plane/test/integration/gateway-result-images.test.ts` (novo)

**Interfaces:**
- Produces em `packages/contracts/src/rest/captures.ts`: `export const CAPTURE_SOURCES = ["screenshot", "tool_result", "mcp", "upload"] as const;` e `VisualCaptureSchema` com `source: z.enum(CAPTURE_SOURCES)` e `resourceId: z.uuid().nullable()`.
- Produces em `gateway.service.ts`: `private async persistResultImages(ctx: EventContext, args: { executionId: string; invocationId: string; resourceId: string | null; source: CaptureSource; images: ReadonlyArray<{ mediaType: "image/png" | "image/webp"; dataBase64: string }>; ownerId: string }): Promise<void>` que, para cada imagem, grava o blob `visual_capture`, insere a linha em `visual_captures` (largura/altura lidas do cabeçalho PNG/WebP) e emite `visual.captured`. Chamada em `executeResource` e no caminho de MCP, quando `outcome.content` contém `type: "image"`.
- Consumes: `this.blobs.put({ kind: "visual_capture", contentType, data, deleteAfter })`, `userSettings.retentionVisualDays`.

- [ ] **Passo 1: testes que falham** em `gateway-result-images.test.ts`:
  - `it("an image in a resource tool result is stored as a capture with source 'screenshot' and linked to the invocation")`
  - `it("an MCP tool result with a png is stored with source 'mcp' and a null resource_id, and /captures/:id/image serves it")`
  - `it("an execution's capture list includes captures without a resource")` (`GET /executions/:id/captures`).
- [ ] **Passo 2:** rodar o arquivo. Esperado: FALHA.
- [ ] **Passo 3:** migração `0011`: `ALTER TABLE nexus.visual_captures ADD COLUMN source text NOT NULL DEFAULT 'screenshot'`, `ALTER COLUMN resource_id DROP NOT NULL`, `CHECK (source IN ('screenshot','tool_result','mcp','upload'))`. Refletir em `schema/captures.ts` (`resourceId` sem `.notNull()`, `source`).
- [ ] **Passo 4:** implementar `persistResultImages`. Regras: `browser.screenshot`/`desktop.screenshot` gravam a **própria** imagem do resultado (sem chamar `adapter.capture` de novo); a captura pós-ação via `adapter.capture` continua só para as demais ferramentas com `producesVisual`; MCP usa `source: "mcp"` e `resourceId: null`. Em `captures.controller.ts`, o `GET executions/:id/captures` e o mapeamento para `VisualCaptureSchema` aceitam `resourceId` nulo e devolvem `source`.
- [ ] **Passo 5:** rodar os testes da tarefa. Esperado: PASSA.
- [ ] **Passo 6:** `pnpm --filter @nexus/contracts exec tsc --noEmit && pnpm --filter @nexus/control-plane exec tsc --noEmit`. Esperado: sem erros (corrigir consumidores de `resourceId` agora nulo, ex.: `apps/web/src/features/monitor/*`).
- [ ] **Passo 7: commit** `feat(captures): store every tool-result image with a source`.

---

### Tarefa 3: Visão por modelo (`supports_vision`) no catálogo

**Files:**
- Create: `packages/domain/src/prompt/vision.ts` (ou `packages/domain/src/models/vision.ts`, seguindo onde o domínio guarda regras de modelo), migração `0012_model_vision.sql`
- Modify: `apps/control-plane/src/infra/db/schema/providers.ts`, `packages/contracts/src/rest/providers.ts` (`ModelCatalogEntrySchema` ganha `supportsVision: boolean`, `visionSource: "detected" | "owner"`; novo `VisionPatchSchema = z.object({ supportsVision: z.boolean() })`), `apps/control-plane/src/modules/providers/model-catalog.service.ts`, `providers.controller.ts`, `apps/web/src/features/providers/api.ts` + `provider-forms.tsx`
- Test: `packages/domain/test/.../vision.test.ts`, `apps/control-plane/test/integration/model-vision.test.ts`, `apps/web/tests/` (teste do controle)

**Interfaces:**
- Produces em domain: `export function guessVision(modelId: string, providerKind: string): boolean`. `true` quando `providerKind` é o da Anthropic, ou quando o id (minúsculo) casa `/(^|[-_:.\/])(vl|vision|llava|pixtral|gemma3|moondream|minicpm-v|llama3\.2-vision)([-_:.\/]|$)/`. Caso contrário `false`.
- Produces em `ModelCatalogService`: `async patchVision(ownerId: string, credentialId: string, modelId: string, patch: { supportsVision: boolean }): Promise<ModelCatalogEntry>` (grava `vision_source='owner'`). `applyDiscovery` define `supports_vision = guessVision(...)`/`vision_source='detected'` na inserção e, no conflito, **só atualiza se `vision_source = 'detected'`**.
- Produces rota: `PATCH /providers/:id/models/:modelId/vision` (mesmo padrão e autorização da rota `/pricing`), e `useModelVisionMutation` em `api.ts`.

- [ ] **Passo 1: testes que falham.**
  - `it.each` de `guessVision`: `qwen2.5-vl-7b-instruct-abliterated` → true, `llava:13b` → true, `qwen2.5:3b` → false, `abliterated-mimo-v2.6-distill-qwen-9b` → false, id Claude com `providerKind` anthropic → true.
  - `it("refreshing the catalog keeps an owner's vision choice")`: patch para `false` num modelo que o palpite daria `true`, rodar `applyDiscovery` de novo, esperar `false` e `visionSource: "owner"`.
  - Web: o modelo mostra um controle "Vision" que chama a mutação ao alternar.
- [ ] **Passo 2:** rodar. Esperado: FALHA.
- [ ] **Passo 3:** implementar `guessVision`, migração (`supports_vision boolean NOT NULL DEFAULT false`, `vision_source text NOT NULL DEFAULT 'detected'` com CHECK), serviço, rota, contrato e controle web (junto do editor de preço, que já existe em `provider-forms.tsx`).
- [ ] **Passo 4:** rodar os testes das três suítes e `tsc --noEmit` de domain, contracts, control-plane e web. Esperado: PASSA.
- [ ] **Passo 5: commit** `feat(models): per-model vision flag with owner override`.

---

### Tarefa 4: Flag de visão no claim e no engine

**Files:**
- Modify: `packages/contracts/src/internal/claim.ts` (`model.supportsVision: z.boolean().optional()`), `apps/control-plane/src/modules/executions/lifecycle.service.ts` (onde o claim monta `model`, perto da linha 278: `catalogEntry`), `apps/agent-runtime/src/engine/port.ts` (`EngineRequest.imageMode?: "native" | "placeholder"`), `apps/agent-runtime/src/step-loop/step-loop.ts` (preenche `imageMode`), `apps/agent-runtime/src/engine/openai-compatible/openai-compatible-engine.ts`
- Test: `apps/agent-runtime/test/unit/openai-compatible-mapping.test.ts` (estender) e `apps/control-plane/test/integration/` (claim leva a flag; seguir um teste de claim existente)

**Interfaces:**
- Consumes: `mapTranscriptToOpenAI(messages, { supportsImages?: boolean })` já existe.
- Produces: `OpenAICompatibleEngine.run` chama `mapTranscriptToOpenAI(req.messages, { supportsImages: req.imageMode === "native" })`. `imageMode` = `claim.model.supportsVision ? "native" : "placeholder"`. `anthropic_direct` ignora o campo (já envia imagem).

- [ ] **Passo 1: testes que falham.**
  - `it("sends image_url when imageMode is native and a placeholder when it is placeholder")` no teste do engine (mock de `fetch`; inspecionar o corpo da requisição).
  - `it("the claim carries supportsVision from the catalog entry")`.
- [ ] **Passo 2:** rodar. Esperado: FALHA.
- [ ] **Passo 3:** implementar as quatro mudanças acima. Entrada de catálogo ausente ⇒ `supportsVision` falso.
- [ ] **Passo 4:** `pnpm --filter @nexus/agent-runtime exec vitest run test/unit` e o teste do claim. Esperado: PASSA.
- [ ] **Passo 5: commit** `feat(engine): send images only to models marked with vision`.

---

### Tarefa 5: Limite das 3 imagens mais recentes

**Files:**
- Modify: `apps/agent-runtime/src/engine/openai-compatible/map-transcript.ts`
- Test: `apps/agent-runtime/test/unit/openai-compatible-mapping.test.ts`

**Interfaces:**
- Produces: `MapOptions` (já tem `supportsImages`) ganha `maxImages?: number` (padrão 3). Com `supportsImages`, só as `maxImages` imagens **mais recentes** do transcript viram `image_url`; as anteriores seguem como `[image: <mediaType>]` no texto.

- [ ] **Passo 1: teste que falha.** `it("keeps only the 3 most recent images as image_url; older ones stay as placeholders")`: transcript com 5 resultados de ferramenta com imagem; esperar 3 partes `image_url` (as das posições 3, 4 e 5) e placeholders nos 2 primeiros.
- [ ] **Passo 2:** rodar. Esperado: FALHA.
- [ ] **Passo 3:** contar imagens do fim para o começo antes de montar as mensagens; marcar quais entram.
- [ ] **Passo 4:** rodar. Esperado: PASSA.
- [ ] **Passo 5: commit** `feat(engine): cap images sent to the model at the 3 most recent`.

---

### Tarefa 6: Imagens inline no chat

**Files:**
- Modify: `apps/web/src/features/conversations/tool-entry.tsx` (mover a lista de capturas para fora de `open`), `apps/web/src/features/conversations/model/project.ts` só se faltar dado
- Test: `apps/web/tests/conversations/tool-entry-captures.test.tsx` (novo; seguir `approval-entry.test.tsx`)

**Interfaces:**
- Consumes: `captureImageUrl(id)` de `../monitor/api`; `entry.captureIds`.
- Produces: com `entry.captureIds.length > 0`, o `ToolEntry` mostra as imagens logo abaixo da linha da ferramenta **sem expandir**, com largura máxima do chat (`max-w-full`, proporção preservada), `alt="Capture taken during this call"`, e um link/botão que abre a imagem em tamanho real (`target="_blank"`, `rel="noopener"`). Erro de carga mostra "Capture expired".

- [ ] **Passo 1: testes que falham.**
  - `it("shows the capture without expanding the tool entry")`
  - `it("shows 'Capture expired' when the image fails to load")` (disparar `error` no `<img>`).
- [ ] **Passo 2:** rodar `pnpm --filter @nexus/web exec vitest run tests/conversations/tool-entry-captures.test.tsx`. Esperado: FALHA.
- [ ] **Passo 3:** implementar. Remover `aspect-video w-32 object-cover` (miniatura recortada); usar imagem legível.
- [ ] **Passo 4:** rodar a pasta `tests/conversations`. Esperado: PASSA, sem regressão.
- [ ] **Passo 5: commit** `feat(web): show tool captures inline in the chat`.

---

### Tarefa 7: Verificação ponta a ponta

**Files:** nenhum novo; atualizar `docs/superpowers/specs/2026-11-23-image-pipeline-design.md` com o resultado.

- [ ] **Passo 1:** `pnpm -r exec tsc --noEmit` e a suíte de testes completa de `domain`, `contracts`, `control-plane` (unit + integration), `agent-runtime` e `web`. Esperado: tudo verde.
- [ ] **Passo 2:** reiniciar control-plane e runtime. Em `Models`, marcar `qwen2.5-vl-7b-instruct-abliterated` com visão. Numa conversa **nova** com o agente da Machine Main, pedir uma tarefa com `browser.navigate` e `browser.screenshot` (ex.: abrir uma página qualquer e descrever o que aparece).
- [ ] **Passo 3:** conferir: (a) a imagem aparece inline no chat, (b) `select count(*), source from nexus.visual_captures group by source` mostra a linha, (c) no `model_capture` da etapa seguinte o corpo da requisição contém `image_url`, (d) o modelo descreve a página em vez de inventar.
- [ ] **Passo 4:** repetir com um agente de modelo sem visão: o chat mostra a imagem e o modelo recebe `[image: image/png]`.
- [ ] **Passo 5:** registrar o resultado no design e **commit** `docs: record image pipeline verification`.

## Notas fora de escopo

- Blobs `visual_capture` órfãos: 31 blobs sem linha correspondente ficaram depois de `conversation.deleted`. Apagar a conversa remove as linhas por cascata, mas não os blobs. Vale uma tarefa à parte (varredura de órfãos no `retention.service.ts`).
