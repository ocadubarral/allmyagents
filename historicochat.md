# Histórico do AllMyAgents (conversas com o Claude)

> Registro do que foi pedido, decidido e feito neste projeto, para dar contexto a quem abrir o repositório em outro lugar (outra máquina, outra sessão do Claude Code).
> **Regra:** a cada pedido e a cada mudança, este arquivo é atualizado (ver `CLAUDE.md`).
> O repositório é **público**: não registrar aqui dados pessoais, e-mails, nomes de contas, tokens ou caminhos do computador do usuário.

---

## Estado atual (resumo rápido)

- **Versão publicada:** 0.3.13 (releases em GitHub → Releases; o app se atualiza sozinho).
- **O que é:** plataforma para gerir projetos e conversar com agentes de código (Claude Code, Codex), com várias contas, em vários dispositivos. Inspirada no t3code.
- **Peças:**
  - `server/` — servidor Node/TypeScript que roda no computador onde estão os projetos; executa `claude -p --output-format stream-json` e `codex exec --json`, normaliza os eventos e transmite por WebSocket.
  - `web/` — interface React/Vite (desktop e celular, PWA).
  - `desktop/` — app Electron (Mac `.zip`, Windows `.exe`) com o servidor embutido, bandeja/barra de menus, inicia com o sistema, janela sem barra de título (botões aparecem ao passar o mouse no canto superior esquerdo).
  - `relay/` — "nuvem" opcional na Cloudflare (Worker + Durable Object): login, interface e ponte entre navegadores/celular e vários computadores.
  - `shared/types.ts` — tipos usados por todos.
- **Testes:** `npm test` (servidor: parsers, importador, ponta a ponta com CLIs falsos em `server/test/fakes/`) e `npm run test:relay` (nuvem local com `wrangler dev`).
- **Publicação:** cada push em `server/`, `web/`, `shared/`, `desktop/` ou `relay/` dispara `.github/workflows/desktop.yml`, que gera versão `0.3.<n>`: pacote do app (`app-payload-*.json.gz`), instaladores e `latest.json`.
- **Pendências / em aberto:**
  - A nuvem (relay) ainda **não foi publicada** na Cloudflare pelo usuário (`cd relay && npx wrangler deploy`), nem o segredo `CLOUDFLARE_API_TOKEN` foi configurado no GitHub para publicar sozinha.
  - **Sessões do Claude Code na nuvem (claude.ai/code):** não há forma oficial de listar; opções apresentadas (colar link + `claude --teleport`, lista via rota interna, copiar só histórico). Usuário ainda não escolheu.
  - **Conversas do Chat do Claude** (ex.: uma conversa fixada "App WhatsApp", que é de Chat/Design): ficam nos servidores da Anthropic. Proposta feita: importar o arquivo oficial de exportação de dados do Claude. Aguardando resposta.
  - Nada foi testado ainda num Mac/Windows real por mim (só simulações); o usuário usa Mac.

---

## Linha do tempo

### 1. Pedido inicial
- Usuário quer uma plataforma como o t3code para gerir todos os projetos de agentes de código (Claude Code, Codex…), conectar mais de uma conta Claude, conversar com cada projeto, acessar de vários dispositivos, trocar modelo e esforço, conectar contas.
- **Feito:** monorepo com `server/` + `web/`. Contas isoladas por agente (`CLAUDE_CONFIG_DIR` / `CODEX_HOME` próprios, sem herdar credenciais do servidor). Modelos/esforços: Claude via `--model`/`--effort`; Codex via `-c model=…`/`-c model_reasoning_effort=…` e catálogo lido de `codex debug models`. Nível de acesso unificado (somente leitura / editar / acesso total). Login com senha, sessões por dispositivo, WebSocket com reconexão.

### 2. Windows
- Usuário no Windows: PowerShell 5.1 não aceita `&&`.
- **Feito:** suporte nativo ao Windows (`cross-spawn` para os shims `.cmd`, `taskkill` para parar, comandos de login em sintaxe PowerShell), `iniciar.cmd` (2 cliques; reinicia se cair), log de erros em `server.log`, trava para não rodar duas instâncias.

### 3. Login sem API
- Usuário não quer chave de API, quer entrar com a conta.
- **Feito:** "Entrar com a conta Claude (Pro/Max)" pela interface: roda `claude auth login --claudeai`, mostra o link, aceita o código colado (ou conclui sozinho no próprio computador). Codex: login com conta ChatGPT por código de dispositivo. API key virou última opção.

### 4. Importar projetos existentes automaticamente
- Usuário esperava ver os projetos que já usa no Claude Code/Codex, e que novos projetos criados nos agentes aparecessem sozinhos.
- **Feito:** importador (`server/src/importer.ts`) lê `~/.claude/projects` e `~/.codex/sessions` a cada 20 s; cada pasta vira projeto e cada sessão vira conversa com histórico; continuar pela plataforma retoma a sessão (copiando o arquivo da sessão para a conta escolhida quando preciso).

### 5. App instalável → app de verdade + nuvem
- Usuário pediu download do app; depois quis app de verdade para Mac e Windows, sem localhost.
- **Decisão (usuário):** app desktop + servidor na nuvem **Cloudflare**.
- **Feito:** `relay/` (Cloudflare Worker + Durable Object), servidor com conexão de saída para a nuvem, interface com vários computadores, app Electron, workflow do GitHub que gera os instaladores.
- Não foi possível salvar um token da Cloudflare pela sessão; a publicação da nuvem ficou para o usuário rodar `npx wrangler deploy` (abre login no navegador).

### 6. Atualização automática, sem baixar de novo
- **Decisão (usuário):** tornar o repositório **público** para o app baixar atualizações (feito pelo usuário).
- **Feito:** pacote do app (servidor + interface, < 1 MB) atualizado sem reinstalar; volta sozinho para a versão anterior se a nova não iniciar; atualização completa da "casca" Electron quando necessário. A partir da 0.3.11 o **próprio servidor** procura a cada 10 min, mostra o status (rodapé "atualizando…", cartão "Atualizações" com botão "Procurar atualizações") e a tela recarrega sozinha.
- Mac: distribuição em `.zip` (o `.dmg` falhava no GitHub por um problema do `hdiutil`).

### 7. Lista bagunçada (robôs, rotinas, pastas temporárias)
- Usuário viu projetos estranhos ("workspace" com dezenas de "Scheduled routine: Check in", "T" com "You read one mess…", nomes repetidos) e pediu algo intuitivo.
- **Feito:** importa só conversas de pessoas: descarta sessões de programas (`entrypoint` `sdk-*`, `mcp`), `codex exec`, pastas temporárias e robôs (3+ conversas na mesma pasta começando com o mesmo texto longo); limpa sozinho o que já tinha entrado. Barra lateral com projetos recolhidos e número de conversas, botão "Ocultar projeto", datas legíveis, "Pasta pessoal".

### 8. Janela e barra lateral
- Pedidos: tirar a barra do Mac/Windows; botões de fechar/minimizar/ampliar aparecem no canto superior esquerdo ao passar o mouse; barra lateral ajustável arrastando.
- **Feito:** janela sem barra (Mac: botões nativos mostrados com o mouse no canto; Windows/Linux: botões desenhados pela interface); barra lateral com largura ajustável (salva; dois cliques volta ao padrão).

### 9. Conversas que não apareciam
- Causas encontradas e corrigidas:
  - Conversas feitas em cópias de trabalho (`<projeto>/.claude/worktrees/<nome>`, apagadas depois) eram descartadas → agora contam no projeto original.
  - Conversas de pastas apagadas eram descartadas → agora entram com aviso.
  - Conversas do agente local do Claude Desktop (Cowork) estavam sendo filtradas → voltaram (rotinas agendadas continuam fora pelo filtro de repetição).
  - Títulos gerados pelo Claude (`ai-title`) e definidos pela pessoa (`custom-title`) passaram a ser usados.
  - O importador também procura conversas dentro da pasta de dados do app Claude Desktop (ex.: `local-agent-mode-sessions`).
- Novidades: busca "Buscar conversas" na barra lateral (procura na lista, no conteúdo das conversas e no que ficou de fora, com botão "Trazer"); Configurações → Importação mostra quantas entraram e por que as outras ficaram de fora.
- A conversa "App WhatsApp" que o usuário procurava é do **Chat** do Claude (seção Design), não do Claude Code — não fica no computador.

### 10. Este histórico
- Usuário pediu este arquivo, atualizado a cada conversa, pedido e mudança, para ter contexto ao abrir o repositório em outro lugar.
- **Feito:** histórico + `CLAUDE.md` com a regra para as próximas sessões.
- Usuário pediu para renomear o arquivo para `historicochat.md` (feito).

---

## Preferências do usuário (como trabalhar)

- Responder em **português**, de forma simples e direta; ele não é desenvolvedor no dia a dia e prefere instruções passo a passo.
- Quer as coisas **funcionando sem passos manuais** (atualização automática, importação automática).
- Interface **intuitiva**: sem itens confusos, sem duplicados, nomes claros.
- Usa principalmente **Mac**; também Windows.
- Não quer usar **chave de API**: login com a conta (assinatura).
