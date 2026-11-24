# Pipeline de imagens do NEXUS: design

Data: 2026-11-23. Status: aguardando aprovação do dono.

## Intenção e por quê

O agente "Machine Main" tirou um screenshot do navegador e o chat mostrou só `browser.screenshot succeeded`. O modelo
(`qwen2.5-vl`, que enxerga) respondeu com um `![](image.png)` inventado. Dois problemas, e o dono quer a solução geral,
não só para screenshot:

1. **Exibição:** a imagem não aparece no chat. Hoje só aparece dentro do item de ferramenta expandido, em miniatura de
   128px, e só se existir uma linha em `visual_captures` (hoje não existe nenhuma).
2. **Visão:** o modelo nunca recebe a imagem. `mapTranscriptToOpenAI` sabe montar `image_url`, mas o engine o chama sem
   `supportsImages`, e o catálogo de modelos não sabe quais modelos enxergam.

A imagem pode vir de qualquer lugar: screenshot de browser/desktop, resultado de MCP, busca e, no futuro, upload do dono.

## Objetivos

- Toda imagem que entra num turno é **guardada** com a mesma estrutura, qualquer que seja a origem.
- O chat mostra a imagem **inline**, legível, sem expandir nada.
- O modelo **recebe** a imagem quando o modelo do agente tem visão.
- O dono pode dizer (e corrigir) quais modelos têm visão.
- Falhas de captura **deixam rastro** em vez de sumir.

## Não-objetivos

- UI de upload do dono. O schema não pode impedir; a UI fica para depois.
- Opção B (outro modelo descreve a imagem em texto para um modelo sem visão). O desenho deixa o ponto de encaixe; não é
  construída agora.
- Corrigir o `![](image.png)` que o modelo escreve. É texto do modelo e continua texto.
- Engine Mastra: continua com placeholder (limite do SDK, já documentado em `mastra/map-transcript.ts`).

## Anti-objetivos (seria fracasso mesmo "funcionando")

- Reinventar um caminho por origem (um para screenshot, outro para MCP, outro para upload).
- Mandar toda imagem de todos os passos ao modelo e estourar a janela de contexto.
- Perder o monitor ao vivo e as capturas de polling que `visual_captures` já serve.

## Restrições

- Sem chave paga: modelos locais (Ollama/LM Studio) via engine `openai_compatible`. Visão de modelo local não é
  descobrível de forma confiável pela API compatível com OpenAI, então a flag é do dono, com palpite inicial.
- Conteúdo que volta de ferramenta/MCP é **não confiável**. Mantém-se a lista permitida `image/png` e `image/webp` e o
  teto de tamanho que o adaptador MCP já impõe.
- Retenção de imagens segue `retentionVisualDays`. Captura vencida continua mostrando "Capture expired".

## Abordagens consideradas

1. **Unificar em `visual_captures` (escolhida).** Vira a "imagem do turno", com `source`. Um caminho para todas as origens.
2. Tabela nova `images`, mantendo `visual_captures` só para o monitor. Mais limpo, mas dois conceitos, dois eventos e dois
   caminhos de exibição para a mesma coisa.
3. Mínimo: só ligar `supportsImages` e mostrar as capturas atuais inline. Rápido, mas MCP, busca e upload ficam sem caminho.

O dono escolheu a 1. Para modelo sem visão, escolheu a opção A (placeholder para o modelo, imagem visível para o dono),
com a B prevista para depois.

## Design

### 1. Dados (`visual_captures`)

- Nova coluna `source`: `screenshot | tool_result | mcp | upload`. Linhas existentes: `screenshot`.
- `resource_id` passa a aceitar nulo (imagem de MCP ou upload não vem de um recurso).
- `phase` continua para o que já existe; para fontes novas usa-se `after_action`. (Chamada do construtor: manter
  `CAPTURE_PHASES` como está, sem valor novo, a não ser que o teste mostre necessidade.)
- Contrato `VisualCaptureSchema`: `resourceId` nullable, `source` incluído. Migração reversível.

### 2. Gravação (gateway)

Hoje (`gateway.service.ts`, bloco "After-action capture"): só grava se `tool.producesVisual && adapter.capture && record`,
tirando uma segunda foto, e engole qualquer erro.

Novo:
- **Imagem que o resultado já traz** (`outcome.content` com `type: "image"`: `browser.screenshot`, `desktop.screenshot`,
  MCP): guardar **essa** imagem como blob `visual_capture`, `source` conforme a origem. Sem segunda foto.
- **Captura pós-ação** (`navigate`, `click`...): continua via `adapter.capture`, para recursos visuais.
- Em ambos, emitir `visual.captured` ligado a `toolInvocationId`. `resource_id` pode ser nulo.
- **Falha não some:** trocar `catch { shot = undefined }` por log estruturado e evento/registro que o dono consiga ver.
  A causa da falha atual (zero linhas em `visual_captures`) **ainda não foi diagnosticada**: o primeiro passo do plano é
  reproduzir e achar a causa (systematic-debugging) antes de mexer.

### 3. Modelo com visão

- `model_catalog_entries.supports_vision` (boolean) e `vision_source` (`detected | owner`).
- Palpite no refresh do catálogo, por nome (`vl`, `llava`, `gemma3`, `llama3.2-vision`, `pixtral`...; modelos Claude: sim).
  Valor do dono (`owner`) nunca é sobrescrito pelo refresh.
- Editável pelo dono na página de modelos da web.
- O claim da execução carrega `supportsVision` do modelo; o engine passa `supportsImages` a `mapTranscriptToOpenAI`.
  Engine `anthropic_direct` já envia imagem sempre; `mastra` segue com placeholder.

### 4. Imagem enviada ao modelo

- Modo por requisição: `native` (com visão) ou `placeholder` (sem visão: `[image: png]`, como hoje).
  Este é o ponto de encaixe da futura opção B: um terceiro modo `described`, que troca a imagem pela descrição de outro
  modelo, sem mexer no resto.
- **Limite de contexto (decisão minha, ajustável):** só as **3 imagens mais recentes** vão como imagem; as anteriores viram
  placeholder. Evita reenviar todo screenshot a cada passo.

### 5. Exibição no chat (web)

- `ToolEntry`: as capturas aparecem **fora** da parte expandida, logo abaixo da linha da ferramenta, em tamanho legível
  (largura máxima do chat, proporção preservada), com `alt` descritivo.
- Clique abre a imagem maior (ou o link já existente para a execução).
- Captura vencida: "Capture expired" (já existe).
- O projetor `project.ts` não muda de contrato: `visual.captured` com `toolInvocationId` continua a ligar a captura à chamada.

## O que fica para o construtor

- Diagnosticar por que nenhuma captura foi gravada (passo zero).
- Nome exato dos campos, forma da migração, onde fica o controle de visão na página de modelos.
- Heurística de nomes de modelo: lista inicial e testes.
- Redimensionar imagens grandes antes de enviar ao modelo, se o teto atual do MCP não bastar para screenshots.

## Verificação esperada

- Teste: resultado de ferramenta com imagem gera linha em `visual_captures`, evento `visual.captured` e imagem visível no chat.
- Teste: engine com modelo `supports_vision=true` envia `image_url`; com `false` envia placeholder.
- Teste: só as 3 imagens mais recentes vão como imagem.
- Teste: falha de captura deixa rastro e não derruba a ação.
- Repetir o cenário do print (Machine Main, `browser.screenshot`) e ver a imagem no chat.

## Resultado da implementação (2026-11-23)

- Implementado em `feat/image-pipeline` (tarefas 1 a 6 do plano), com testes: domain 414, contracts 61, agent-runtime
  unit 25 e integração 30, control-plane unit 82 e integração (exceto `adapters-visual`, que exige a imagem Docker do
  desktop), web 534. `tsc --noEmit` limpo em todos os pacotes.
- **Passo zero (diagnóstico):** o banco mostrou 36 capturas inseridas e 36 apagadas ao longo do tempo: a captura
  funcionava. Os 4 turnos do Mario Kart foram apagados com a conversa (`conversation.deleted` por `user`), então a causa
  da ausência de captura no browser não pôde ser reproduzida. Agora a falha deixa o evento `capture.failed` na execução,
  e o `browser.screenshot` guarda a própria imagem do resultado em vez de tirar uma segunda foto.
- **Pendente (precisa do dono):** verificação ao vivo. Reinicie o control-plane e o runtime, marque
  `qwen2.5-vl-7b-instruct-abliterated` com "Sees images" na página de modelos e peça a um agente da Machine Main para
  abrir uma página qualquer e descrever o que aparece (`browser.navigate` + `browser.screenshot`). Esperado: imagem
  inline no chat, uma linha em `visual_captures`, `image_url` no corpo da requisição em `model_capture`, e a descrição
  correta da página.
- Fora do plano, anotado: apagar uma conversa deixa blobs `visual_capture` órfãos (31 vistos).
