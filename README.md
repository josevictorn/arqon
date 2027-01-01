# arqon-boilerplate

Boilerplate SaaS enterprise em **NestJS + Fastify** com DDD, Clean/Hexagonal Architecture e CQRS poliglota (PostgreSQL → Outbox → fila de entregas no PostgreSQL → MongoDB), construído e evoluído com agentes de IA.

> 🚧 Em construção. Fase atual e próximos passos: [ROADMAP](./docs/roadmap/ROADMAP.md).

## Comece por aqui

| Você quer... | Leia |
|---|---|
| Entender a arquitetura | [ARCHITECTURE.md](./ARCHITECTURE.md) |
| Saber por que algo foi decidido | [docs/decisions](./docs/decisions/README.md) |
| Ver o que falta fazer | [docs/roadmap/ROADMAP.md](./docs/roadmap/ROADMAP.md) |
| Entender como trabalhamos com IA | [docs/workflow.md](./docs/workflow.md) |
| Configurar um agente de IA | [AGENTS.md](./AGENTS.md) |
| Navegar por toda a documentação | [docs/README.md](./docs/README.md) |

## Setup

### Novo projeto a partir do boilerplate

Numa cópia limpa (GitHub Template ou clone sem o histórico do upstream), um comando transforma o boilerplate no seu projeto ([ADR-0012](./docs/decisions/0012-inicializacao-de-novos-projetos.md)):

```bash
pnpm install
pnpm init:project --name meu-saas --description "Meu SaaS"   # ou só `pnpm init:project` (interativo)
```

- **Renomeia** o projeto (`package.json`, `.env.example`, `docker-compose.yml`, `README.md`, `AGENTS.md` e skills).
- **Cria o `.env`** com segredos exclusivos: par de chaves JWT `Ed25519` + `JWT_KEY_ID` e `MFA_ENCRYPTION_KEY` ([ADR-0015](./docs/decisions/0015-jwt-assimetrico-eddsa-ed25519.md)). Um `.env` existente nunca é sobrescrito.
- **Reseta o roadmap:** remove as tasks de construção do boilerplate e cria um `docs/roadmap/ROADMAP.md` limpo para o novo produto; ADRs, arquitetura e specs dos módulos são mantidos.
- **Travas:** recusa rodar se o `git remote` apontar para o repositório upstream ou se o projeto já tiver sido inicializado (use `--force` para ignorar). `pnpm init:project --help` lista as opções.

### Infraestrutura local (Docker Compose)

Requisitos: Docker com Compose v2 e ~4 GB de RAM livres para o profile `full`. Os serviços são organizados em profiles ([ADR-0011](./docs/decisions/0011-infraestrutura-local.md), [ADR-0021](./docs/decisions/0021-redpanda-e-rustfs-na-infra-local.md)):

```bash
cp .env.example .env     # opcional: sem .env os defaults do compose são usados
pnpm infra:up            # profiles core (postgres, mongodb, redis) e mail-storage (mailpit, rustfs)
pnpm infra:up:full       # todos os profiles
pnpm infra:down          # para tudo, mantendo os volumes
pnpm infra:reset         # para tudo e APAGA os volumes (dados locais)
pnpm db:deploy           # aplica as migrations Prisma (owner, DATABASE_MIGRATION_URL)

docker compose --profile mail-storage up -d --wait   # um profile específico
```

| Profile | Serviço | Porta(s) no host | UI / uso |
|---|---|---|---|
| `core` | PostgreSQL 17 | `5432` | owner/migrations `postgres` / `postgres` · app `arqon_app` / `app` |
| `core` | MongoDB 8 (replica set `rs0`, 1 nó) | `27017` | `mongodb://localhost:27017/?directConnection=true` |
| `core` | Valkey 8 (Redis) | `6379` | — |
| `mail-storage` | Mailpit | `1025` (SMTP), `8025` (UI) | <http://localhost:8025> |
| `mail-storage` | RustFS (S3) | `9000` (API), `9001` (console) | <http://localhost:9001/rustfs/console/> · `rustfsadmin` / `rustfsadmin` |
| `observability` | `grafana/otel-lgtm` | `3001` (Grafana), `4317` (OTLP gRPC), `4318` (OTLP HTTP) | <http://localhost:3001> · `admin` / `admin` · dashboard *Application → APM overview* |

- O nome do projeto Docker vem de `APP_SLUG` (containers e volumes ficam prefixados), e todas as portas do host podem ser trocadas pelas variáveis `*_PORT` do `.env`, permitindo rodar vários projetos derivados do boilerplate ao mesmo tempo ([ADR-0012](./docs/decisions/0012-inicializacao-de-novos-projetos.md)).
- O bucket `S3_BUCKET` é criado automaticamente pelo healthcheck do `rustfs` ([`docker/storage/ensure-bucket.sh`](./docker/storage/ensure-bucket.sh)): o serviço só fica `healthy` quando o bucket existe. O script também libera a leitura anônima só do prefixo `avatars/` ([ADR-0045](./docs/decisions/0045-url-publica-de-arquivos-e-erros-do-storage.md)). Trocou `S3_PORT` ou `S3_BUCKET`? Ajuste também `S3_ENDPOINT` e `S3_PUBLIC_URL`.
- Não há broker: os Integration Events são entregues por uma fila no próprio PostgreSQL ([ADR-0039](./docs/decisions/0039-entrega-de-integration-events-por-fila-no-postgres.md)). Quem tinha o Redpanda de antes da T4.08 pode apagar o volume órfão: `docker volume rm <APP_SLUG>_redpanda-data`.
- O PostgreSQL tem dois papéis ([ADR-0031](./docs/decisions/0031-papel-de-runtime-postgres-sem-bypassrls.md)): o owner (`POSTGRES_USER`) só roda migrations via `DATABASE_MIGRATION_URL`; a aplicação e os testes conectam com `POSTGRES_APP_USER` (`NOSUPERUSER NOBYPASSRLS`, só DML) via `DATABASE_URL`, para que o RLS valha. O papel é criado por [`docker/postgres/init-app-role.sh`](./docker/postgres/init-app-role.sh).

#### Troubleshooting

- **A API não sobe e aponta variáveis `S3_*`:** um `.env` anterior à T5.02 não as tem. Copie as linhas `S3_*` do `.env.example`.

- **A API não sobe e aponta `SMTP_HOST`, `SMTP_PORT`, `MAIL_FROM` ou `APP_WEB_URL`:** são obrigatórias desde a T5.03a, e `APP_WEB_URL` (URL do frontend, usada nos links dos e-mails) desde a T5.03b. Copie-as do `.env.example`.

- **`password authentication failed for user "<slug>_app"` ou `role "<slug>_app" does not exist`:** o papel de runtime é criado pelo script de init do PostgreSQL, que **só roda com o volume vazio**. Volumes criados antes da T3.05a (ou após trocar `POSTGRES_APP_USER`/`POSTGRES_APP_PASSWORD`) não têm o papel: rode `pnpm infra:reset && pnpm infra:up && pnpm db:deploy` (apaga os dados locais).

- **MongoDB encerra no boot com `Linux kernel versions 6.19 and newer has a known incompatibility`:** o MongoDB 8 recusa iniciar em kernels Linux de `6.19` a `7.0.13` (incompatibilidade do TCMalloc, [SERVER-121912](https://jira.mongodb.org/browse/SERVER-121912)). No Mac/Windows o kernel é o da VM do Docker Desktop (`docker info --format '{{.KernelVersion}}'`): atualize o Docker Desktop para uma versão com kernel `>= 7.0.14`.

