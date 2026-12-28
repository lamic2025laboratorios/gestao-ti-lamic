# Regras do projeto

## Tecnologia e visual
- Sistema em HTML, CSS e JS puro, sem frameworks.
- Mantenha o visual atual.

## Firebase
- Firebase no plano gratuito (Spark): não use Cloud Functions nem nada do plano Blaze.
- Limites do Realtime Database: 100 conexões simultâneas, 1 GB guardado e 10 GB de download por mês. Estime o impacto de cada mudança.
- Hoje é um banco só: `lamicdadosti` (casca, Financeiro, Inventário e agente), com um login só e permissão por aba e por pessoa.
- O banco antigo `lamicdadostiinventario` está trancado (ninguém lê nem grava) e fica só como cópia de segurança.
- As regras saem de `ferramentas/gerar_regras.js`; não edite `database.rules.json` à mão.
- Campo novo gravado por quem não é administrador em `usuarios`, `requests`, `activityLog`, `itLogs` ou `itAlertasLog` precisa entrar na lista de campos do gerador, senão o banco recusa.

## Antes de alterar
- Mostre o plano, os arquivos afetados e os riscos, e espere meu OK.

## Nunca
- Nunca publique regras, apague dados ou rode migração sem minha autorização e sem backup.
- Nunca mostre senhas nem as coloque em código, log ou commit.

## No fim
- Explique em linguagem simples o que mudou, como testar e como voltar atrás.
