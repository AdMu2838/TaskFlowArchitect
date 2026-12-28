output "alb_dns_name" {
  description = "Punto de entrada publico del Application Load Balancer"
  value       = aws_lb.main.dns_name
}

output "ecs_cluster_name" {
  description = "Cluster ECS Fargate desplegado"
  value       = aws_ecs_cluster.main.name
}

output "reports_s3_bucket" {
  description = "Bucket S3 privado para reportes CSV/JSON"
  value       = aws_s3_bucket.reports.bucket
}
