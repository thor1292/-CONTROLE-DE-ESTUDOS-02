# Controle de Estudos Concursos Pro — Versão Supabase

Esta versão foi adaptada para funcionar online com Supabase.

## O que mudou

- Adicionado login/cadastro por e-mail e senha usando Supabase Auth.
- Adicionada tela de configuração do Supabase.
- Adicionada sincronização automática com banco PostgreSQL do Supabase.
- Mantido backup local no navegador e exportação JSON.
- Mantidas as funcionalidades da versão avançada:
  - dashboard de aprovação;
  - edital verticalizado;
  - revisão automática;
  - caderno de erros;
  - metas diárias;
  - simulados;
  - modo prova;
  - backup/restauração.

## Estrutura dos arquivos

- `index.html` — página principal.
- `styles.css` — aparência do sistema.
- `app.js` — lógica do sistema + conexão Supabase.
- `supabase-schema.sql` — SQL para criar a tabela e as regras de segurança.

## Passo 1 — Criar projeto no Supabase

1. Entre no Supabase.
2. Crie um novo projeto.
3. Vá em **Project Settings > API**.
4. Copie:
   - `Project URL`
   - `anon public key`

## Passo 2 — Criar a tabela no Supabase

1. Vá em **SQL Editor**.
2. Clique em **New query**.
3. Cole o conteúdo do arquivo `supabase-schema.sql`.
4. Clique em **Run**.

A tabela criada é:

```text
public.app_states
```

Ela salva o estado completo do sistema em JSONB, separado por usuário.

## Passo 3 — Ativar login por e-mail e senha

No Supabase:

1. Vá em **Authentication > Providers**.
2. Ative **Email**.
3. Para testes, você pode desativar temporariamente confirmação por e-mail.
4. Para uso publicado, configure corretamente as URLs em **Authentication > URL Configuration**.

## Passo 4 — Abrir o sistema

1. Abra `index.html` no navegador.
2. Cole a URL do Supabase e a anon key.
3. Crie sua conta ou faça login.
4. O sistema passa a salvar automaticamente no Supabase.

## Como hospedar gratuitamente

Você pode publicar os arquivos em:

- Cloudflare Pages;
- Netlify;
- Vercel;
- GitHub Pages.

Para um projeto simples em HTML/CSS/JS, Cloudflare Pages ou GitHub Pages funcionam bem.

## Importante sobre segurança

- Use apenas a **anon public key** no frontend.
- Nunca coloque a **service_role key** no código do site.
- A tabela usa RLS para que cada usuário acesse somente seus próprios dados.

## Observação técnica

Para manter o sistema funcionando sem reescrever todas as telas, esta versão usa uma tabela principal `app_states` com uma coluna `state jsonb`.

Vantagem:

- mais rápido de publicar;
- menor chance de quebrar as funcionalidades já feitas;
- fácil de migrar do localStorage para Supabase.

Depois, se quiser transformar em SaaS profissional, dá para evoluir para tabelas separadas como `concursos`, `materias`, `topicos`, `revisoes`, `erros` e `simulados`.
