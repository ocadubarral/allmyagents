# AllMyAgents

Uma plataforma web para gerenciar todos os seus projetos com agentes de código (**Claude Code** e **Codex**) e conversar com eles de qualquer dispositivo: computador, celular ou tablet, ao mesmo tempo e sincronizados em tempo real.

- **Projetos**: cada projeto é uma pasta na máquina do servidor (ou um repositório clonado por lá).
- **Conversas**: várias conversas por projeto, cada uma com o agente que você escolher.
- **Várias contas**: conecte quantas contas Claude e Codex quiser (assinaturas Pro/Max, ChatGPT, chaves de API) e escolha a conta em cada conversa.
- **Modelo, esforço e acesso** ajustáveis por conversa, valendo a partir da próxima mensagem.
- **Multi-dispositivo**: interface responsiva e instalável no celular (PWA), protegida por senha, com lista de dispositivos conectados.

> Inspirado no [t3code](https://github.com/pingdotgg/t3code): uma interface para os CLIs oficiais dos agentes, que continuam fazendo o trabalho de verdade.

## App para Mac e Windows + nuvem

```
 celular / qualquer navegador ──┐
                                ├──► sua nuvem na Cloudflare (login + endereço fixo)
 app no Mac  ───────────────────┤        os apps se conectam a ela sozinhos,
 app no Windows ────────────────┘        sem abrir portas
```

- **App desktop** (`desktop/`): `.zip` (Mac) e instalador `.exe` (Windows). Roda o servidor por dentro, fica perto do relógio, inicia com o computador e entra sem senha local. Os instaladores são gerados pelo GitHub em **Actions → "Apps desktop" → Run workflow** e ficam na página **Releases** do repositório.
- **Nuvem** (`relay/`): um Cloudflare Worker com Durable Object. Serve a interface, cuida do login e liga o navegador/celular aos seus computadores, mostrando os projetos de todos eles numa tela só.

### Atualizações automáticas

Cada mudança no código gera uma versão nova no GitHub (Actions → "Apps desktop" → Releases). O app instalado verifica ao abrir e a cada 30 minutos:

- **Pacote do app** (servidor, telas, importador): baixado e aplicado em segundos, sem reinstalar, assim que nenhum agente estiver trabalhando. Se a versão nova não iniciar, o app volta sozinho para a anterior.
- **App completo** (quando a parte Electron muda, o que é raro): baixado e reinstalado sozinho (Windows: instalador silencioso; Mac: troca o app e reabre).

A versão em uso aparece no ícone do AllMyAgents perto do relógio, que também tem "Procurar atualizações". O repositório precisa ser **público** para o app conseguir baixar as atualizações.

Para a nuvem também se atualizar sozinha, crie um token da Cloudflare (modelo "Edit Cloudflare Workers") e salve-o no GitHub em **Settings → Secrets and variables → Actions → New repository secret**, com o nome `CLOUDFLARE_API_TOKEN`.

### Publicar a sua nuvem (uma vez)

No computador, na pasta do projeto (o comando abre o navegador para você entrar na Cloudflare):

```bash
npm install
```
```bash
npm run build
```
```bash
cd relay
```
```bash
npx wrangler deploy
```

No fim aparece o endereço (ex.: `https://allmyagents.seu-usuario.workers.dev`). Abra-o, crie a senha e, no app de cada computador, vá em **Contas e configurações → Nuvem** e conecte com esse endereço e a senha. O plano gratuito da Cloudflare é suficiente para uso pessoal.

### Instalar o app sem certificado de desenvolvedor

Os instaladores não são assinados por Apple/Microsoft (isso exige contas pagas), então o sistema avisa na primeira abertura:

- **Mac:** dê dois cliques no `.zip` e arraste o AllMyAgents para Aplicativos. Na primeira vez, clique com o botão direito no app → **Abrir** → **Abrir**. Se o macOS disser que o app "está danificado", rode no Terminal `xattr -cr /Applications/AllMyAgents.app` e abra de novo. Use o `.zip` **arm64** em Macs com chip Apple (M1–M4) e **x64** em Macs Intel.
- **Windows:** se aparecer "O Windows protegeu o computador", clique em **Mais informações → Executar assim mesmo**.

O app usa os mesmos dados de `~/.allmyagents`: se você usava o `iniciar.cmd`, feche-o e apague o atalho de inicialização (Win+R → `shell:startup`) antes de abrir o app.

## Como funciona

```
 celular / notebook / tablet ──HTTPS/WebSocket──►  servidor AllMyAgents (Node)
                                                     │
                                                     ├─ claude -p --output-format stream-json …
                                                     └─ codex exec --json …
                                                          (rodando nas pastas dos seus projetos)
```

O servidor roda **na máquina onde estão os seus projetos** (seu computador, um mini-PC, uma VPS). Para cada mensagem ele executa o CLI do agente em modo não interativo, lê a saída JSON em tempo real e transmite tudo para os dispositivos conectados. As conversas continuam a sessão nativa do agente (`--resume` / `codex exec resume`), então o contexto é mantido entre mensagens.

## Requisitos

- Node.js 20 ou mais novo
- Pelo menos um dos CLIs instalado na máquina do servidor:
  ```bash
  npm install -g @anthropic-ai/claude-code
  ```
  ```bash
  npm install -g @openai/codex
  ```
- Windows, macOS ou Linux
- Git (no Windows, o [Git for Windows](https://git-scm.com/download/win), que o Claude Code também usa)

## Instalação

### Windows (PowerShell)

No PowerShell do Windows, rode **um comando por vez** (o `&&` não funciona no PowerShell 5.1):

```powershell
git clone https://github.com/ocadubarral/allmyagents.git
```
```powershell
cd allmyagents
```
```powershell
npm install
```
```powershell
npm run build
```
```powershell
npm start
```

- **Depois da primeira vez, é só dar dois cliques em `iniciar.cmd`** (na pasta `allmyagents`). Ele atualiza as dependências, compila a interface, inicia o servidor e o reinicia sozinho se ele parar. Feche a janela para encerrar. Dica: clique com o botão direito em `iniciar.cmd` → *Mostrar mais opções* → *Enviar para* → *Área de trabalho (criar atalho)*.
- Não clique dentro da janela do servidor: o Windows pausa o programa no modo "Selecionar" (se acontecer, aperte Esc).
- Se o PowerShell disser que “a execução de scripts foi desabilitada”, use `npm.cmd` no lugar de `npm` (ex.: `npm.cmd install`).
- Na primeira vez, o Firewall do Windows pergunta se o Node pode aceitar conexões. Permita em **redes privadas** para acessar pelo celular na mesma rede.
- Os comandos de login pelo terminal que a plataforma mostra já vêm no formato do PowerShell.

### Instalar como app

- **Iniciar com o Windows:** dê dois cliques em `instalar-atalhos.cmd`. Ele cria um atalho na área de trabalho e faz o servidor iniciar sozinho (minimizado) quando o Windows liga.
- **App no PC:** abra `http://localhost:4317` no Chrome ou no Edge e clique no ícone de instalar na barra de endereço (ou menu ⋮ → *Transmitir, salvar e compartilhar* → *Instalar página como app*). Ele abre em janela própria, com ícone na barra de tarefas.
- **App no celular:** abra o endereço da rede (`http://192.168.x.x:4317`). No **Android** (Chrome): menu ⋮ → *Adicionar à tela inicial*. No **iPhone** (Safari): botão Compartilhar → *Adicionar à Tela de Início*.

O app é a interface; quem executa os agentes é o servidor no seu PC, que precisa estar ligado.

### macOS / Linux

```bash
git clone https://github.com/ocadubarral/allmyagents.git
```
```bash
cd allmyagents && npm install && npm run build
```
```bash
npm start
```

### Primeiro acesso

Abra `http://localhost:4317`. No primeiro acesso você cria a senha da plataforma. O terminal também mostra os endereços na rede local (ex.: `http://192.168.0.10:4317`) para abrir no celular.

### Configuração (variáveis de ambiente)

| Variável | Padrão | Para quê |
|---|---|---|
| `PORT` | `4317` | Porta do servidor |
| `HOST` | `0.0.0.0` | Use `127.0.0.1` para aceitar só conexões locais (ex.: atrás de um túnel) |
| `ALLMYAGENTS_DATA` | `~/.allmyagents` (no Windows, `C:\Users\<você>\.allmyagents`) | Onde ficam projetos, conversas, contas e senha |
| `CLAUDE_BIN` | `claude` | Caminho do CLI do Claude Code |
| `CODEX_BIN` | `codex` | Caminho do CLI do Codex |

## Acessar de vários dispositivos

- **Mesma rede (Wi-Fi de casa/escritório)**: abra `http://IP-DO-SERVIDOR:4317` no celular.
- **De qualquer lugar (recomendado): [Tailscale](https://tailscale.com)**. Instale no servidor e no celular e acesse `http://nome-da-maquina:4317`. O tráfego fica criptografado e nada é exposto na internet.
- **Endereço público com HTTPS: Cloudflare Tunnel**:
  ```bash
  cloudflared tunnel --url http://localhost:4317
  ```
  Nesse caso, rode o servidor com `HOST=127.0.0.1`.

No celular, use “Adicionar à tela de início” para abrir como app.

Em **Contas e configurações → Dispositivos conectados** você vê cada navegador logado e pode desconectá-lo; a desconexão vale na hora, inclusive para a conexão em tempo real.

> Evite expor a porta 4317 diretamente na internet sem HTTPS: a senha e as conversas trafegariam sem criptografia.

## Importação automática dos seus projetos

A plataforma encontra sozinha os projetos e as conversas que você já tem no **Claude Code** (`~/.claude`) e no **Codex** (`~/.codex`), inclusive os criados no terminal ou na IDE, e verifica de novo a cada 20 segundos:

- cada pasta onde você usou um agente vira um **projeto**, e cada sessão vira uma **conversa**, com o histórico;
- projetos e conversas novos criados fora da plataforma aparecem sozinhos;
- enquanto você só usa a conversa fora da plataforma, o histórico dela acompanha;
- dá para **continuar qualquer conversa importada com qualquer conta conectada**: a plataforma copia a sessão para a pasta daquela conta e o agente retoma com todo o contexto;
- projetos ou conversas que você remover da plataforma não são importados de novo (dá para desfazer em *Contas e configurações → Importação automática*).

Para desativar, defina `ALLMYAGENTS_IMPORT=0`. Para importar de outras pastas, use `ALLMYAGENTS_CLAUDE_HOME` e `ALLMYAGENTS_CODEX_HOME`.

## Conectar contas

Em **Contas e configurações → Conectar conta**. Cada conta roda **isolada**: tem o próprio diretório de configuração (`CLAUDE_CONFIG_DIR` / `CODEX_HOME`) e nenhuma credencial do servidor vaza para ela.

Em nenhum dos agentes você precisa de chave de API: o login com a sua conta (assinatura) é o caminho principal.

### Claude Code

| Método | Como |
|---|---|
| **Entrar com a conta Claude (Pro/Max)** (recomendado) | Clique em “Fazer login”. A plataforma mostra um link: abra em qualquer dispositivo (até no celular), entre na sua conta e cole na plataforma o código que o site exibir. Se você estiver no próprio computador do servidor, o login pode concluir sozinho. Repita com outra conta para conectar várias assinaturas. |
| **Login da máquina** | Usa a conta em que o Claude Code já está logado no servidor (`~/.claude`). |
| **Token da assinatura** | Alternativa: token gerado com `claude setup-token`. Também usa a assinatura. |
| **Chave de API** | Só se você quiser pagar por uso (console.anthropic.com). |

### Codex

| Método | Como |
|---|---|
| **Entrar com a conta ChatGPT** (recomendado) | A plataforma mostra um link e um código: abra o link em qualquer dispositivo, entre e digite o código. |
| **Login da máquina** | Usa a conta em que o Codex já está logado no servidor (`~/.codex`). |
| **Chave de API da OpenAI** | Só se você quiser pagar por uso. |

**Trocar de conta no meio da conversa:** entre contas Claude isoladas a sessão continua (elas compartilham a pasta de sessões). Ao trocar de agente, ou para/de o “login da máquina”, uma nova sessão do agente começa, e a conversa avisa isso.

## Configurações de cada conversa

| Opção | Claude Code | Codex |
|---|---|---|
| **Modelo** | `--model` (aliases `fable`, `opus`, `sonnet`, `haiku` ou ID completo) | `-c model=…` (lista lida de `codex debug models`) |
| **Esforço** | `--effort` (low … max) | `-c model_reasoning_effort=…` (os níveis que o modelo suporta) |
| **Acesso: Somente leitura** | `--permission-mode plan` | `sandbox_mode=read-only` |
| **Acesso: Editar arquivos** | `--permission-mode acceptEdits` (comandos de terminal ficam bloqueados) | `sandbox_mode=workspace-write` |
| **Acesso: Acesso total** (padrão) | `--permission-mode bypassPermissions` | `sandbox_mode=danger-full-access` |

“Outro…” no seletor de modelo aceita qualquer ID. A última combinação usada numa conversa vira o padrão do projeto.

> O Claude Code pode recusar o modo de permissões irrestritas quando roda como **root**. Prefira rodar o servidor com um usuário comum.

## Segurança e dados

- Tudo fica em `~/.allmyagents` (ou `ALLMYAGENTS_DATA`): `state.json` (projetos, conversas, contas), `threads/*.jsonl` (histórico), `secrets.json` (tokens e chaves, permissão `600`, nunca enviados ao navegador), `auth.json` (hash scrypt da senha e sessões), `accounts/<id>/` (configuração isolada de cada conta).
- A sessão de cada dispositivo usa um cookie `HttpOnly` válido por 30 dias; o servidor guarda só o hash dele.
- Após 5 senhas erradas, o login daquele IP fica bloqueado por 1 minuto.
- Erros inesperados do servidor ficam registrados em `server.log`, na pasta de dados.
- Os agentes rodam com as permissões do usuário que iniciou o servidor. Com “Acesso total” eles podem executar qualquer comando nessa máquina.

## Desenvolvimento

```bash
npm run dev
```

Sobe o servidor (porta 4317, recarrega sozinho) e o Vite (porta 5173, com proxy para a API). Abra `http://localhost:5173`.

```bash
npm test
```

Roda os testes dos parsers e um teste ponta a ponta que sobe o servidor de verdade com CLIs falsos (`server/test/fakes/`) e percorre autenticação, contas, conversas com os dois agentes, troca de conta/agente, parar execução e falhas.

```bash
npm run typecheck
```

### Estrutura

```
shared/types.ts          tipos usados pelo servidor e pela interface
server/src/
  index.ts               API HTTP + WebSocket + arquivos da interface
  auth.ts                senha, sessões por dispositivo
  store.ts               persistência em JSON/JSONL
  accounts.ts            contas isoladas, verificação de login, login por dispositivo
  runner.ts              executa cada mensagem no CLI e transmite os eventos
  agents/claude.ts       linha de comando + parser do stream-json do Claude Code
  agents/codex.ts        linha de comando + parser do JSONL do `codex exec`
  agents/catalog.ts      CLIs instalados, modelos e níveis de esforço
web/src/                 interface React (Vite)
```

## Próximos passos possíveis

- Aprovar/negar comandos pela interface (hoje o nível de acesso é escolhido antes)
- Visualizar o diff do git e fazer commit pela plataforma
- Anexar imagens nas mensagens
- Fila de mensagens enquanto o agente trabalha
- Notificações push quando uma tarefa termina
- Outros agentes (Gemini CLI, OpenCode, …)
