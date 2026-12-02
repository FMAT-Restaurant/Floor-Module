# Floor-Module (Sala y Reservas)

> Microservicio de gestión física del plano de sala, ciclo operativo de mesas, asignación de meseros, reservas y lista de espera para el ecosistema gastronómico del restaurante.

---

## Arquitectura del Repositorio (Monorepo)

Este módulo está estructurado como un **Service-Level Monorepo** gestionado con `pnpm` workspaces y `Turborepo`:

```text
Floor-Module/
├── apps/
│   ├── api/                     # Backend API (NestJS + WebSockets + RabbitMQ)
│   └── web/                     # Frontend SPA (React + Vite + Tailwind CSS)
├── packages/
│   └── shared/                  # Contratos (@floor/shared): Enums, DTOs, Eventos
├── docs/
│   ├── Microservicio_Sala_Reservas.md  # Especificación de Dominio y Flujos
│   ├── guia-visual-componentes.md      # Guía Visual y Design System v2.0 (UI Kit)
│   └── adr/
│       └── ADR-001-stack-y-monorepo.md # Decisión Formal de Arquitectura
├── docker-compose.yml           # PostgreSQL 16 y RabbitMQ locales
├── pnpm-workspace.yaml          # Workspaces de pnpm
├── turbo.json                   # Pipeline de tareas y caché
└── package.json                 # Scripts raíz del monorepo
```

---

## Stack Tecnológico

* **Lenguaje:** TypeScript 5.x (End-to-End)
* **Backend:** Node.js con NestJS
* **Frontend:** React 18/19 con Vite y Tailwind CSS
* **Base de Datos:** PostgreSQL 16
* **Message Broker:** RabbitMQ (AMQP)
* **Comunicación en Vivo:** WebSockets (Socket.io)
* **Gestión Monorepo:** pnpm + Turborepo

Para más detalles sobre las decisiones de diseño y trade-offs evaluados, consulta el [ADR-001](docs/adr/ADR-001-stack-y-monorepo.md), la [Especificación Técnica](docs/Microservicio_Sala_Reservas.md) y la [Guía Visual de Componentes](docs/guia-visual-componentes.md).

---

## Inicio Rápido (Desarrollo Local)

### 1. Requisitos Previos
* [Node.js](https://nodejs.org/) (v20 o superior)
* [pnpm](https://pnpm.io/) (`npm install -g pnpm` o `corepack enable pnpm`)
* [Docker](https://www.docker.com/) y Docker Compose

### 2. Configurar Variables de Entorno y Levantar Servicios
Copia `.env.example` a `.env` y define `JWT_SECRET` (obligatorio en arranque del API; no existe secreto embebido):
```bash
cp .env.example .env
docker compose up -d
```
* **PostgreSQL:** `localhost:5432` (`user: postgres`, `db: floor_module_db`)
* **RabbitMQ UI:** `http://localhost:15672` (`user: guest`, `password: guest`)
* **Frontend / Proxy Nginx (`floor-frontend`):** `http://localhost:5174` (proxea `/api/v1/floor`, `/sala/` y `/socket.io/` hacia `floor-backend:8085` dentro de la red interna Docker; `:8085` no se expone públicamente).

### 3. Instalar Dependencias
```bash
pnpm install
```

### 4. Ejecutar Entorno de Desarrollo Local (API + Web)
```bash
pnpm dev
```
* **Frontend (Vite / Module Federation):** `http://localhost:5174`
* **API Backend (NestJS local):** `http://localhost:8085` (prefijo canónico `/api/v1/floor`)

### 5. Despliegue Integrado con Kong vs Standalone
* **Integrado con Kong / Shell (`:3000`):** Por defecto `@floor/web` apunta las llamadas REST al API Gateway (`http://<host>:8000/api/v1/floor`) y los WebSockets al proxy `/socket.io/` del propio módulo (`http://<host>:5174/sala`).
* **Standalone (sin Kong):** Define en build/entorno `VITE_API_BASE_URL=/api/v1/floor` (o `http://localhost:5174/api/v1/floor`) y opcionalmente `VITE_WS_URL=http://localhost:5174` para enrutar todo el tráfico a través del proxy Nginx local.
* **Variables clave de seguridad (`@floor/api`):**
  * `JWT_SECRET`: secreto HS256 compartido con `Auth-Backend` (requerido).
  * `GATEWAY_SHARED_SECRET`: opcional; si se define, solo las peticiones con cabecera `X-Gateway-Secret` coincidente pueden usar cabeceras `X-User-*` propagadas por el gateway.
  * `RESERVA_PROXIMA_VENTANA_MINUTOS`: ventana de anticipación para alertas y bandera `tieneReservaProxima` (default `30`).
  * `RESERVA_NO_SHOW_TOLERANCIA_MINUTOS`: tolerancia mínima en servidor tras `horaInicio` para marcar `No-show` (default `15`).

---

## Flujo de Trabajo y Ramas (Git Workflow)

1. **Rama Base:** Toda rama de trabajo se deriva directamente de `main` actualizada:
   ```bash
   git checkout main && git pull origin main
   git checkout -b <tipo>/<ID>-<descripcion-corta>
   ```
   *Ejemplos de nomenclatura:*
   * `chore/SH-001-tooling-calidad`
   * `feat/BE-001-crud-mesas`
   * `feat/FE-003-plano-sala-cards`
   * `fix/BE-002-transicion-estados`

2. **Commits:** Seguir Conventional Commits (`feat(api): ...`, `fix(web): ...`, `chore(tooling): ...`).
3. **Pull Requests:**
   * Abrir PR directamente hacia `main`.
   * Enlazar el issue correspondiente en la descripción (ej. `Closes #1`).
   * El pipeline de CI debe pasar en verde (`lint`, `build`, `test`) antes de integrar.
