# ADR-0044: Enviar e-mail com `nodemailer` e templates em TypeScript

- **Status:** Aceito
- **Data:** 2026-12-30
- **Aceito em:** 2026-12-30
- **Decisores:** José Victor
- **Tasks relacionadas:** T5.03a, T5.03b, T9.03
- **Docs afetados:** [01-tech-stack.md](../architecture/01-tech-stack.md), [notifications/spec.md](../modules/notifications/spec.md) §3.2, `src/integrations/AGENTS.md`

## Contexto

O [01-tech-stack.md](../architecture/01-tech-stack.md) cita `@nestjs-modules/mailer`, enquanto o ROADMAP e a spec do `notifications` citam `nodemailer`. Nenhum documento escolhe o motor de templates nem diz quem monta o e-mail: o módulo ou a integração. A resposta define o contrato do `MailGateway`.

Os e-mails são enviados pelo worker, no `locale` do evento, sem requisição HTTP e portanto sem `Accept-Language`.

## Opções consideradas

### Opção A — `nodemailer` + templates como funções TypeScript + textos no `nestjs-i18n`
- ✅ Argumentos de cada template verificados pelo compilador; nenhum motor de template a mais.
- ✅ O teste de paridade de chaves já cobre os textos novos.
- ❌ HTML escrito à mão, com escape de variáveis sob nossa responsabilidade.

### Opção B — `@nestjs-modules/mailer` + Handlebars
- ✅ Muito usado com Nest; escape automático.
- ❌ Argumentos sem tipo, arquivos `.hbs` a copiar no build e mais uma camada sobre o `nodemailer`.

### Opção C — `nodemailer` + React Email
- ✅ Melhor experiência para layouts elaborados, com pré-visualização.
- ❌ Traz React e JSX para um backend que não os usa.

## Decisão

**Opção A, aceita em 2026-12-30.** Os argumentos dos templates são verificados pelo compilador, sem motor de template nem React. Contrato:

1. `MailGateway.send({ to, template, locale, args }, signal?)`. `template` é uma chave de um catálogo tipado, que define o tipo de `args`. O módulo nunca monta HTML.
2. O catálogo e os templates ficam em `src/integrations/mail/templates/`; os textos, em `i18n/locales/<lang>/emails/<ctx>.json`.
3. Todo e-mail sai em HTML e em texto puro. Toda variável é escapada no HTML.

## Consequências

- **Positivas:** contrato pequeno para os módulos; argumento faltando num template é erro de compilação.
- **Negativas / trade-offs aceitos:** layout simples; trocar para React Email depois muda só a pasta `templates/`.
- **Ações decorrentes:** implementar em T5.03a e T5.03b.

## Regras para a IA

1. Só `src/integrations/mail/providers/` importa `nodemailer`.
2. Nenhum texto de e-mail fora de `i18n/locales/`, em `en` e `pt-BR`.
3. Variável entra no HTML só pela função de escape do template.
4. Endereço, assunto e argumentos nunca vão para log ou mensagem de erro: podem conter token ou dado pessoal.
