# Arquitectura de Produccion en AWS — TaskFlow Architect

Este documento detalla las decisiones de diseno para llevar **TaskFlow Architect** a produccion sobre AWS, respaldadas por las definiciones de Terraform ubicadas en `infra/terraform/`.

---

## 1. Diagrama de Topologia en AWS

```mermaid
flowchart TB
    Internet["Clientes HTTPS (Internet)"] --> ALB["Application Load Balancer (Subredes Publicas 2 AZs)"]

    subgraph VPC["VPC 10.20.0.0/16 (Multi-AZ)"]
        subgraph Public["Subredes Publicas"]
            ALB
            NAT["NAT Gateway"]
        end

        subgraph PrivateApp["Subredes Privadas de Aplicacion (ECS Fargate)"]
            Web["ECS Service: Web (React + Nginx Unprivileged, x2)"]
            API["ECS Service: API Principal (Node.js/TS, x2)"]
            Worker["ECS Service: Analytics Worker (Python/FastAPI, x1)"]
        end

        subgraph PrivateData["Subredes Privadas de Datos"]
            RDS[("Amazon RDS PostgreSQL 16 Multi-AZ")]
            Redis[("Amazon ElastiCache Redis 7")]
        end
    end

    ALB -->|"/* (default)"| Web
    ALB -->|"/api/*"| API
    ALB -->|"/analytics/*"| Worker

    API -->|"TCP 5432 (SG exclusivo API)"| RDS
    API -->|"XADD taskflow:events"| Redis
    Worker -->|"XREADGROUP analytics_workers"| Redis

    Worker -->|"PutObject / GetObject (reports/*)"| S3[("Amazon S3 Bucket Privado (SSE-AES256)")]
    Secrets["AWS Secrets Manager (DATABASE_URL, JWT_SECRET)"] -.->|"Inyeccion en arranque"| API
    Secrets -.->|"Inyeccion en arranque"| Worker
    CW["Amazon CloudWatch (Logs + Container Insights + Alarmas 5xx)"] -.-> PrivateApp
```

---

## 2. Mapeo del Entorno Local hacia Servicios Administrados AWS

| Componente Local (`docker-compose.yml`) | Equivalente en AWS (`infra/terraform/`) | Justificacion Operativa |
| :--- | :--- | :--- |
| `gateway` (Nginx Reverse Proxy) | **Application Load Balancer (ALB)** | Enrutamiento L7 por path (`/api/*`, `/analytics/*`, `/*`), terminacion TLS con ACM y health checks nativos por servicio. |
| `api`, `analytics-worker`, `web` | **Amazon ECS on AWS Fargate** | Ejecucion serverless de contenedores sin administrar parches del sistema operativo ni instancias EC2 subyacentes. |
| `postgres:16-alpine` | **Amazon RDS for PostgreSQL 16 (Multi-AZ)** | Failover automatico entre zonas de disponibilidad, backups diarios con retencion de 7 dias y cifrado KMS/AES-256 en reposo. |
| `redis:7-alpine` | **Amazon ElastiCache for Redis 7** | Baja latencia sub-milisegundo para Redis Streams (`XADD` / `XREADGROUP`) con replicacion primaria-secundaria y failover automatico. |
| Exportacion local CSV/JSON | **Amazon S3 (Bucket Privado)** | Almacenamiento durable de reportes historicos con bloqueo total de acceso publico, cifrado SSE-S3 y expiracion automatica a 90 dias. |
| Variables `.env` (`chmod 600`) | **AWS Secrets Manager** | Cero credenciales en texto plano dentro de variables de entorno o repositorios; rotacion centralizada e inyeccion directa al iniciar la tarea ECS. |
| Logs JSON por `stdout` | **Amazon CloudWatch Logs & Alarms** | Retencion estructurada de 30 dias, metricas con Container Insights y alarma automatica ante picos de respuestas `HTTP 5xx`. |

---

## 3. Seguridad y Principio de Minimo Privilegio (IAM y Red)

### Aislamiento en Red (Defense in Depth)
1. **Tres niveles de subredes**: Solo el ALB reside en subredes publicas. Las tareas Fargate corren con `assign_public_ip = false` en subredes privadas de aplicacion, mientras que RDS y ElastiCache viven en subredes privadas de datos sin ruta directa desde Internet.
2. **Security Groups encadenados por identidad**:
   - `api_task`, `worker_task` y `web_task` unicamente aceptan paquetes TCP provenientes del Security Group del ALB.
   - `rds-sg` acepta conexiones en el puerto `5432` **exclusivamente** desde `api-sg`. Ni el frontend ni el worker Python pueden abrir sockets hacia PostgreSQL, reforzando a nivel de red el patron *Database-per-Service*.
   - `redis-sg` acepta conexiones en `6379` unicamente desde `api-sg` y `worker-sg`.

### Separacion Estricta de Roles IAM (`infra/terraform/iam.tf`)
Se evita el antipatron de compartir un rol comodin entre todos los microservicios:
- **`ecs_execution_role`**: Usado solo por el agente de Fargate al iniciar el contenedor. Tiene permiso `secretsmanager:GetSecretValue` restringido exactamente a los ARNs de `jwt-secret` y `database-url` (nunca `Resource = "*"`).
- **`api_task_role`**: Sin permisos sobre S3 ni otros recursos de cuenta; su comunicacion ocurre dentro de la VPC hacia RDS y Redis.
- **`worker_task_role`**: Autorizado unicamente para `s3:PutObject` y `s3:GetObject` bajo el prefijo `${bucket_arn}/reports/*`. No puede listar ni borrar buckets.
- **`web_task_role`**: Rol vacio sin permisos sobre APIs de AWS, reduciendo la superficie de ataque en la capa de presentacion estatica.

---

## 4. Consideraciones de Escalabilidad y Costos

- **Escalamiento horizontal diferenciado**: `api` y `web` son completamente *stateless* y corren con `desired_count = 2` repartidos en dos zonas de disponibilidad. `analytics-worker` se configura inicialmente con `desired_count = 1` porque mantiene su proyeccion analitica embebida en SQLite; para escalar el worker a multiples consumidores paralelos bajo el mismo Consumer Group de Redis (`analytics_workers`), la proyeccion local se migraria a **Amazon DynamoDB** (clave de particion `user_id`, clave de orden `task_id`) manteniendo la misma interfaz `AnalyticsStore`.
- **Optimizacion de costos**: Instancias Graviton ARM64 (`db.t4g.micro`, `cache.t4g.micro`) reducen aproximadamente un 20% la relacion costo/rendimiento frente a x86. En entornos de *staging*, Terraform desactiva automaticamente `multi_az` en RDS y reduce ElastiCache a un nodo.
