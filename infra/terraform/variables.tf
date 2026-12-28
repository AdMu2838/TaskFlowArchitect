variable "project_name" {
  description = "Prefijo de recursos del sistema"
  type        = string
  default     = "taskflow"
}

variable "environment" {
  description = "Entorno de despliegue (staging o prod)"
  type        = string
  default     = "prod"

  validation {
    condition     = contains(["staging", "prod"], var.environment)
    error_message = "El entorno debe ser staging o prod."
  }
}

variable "aws_region" {
  description = "Region principal de AWS"
  type        = string
  default     = "us-east-1"
}

variable "vpc_cidr" {
  description = "Bloque CIDR de la VPC"
  type        = string
  default     = "10.20.0.0/16"
}

variable "api_image" {
  description = "URI de imagen ECR para Servicio A (API Node.js)"
  type        = string
  default     = "123456789012.dkr.ecr.us-east-1.amazonaws.com/taskflow-api:latest"
}

variable "worker_image" {
  description = "URI de imagen ECR para Servicio B (Worker Python)"
  type        = string
  default     = "123456789012.dkr.ecr.us-east-1.amazonaws.com/taskflow-worker:latest"
}

variable "web_image" {
  description = "URI de imagen ECR para Servicio C (Frontend React)"
  type        = string
  default     = "123456789012.dkr.ecr.us-east-1.amazonaws.com/taskflow-web:latest"
}

variable "db_instance_class" {
  description = "Clase de instancia RDS PostgreSQL"
  type        = string
  default     = "db.t4g.micro"
}

variable "redis_node_type" {
  description = "Tipo de nodo ElastiCache Redis"
  type        = string
  default     = "cache.t4g.micro"
}
