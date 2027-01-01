# ADR-0045: Servir avatares por URL pública permanente e tratar recusa do storage como falha de configuração

- **Status:** Aceito
- **Data:** 2026-12-31
- **Aceito em:** 2026-12-31
- **Decisores:** José Victor
- **Tasks relacionadas:** T5.02, T6.06
- **Docs afetados:** [05-integrations-resilience.md](../architecture/05-integrations-resilience.md), `src/integrations/AGENTS.md`, `.env.example`, `docker/storage/ensure-bucket.sh`

## Contexto

A `avatarUrl` do `iam` fica gravada em views do MongoDB e viaja em `iam.user.updated.v1` ([iam/spec.md](../modules/iam/spec.md)). Uma URL que expira ficaria inválida nos dois lugares. O bucket, porém, também vai guardar arquivos que não são públicos.

Falta também definir o que o adapter faz quando o storage recusa uma chamada com `403` ou outro `4xx`. O `src/integrations/AGENTS.md` pede erro com `code` + `i18nKey`, mas nenhuma ação do usuário resolve uma credencial errada.

## Opções consideradas

### Opção A — leitura anônima só no prefixo `avatars/`, com a base da URL em `S3_PUBLIC_URL`
- ✅ URL estável, que pode ser gravada e guardada em cache, e trocada por uma CDN só pelo env.
- ✅ O resto do bucket continua privado.
- ❌ Quem tem o link vê o avatar, mesmo sem login.

### Opção B — bucket privado e URL de leitura pré-assinada a cada consulta
- ✅ Nenhum objeto público.
- ❌ Muda a spec do `iam`: views e eventos passam a levar a chave, e cada leitura assina uma URL por pessoa listada.
- ❌ A URL muda a cada resposta e anula o cache do navegador.

## Decisão

**Opção A, aceita em 2026-12-31.** Foto de perfil é um dado de baixa sensibilidade, e a chave (`avatars/{userId}/{uuidv7}.{ext}`) não é listável.

1. `getPublicUrl(key)` devolve `S3_PUBLIC_URL` + chave. A leitura sem credencial vale só para `avatars/*`: `s3:GetObject`, nunca `s3:ListBucket`.
2. A URL de upload assina `content-type` e `content-length`. O SDK não assina o primeiro por padrão, então o adapter declara os headers. O RustFS recusa com `403` o arquivo de outro tipo ou tamanho (provado em `s3-storage.adapter.int-spec.ts`).
3. Um `4xx` do storage vira `StorageRequestRejectedError`: exceção sem `code` nem `i18nKey`, não repetida, que responde `500 COMMON.INTERNAL_ERROR` ([ADR-0029](./0029-formato-do-erro-http-e-either-para-http.md)). `429`, `5xx` e erro de rede seguem o [ADR-0035](./0035-integracao-externa-indisponivel-responde-503.md).

## Consequências

- **Positivas:** a spec do `iam` não muda; trocar de provedor ou pôr uma CDN na frente é só configuração.
- **Negativas / trade-offs aceitos:** o avatar é público para quem tem o link. Trocar `S3_PUBLIC_URL` não corrige as URLs já gravadas: é preciso reprojetar as views.
- **Em produção:**
  - Na AWS, o *Block Public Access* impede a policy pública por padrão: libere-a para o bucket ou sirva `avatars/` por uma CDN.
  - A credencial precisa de `s3:PutObject`, `s3:GetObject` e `s3:DeleteObject` nos objetos e de `s3:ListBucket` no bucket. Sem esta última, a AWS responde `403` em vez de `404` para uma chave inexistente, e `getMetadata` lança em vez de devolver `null`.
- **Ações decorrentes:** implementar na T5.02; a T6.06 grava avatares só em `avatars/`.

## Regras para a IA

1. Só avatares ficam em `avatars/`. Nunca grave nesse prefixo um arquivo que exija permissão para ser lido.
2. Nunca amplie a leitura anônima para outro prefixo nem libere `s3:ListBucket` anônimo sem um ADR novo.
3. Não grave URL pré-assinada em view, evento ou banco: ela expira.
4. Não capture `StorageRequestRejectedError` em use case: é falha de configuração, não de negócio.
