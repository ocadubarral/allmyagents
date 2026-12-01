# Instruções para o Claude neste repositório

## Histórico de conversas — obrigatório

- Antes de começar, **leia `historicoclaude.md`** para ter o contexto do que já foi pedido, decidido e feito.
- **A cada pedido do usuário e a cada mudança feita**, atualize `historicoclaude.md`:
  - acrescente um item na "Linha do tempo" (o pedido, a decisão do usuário, o que foi feito);
  - atualize "Estado atual" (versão publicada, pendências);
  - inclua o arquivo no mesmo commit da mudança.
- O repositório é **público**: nunca escreva no histórico dados pessoais, e-mails, nomes de contas, tokens, senhas ou caminhos do computador do usuário.

## Sobre o projeto

- Leia o `README.md` para a arquitetura (server/, web/, desktop/, relay/, shared/).
- Testes: `npm test` e `npm run typecheck`; nuvem: `npm run test:relay`.
- Cada push em `server/`, `web/`, `shared/`, `desktop/` ou `relay/` publica uma versão nova (o app instalado se atualiza sozinho), então só envie código testado.
- Responda ao usuário em português, de forma simples e direta.
