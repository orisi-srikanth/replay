# Terraform variables for Brightcone Replay edge and Google Cloud Load Balancer.

variable "gcp_project_id" {
  type        = string
  description = "Google Cloud project ID hosting the FastAPI Collectors."
}

variable "gcp_region" {
  type        = string
  default     = "us-central1"
  description = "Primary region for Cloud Run Collector service."
}

variable "ingest_domain" {
  type        = string
  default     = "ingest.brightcone.ai"
  description = "Public HTTPS ingestion hostname."
}

variable "collector_image" {
  type        = string
  description = "Container image built from backend/Dockerfile."
}

variable "cloudflare_zone_id" {
  type        = string
  description = "Cloudflare DNS zone ID for brightcone.ai."
}
