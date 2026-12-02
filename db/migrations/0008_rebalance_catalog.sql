-- Migração 0008: revisão de balanceamento (2026-12-01)
--
-- Aplica no banco que já tem o catálogo os números novos de 6 itens e da vida dos 8 chefes. Os seeds
-- (db/seeds/0002_items.sql e 0004_bosses.sql) têm os MESMOS números: eles rodam sempre (upsert), então
-- uma mudança só aqui seria desfeita no próximo "npm run db:seed". O teste tests/rebalance-migration.test.js
-- confere que migração e seeds batem.
--
-- O motivo de cada número está em TBOTT_web/docs/revisao-balanceamento.md. Resumo:
--   itens: nenhum comum passa de +35% de dano por segundo; os da Sala do God ficam acima dos comuns;
--   chefes: a luta sem itens passa de 15 a 20 s para 45 a 90 s.
--
-- Só troca as chaves listadas do efeito (o resto do jsonb fica como está). Sem o item ou o chefe, nada muda.

update public.items set effect = effect || '{"shardDamage": 0.35}'::jsonb where id = 'parmesao-curado';
update public.items set effect = effect || '{"chordDamageMultiplier": 2}'::jsonb where id = 'guitarra';
update public.items set effect = effect || '{"corkBonusPerHit": 0.35, "corkMaxBonus": 1.05}'::jsonb where id = 'saca-rolhas';
update public.items set effect = effect || '{"starDamage": 4}'::jsonb where id = 'estrela-guia';
update public.items set effect = effect || '{"doveDamage": 3}'::jsonb where id = 'pomba-da-paz';
update public.items set effect = effect || '{"haloDamage": 1.5}'::jsonb where id = 'aureola';

update public.bosses set health = 150 where id = 'cinquecento-turbo';
update public.bosses set health = 150 where id = 'chimpanzini-bananini';
update public.bosses set health = 160 where id = 'brr-brr-patapim';
update public.bosses set health = 160 where id = 'nonna-lasagnona';
update public.bosses set health = 120 where id = 'ballerina-cappuccina';
update public.bosses set health = 190 where id = 'cappuccino-assassino';
update public.bosses set health = 200 where id = 'bombardiro-crocodilo';
update public.bosses set health = 230 where id = 'tralalero-tralala';
