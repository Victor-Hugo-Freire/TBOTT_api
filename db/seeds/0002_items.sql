-- Seed 0002: catálogo de itens
--
-- Pode ser executado várias vezes: se o item já existir, os dados são atualizados (upsert).
-- Este arquivo é a fonte oficial dos itens. Para cadastrar um item novo, acrescente uma linha
-- aqui e rode "npm run db:seed" (os sprites e as animações ficam no TBOTT_web).
--
-- Colunas:
--   room_types  = ids de ROOM_TYPES do TBOTT_web (src/utils/floorGenerator.js)
--   price       = grãos de café na Loja; null = não é vendido
--   sprite_path = folha de animação; icon_path = ícone parado
--
-- Números do "effect" (os nomes das chaves são deste seed e podem ser trocados aqui):
--   - dano usa a mesma escala da vida dos inimigos: o golpe básico do bastão vale 3
--     (valor de referência deste catálogo; o TBOTT_web ainda não tem dano de golpe);
--   - vida do jogador é em meios corações (1 coração = 2);
--   - distâncias em unidades da sala; tempos em milissegundos;
--   - multiplicadores e chances são frações (1.4 = 40% a mais; 0.1 = 10%).
-- Os efeitos estão no TBOTT_web (src/utils/itemEffects.js), que lê estes números. Ajustes de 2026-11-21
-- (decisões do Victor): Parmesão solta as lascas em todo golpe e elas voam até um inimigo, um obstáculo ou a
-- parede (sem alcance); a poça da Concha nasce nos pés do inimigo atingido; o Achocolatado (antes Tiramisu) acelera golpe e passo a
-- cada acerto e custa 15 grãos; o frenesi do Dente tem teto (maxAttackSpeedBonus).
-- Efeitos secundários do efeitos.md, sempre ativos enquanto o jogador tem o item (2026-11-21):
--   Muçarela maxHealthBonus (+1 coração, que já vem cheio), Batuta invincibilityBonusMs, Elixir speedMultiplier e
--   attackSpeedBonus (golpe de 630 para 567 ms) e Concha attackAreaMultiplier (caixa do golpe 30% maior, para a
--   frente; o efeitos.md dizia 1,15, que quase não aparecia).
-- Muçarela restunDelayMs (2026-11-21, com os inimigos): o mesmo inimigo só é preso de novo depois desse tempo.
-- Renomeados em 2026-11-28 (só nome, id e imagem; o efeito e o preço são os mesmos): o Tiramisu virou o Achocolatado e os Palitos
-- de Pão viraram os Estalinhos. Como este seed só insere e atualiza, o delete logo abaixo tira os itens com os ids antigos.
-- Nenhuma tabela aponta para public.items (a partida guarda os itens só no progresso, como texto), então apagar é seguro.
-- Café Duplo speedMultiplier 1,05 -> 1,15 (2026-11-28, junto com o andar a 330 u/s).
-- Leva D (2026-12-01): 10 itens novos na Sala do Pacto, cada um custa 1 coração de vida máxima (Bastão Cravado, Olho do Tralalero,
-- Agulha e Linha, Taco de Vidro, Asas do Bombardiro, Vela Preta, Coroa de Espinhos, Meia Fedida, Gato Preto e Arpão).
-- Leva C (2026-12-01): 7 itens novos na Sala do God (Asas de Querubim, Auréola, Pão Bento, Sino, Pomba da Paz,
-- Estrela-Guia e Vitral).
-- Leva B (2026-11-28): 6 itens novos na Sala do Chefe (Retrovisor, Bumerangue de Banana, Colher de Pau, Sapatilha de Ponta,
-- Coco do Patapim e Capuz do Assassino).
-- Leva A (2026-11-28): 7 itens novos na Sala do Tesouro (Bambolê, Estilingue, Tênis de Mola, Marmita, Macarrão de Piscina,
-- Dicionário e Lupa). Os nomes das chaves do effect são lidos por TBOTT_web/src/utils/itemEffects.js.

delete from public.items where id in ('tiramisu', 'palitos-de-pao');

insert into public.items (id, name, description, type, rarity, effect, room_types, price, sprite_path, icon_path)
values
  (
    'cafe-duplo', 'Café Duplo',
    'Depois de levar dano, o Tung Tung corre mais rápido por alguns segundos.',
    'passivo', 'comum',
    '{"trigger": "levar-dano", "speedMultiplier": 1.15, "boostSpeedMultiplier": 1.4, "boostDurationMs": 3000}',
    '["tesouro"]', null,
    '/sprites/items/cafe-duplo/cafe-duplo.png', '/sprites/items/cafe-duplo/cafe-duplo-icone.png'
  ),
  (
    'parmesao-curado', 'Parmesão Curado',
    'Todo golpe solta três lascas de queijo, que voam até acertar um inimigo, um obstáculo ou a parede.',
    'passivo', 'comum',
    '{"trigger": "golpe", "shards": 3, "shardDamage": 1}',
    '["tesouro"]', null,
    '/sprites/items/parmesao-curado/parmesao-curado.png', '/sprites/items/parmesao-curado/parmesao-curado-icone.png'
  ),
  (
    'concha-longa', 'Concha Longa',
    'O golpe fica maior. O golpe que acerta deixa uma poça de molho nos pés do inimigo, que fica lento dentro dela.',
    'passivo', 'comum',
    '{"trigger": "golpe-acerta", "puddleDurationMs": 2000, "enemySpeedMultiplier": 0.5, "attackAreaMultiplier": 1.3}',
    '["tesouro"]', null,
    '/sprites/items/concha-longa/concha-longa.png', '/sprites/items/concha-longa/concha-longa-icone.png'
  ),
  (
    'estalinhos', 'Estalinhos',
    'O quarto golpe sai mais rápido e empurra os inimigos próximos.',
    'passivo', 'comum',
    '{"trigger": "quarto-golpe", "attackSpeedBonus": 0.4, "pushRange": 60}',
    '["tesouro"]', null,
    '/sprites/items/estalinhos/estalinhos.png', '/sprites/items/estalinhos/estalinhos-icone.png'
  ),
  (
    'mucarela', 'Muçarela',
    'Dá mais um coração de vida. O golpe que acerta prende o inimigo em fios de queijo.',
    'passivo', 'incomum',
    '{"trigger": "golpe-acerta", "stunDurationMs": 800, "restunDelayMs": 2000, "maxHealthBonus": 2}',
    '["tesouro"]', null,
    '/sprites/items/mucarela/mucarela.png', '/sprites/items/mucarela/mucarela-icone.png'
  ),
  (
    'achocolatado', 'Achocolatado',
    'Cada golpe que acerta deixa o golpe e o passo mais rápidos por alguns segundos.',
    'passivo', 'incomum',
    '{"trigger": "golpe-acerta", "attackSpeedBonus": 0.25, "moveSpeedMultiplier": 1.2, "bonusDurationMs": 2000}',
    '["loja"]', 15,
    '/sprites/items/achocolatado/achocolatado.png', '/sprites/items/achocolatado/achocolatado-icone.png'
  ),
  (
    'rolo-de-bronze', 'Rolo de Bronze',
    'O golpe empurra o inimigo com força; se ele bater na parede, leva mais dano.',
    'passivo', 'incomum',
    '{"trigger": "golpe-acerta", "pushDistance": 60, "wallExtraDamage": 2}',
    '["chefe"]', null,
    '/sprites/items/rolo-de-bronze/rolo-de-bronze.png', '/sprites/items/rolo-de-bronze/rolo-de-bronze-icone.png'
  ),
  (
    'chifre-da-sorte', 'Chifre da Sorte',
    'Inimigos abatidos têm chance de soltar um grão de café.',
    'passivo', 'incomum',
    '{"trigger": "abate", "extraCoinChance": 0.1}',
    '["fliperama"]', null,
    '/sprites/items/chifre-da-sorte/chifre-da-sorte.png', '/sprites/items/chifre-da-sorte/chifre-da-sorte-icone.png'
  ),
  (
    'batuta-do-maestro', 'Batuta do Maestro',
    'Golpes no ritmo causam mais dano, e o quarto seguido solta uma onda sonora. Depois de levar dano, fica invencível por mais tempo.',
    'passivo', 'incomum',
    '{"trigger": "golpe-no-ritmo", "rhythmWindowMs": 150, "extraDamage": 1, "comboHits": 4, "waveRange": 80, "invincibilityBonusMs": 200}',
    '["palco"]', null,
    '/sprites/items/batuta-do-maestro/batuta-do-maestro.png', '/sprites/items/batuta-do-maestro/batuta-do-maestro-icone.png'
  ),
  (
    'dente-de-tubarao', 'Dente de Tubarão',
    'Cada abate deixa o golpe mais rápido, e inimigos com metade da vida levam dano dobrado. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "abate", "attackSpeedBonus": 0.15, "maxAttackSpeedBonus": 0.3, "bonusDurationMs": 4000, "maxStacks": 3, "lowHealthDamageMultiplier": 2, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/dente-de-tubarao/dente-de-tubarao.png', '/sprites/items/dente-de-tubarao/dente-de-tubarao-icone.png'
  ),
  (
    'caldo-da-mamae', 'Caldo da Mamãe',
    'Anula o primeiro dano de cada sala e cura quando a vida chega a um coração.',
    'passivo', 'especial',
    '{"trigger": "entrar-em-sala", "blockedHitsPerRoom": 1, "healAtHealth": 2, "healAmount": 4, "healsPerFloor": 1}',
    '["god"]', null,
    '/sprites/items/caldo-da-mamae/caldo-da-mamae.png', '/sprites/items/caldo-da-mamae/caldo-da-mamae-icone.png'
  ),
  (
    'elixir-eletrico', 'Elixir Elétrico',
    'Anda e golpeia mais rápido. O terceiro golpe seguido que acerta solta um raio que salta para os inimigos próximos.',
    'passivo', 'raro',
    '{"trigger": "terceiro-golpe-seguido", "extraDamage": 2, "chainTargets": 2, "chainRange": 120, "chainDamage": 1, "speedMultiplier": 1.1, "attackSpeedBonus": 0.11}',
    '["adega"]', null,
    '/sprites/items/elixir-eletrico/elixir-eletrico.png', '/sprites/items/elixir-eletrico/elixir-eletrico-icone.png'
  ),
  (
    'bambole', 'Bambolê',
    'O golpe vira um giro que acerta todos em volta, com menos dano e um pouco mais devagar.',
    'passivo', 'incomum',
    '{"trigger": "golpe", "spinRange": 110, "spinDamageMultiplier": 0.7, "attackSpeedBonus": -0.15}',
    '["tesouro"]', null,
    '/sprites/items/bambole/bambole.png', '/sprites/items/bambole/bambole-icone.png'
  ),
  (
    'estilingue', 'Estilingue',
    'A cada terceiro golpe, solta uma pedra que quica duas vezes nas paredes e nos obstáculos.',
    'passivo', 'comum',
    '{"trigger": "terceiro-golpe", "everySwings": 3, "stoneDamage": 2, "stoneBounces": 2}',
    '["tesouro"]', null,
    '/sprites/items/estilingue/estilingue.png', '/sprites/items/estilingue/estilingue-icone.png'
  ),
  (
    'tenis-de-mola', 'Tênis de Mola',
    'Anda mais rápido e não sente piso grudento, esteira nem líquido escorregadio.',
    'passivo', 'comum',
    '{"trigger": "passivo", "speedMultiplier": 1.2, "ignoresFloor": true}',
    '["tesouro"]', null,
    '/sprites/items/tenis-de-mola/tenis-de-mola.png', '/sprites/items/tenis-de-mola/tenis-de-mola-icone.png'
  ),
  (
    'marmita', 'Marmita',
    'Dá mais um coração de vida máxima e enche toda a vida na hora.',
    'passivo', 'incomum',
    '{"trigger": "pegar", "maxHealthBonus": 2, "healFull": true}',
    '["tesouro"]', null,
    '/sprites/items/marmita/marmita.png', '/sprites/items/marmita/marmita-icone.png'
  ),
  (
    'macarrao-de-piscina', 'Macarrão de Piscina',
    'O golpe fica muito mais rápido, mas o dano cai pela metade.',
    'passivo', 'incomum',
    '{"trigger": "passivo", "attackSpeedBonus": 0.8, "damageMultiplier": 0.5}',
    '["tesouro"]', null,
    '/sprites/items/macarrao-de-piscina/macarrao-de-piscina.png', '/sprites/items/macarrao-de-piscina/macarrao-de-piscina-icone.png'
  ),
  (
    'dicionario', 'Dicionário',
    'Mais dano a cada golpe e um empurrão curto, mas o golpe fica mais lento.',
    'passivo', 'comum',
    '{"trigger": "golpe-acerta", "damageBonus": 1.5, "attackSpeedBonus": -0.2, "pushDistance": 30}',
    '["tesouro"]', null,
    '/sprites/items/dicionario/dicionario.png', '/sprites/items/dicionario/dicionario-icone.png'
  ),
  (
    'lupa', 'Lupa',
    'Alguns golpes são críticos e causam dano muito maior.',
    'passivo', 'comum',
    '{"trigger": "golpe-acerta", "critChance": 0.15, "critMultiplier": 2.5}',
    '["tesouro"]', null,
    '/sprites/items/lupa/lupa.png', '/sprites/items/lupa/lupa-icone.png'
  ),
  (
    'retrovisor', 'Retrovisor',
    'O golpe também bate atrás do Tung (inimigos, obstáculos e o tambor) e os tiros dos outros itens saem para os dois lados, com parte do dano atrás; o Tung anda um pouco mais rápido.',
    'passivo', 'comum',
    '{"trigger": "golpe-acerta", "rearDamageMultiplier": 0.6, "speedMultiplier": 1.1}',
    '["chefe"]', null,
    '/sprites/items/retrovisor/retrovisor.png', '/sprites/items/retrovisor/retrovisor-icone.png'
  ),
  (
    'bumerangue-de-banana', 'Bumerangue de Banana',
    'O golpe solta uma banana que vai e volta, acertando na ida e na volta. Sem golpe até ela voltar (com o Bambolê, o giro continua e a banana sai junto).',
    'passivo', 'incomum',
    '{"trigger": "golpe", "throwRange": 350, "throwSpeed": 650}',
    '["chefe"]', null,
    '/sprites/items/bumerangue-de-banana/bumerangue-de-banana.png', '/sprites/items/bumerangue-de-banana/bumerangue-de-banana-icone.png'
  ),
  (
    'colher-de-pau', 'Colher de Pau',
    'O golpe marca o inimigo por 2 segundos; o próximo golpe nele dá mais dano e tira a marca.',
    'passivo', 'comum',
    '{"trigger": "golpe-acerta", "markMs": 2000, "markedExtraDamage": 2}',
    '["chefe"]', null,
    '/sprites/items/colher-de-pau/colher-de-pau.png', '/sprites/items/colher-de-pau/colher-de-pau-icone.png'
  ),
  (
    'sapatilha-de-ponta', 'Sapatilha de Ponta',
    'Invencível no começo de cada golpe (a pirueta) e anda um pouco mais rápido.',
    'passivo', 'incomum',
    '{"trigger": "golpe", "spinInvincibleMs": 150, "speedMultiplier": 1.1}',
    '["chefe"]', null,
    '/sprites/items/sapatilha-de-ponta/sapatilha-de-ponta.png', '/sprites/items/sapatilha-de-ponta/sapatilha-de-ponta-icone.png'
  ),
  (
    'coco-do-patapim', 'Coco do Patapim',
    'A cada quarto golpe, um coco cai no inimigo mais perto e machuca quem estiver em volta.',
    'passivo', 'comum',
    '{"trigger": "quarto-golpe", "everySwings": 4, "coconutDelayMs": 500, "coconutDamage": 3, "coconutRange": 70}',
    '["chefe"]', null,
    '/sprites/items/coco-do-patapim/coco-do-patapim.png', '/sprites/items/coco-do-patapim/coco-do-patapim-icone.png'
  ),
  (
    'capuz-do-assassino', 'Capuz do Assassino',
    'O primeiro golpe que acerta em cada sala causa muito mais dano.',
    'passivo', 'incomum',
    '{"trigger": "primeiro-golpe-da-sala", "firstHitMultiplier": 2.5}',
    '["chefe"]', null,
    '/sprites/items/capuz-do-assassino/capuz-do-assassino.png', '/sprites/items/capuz-do-assassino/capuz-do-assassino-icone.png'
  ),
  (
    'asas-de-querubim', 'Asas de Querubim',
    'O Tung voa como o Tung Tung God. A cada quarto golpe, uma pena de luz atravessa os inimigos até a parede.',
    'passivo', 'especial',
    '{"trigger": "golpe", "flying": true, "everySwings": 4, "featherDamage": 3}',
    '["god"]', null,
    '/sprites/items/asas-de-querubim/asas-de-querubim.png', '/sprites/items/asas-de-querubim/asas-de-querubim-icone.png'
  ),
  (
    'aureola', 'Auréola',
    'Duas esferas de luz giram em volta do Tung, bloqueiam tiros dos inimigos e queimam quem encosta.',
    'passivo', 'incomum',
    '{"trigger": "passivo", "haloRadius": 70, "haloOrbs": 2, "haloDamage": 1, "haloTickMs": 500}',
    '["god"]', null,
    '/sprites/items/aureola/aureola.png', '/sprites/items/aureola/aureola-icone.png'
  ),
  (
    'pao-bento', 'Pão Bento',
    'Dá 1 coração de vida máxima e cura toda a vida ao pegar. Entrar na Sala do Chefe cura 1 coração, uma vez por andar.',
    'passivo', 'incomum',
    '{"trigger": "pegar", "maxHealthBonus": 2, "healFull": true, "bossRoomHeal": 2}',
    '["god"]', null,
    '/sprites/items/pao-bento/pao-bento.png', '/sprites/items/pao-bento/pao-bento-icone.png'
  ),
  (
    'sino', 'Sino',
    'Quando o Tung perde vida, o inimigo mais perto fica atordoado por um instante.',
    'passivo', 'comum',
    '{"trigger": "levar-dano", "stunMs": 1500, "restunDelayMs": 3000}',
    '["god"]', null,
    '/sprites/items/sino/sino.png', '/sprites/items/sino/sino-icone.png'
  ),
  (
    'pomba-da-paz', 'Pomba da Paz',
    'Uma pomba voa até o inimigo mais perto e o bica de tempos em tempos; sem inimigo por perto, ela volta para o lado do Tung.',
    'passivo', 'incomum',
    '{"trigger": "passivo", "doveRange": 250, "doveDamage": 2, "doveEveryMs": 1600}',
    '["god"]', null,
    '/sprites/items/pomba-da-paz/pomba-da-paz.png', '/sprites/items/pomba-da-paz/pomba-da-paz-icone.png'
  ),
  (
    'estrela-guia', 'Estrela-Guia',
    'A cada terceiro golpe, uma estrela teleguiada vai atrás do inimigo mais perto.',
    'passivo', 'incomum',
    '{"trigger": "terceiro-golpe", "everySwings": 3, "starDamage": 2.5}',
    '["god"]', null,
    '/sprites/items/estrela-guia/estrela-guia.png', '/sprites/items/estrela-guia/estrela-guia-icone.png'
  ),
  (
    'vitral', 'Vitral',
    'Os tiros dos inimigos ficam mais lentos e o Tung anda um pouco mais rápido.',
    'passivo', 'comum',
    '{"trigger": "passivo", "speedMultiplier": 1.1, "enemyShotSpeedMultiplier": 0.6}',
    '["god"]', null,
    '/sprites/items/vitral/vitral.png', '/sprites/items/vitral/vitral-icone.png'
  ),
  (
    'bastao-cravado', 'Bastão Cravado',
    'Taco de madeira com cravos de metal: mais dano em todo golpe. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "passivo", "damageBonus": 2, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/bastao-cravado/bastao-cravado.png', '/sprites/items/bastao-cravado/bastao-cravado-icone.png'
  ),
  (
    'olho-do-tralalero', 'Olho do Tralalero',
    'Mais dano para cada coração vazio, até três. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "passivo", "damagePerEmptyHeart": 1, "maxEmptyHeartDamage": 3, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/olho-do-tralalero/olho-do-tralalero.png', '/sprites/items/olho-do-tralalero/olho-do-tralalero-icone.png'
  ),
  (
    'agulha-e-linha', 'Agulha e Linha',
    'Um pouco mais de dano, e a cada seis abates cura meio coração. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "abate", "damageBonus": 0.5, "killsPerHeal": 6, "healAmount": 1, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/agulha-e-linha/agulha-e-linha.png', '/sprites/items/agulha-e-linha/agulha-e-linha-icone.png'
  ),
  (
    'taco-de-vidro', 'Taco de Vidro',
    'O dano dobra, mas o taco quebra ao levar dano e só volta no andar seguinte. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "levar-dano", "damageMultiplier": 2, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/taco-de-vidro/taco-de-vidro.png', '/sprites/items/taco-de-vidro/taco-de-vidro-icone.png'
  ),
  (
    'asas-do-bombardiro', 'Asas do Bombardiro',
    'O Tung voa, anda um pouco mais rápido e, ao entrar numa sala com inimigos, caem bombas nos mais próximos. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "entrar-em-sala", "flying": true, "speedMultiplier": 1.1, "bombCount": 3, "bombDamage": 4, "bombRange": 70, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/asas-do-bombardiro/asas-do-bombardiro.png', '/sprites/items/asas-do-bombardiro/asas-do-bombardiro-icone.png'
  ),
  (
    'vela-preta', 'Vela Preta',
    'Cada inimigo abatido explode e machuca quem está perto, em cadeia. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "abate", "blastDamage": 3, "blastRange": 90, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/vela-preta/vela-preta.png', '/sprites/items/vela-preta/vela-preta-icone.png'
  ),
  (
    'coroa-de-espinhos', 'Coroa de Espinhos',
    'Ao levar dano, solta oito espinhos em volta que machucam os inimigos. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "levar-dano", "spikes": 8, "spikeDamage": 3, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/coroa-de-espinhos/coroa-de-espinhos.png', '/sprites/items/coroa-de-espinhos/coroa-de-espinhos-icone.png'
  ),
  (
    'meia-fedida', 'Meia Fedida',
    'Quem chega perto do Tung leva um pouco de dano de tempos em tempos. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "passivo", "stinkRange": 100, "stinkDamage": 1, "stinkTickMs": 750, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/meia-fedida/meia-fedida.png', '/sprites/items/meia-fedida/meia-fedida-icone.png'
  ),
  (
    'gato-preto', 'Gato Preto',
    'Na primeira vez que a vida acaba, o Tung volta com um coração. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "morrer", "reviveHealth": 2, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/gato-preto/gato-preto.png', '/sprites/items/gato-preto/gato-preto-icone.png'
  ),
  (
    'arpao', 'Arpão',
    'O golpe vira uma estocada comprida e fina que atravessa a fila de inimigos, com um pouco mais de dano. Custa um coração de vida máxima.',
    'passivo', 'especial',
    '{"trigger": "golpe", "thrustReach": 2.2, "thrustWidth": 0.5, "damageBonus": 0.5, "maxHealthCost": 2}',
    '["pacto"]', null,
    '/sprites/items/arpao/arpao.png', '/sprites/items/arpao/arpao-icone.png'
  )
on conflict (id) do update
set
  name = excluded.name,
  description = excluded.description,
  type = excluded.type,
  rarity = excluded.rarity,
  effect = excluded.effect,
  room_types = excluded.room_types,
  price = excluded.price,
  sprite_path = excluded.sprite_path,
  icon_path = excluded.icon_path;
