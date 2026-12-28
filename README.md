# TaskFlow Architect — Sistema Distribuido de Gestion de Tareas

Solucion al reto tecnico **TaskFlow Architect**: plataforma distribuida y contenedorizada para la gestion de tareas, calculo de politicas SLA y generacion asincrona de reportes y notificaciones, construida con una arquitectura poliglota (**TypeScript/Node.js**, **Python/FastAPI**, **React/TypeScript**, **PostgreSQL**, **Redis Streams** y **Nginx**).

---

## Tabla de Contenidos

1. [Ejecucion Rapida (Un Solo Comando)](#1-ejecucion-rapida-un-solo-comando)
2. [Arquitectura del Sistema](#2-arquitectura-del-sistema)
3. [Decisiones de Ingenieria, SOLID y Patrones de Diseno](#3-decisiones-de-ingenieria-solid-y-patrones-de-diseno)
4. [Infraestructura, Linux y Seguridad](#4-infraestructura-linux-y-seguridad)
5. [Despliegue en Produccion sobre AWS (Terraform)](#5-despliegue-en-produccion-sobre-aws-terraform)
6. [Pruebas Automatizadas](#6-pruebas-automatizadas)
7. [Que Mejoraria si Tuviera una Semana Mas](#7-que-mejoraria-si-tuviera-una-semana-mas)

---

## 1. Ejecucion Rapida (Un Solo Comando)

No se requiere instalar Node.js, Python, PostgreSQL ni Redis en la maquina local.

```bash
docker compose up --build
```

Una vez iniciados los contenedores, el punto de entrada unificado a traves del proxy inverso **Nginx** estara disponible en:

- **Aplicacion Web (Frontend + API Gateway)**: http://localhost:8080
- **Healthcheck API Principal (Servicio A)**: http://localhost:8080/api/health
- **Healthcheck & OpenAPI Worker Python (Servicio B)**: http://localhost:8080/analytics/health y http://localhost:8080/analytics/docs

### Inicializacion opcional con endurecimiento Linux y secretos aleatorios

Antes de levantar el entorno puedes ejecutar el script de aprovisionamiento para generar un archivo `.env` con secretos criptograficos (`openssl rand -hex`) y permisos restringidos `0600`:

```bash
./scripts/setup.sh init
docker compose up --build
```

---

## 2. Arquitectura del Sistema

El sistema separa responsabilidades operativas en tres servicios de aplicacion, un bus de eventos y un proxy inverso, segmentados en dos redes virtuales (`edge_net` para trafico HTTP y `data_net` interna sin salida ni exposicion al host para persistencia y mensajeria).

```mermaid
flowchart LR
    Browser["Navegador / Cliente"] -->|"HTTP :8080"| Nginx["Gateway Nginx (Rate Limit + Reverse Proxy)"]

    subgraph EdgeNet["Red edge_net"]
        Nginx -->|"/"| Web["Servicio C: Frontend (React + TypeScript)"]
        Nginx -->|"/api/*"| API["Servicio A: API Principal (Node.js + TypeScript)"]
        Nginx -->|"/analytics/*"| Worker["Servicio B: Analytics Worker (Python + FastAPI)"]
    end

    subgraph DataNet["Red interna data_net (Aislada)"]
        PG[("PostgreSQL 16 (Usuarios y Tareas)")]
        Redis[("Redis 7 Streams (taskflow:events)")]
        SQLite[("SQLite Volume (Proyeccion Analitica)")]
    end

    API -->|"CRUD Transaccional"| PG
    API -->|"XADD evento de dominio"| Redis
    Redis -->|"XREADGROUP + XACK"| Worker
    Worker -->|"Proyeccion idempotente"| SQLite
```

### Por que Redis Streams + Proyeccion Propia (Database-per-Service)

En lugar de acoplar el Servicio B (Python) leyendo directamente las tablas SQL del Servicio A (Node.js), o usar llamadas HTTP sincronas que penalizarian la latencia del CRUD si el procesador analitico estuviera lento:

1. **Desacoplamiento temporal y de esquema**: El Servicio A publica eventos inmutables (`task.created`, `task.updated`, `task.completed`, `task.deleted`) en un **Redis Stream** (`taskflow:events`) en menos de 1 ms.
2. **Entrega confiable con Consumer Groups**: A diferencia de Redis Pub/Sub (donde los mensajes se pierden si el suscriptor se reinicia), **Redis Streams** con `XREADGROUP` y `XACK` retiene los eventos pendientes hasta que el worker Python confirma su procesamiento.
3. **Idempotencia**: El Servicio B registra cada `eventId` procesado en su propio almacen local (`processed_events`), garantizando metricas exactas incluso ante reintentos (*at-least-once delivery*).
4. **Aislamiento multi-usuario con JWT compartido**: Tanto el Servicio A como el Servicio B validan la firma `HS256` del JWT en la cabecera `Authorization: Bearer`, asegurando que cada usuario consulte y descargue unicamente sus propias tareas, metricas y notificaciones.

---

## 3. Decisiones de Ingenieria, SOLID y Patrones de Diseno

El **Servicio A** (`services/api/src/`) sigue **Clean Architecture** dividida en cuatro capas concentricas (`domain` -> `application` -> `infrastructure` -> `presentation`), donde las capas internas no importan ninguna libreria externa (`express`, `pg`, `ioredis`, `jsonwebtoken`).

### Patrones de Diseno Aplicados (con proposito real)

1. **Strategy Pattern (`src/application/strategies/SlaPolicyStrategy.ts`)**
   - *Problema real*: Distintas prioridades de tarea (`critical`, `high`, `medium`, `low`) requieren ventanas de tiempo limite (SLA de 4h, 24h, 72h, 168h), reglas distintas para clasificar si una tarea esta en riesgo (`at_risk` al superar el 75% de su ventana, `breached`, `completed_on_time`) y canales distintos de enrutamiento de notificaciones (`webhook-urgent`, `email-priority`, `email-standard`, `daily-digest`).
   - *Solucion*: Cada politica implementa `ISlaPolicyStrategy` y se resuelve mediante `SlaStrategyResolver`. Agregar una nueva politica corporativa no requiere tocar `if/else` ni `switch` dentro de los casos de uso.

2. **Repository Pattern (`ITaskRepository`, `IUserRepository`)**
   - *Problema real*: Evitar que las consultas SQL (`pg`) contaminen la logica de negocio y permitir pruebas unitarias rapidas sin depender de un motor PostgreSQL activo.
   - *Solucion*: Los casos de uso operan contra contratos del dominio, contando con dos implementaciones intercambiables: `PostgresTaskRepository` (produccion) e `InMemoryTaskRepository` (pruebas).

3. **Factory Pattern + Dependency Injection (`src/infrastructure/container/AppContainerFactory.ts`)**
   - *Problema real*: Centralizar el ensamblaje del grafo de dependencias (repositorios, publicador Redis vs. memoria, servicio JWT, hasher Bcrypt y casos de uso) segun el entorno de ejecucion sin acoplar las rutas HTTP a constructores concretos.
   - *Solucion*: `AppContainerFactory.create(config)` actua como *Composition Root*, inyectando abstracciones por constructor en cada caso de uso.

4. **Strategy Pattern para Exportadores en Servicio B (`services/analytics-worker/app/exporters.py`)**
   - Encapsula la serializacion de reportes bajo la interfaz `ReportExporter` (`JsonReportExporter` y `CsvReportExporter`), permitiendo incorporar nuevos formatos (ej. Parquet o PDF) sin alterar los endpoints de FastAPI.

### Aplicacion de Principios SOLID en Servicio A

| Principio | Implementacion Concreta en el Codigo |
| :--- | :--- |
| **S** — Single Responsibility | `Task.ts` valida invariantes y maquina de estados (`pending` / `in_progress` / `completed` / `cancelled`); `CreateTask.ts` orquesta persistencia y emision de eventos; `PostgresTaskRepository.ts` traduce filas SQL; `taskRoutes.ts` traduce HTTP y validacion Zod. |
| **O** — Open / Closed | `SlaStrategyResolver` acepta cualquier coleccion de `ISlaPolicyStrategy` por constructor sin modificar el resolvedor ni los casos de uso (verificado en `tests/domain-and-strategies.test.ts`). |
| **L** — Liskov Substitution | `PostgresTaskRepository` e `InMemoryTaskRepository` cumplen exactamente las mismas precondiciones y postcondiciones de `ITaskRepository`; lo mismo ocurre entre `RedisStreamEventPublisher` e `InMemoryEventPublisher`. |
| **I** — Interface Segregation | Puertos pequenos y cohesivos (`ITaskRepository`, `IUserRepository`, `IEventPublisher`, `ITokenService`, `IPasswordHasher`). `ListTasksUseCase` solo recibe `ITaskRepository`, sin depender de puertos de seguridad ni mensajeria. |
| **D** — Dependency Inversion | Todos los modulos bajo `src/application/use-cases/` dependen exclusivamente de interfaces definidas en `src/domain/repositories/`. |

---

## 4. Infraestructura, Linux y Seguridad

- **Contenedores sin privilegios (`non-root`)**: Las tres imagenes (`api`, `analytics-worker`, `web`) ejecutan sus procesos con usuarios sin privilegios (`node`, `appuser:10001`, `nginx:101`) utilizando builds multi-etapa para excluir compiladores y dependencias de desarrollo de la imagen final.
- **Cero credenciales hardcodeadas**: El Servicio A valida el entorno al arrancar con `Zod` (`src/infrastructure/config/env.ts`) y el Servicio B con `pydantic-settings` (`app/config.py`). Si falta `JWT_SECRET` o `DATABASE_URL`, el proceso falla explicitamente (*fail-fast*).
- **Proxy Inverso Nginx (`infra/nginx/nginx.conf`)**:
  - Limitacion de tasa (`limit_req_zone`) dedicada en `/api/auth/` (`15r/m`) para frenar ataques de fuerza bruta y `30r/s` en rutas generales.
  - Resolucion DNS dinamica (`resolver 127.0.0.11 valid=30s`) para evitar cachear IPs obsoletas si un contenedor se recrea.
  - Cabeceras de seguridad (`X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`) y logs de acceso en JSON estructurado.
- **Administracion Linux (`scripts/setup.sh`)**:
  - `./scripts/setup.sh init`: Genera secretos aleatorios en `.env` aplicando `umask 077` y `chmod 600`, y audita disponibilidad de puertos TCP con `ss -tuln`.
  - `./scripts/setup.sh provision-host [--dry-run]`: Crea el usuario de sistema `taskflow` sin shell interactiva (`/usr/sbin/nologin`), configura directorios con permisos `0750`, registra rotacion diaria en `/etc/logrotate.d/taskflow` e instala la unidad `systemd` (`taskflow.service`).
  - `./scripts/setup.sh validate`: Verifica la sintaxis real de `infra/nginx/nginx.conf` ejecutando `nginx -t` en contenedor aislado.

---

## 5. Despliegue en Produccion sobre AWS (Terraform)

En `infra/terraform/` se incluye la definicion completa de Infraestructura como Codigo con Terraform (`>= 1.7`), documentada en detalle en [docs/aws-production-architecture.md](docs/aws-production-architecture.md):

- **Red y computo**: VPC Multi-AZ con subredes publicas (ALB), privadas de aplicacion (**ECS Fargate** sin IP publica) y privadas de datos.
- **Datos y mensajeria**: **Amazon RDS PostgreSQL 16** cifrado (accesible a nivel de Security Group exclusivamente desde el Servicio A), **Amazon ElastiCache for Redis 7** y **Amazon S3** privado con ciclo de vida a 90 dias para reportes.
- **IAM de minimo privilegio**: Roles de tarea independientes por microservicio (`api_task_role`, `worker_task_role` limitado a `s3:PutObject/GetObject` en `reports/*`, y `web_task_role` sin permisos AWS) + inyeccion de secretos desde **AWS Secrets Manager**.
- **Observabilidad**: Logs centralizados en **CloudWatch**, Container Insights habilitado y alarma automatica sobre errores `HTTP 5xx` en el ALB.

---

## 6. Pruebas Automatizadas

### Servicio A (Vitest + Supertest)

Cubre invariantes de la entidad `Task`, calculo y extensibilidad OCP de estrategias SLA, emision de eventos de dominio en casos de uso, aislamiento entre usuarios y flujo HTTP completo con JWT:

```bash
cd services/api
npm install
npm test
```

### Servicio B (Pytest + FastAPI TestClient)

Verifica idempotencia ante eventos duplicados, calculo de tiempos promedio de resolucion, cumplimiento SLA, exportacion CSV/JSON y aislamiento por usuario mediante JWT:

```bash
cd services/analytics-worker
pytest -v
```

---

## 7. Que Mejoraria si Tuviera una Semana Mas

1. **Patron Transactional Outbox en el Servicio A**: Actualmente la escritura en PostgreSQL y el `XADD` en Redis ocurren en secuencia; si Redis cayera justo despues del `COMMIT` en PostgreSQL, se perderia ese evento. Incorporaria una tabla `outbox_events` escrita en la misma transaccion SQL y un *relay* asincrono hacia Redis Streams para garantizar consistencia eventual estricta (*at-least-once* garantizado desde origen).
2. **Dead-Letter Stream y Reclamacion de Mensajes Huerfanos (`XAUTOCLAIM`)**: Agregar un bucle periodico en el worker Python que reclame mensajes que lleven mas de 60 segundos sin `XACK` (por ejemplo, si un contenedor murio a mitad de proceso) y envie eventos corruptos tras N intentos fallidos a `taskflow:events:dlq` con alerta en CloudWatch.
3. **Proyeccion Distribuida para Escalar Horizontalmente el Worker**: Sustituir el archivo SQLite del Servicio B por **DynamoDB** o una base PostgreSQL dedicada al servicio de analitica, permitiendo levantar multiples replicas concurrentes del worker en ECS Fargate consumiendo en paralelo del mismo Consumer Group.
4. **Refresh Tokens con Rotacion y Revocacion**: Complementar el Access Token JWT de corta duracion (15 min) con un Refresh Token almacenado en cookie `HttpOnly; Secure; SameSite=Strict` respaldado en Redis para permitir cierre de sesion remoto inmediato.
5. **Observabilidad Distribuida (OpenTelemetry) y Pipeline CI/CD**: Propagar un identificador `trace_id` desde la peticion HTTP en Express, dentro de los metadatos del evento en Redis Streams, hasta el consumidor Python, junto con un workflow de GitHub Actions que ejecute tests, escaneo de imagenes con Trivy y despliegue a AWS autenticandose por OIDC (sin llaves IAM estaticas).
