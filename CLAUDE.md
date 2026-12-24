# Regras do projeto

## Tecnologia e visual
- Sistema em HTML, CSS e JS puro, sem frameworks.
- Mantenha o visual atual.

## Firebase
- Firebase no plano gratuito (Spark): não use Cloud Functions nem nada do plano Blaze.
- Limites do Realtime Database: 100 conexões simultâneas, 1 GB guardado e 10 GB de download por mês. Estime o impacto de cada mudança.
- Hoje são dois bancos:
  - `lamicdadosti`: casca e Financeiro.
  - `lamicdadostiinventario`: Inventário e agente.
- O objetivo é juntar tudo no `lamicdadosti`, com um login só e permissão por aba.

## Antes de alterar
- Mostre o plano, os arquivos afetados e os riscos, e espere meu OK.

## Nunca
- Nunca publique regras, apague dados ou rode migração sem minha autorização e sem backup.
- Nunca mostre senhas nem as coloque em código, log ou commit.

## No fim
- Explique em linguagem simples o que mudou, como testar e como voltar atrás.
