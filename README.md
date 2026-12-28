# TaskFlow Architect

Gestión de tareas con reportes por usuario y notificaciones simuladas. La API guarda la tarea y su evento en PostgreSQL en una sola operación. Un worker procesa los eventos de Redis Streams y calcula las métricas sin consultar las tablas de la API.

[Inicio](#inicio) · [Arquitectura](#arquitectura) · [Decisiones](#decisiones-de-diseño) · [Pruebas](#pruebas) · [AWS](docs/aws-production-architecture.md)

## Inicio

Desde la raíz del repositorio, con Docker y Docker Compose v2 o posterior:

```bash
docker compose up --build
```

Abrí **[localhost:8080](http://localhost:8080)** cuando el gateway esté listo. No hace falta copiar `.env`, instalar dependencias locales ni tener una cuenta de AWS. `init-secrets` genera las claves en el primer arranque y termina con código 0. Es normal que ese contenedor quede detenido.

### Demo en dos minutos

1. Creá una cuenta con tu correo y una contraseña de al menos ocho caracteres.
2. Creá dos tareas. Asigná prioridad **Crítica** a una y **Media** a la otra.
3. Marcá la primera como completada y pulsá **Disparar / Actualizar Reporte**. Con una cuenta nueva verás una pendiente, una completada y 50 % de completitud. La actualización es asíncrona: si el worker sigue procesando, repetí la consulta.
4. Descargá el CSV o JSON. El tiempo promedio se calcula sobre tareas completadas. Las canceladas no entran en el denominador de la tasa de completitud.
5. Eliminá una tarea y consultá el reporte de nuevo. La tarea sale del recuento; las notificaciones conservan el historial. Otra cuenta empieza con la lista y el reporte vacíos.

| Recurso | Dirección |
| --- | --- |
| Estado de la API | [GET /api/health](http://localhost:8080/api/health) |
| Contrato de tareas y autenticación | [OpenAPI en el repositorio](services/api/openapi.yaml) · [GET /api/openapi.yaml](http://localhost:8080/api/openapi.yaml) |
| Estado del worker | [GET /analytics/health](http://localhost:8080/analytics/health) |
| Reportes y notificaciones | [Documentación interactiva](http://localhost:8080/analytics/docs) |

`docker compose ps` muestra el estado de cada servicio. Para diagnosticar fallos: `docker compose logs --tail 50 api analytics-worker`. `docker compose down` conserva los volúmenes. **Añadir `-v` elimina los datos y secretos locales.**

## Arquitectura

![Nginx dirige el tráfico a React, a la API de tareas y al worker de reportes. La API escribe en PostgreSQL y publica en Redis Streams. El worker actualiza SQLite.](docs/diagrams/architecture.svg)

[Ampliar el diagrama](docs/diagrams/architecture.svg) · [Editar en draw.io](docs/diagrams/architecture.drawio)

| Servicio | Responsabilidad |
| --- | --- |
| A · Node.js, TypeScript y Express | Registro, login, JWT, CRUD, validación de propiedad, plazos y publicación de eventos. |
| B · Python y FastAPI | Procesar eventos, guardar la vista analítica en SQLite, simular notificaciones de creación y finalización, exportar JSON y CSV. |
| C · React y TypeScript | Mostrar tareas, filtros, errores y reportes. Al cerrar sesión cancela solicitudes y temporizadores y descarta el estado de la cuenta. |

Nginx enruta `/`, `/api/*` y `/analytics/*` por `edge_net`. La API y el worker también se conectan a `data_net`, la red interna de PostgreSQL y Redis. SQLite reside en el volumen `analytics_data` del worker. Las flechas discontinuas indican eventos.

### Qué ocurre al completar una tarea

```mermaid
sequenceDiagram
    actor U as Usuario
    participant C as Cliente web
    participant A as API
    participant P as PostgreSQL
    participant R as Redis Streams
    participant B as Worker
    participant S as SQLite
    U->>C: Completar tarea
    C->>A: PATCH /api/tasks/{id}/status + JWT
    A->>P: Actualizar versión e insertar evento en outbox
    P-->>A: Operación confirmada
    A-->>C: 200 y tarea actualizada
    Note over A,R: Publicación independiente de la petición HTTP
    A->>P: Bloquear lote de eventos pendientes
    A->>R: XADD task.completed
    alt Redis confirma la escritura
        A->>P: Retirar lote publicado y confirmar
        B->>R: XREADGROUP
        R-->>B: Evento con ID y versión
        B->>S: Guardar evento, tarea y notificación
        B->>R: XACK y XDEL
    else Redis no responde
        A->>P: Deshacer retiro del lote y reintentar
    end
    C->>B: POST /analytics/reports?format=json + JWT
    B->>S: Consultar métricas del usuario
    B-->>C: Reporte y últimas notificaciones
```

### Consistencia y recuperación

- **Transactional Outbox.** [PostgresTaskRepository](services/api/src/infrastructure/database/PostgresTaskRepository.ts) guarda la mutación y el evento en una sentencia SQL. Una versión obsoleta produce `409` y no genera otro evento. El [publicador](services/api/src/infrastructure/messaging/OutboxRelay.ts) procesa lotes de hasta 25 eventos. Si Redis falla, el lote queda pendiente en PostgreSQL. La API puede seguir aceptando cambios y su estado indica `degraded`.
- **Reintentos.** Si un proceso cae entre `XADD` y la confirmación en PostgreSQL, puede publicar dos veces. El [worker](services/analytics-worker/app/worker.py) conserva los identificadores procesados y la versión de cada tarea, también después de eliminarla. Así evita duplicar notificaciones o restaurar una tarea por un evento atrasado.
- **Mensajes pendientes.** `XAUTOCLAIM` recupera entregas sin confirmar tras 60 segundos de inactividad. Al tercer intento, los mensajes con formato inválido pasan a `taskflow:events:dlq`. Los errores transitorios de almacenamiento se reintentan. El healthcheck devuelve `503` si el consumidor deja de ejecutarse.
- **Límite explícito.** Hay un solo grupo de consumo. Tras persistir cada evento, el worker lo confirma y retira del stream. Antes de añadir otro grupo habría que cambiar esa política. Perder Redis después de publicar o perder SQLite requiere reconciliar datos; la outbox no constituye un respaldo histórico.

## Decisiones de diseño

La API separa `domain`, `application`, `infrastructure` y `presentation`. El dominio conoce las reglas de la tarea. Los casos de uso dependen de contratos; las rutas HTTP y los adaptadores concretos quedan fuera.

| Decisión | Por qué se usa |
| --- | --- |
| [Repository](services/api/src/domain/repositories/ITaskRepository.ts) | Expone consultas y una operación atómica para tarea y evento. Permite probar los casos de uso en memoria y comprobar el SQL real en integración. |
| [Factory e inyección de dependencias](services/api/src/infrastructure/container/AppContainerFactory.ts) | Elige implementaciones y ensambla los casos de uso por constructor. Las rutas no crean conexiones ni conocen el mecanismo de publicación. |
| [Strategy para SLA](services/api/src/application/strategies/SlaPolicyStrategy.ts) | Las políticas actuales comparten el cálculo y cambian el plazo y el canal. El resolvedor admite sustituir una política completa. Crítica: 4 h; alta: 24 h; media: 72 h; baja: 168 h. |
| [Exportadores](services/analytics-worker/app/exporters.py) | El mismo reporte genera JSON o CSV. El formateo conserva los ceros y distingue una métrica sin muestras. |

**SOLID en el código.** `Task` valida cambios de estado y propiedad; `UpdateTask` coordina la operación y el repositorio persiste (responsabilidad única). El test de la política crítica sustituye la estrategia sin modificar el caso de uso (abierto/cerrado). Los repositorios comparten el contrato de escritura y rechazan versiones obsoletas (sustitución). Contratos separados para tokens, contraseñas y almacenamiento evitan dependencias innecesarias (segregación e inversión).

## Configuración, Linux y seguridad

- Solo se publican puertos en `127.0.0.1`: Nginx `8080`, API `3000` y worker `8000`. Usá el gateway para aplicar sus límites por IP. Los accesos directos sirven para depuración. Los puertos se pueden cambiar en [`.env.example`](.env.example) copiándolo a `.env`.
- `init-secrets` genera dos valores aleatorios independientes de 32 bytes. Los archivos quedan en volúmenes separados y se montan en solo lectura en sus consumidores. El worker no recibe la contraseña de PostgreSQL. También se pueden definir `POSTGRES_PASSWORD` y `JWT_SECRET` **antes del primer arranque**; cambiar un valor persistido requiere una rotación coordinada.
- **Actualización desde una versión anterior:** si ya existe `pg_data`, configurá la contraseña vigente de PostgreSQL antes del primer inicio con la nueva versión. Generar otra clave no modifica una base ya inicializada. Conservá los volúmenes y hacé una copia antes de migrar. Un nuevo secreto JWT invalida las sesiones anteriores.
- La API valida entradas con Zod y almacena contraseñas con bcrypt. La API y el worker validan JWT `HS256` y usan `sub` para limitar las consultas por usuario. El token dura 8 horas por defecto y el cliente lo conserva en `localStorage`.
- [Nginx](infra/nginx/nginx.conf) limita autenticación a 15 peticiones/minuto por IP y tráfico general a 30/segundo, con ráfagas configuradas. Los tres servicios de aplicación se ejecutan sin privilegios de root.

| Comando opcional | Función |
| --- | --- |
| `./scripts/setup.sh init` | Antes del primer arranque, crea `.env` con secretos aleatorios y permisos `0600`. Respeta un archivo existente. |
| `./scripts/setup.sh validate` | Comprueba Nginx en un contenedor y valida Compose. |
| `./scripts/setup.sh provision-host --dry-run` | Simula el aprovisionamiento del host sin cambios. |
| `sudo ./scripts/setup.sh provision-host` | Solo en un host Linux dedicado con Docker, systemd y logrotate. Instala el proyecto en `/opt/taskflow`, preserva el `.env` de destino, configura permisos y habilita `taskflow.service`. Para iniciarlo: `sudo systemctl start taskflow`. |

## Pruebas

El [workflow de GitHub Actions](.github/workflows/ci.yml) comprueba tipos, pruebas, contrato OpenAPI, Nginx, Compose, navegador, imagen AWS y Terraform. No despliega recursos.

Para ejecutar las pruebas de desarrollo desde la raíz, usá Node.js 22 y Python 3.12:

```bash
npm --prefix services/api ci
npm --prefix services/api run typecheck
npm --prefix services/api test

cd services/analytics-worker
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-dev.txt
.venv/bin/python -m pytest -q
cd ../..

npm --prefix services/web ci
npm --prefix services/web run typecheck
```

Para la prueba integral en Linux con Docker y Chromium:

```bash
cd services/web
npx playwright install --with-deps chromium
cd ../..
bash scripts/integration.sh
```

Si ya tenés Chromium instalado, podés omitir su instalación y usar `CHROMIUM_PATH=/usr/bin/chromium bash scripts/integration.sh`. El script crea un proyecto Compose aislado con puertos dinámicos. Prueba el navegador, dos cuentas, registros concurrentes, la caída de Redis, mensajes huérfanos, la cola de errores y la persistencia tras recrear contenedores. Al terminar elimina los recursos de ese proyecto de prueba.

## Producción en AWS

![Arquitectura de TaskFlow en AWS: el ALB dirige el tráfico a tres servicios en ECS Fargate. La API guarda las tareas en RDS y publica eventos en ElastiCache. El worker mantiene la vista analítica en EFS y archiva los reportes en S3.](docs/diagrams/aws-architecture.svg)

[Ampliar el diagrama](docs/diagrams/aws-architecture.svg) · [Editar en draw.io](docs/diagrams/aws-architecture.drawio) · [Guía de despliegue](docs/aws-production-architecture.md)

La propuesta de producción usa dos zonas de disponibilidad y los valores predeterminados de [Terraform](infra/terraform/). El entorno local no necesita recursos de AWS.

## Qué mejoraría con una semana más

1. **Recuperación ante pérdida de datos:** reconstruir la vista desde una instantánea versionada y probar restauraciones. Medir la antigüedad de la outbox y alertar por mensajes en la DLQ.
2. **Escalado:** migrar SQLite a un almacén administrado del worker y paginar las consultas. Hoy hay un único escritor y el reporte carga todas las tareas del usuario.
3. **Sesiones:** reducir la vida del token de acceso, incorporar renovación con rotación y revocación, y revisar la protección frente a XSS y CSRF.
4. **Operación:** automatizar despliegues con OIDC, separar las migraciones del arranque de la API y ensayar una reversión en staging.
