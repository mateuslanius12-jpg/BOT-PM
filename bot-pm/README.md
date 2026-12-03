# 🚔 Bot de Alistamento — Polícia Militar

Node.js 22.13+ • discord.js 14 • dados guardados no Discord • Render

## Estrutura e módulos
```
index.js                      inicialização, intents, desligamento seguro
migrations/001_inicial.sql    estrutura dos dados (aplicada ao iniciar)
src/config/                   variáveis de ambiente
src/database/                 armazenamento interno e transações
src/services/backup.js        cópia dos dados no canal privado
src/commands/                 os 10 comandos slash
src/events/                   ready, registro de comandos, reconexão
src/handlers/                 roteamento, erros, anti clique duplo
src/interactions/candidate.js alistamento, presença, ausência
src/interactions/admin.js     convocação, justificativas, avaliação
src/services/enlistment.js    inscrições, duplicidade, prazo de 7 dias
src/services/convocation.js   convocar, presença, justificativa, reagendar, cancelar, faltas
src/services/evaluation.js    avaliação final (transação)
src/services/views.js         embeds, botões, modais
src/services/discordSync.js   painéis, cartões, cargos e DMs
src/services/worker.js        fila persistente, logs, recuperação
src/services/settings.js      configuração por servidor
src/services/audit.js         histórico, logs e fila
src/utils/                    datas, texto, permissões, keep-alive
tests/                        testes dos fluxos
render.yaml  package.json  .env.example  .gitignore
```
Tabelas internas: guilds, settings, candidates, enlistments, convocation_groups, convocations, attendances, justifications, evaluation_drafts, evaluations, history, logs, jobs.

## 1. Criar o bot (Discord Developer Portal)
1. https://discord.com/developers/applications → **New Application**.
2. **General Information** → copie o *Application ID* (`CLIENT_ID`).
3. **Bot** → *Reset Token* → copie (`DISCORD_TOKEN`).
4. **Bot** → ative **Server Members Intent** (obrigatório).
5. **OAuth2 → URL Generator**: scopes `bot` e `applications.commands`; permissões *View Channels, Send Messages, Embed Links, Attach Files, Read Message History, Manage Roles*. Abra a URL e adicione ao servidor.
6. Em **Configurações do servidor → Cargos**, arraste o cargo do bot para **acima** de Candidato, Recruta, Civil e Reprovado.
7. Para usar em **vários servidores**, abra a mesma URL de convite em cada um e, em cada servidor, rode `/configurar canais`, `/configurar cargos` e `/alistamento`. Cada um tem configuração, candidatos e turmas separados. Para outras pessoas convidarem o bot, deixe **Public Bot** ativado. Um único `DATA_CHANNEL_ID` (no seu servidor principal) guarda os dados de todos; não remova o bot desse servidor. Os comandos são globais.

## 2. Canal de dados (não precisa de banco)
1. Crie um canal de texto, por exemplo `dados-bot`, **privado** (@everyone sem *Ver canal*).
2. Dê ao bot: *Ver canal, Enviar mensagens, Anexar arquivos, Ler histórico*.
3. Clique com o direito → *Copiar ID* → coloque em `DATA_CHANNEL_ID`.

O bot anexa ali o arquivo `pm-dados.db.gz` alguns segundos após cada mudança, mantém as 5 últimas cópias e restaura a mais recente ao ligar.
- Não apague essas mensagens, não converse nesse canal e não dê acesso a quem não for de confiança: o arquivo contém os dados dos candidatos.
- Se o bot cair de forma brusca, podem se perder as mudanças dos últimos segundos.
- Durante um deploy, evite usar o bot até ele voltar.
- Para zerar tudo, apague as mensagens de backup com o bot desligado.
- Use apenas **uma** instância do bot (não rode no computador e no Render ao mesmo tempo).

## 3. Rodar no computador
```
npm install
cp .env.example .env     # preencha
npm start
```

## 4. Variáveis de ambiente
| Variável | Valor |
|---|---|
| DISCORD_TOKEN | token do bot (segredo) |
| CLIENT_ID | Application ID |
| DATA_CHANNEL_ID | ID do canal privado de dados |
| TIMEZONE | `America/Sao_Paulo` |
| KEEP_ALIVE_URL | opcional; no Render é detectada sozinha |

## 5. Enviar ao GitHub
Crie um repositório **privado** vazio e, na pasta do projeto:
```
git init
git add .
git commit -m "Bot de alistamento PM"
git branch -M main
git remote add origin https://github.com/SEU_USUARIO/SEU_REPOSITORIO.git
git push -u origin main
```
Pelo site: *Add file → Upload files* e arraste o conteúdo da pasta (mantendo as subpastas). **Nunca envie o `.env`.**

**Atualizar:** `git add .` → `git commit -m "descrição"` → `git push`. O Render faz o novo deploy sozinho.

## 6. Deploy no Render
1. New → **Web Service** → conecte o repositório (ou New → Blueprint, usando `render.yaml`).
2. Runtime Node • Build: `npm install --omit=dev` • Start: `npm start` • Health Check: `/health`.
3. Em **Environment**, cadastre as variáveis.
4. Confira nos logs: `conectado como...` e `10 comandos registrados`.

### Manter acordado
O plano gratuito dorme após 15 minutos sem tráfego recebido. O bot abre `/health` e chama a própria URL pública a cada 5 minutos. Como garantia, crie no UptimeRobot (ou similar) um monitor HTTP para `https://SEU-APP.onrender.com/health` a cada 5 minutos: o auto-ping não consegue acordar um serviço que já dormiu ou caiu.

Limites: 750 horas gratuitas por mês **por workspace** (um serviço 24h usa até 744). Dois serviços gratuitos ligados o mês todo estouram o limite. O Render também pode reiniciar o serviço; os dados voltam do canal de dados. Para disponibilidade garantida, use plano pago.

## 7. Configurar (no Discord)
Crie os canais (os de candidatos, resultados e logs devem ser **privados da administração**; o bot precisa de acesso).
```
/configurar canais alistamento: candidatos: convocacoes: resultados: logs:
/configurar cargos candidato: recruta: civil: reprovado: administrativo: avaliador:
/configurar regras ausencia:  tolerancia_horas:
/configurar ver
/alistamento
```
Nos campos de cargo e canal você pode selecionar ou colar o ID. `reprovado` é opcional (padrão: Civil).

- **Canal de candidatos:** cartões individuais e justificativas.
- **Canal de convocações:** painéis coletivos. Quem não for avaliador vê o botão, mas não consegue usá-lo.

## Permissões
| Ação | Quem |
|---|---|
| /configurar | permissão Administrador |
| /alistamento | Administrador ou cargo administrativo |
| convocar, reenviar, reagendar, cancelar | cargo administrativo |
| aceitar justificativa, /candidatos, /historico, /justificativas | administrativo ou avaliador |
| recusar justificativa, finalizar avaliação | **somente** cargo avaliador |

Os comandos aparecem para todos, mas são recusados sem o cargo.

## Regras
- Processo ativo: inscrito, convocado, presença confirmada ou aguardando análise.
- Justificativa com menos de 24h é aceita para análise, marcada como **fora do prazo**.
- Justificativa aceita: encerra o processo, sem reprovação; o candidato se alista de novo.
- Reprovação (avaliação, recusa ou falta): bloqueio de 7 × 24h.
- Ausência sem aviso: `manual` (padrão) o avaliador decide; `reprovar` reprova automaticamente quem recebeu a DM e não respondeu. Quem confirmou e faltou é marcado na avaliação.
- Retirar da avaliação ou cancelar: o alistamento volta para a fila.
- Reagendar exige nova confirmação.
- Com justificativa pendente, o avaliador precisa analisá-la ou retirar o candidato.

## 8. Roteiro de teste no Discord
Use uma segunda conta como candidato, com DMs do servidor abertas.
1. **ALISTAR-SE** → protocolo e cartão no canal de candidatos. Clique de novo: deve bloquear.
2. **CONVOCAR CANDIDATO** com data futura → chega a DM.
3. **MARCAR PRESENÇA** → cargo Candidato e painel coletivo. Clique de novo: bloqueia.
4. Com outra conta e a mesma data/hora/local → o **mesmo** painel é editado.
5. **NÃO CONSEGUIREI IR** → aceite uma; recuse outra (veja cargo, DM e bloqueio de 7 dias).
6. `/reagendar` e `/cancelarconvocacao` (por candidato ou turma).
7. **FINALIZAR AVALIAÇÃO** → resultados → resumo → confirmar. Confira cargos, DMs e canal de resultados.
8. Reinicie o bot e clique em botões antigos.
9. Feche as DMs e convoque: o cartão avisa; reabra e use **REENVIAR CONVOCAÇÃO**.

## Testes automáticos
`npm test` — usa o armazenamento real e o **discord.js simulado** (`tests/stubs`), portanto não substitui o roteiro acima.

## Problemas comuns
- `Used disallowed intents`: ative o Server Members Intent.
- Cargo não aplicado: hierarquia ou *Gerenciar Cargos*; veja o canal de logs. A fila tenta 6 vezes com intervalos crescentes (cerca de 16 minutos).
- Comandos não aparecem: confira `CLIENT_ID` e o scope `applications.commands`.
