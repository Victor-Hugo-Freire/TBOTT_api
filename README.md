# TBOTT API

Backend do **The Binding of Tung Tung (TBOTT)**, jogo web roguelike inspirado em _The Binding of Isaac_. A API entrega o catálogo de personagens, o catálogo do jogo (itens, inimigos e chefes) e o ranking, e guarda perfis e partidas. O front-end fica no [TBOTT_web](https://github.com/Victor-Hugo-Freire/TBOTT_web).

O **Supabase** hospeda o PostgreSQL, que a API acessa diretamente com `pg` e `DATABASE_URL`, e cuida da autenticação (cadastro, senha, confirmação de e-mail e sessões). A sessão do jogador fica em cookies `httpOnly`, gravados pela API.

**Tecnologias:** Node.js, Express 5, pg, Supabase JS (Auth), cors, cookie, ws, zod, dotenv, Swagger, node:test, PGlite (testes) e npm.

## Estrutura

```
db/migrations/   alterações do banco, em ordem (0001, 0002, ...)
db/seeds/        dados iniciais (personagens, itens, inimigos e chefes)
scripts/         comandos de banco: migração, seed e contas de teste
src/config/      variáveis de ambiente, conexão com o PostgreSQL e cliente do Supabase
src/routes/      declaração das rotas
src/middleware/  login obrigatório (requireAuth) e proteção contra CSRF (checkOrigin)
src/controller/  recebe a requisição e monta a resposta
src/service/     regras de negócio e validação
src/repository/  consultas SQL
src/realtime/    co-op online: WebSocket, hub de sockets e formato das mensagens
src/utils/       erro padrão da API (AppError) e cookies de sessão
src/docs/        catálogo de rotas e Swagger
tests/           testes automatizados
```

## Configuração

Requer Node.js 20 ou superior (testado com o 24).

```powershell
cd TBOTT_api
npm install
Copy-Item .env.example .env
```

O arquivo `.env` contém as configurações necessárias para conectar a API ao banco de dados e deve ficar apenas com os integrantes da equipe, sem ser enviado ao GitHub. O `.env.example` serve como modelo para configurar essas variáveis. As credenciais secretas devem ficar apenas na API, nunca no front-end.

Para o login pelo navegador, duas variáveis importam (veja [Login, sessão e logout](#login-sessão-e-logout)):

- `FRONTEND_ORIGINS`: endereços do TBOTT_web, separados por vírgula. Em desenvolvimento, o padrão é `http://localhost:5173`. Em produção não há padrão: sem ela, nenhum navegador consegue usar a API.
- `NODE_ENV=production` liga o atributo `Secure` dos cookies, que passam a trafegar só por HTTPS.

## Banco de dados

```powershell
npm run db:migrate   # aplica só as migrações pendentes
npm run db:seed      # cadastra/atualiza personagens, itens, inimigos e chefes sem duplicar
```

Os dois comandos podem ser executados de novo com segurança. Para mudar o banco, crie o próximo arquivo numerado em `db/migrations/`. Nunca edite uma migração já aplicada.

| Tabela              | Conteúdo                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `profiles`          | Perfil do jogador ligado a `auth.users`. O `username` é único sem diferenciar maiúsculas, e o perfil é criado por um gatilho no cadastro. |
| `characters`        | Catálogo fixo: `id` estável, nome, descrição, `sprite_path` (foto da seleção), `display_order` e `starts_unlocked` (já começa liberado). |
| `character_unlocks` | Personagens que cada jogador já liberou (uma linha por jogador e personagem). Só a API grava; a liberação é permanente.                   |
| `items`             | Itens: nome, descrição, `type`, `rarity`, `effect` (JSON com os números), `room_types`, `price` e os caminhos da folha e do ícone.        |
| `enemies`           | Inimigos: vida, dano, velocidade, `behavior`, `min_floor` e os caminhos das duas camadas do sprite (pernas e tronco).                     |
| `bosses`            | Chefes: vida, dano de contato, `attacks` (lista em JSON), `min_floor`, `max_floor` e os caminhos das duas camadas do sprite.              |
| `game_runs`         | Partidas: jogador, personagem, `status` (`in_progress`, `victory` ou `defeat`) e `duration_ms`.                                           |
| `player_progress`   | Run salva do jogador (botão "Continue"): uma linha por jogador, com o estado do jogo em JSON livre (`payload`).                           |
| `schema_migrations` | Migrações já aplicadas. Só o dono (`postgres`) tem acesso.                                                                                |

**Segurança.** O RLS está ativo em todas as tabelas:

- o catálogo de personagens é público;
- itens, inimigos e chefes são lidos só por jogador logado, e ninguém os altera;
- o jogador lê e altera só os próprios dados;
- runs, progresso e desbloqueios só são gravados pela API.

A API conecta como `postgres`, que **ignora o RLS**. Por isso, as rotas precisam usar sempre o usuário da sessão e validar os dados recebidos.

**Personagens.** São três: Tung Tung Sahur (já começa liberado), Tung Tung Sabor (liberado ao pegar o Elixir Elétrico) e Tung Tung God (liberado ao vencer o jogo com o Sahur). `starts_unlocked` diz quem já começa liberado. Os atributos (dano, velocidade, vida...) **não ficam no banco**: ficam só no TBOTT_web (`src/data/characterStats.js`), junto das regras do jogo.

**Sprites.** O banco guarda só o caminho do arquivo, em texto (ex.: `/sprites/enemies/moka-scudiera/moka-scudiera-pernas.png`). Os arquivos e os dados de animação ficam no TBOTT_web, ligados pelo mesmo `id`.

### Catálogo do jogo (itens, inimigos e chefes)

Os dados ficam nos seeds `db/seeds/0002_items.sql`, `0003_enemies.sql` e `0004_bosses.sql`, que são a fonte oficial. O `id` é o mesmo das pastas de sprites do TBOTT_web.

Unidades:

- **vida (`health`):** pontos. O valor de referência deste catálogo é o golpe básico do bastão tirar 3, então vida 9 são 3 golpes. A vida é a do andar 1: o TBOTT_web soma a escala por andar (inimigos comuns e chefes);
- **dano (`damage`):** meios corações, como no TBOTT_web (1 = meio coração, 2 = um coração; o Tung Tung tem 6);
- **velocidade (`speed`):** unidades da sala por segundo, como no TBOTT_web (o Tung Tung anda a 330).

Como mudar, sempre terminando com `npm run db:seed`:

- **Rebalancear:** troque o número no seed. Num banco que já está em uso, crie também uma migração nova com o mesmo número (como a `0008_rebalance_catalog.sql`) e um teste que confira que os dois batem (`tests/rebalance-migration.test.js`).
- **Item novo:** acrescente uma linha em `0002_items.sql` (os sprites entram no TBOTT_web).
- **Trocar uma imagem:** um arquivo novo com o mesmo nome não muda nada aqui; com outro nome ou pasta, troque o caminho no seed.
- **Comportamento ou tipo de sala novo:** são texto livre, sem migração. O TBOTT_web precisa ter o código correspondente.
- **Coluna nova:** crie a próxima migração (`alter table ... add column`) e atualize o seed e o `gameCatalogService.js`.

Os testes conferem as quantidades (60 itens, 10 inimigos e 8 chefes) e alguns valores: ao mudar o seed, atualize também `tests/database.test.js` e `tests/game-catalog.http.test.js`.

Os números atuais são os da revisão de balanceamento de 2026-12-01 (migração 0008; o motivo de cada número está em `TBOTT_web/docs/revisao-balanceamento.md`). Para aplicar num banco já existente: `npm run db:migrate` (e depois `npm run db:seed`, que grava os mesmos números). Garfo e grão de café não estão no banco: são contados no progresso da run.

## Endpoints

| Rota                                     | Descrição                                                   | Exige login |
| ---------------------------------------- | ----------------------------------------------------------- | ----------- |
| `POST /api/auth/register`                | Cadastro de jogador (Supabase Auth + perfil)                | Não         |
| `POST /api/auth/login`                   | Login com e-mail e senha; grava os cookies de sessão        | Não         |
| `GET /api/auth/me`                       | Jogador logado (card de usuário do front-end)               | Sim         |
| `POST /api/auth/logout`                  | Encerra a sessão atual e apaga os cookies                   | Não         |
| `GET /api/characters`                    | Personagens ordenados por `display_order`                   | Não         |
| `GET /api/unlocks`                       | Personagens que o jogador já liberou                        | Sim         |
| `POST /api/unlocks`                      | Libera um personagem para o jogador (sem duplicar)          | Sim         |
| `GET /api/catalog`                       | Itens, inimigos e chefes do jogo, tudo de uma vez           | Sim         |
| `GET /api/ranking?limit=50&offset=0`     | Melhor vitória de cada jogador, do menor para o maior tempo | Sim         |
| `POST /api/runs`                         | Registra o resultado de uma partida do jogador logado       | Sim         |
| `POST /api/coop/rooms`                   | Cria uma sala do co-op online e devolve a chave             | Sim         |
| `POST /api/coop/rooms/join`              | Entra numa sala com a chave                                 | Sim         |
| `GET /api/coop/socket?code=<chave>`      | WebSocket da sala (veja "Co-op online")                     | Sim         |
| `PUT /api/progress`                      | Salva a run atual do jogador (substitui a anterior)         | Sim         |
| `GET /api/progress`                      | Run salva do jogador (`exists` e `progress`)                | Sim         |
| `GET /api/progress/exists`               | Só informa se há run salva (habilita o "Continue")          | Sim         |
| `GET /health` e `GET /api/system/status` | Situação da API e do banco                                  | Não         |
| `/api` e `/api-docs`                     | Documentação e Swagger                                      | Não         |

No ranking, `limit` vai de 1 a 100 e `offset` começa em 0. O tempo vem em milissegundos (`durationMs`). Desempate: quem terminou primeiro. Parâmetros inválidos retornam 400, e banco indisponível retorna 503.

`GET /api/catalog` responde `{ "items": [...], "enemies": [...], "bosses": [...] }`, com os campos em camelCase (`roomTypes`, `minFloor`, `spriteLegsPath`). O jogo chama uma vez no começo da partida, com `credentials: 'include'`, e guarda o resultado na memória. Erros: 401 e 503 (`CATALOG_QUERY_FAILED`). O formato completo, com exemplo, está no Swagger.

`POST /api/runs` recebe `{ "characterId": "tung-tung-sahur", "durationMs": 650000, "status": "victory" }` (`status`: `victory` ou `defeat`; tempo de 1 ms a 24 h). O jogador é sempre o da sessão: um `userId` no corpo é ignorado. Só `victory` entra no ranking. Responde `201 { run }`; erros: 400 (`INVALID_RUN_DATA`), 401, 403, 422 (`CHARACTER_NOT_FOUND`) e 503. Registrar a run também apaga o progresso salvo do jogador, e o "Continue" desliga.

`GET /api/characters` responde a lista com `id`, `name`, `description`, `spritePath`, `displayOrder` e `startsUnlocked`. Um personagem está **bloqueado** para o jogador quando `startsUnlocked` é falso e o id dele não está em `GET /api/unlocks`.

`GET /api/unlocks` responde `200 { "unlocks": [{ "characterId": "tung-tung-sabor", "unlockedAt": "..." }] }`, do mais antigo para o mais novo. `POST /api/unlocks` recebe `{ "characterId": "tung-tung-sabor" }`: responde `201 { unlock, created: true }` ao liberar e `200 { unlock, created: false }` se o personagem já estava liberado (não duplica). O jogador é sempre o da sessão: um `userId` no corpo é ignorado. Erros: 400 (`INVALID_UNLOCK_DATA`), 401, 403, 422 (`CHARACTER_NOT_FOUND`) e 503. **Limitação:** como em `POST /api/runs`, a API não tem como conferir se o jogador pegou o Elixir ou venceu o jogo de verdade; ela confia no jogo.

`PUT /api/progress` recebe o estado da run como um objeto JSON livre (ex.: `{ "andar": 1, "sala": "inicial", "graos": 4, "garfos": 1, "itens": ["cafe-duplo"] }`) e responde `200 { exists, progress }`. O jogo chama ao começar uma run (substitui a anterior, depois do aviso na tela) e ao salvar durante a run. O jogador é sempre o da sessão: um `userId` no corpo é ignorado. Erros: 400 (`INVALID_PROGRESS_DATA` ou `INVALID_JSON`), 401, 403 e 503. `GET /api/progress` responde `{ "exists": false, "progress": null }` quando não há run salva.

## Cadastro de jogador

`POST /api/auth/register` recebe `{ "username", "email", "password" }` e usa `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY`.

1. Valida os dados: nome com a mesma regra do banco; senha de 8 a 72 caracteres, sem ser só espaços.
2. Recusa um nome já usado (sem diferenciar maiúsculas) **antes** de criar a conta.
3. Cria a conta com `supabase.auth.signUp`. O gatilho `on_auth_user_created` cria o perfil na mesma transação, com o mesmo id.
4. Responde `201`:

```json
{
  "status": "pending_email_confirmation",
  "requiresEmailConfirmation": true,
  "usernameChanged": false,
  "user": { "id": "0b7f6c1e-...", "email": "jogador.teste@example.com" },
  "profile": { "id": "0b7f6c1e-...", "username": "jogador_123" }
}
```

- `status` é `registered` quando a confirmação de e-mail está desligada. A API nunca devolve tokens.
- `usernameChanged: true` significa que o nome pedido não foi mantido: outro cadastro ocupou o nome no mesmo instante e o banco gravou `jogador_<hex>`, ou o e-mail já tinha um cadastro pendente com outro nome. Mostre sempre `profile.username`.

**Erros** vêm como `{ "error": "mensagem", "code": "CODIGO", "details": [...] }`. O campo `error` tem o mesmo papel que nas outras rotas; `code` e `details` são extras do cadastro. Em erros 5xx a mensagem é sempre genérica e o detalhe fica só no log. A lista de códigos está no Swagger.

**E-mail repetido.** Com "Confirm email" ligado, o Supabase não avisa que o e-mail já existe: devolve um usuário falso (`identities: []`), para esconder quem tem conta. Por decisão do projeto, a API reconhece esse caso e responde `409 AUTH_USER_ALREADY_EXISTS`, igual a quando a confirmação está desligada. A consequência é que o endpoint revela se um e-mail tem conta.

**Configuração no painel do Supabase (Authentication):**

- _Confirm email_: ligado no projeto da equipe. Num projeto de testes pode ser desligado.
- _URL Configuration → Site URL_: para onde o link de confirmação leva. Use o endereço do TBOTT_web (em desenvolvimento, `http://localhost:5173`). O front ainda não tem tela de retorno, mas a conta é confirmada ao abrir o link, antes do redirecionamento.
- O SMTP padrão só envia e-mails para membros da organização do Supabase e tem um limite baixo por hora. Para outros endereços, configure um SMTP próprio. Domínios de exemplo, como `example.com`, são recusados.
- **Limite de e-mails:** com a confirmação ligada, cada cadastro novo envia um e-mail. O SMTP padrão permite poucos e-mails por hora para o projeto inteiro (o número fica em _Authentication → Rate Limits_), e o mesmo endereço só pode receber outro e-mail depois de 60 segundos. Ao passar do limite, a API responde `429 AUTH_RATE_LIMITED`. Nos testes manuais, deixe a confirmação desligada e ligue só para testar o e-mail de confirmação.

## Login, sessão e logout

O login é **só por e-mail e senha**, o fluxo nativo do Supabase Auth (`signInWithPassword`). Entrar pelo nome de usuário exigiria buscar o e-mail de outra pessoa a partir de um nome público, o que facilita descobrir contas. O protótipo também não pede isso.

1. `POST /api/auth/login` recebe `{ "email", "password" }`. O e-mail passa pela mesma normalização do cadastro (sem espaços nas pontas e em minúsculas); a senha vai como foi digitada.
2. Se o Supabase aceitar, a API confere se o perfil existe e grava a sessão em dois cookies `httpOnly`. A resposta traz só `{ "user": { "id", "email" }, "profile": { "id", "username" } }`. Os tokens nunca aparecem no JSON nem nos logs.
3. Depois disso, o navegador envia os cookies sozinho para as rotas `/api`. `GET /api/auth/me` devolve o mesmo `{ user, profile }` e é a rota do card de usuário.
4. `POST /api/auth/logout` encerra a sessão e apaga os cookies.

**Erros do login:** `400 INVALID_LOGIN_DATA` (com `details` por campo), `401 INVALID_CREDENTIALS` (a mesma resposta para senha errada e e-mail sem conta, para não revelar quem tem cadastro), `403 EMAIL_NOT_CONFIRMED` (o Supabase só informa isso depois de conferir a senha), `429 AUTH_RATE_LIMITED` e `503 SUPABASE_UNAVAILABLE`. A lista completa, com exemplos, está no Swagger.

### Cookies

| Cookie                | Conteúdo                                                          | Validade                                    |
| --------------------- | ----------------------------------------------------------------- | ------------------------------------------- |
| `tbott_access_token`  | JWT do Supabase: prova quem é o jogador                           | `expires_in` do Supabase (1 hora no padrão) |
| `tbott_refresh_token` | Troca-se por um par novo quando o access token vence (vale 1 vez) | 30 dias; o prazo recomeça a cada renovação  |

Atributos dos dois cookies:

- `HttpOnly`: o JavaScript da página não consegue lê-los (`document.cookie` não os mostra). Assim, um script malicioso injetado na página (XSS) não rouba os tokens.
- `Secure`: só com `NODE_ENV=production`. Em desenvolvimento a API usa `http://localhost`, e alguns navegadores recusam cookies `Secure` sem HTTPS.
- `SameSite=Lax`: o navegador não envia os cookies em requisições que outro site dispara por baixo dos panos (formulários, `fetch`). Configurável em `SESSION_COOKIE_SAMESITE`.
- `Path=/api`: os cookies só vão para as rotas da API. Não há `Domain`: o cookie fica preso ao endereço da API.

O Supabase não dá prazo ao refresh token; ele vale até ser usado ou a sessão acabar. Os 30 dias são o tempo que o navegador guarda o cookie: depois de 30 dias sem abrir o jogo, é preciso entrar de novo.

**Por que `SameSite=Lax` funciona em desenvolvimento:** `http://localhost:5173` e `http://localhost:8000` são origens diferentes (por isso o CORS), mas o mesmo **site**, porque a porta não conta para o `SameSite`. Abra o front-end por `localhost`, não por `127.0.0.1`: para o navegador, são sites diferentes. **Em produção**, publique o front-end e a API no mesmo site (por exemplo, `tbott.com.br` e `api.tbott.com.br`, ou a API em `/api` do mesmo domínio). Se ficarem em sites diferentes (domínios gratuitos como `*.vercel.app` contam como sites diferentes entre si), use `SESSION_COOKIE_SAMESITE=none`, que exige HTTPS. Navegadores que bloqueiam cookies de terceiros, como o Safari, podem recusar mesmo assim.

### Renovação da sessão

Em cada rota protegida, o middleware `requireAuth`:

1. lê os cookies; sem nenhum, responde `401 AUTH_SESSION_MISSING`;
2. confere o access token no Supabase Auth com `getUser`, que verifica assinatura, validade e se a sessão ainda existe. Por isso um logout vale na hora. Só decodificar o JWT na API não detectaria o logout;
3. se o access token venceu (ou o cookie dele já expirou), troca o refresh token por um par novo (`refreshSession`) e grava os cookies novos **na mesma resposta**;
4. se o Supabase recusar a sessão (token inválido, encerrado ou já usado), responde `401 AUTH_SESSION_EXPIRED` e apaga os cookies. Se o Supabase estiver fora do ar, responde `503` e **mantém** os cookies, porque a sessão pode continuar válida;
5. coloca o jogador em `req.user = { id, email }` para o controller.

Cada requisição usa um cliente do Supabase **próprio**. O cliente da biblioteca guarda a sessão dentro dele e junta renovações simultâneas sem olhar de quem é o token: um cliente único para a API inteira poderia entregar a sessão de um jogador a outro. Quando duas requisições do **mesmo** jogador chegam juntas com o token vencido, a API faz uma única renovação e entrega a mesma sessão para as duas, porque cada refresh token só pode ser trocado uma vez.

Respostas com dados do jogador ou com cookies de sessão levam `Cache-Control: private, no-store`, para nenhum cache (CDN ou proxy) entregar a sessão de um jogador a outro.

### Logout

Encerra no Supabase **só a sessão atual** (`scope: "local"`): o jogador continua logado em outros aparelhos. Se o access token já venceu, a API usa o refresh token só para conseguir encerrar a sessão; sem isso, o refresh token continuaria valendo no Supabase. A resposta é sempre `200 { "status": "logged_out" }` com os cookies apagados, também sem cookies ou com a sessão já vencida. Se o Supabase estiver fora do ar, os cookies são apagados mesmo assim e a falha fica no log.

### CORS e CSRF

- **CORS:** só as origens de `FRONTEND_ORIGINS` recebem `Access-Control-Allow-Origin` (sempre o endereço exato, nunca `*`) e `Access-Control-Allow-Credentials: true`. As consultas prévias do navegador (preflight, `OPTIONS`) são respondidas pela biblioteca `cors`.
- **CSRF:** o navegador envia os cookies sozinho, mesmo quando é outro site que dispara a requisição. O CORS só impede o outro site de **ler** a resposta; um formulário HTML, por exemplo, chega à API sem pedir permissão. Por isso, em `POST`, `PUT`, `PATCH` e `DELETE`, o middleware `checkOrigin` confere o cabeçalho `Origin` (que a página não consegue falsificar) e aceita só: o TBOTT_web, páginas da própria API (o Swagger) e requisições sem `Origin`, que não vêm de navegador (curl, PowerShell, Postman). O resto recebe `403 ORIGIN_NOT_ALLOWED`. O `SameSite=Lax` é uma segunda barreira.

### Como o front-end usa a sessão

Toda chamada que precisa da sessão (login, `me`, logout e as rotas protegidas) deve usar `credentials: 'include'`. Sem isso, o navegador não grava nem envia os cookies entre `localhost:5173` e `localhost:8000`:

```js
await fetch(`${API_URL}/api/auth/login`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, password })
});
```

No TBOTT_web, basta acrescentar `credentials: 'include'` ao `fetch` de `src/services/api.js`. O front-end não guarda token nenhum (nada de `localStorage`): para saber se o jogador está logado, chame `GET /api/auth/me`. Qualquer `401` significa "deslogado".

### Rotas que exigem login

Passe o middleware no registro da rota. O controller recebe o jogador em `req.user`, já conferido no Supabase:

```js
registerRoute({
  app,
  method: 'POST',
  path: '/api/runs',
  auth: 'Sessão (cookies)',
  middlewares: [requireAuth],
  handler: createRunController // usa req.user.id, que é o mesmo id de public.profiles
});
```

Rotas públicas, como os personagens, continuam sem o middleware. O ranking, o catálogo do jogo e os desbloqueios também exigem login: sem sessão, a resposta é `401 AUTH_SESSION_MISSING`.

### Limitações conhecidas

- O `getUser` faz uma chamada ao Supabase Auth em cada requisição protegida. A alternativa mais rápida, `getClaims` (verificação local do JWT), não percebe um logout antes de o token vencer.
- Depois do logout, o access token continua aceito até vencer por quem confere só a assinatura (como a Data API do Supabase). A API não aceita, porque usa `getUser`.
- Se o Supabase estiver fora do ar durante uma renovação, a biblioteca tenta de novo por até cerca de 30 segundos antes de a API responder `503`.
- A renovação única para requisições simultâneas vale dentro de um processo da API. Com várias instâncias, o Supabase tolera o reenvio do refresh token anterior (devolve o token ativo), conforme a documentação de sessões.

## Co-op online

Modo para 2 jogadores. Um cria a sala e recebe uma **chave** de 6 caracteres (`K7QM4P`), passa a chave ao outro por fora do jogo, e o outro entra com ela. Na sala os dois escolhem o personagem, e o host começa a partida. O plano completo está em `docs/coop-online.md` do TBOTT_web.

**Como funciona:** o jogo roda no navegador do **host** (a mesma simulação do modo solo). A API só cuida das **salas** e **repassa mensagens**: o host manda o estado da run 30 vezes por segundo e o convidado manda as teclas. Se um jogador sair, o outro continua a run sozinho. **Nada do online é salvo:** partida online não grava progresso (`/api/progress`), não envia resultado (`POST /api/runs`, que também apagaria o "Continue" do solo) e não entra no ranking.

**Salas:** ficam só na **memória** da API (sem tabela nem migração) e somem se a API reiniciar. Rode **uma instância só** da API e como processo Node contínuo (`npm start`): hospedagem "serverless" não aceita WebSocket.

### Rotas REST

Exigem login (cookies) e a origem do front (`checkOrigin`). Erros no formato `{ error, code, details? }`.

| Rota                         | Corpo           | Sucesso                                                                     | Erros                                                                                                                                                       |
| ---------------------------- | --------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/coop/rooms`       | nenhum          | `201 { room: { code, state: "waiting", maxPlayers: 2, slot: 0, expiresAt } }` | 401, 403, `409 COOP_ALREADY_PLAYING`, `503 COOP_UNAVAILABLE`                                                                                                |
| `POST /api/coop/rooms/join`  | `{ "code" }`    | `200 { room: { code, state: "choosing", maxPlayers: 2, slot: 1, expiresAt } }` | `400 INVALID_COOP_CODE`, `404 COOP_ROOM_NOT_FOUND`, `409 COOP_ROOM_FULL`, `409 COOP_ROOM_STARTED`, `409 COOP_ALREADY_MEMBER`, `409 COOP_ALREADY_PLAYING`, `429 COOP_TOO_MANY_ATTEMPTS` (com `Retry-After`), 401, 403 |

- **Chave:** alfabeto `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (sem I, O, 0 e 1). Na entrada aceita minúsculas, espaços e hífens.
- **Validade:** sala esperando ou escolhendo expira em 15 min sem atividade; partida sem mensagem do host por 2 min é encerrada. Quem entra pelo REST e não abre o socket em 30 s sai da sala. A chave de uma partida em andamento não aceita ninguém.
- **Chute de chave:** 10 chaves erradas (inexistente, sala cheia ou já começada) em 10 min bloqueiam o jogador (429). "Não existe", "expirou" e "fechou" dão o mesmo erro `COOP_ROOM_NOT_FOUND`.
- Máximo de 200 salas abertas. Cada jogador fica em uma sala por vez: criar uma sala nova fecha a sala em que ele esperava.

### WebSocket `GET /api/coop/socket?code=<chave>`

O pedido de upgrade **não passa** pelo `cors` nem pelo `checkOrigin`: as conferências são do próprio `src/realtime/coopSocket.js`, todas antes de aceitar a conexão.

| Status | Motivo                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------ |
| `404`  | outro caminho                                                                                                      |
| `403`  | `Origin` ausente ou fora de `FRONTEND_ORIGINS` (proteção contra *Cross-Site WebSocket Hijacking*)                  |
| `400`  | chave mal formada                                                                                                  |
| `401`  | sem cookie de sessão, ou access token inválido ou vencido. A sessão **não é renovada** no upgrade                  |

Por isso o front chama `GET /api/auth/me` (que renova a sessão) logo antes de abrir o socket. Depois do upgrade, quem não é da sala recebe `error` e a conexão fecha com **4404**; quem saiu de uma partida e tenta voltar, com **4409**.

Códigos de fechamento: `4000` sala encerrada (veja `room:closed`), `4001` substituída por outra conexão do mesmo jogador, `4404` não é da sala, `4409` já saiu da partida, `4429` mensagens demais (limite de 60 por segundo), `1009` mensagem acima de 64 KB, `1003` mensagem binária.

**Heartbeat:** o servidor manda um ping a cada **5 s**; sem resposta por **10 s**, a conexão cai e o jogador conta como saído. O navegador responde ao ping sozinho.

Todas as mensagens são JSON com o campo `t`. O servidor **nunca** aceita id de jogador no corpo: ele sabe quem é pela sessão e acrescenta o `slot` ao repassar.

| `t`                | Quem envia            | Campos                                                                                       |
| ------------------ | --------------------- | -------------------------------------------------------------------------------------------- |
| `lobby:pick`       | qualquer jogador      | `characterId` (conferido no banco: o personagem precisa estar liberado)                      |
| `lobby:start`      | host                  | nenhum (exige os dois conectados e com personagem)                                           |
| `game:init`        | host                  | `fixed`, `floor`, `state` (textos), `elapsedMs`                                              |
| `game:state`       | host                  | `tick`, `elapsedMs`, `state`, `floor?`, `fixed?`, `ack?` (último `seq` de `game:input` recebido), `events?` |
| `game:input`       | convidado             | `seq`, `movement { x, y }` (-1 a 1), `attackDirection` (`up`, `down`, `left`, `right`, `null`) |
| `game:end`         | host                  | `result` (`victory` ou `defeat`), `elapsedMs`                                                |
| `room:leave`       | qualquer jogador      | nenhum                                                                                       |
| `room:update`      | servidor → todos      | `room { code, state, maxPlayers, hostSlot, you { slot, isHost }, members [{ slot, username, characterId, isHost, connected }] }` |
| `game:begin`       | servidor → todos      | `hostSlot`, `players [{ slot, username, characterId }]`                                      |
| `room:member_left` | servidor → quem fica  | `slot` (de quem saiu), `newHostSlot` (a promoção: se o host saiu, é o convidado)              |
| `room:closed`      | servidor → quem fica  | `reason`: `host_left`, `expired`, `finished` ou `alone`; depois a conexão fecha com 4000      |
| `error`            | servidor → quem errou | `error`, `code` (`INVALID_COOP_MESSAGE`, `COOP_NOT_HOST`, `COOP_NOT_GUEST`, `COOP_NOT_READY`, `COOP_WRONG_STATE`, `COOP_CHARACTER_LOCKED`...) |

**Quem sai não volta:** durante a partida, fechar a aba, perder a conexão ou sair pelo menu conta como saída definitiva. O outro jogador recebe `room:member_left` e `room:closed` (`alone`) e continua sozinho no navegador. A chave dessa partida não aceita mais ninguém, e o jogador que saiu é recusado (`COOP_ROOM_STARTED`).

**Log:** os eventos das salas saem como `[coop] stage=room_created room=a1b2c3d4`, com um identificador interno da sala e a vaga (`slot`). O log **nunca** leva token, cookie, chave da sala, e-mail, nome nem id de jogador (há teste para isso).

## Executar e testar

```powershell
npm run dev
npm test
```

Com a API rodando, em outro terminal:

```powershell
Invoke-RestMethod http://localhost:8000/api/characters | ConvertTo-Json -Depth 5
# O ranking exige login: teste pelo Swagger (faça o login antes) ou pelo front-end.
```

`npm test` usa um PostgreSQL em memória (PGlite) e um Supabase Auth simulado. Não precisa de credenciais e não toca no banco nem no Supabase reais: os testes de autenticação ignoram o `.env` e usam endereços falsos. Nos testes de login e sessão, o Auth simulado roda na rede local (`tests/helpers/fakeAuthServer.js`) e a API usa o cliente `supabase-js` de verdade contra ele. Os testes cobrem migrações, seed, RLS, a proteção de `schema_migrations`, o ranking, o catálogo do jogo, os desbloqueios de personagens, o co-op online (salas e chaves, e o WebSocket de ponta a ponta com dois clientes `ws`), o cadastro (validação, erros HTTP, e-mail repetido e disputa pelo mesmo nome) e a sessão (login, cookies, renovação, logout, requisições simultâneas, CORS e CSRF).

**Testar o login pelo Swagger:** abra `http://localhost:8000/api-docs` (com `localhost`, o mesmo endereço da API), faça o login e depois chame `GET /api/auth/me`. O navegador guarda e envia os cookies sozinho. O Swagger não mostra o `Set-Cookie`: confira os cookies em F12 → _Application_ → _Cookies_ → `http://localhost:8000`. Para testar a renovação sem esperar 1 hora, apague só o cookie `tbott_access_token` ali e chame `/api/auth/me` de novo: a resposta é `200` e os dois cookies são regravados. O Swagger roda no mesmo endereço da API; o fluxo real do front-end (outra porta, CORS e `credentials: 'include'`) precisa ser conferido também pelo TBOTT_web.

Para conferir o banco no SQL Editor do Supabase:

```sql
select version, applied_at from public.schema_migrations order by version;
select tablename, rowsecurity from pg_tables where schemaname = 'public';
```

## Pendências

- TBOTT_web: acrescentar `credentials: 'include'` ao `fetch` de `src/services/api.js` e criar a tela de login e o card de usuário.
- Cadastro: reenviar o e-mail de confirmação e trocar o nome de usuário (útil quando o banco grava um nome provisório).
- Depois de aplicar a migração 0007 e o seed novo, rode `npm run db:migrate` e `npm run db:seed`. Sem isso, o `POST /api/runs` e o `POST /api/unlocks` com o Sabor ou o God respondem 422, porque o personagem ainda não existe no banco.
- `sprite_path` dos personagens aponta para `selecao.jpg` de cada pasta em `public/sprites/characters/` do TBOTT_web: confira se o arquivo existe lá antes do merge do front.
- TBOTT_web: buscar `GET /api/catalog` no começo da partida e usar 3 como dano do golpe básico (ou mudar a vida no seed). Nenhum inimigo, chefe ou item existe no jogo ainda, então os números do catálogo não foram testados jogando.

## Como criar uma rota

Declare a rota com `registerRoute`, ligue-a a um controller (e, se precisar, a service e repository) e registre o módulo em `src/app.js`. O catálogo e o Swagger são gerados a partir do mesmo registro. Para exigir login, passe `middlewares: [requireAuth]` (veja [Rotas que exigem login](#rotas-que-exigem-login)).
