terraform {
  required_version = ">= 1.6.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }
  }
}

provider "aws" {
  region = var.aws_region
}

variable "aws_region" {
  type    = string
  default = "us-east-1"
}

variable "env" {
  type    = string
  default = "prod"
}

variable "retention_days" {
  type    = number
  default = 30
}

# S3 bucket for raw & compacted replay chunks
resource "aws_s3_bucket" "replay_chunks" {
  bucket = "brightcone-replay-chunks-${var.env}"
}

resource "aws_s3_bucket_public_access_block" "replay_chunks" {
  bucket                  = aws_s3_bucket.replay_chunks.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "replay_chunks" {
  bucket = aws_s3_bucket.replay_chunks.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "replay_chunks" {
  bucket = aws_s3_bucket.replay_chunks.id

  # Raw per-batch objects expire quickly after compaction
  rule {
    id     = "expire-raw-batches"
    status = "Enabled"
    filter { prefix = "raw/" }
    expiration { days = 7 }
  }

  # Compacted session chunks follow retention policy
  rule {
    id     = "expire-session-chunks"
    status = "Enabled"
    filter { prefix = "sessions/" }
    expiration { days = var.retention_days }
  }
}

# CORS allows dashboard browsers to stream presigned replay chunks
resource "aws_s3_bucket_cors_configuration" "replay_chunks" {
  bucket = aws_s3_bucket.replay_chunks.id
  cors_rule {
    allowed_methods = ["GET", "HEAD"]
    allowed_origins = ["https://app.brightcone.ai"]
    allowed_headers = ["*"]
    max_age_seconds = 300
  }
}

# Production MSK Kafka topic sizing reference:
#   replay.raw.v1            -> 96 partitions, 72h retention, RF=3, min.insync.replicas=2
#   replay.events.v1         -> 48 partitions, 24h retention, RF=3, min.insync.replicas=2
#   replay.session-closed.v1 -> 24 partitions, 7d  retention, RF=3, min.insync.replicas=2
#   replay.deletes.v1        ->  6 partitions, 30d retention, RF=3, min.insync.replicas=2
#   replay.dlq.v1            -> 12 partitions, 14d retention, RF=3, min.insync.replicas=2

output "replay_chunks_bucket" {
  value = aws_s3_bucket.replay_chunks.bucket
}