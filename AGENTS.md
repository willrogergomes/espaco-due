# Espaço Due: regras para agentes

Site (site/), PWA (app/) e Worker (worker/) de um estúdio de Pilates.
Guia completo: docs/DOCUMENTACAO-PROJETO.md. Regras da agenda: docs/agendamento.md.
Responda, comente e escreva commits em português do Brasil.

## Nunca
- Commit ou push na main. Trabalhe em branch e abra PR; merge na main publica em produção.
- Rodar `wrangler deploy` ou `firebase deploy`.
- Escrever segredos, chaves ou dados reais de pessoas no repositório (ele é público).
- Gravar do app em classes, enrollments, holidays, class_sessions, bookings ou makeup_credits.
  Essas escritas passam por POST /api/* (worker/src/agenda.js).
- Afrouxar firestore.rules ou apagar testes para algo passar.
- Adicionar framework, TypeScript, build ou dependência sem autorização.
- Editar publicar/ (pasta gerada) ou commitar useEmulators: true.
- Testar escrita no Firebase real: publicar no mural notifica alunos de verdade.

## Sempre
- App: HTML/CSS/JS puro. Escape todo valor dinâmico com esc().
- Papéis pela função papeis(); nunca leia role direto.
- Datas no fuso America/Sao_Paulo, com as funções que já existem.
- Telas usam shell(); botões que gravam usam acao(); confirmações usam modal().
- Mudou app/? Aumente VERSAO em app/sw.js. Arquivo novo entra no SHELL.
- Worker: chamadas externas pelo Orcamento; ler e gravar dentro de transacao(); permissões com exigir().
- Campo novo gravado pelo app: atualize firestore.rules e testes/regras.test.mjs.
- Regra da agenda mudou: atualize testes/agenda.test.mjs e docs/agendamento.md.
- Textos do site ficam em site/conteudo.json.
- fisio_fichas são dados de saúde: não amplie o acesso.
- Mude só o necessário; não reformate arquivos.

## Conferir
- node site/gerar.mjs
- cd testes && npm ci && npm test   (precisa de Java 21)
