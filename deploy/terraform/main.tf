# Infrastructure blueprint: Cloudflare WAF + Google Cloud Global HTTPS Load Balancer + Stateless FastAPI Collectors.

terraform {
  required_version = ">= 1.6.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 4.0"
    }
  }
}

provider "google" {
  project = var.gcp_project_id
  region  = var.gcp_region
}

resource "google_compute_global_address" "ingest_ip" {
  name = "brightcone-ingest-ip"
}

resource "google_compute_managed_ssl_certificate" "ingest_cert" {
  name = "brightcone-ingest-cert"
  managed {
    domains = [var.ingest_domain]
  }
}

resource "google_compute_ssl_policy" "modern_tls" {
  name            = "brightcone-modern-tls"
  profile         = "MODERN"
  min_tls_version = "TLS_1_2"
}

resource "google_compute_security_policy" "cloud_armor_ingest" {
  name = "brightcone-ingest-armor"

  rule {
    action   = "throttle"
    priority = 1000
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
    rate_limit_options {
      conform_action = "allow"
      exceed_action  = "deny(429)"
      enforce_on_key = "IP"
      rate_limit_threshold {
        count        = 120
        interval_sec = 60
      }
    }
  }

  rule {
    action   = "allow"
    priority = 2147483647
    match {
      versioned_expr = "SRC_IPS_V1"
      config {
        src_ip_ranges = ["*"]
      }
    }
  }
}

resource "google_cloud_run_v2_service" "collector" {
  name     = "brightcone-collector"
  location = var.gcp_region
  ingress  = "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER"

  template {
    scaling {
      min_instance_count = 2
      max_instance_count = 10
    }
    containers {
      image = var.collector_image
      ports {
        container_port = 8080
      }
      startup_probe {
        http_get {
          path = "/readyz"
          port = 8080
        }
      }
      liveness_probe {
        http_get {
          path = "/livez"
          port = 8080
        }
      }
    }
  }
}

resource "google_compute_region_network_endpoint_group" "collector_neg" {
  name                  = "brightcone-collector-neg"
  network_endpoint_type = "SERVERLESS"
  region                = var.gcp_region
  cloud_run {
    service = google_cloud_run_v2_service.collector.name
  }
}

resource "google_compute_backend_service" "collector_backend" {
  name            = "brightcone-collector-backend"
  protocol        = "HTTP"
  security_policy = google_compute_security_policy.cloud_armor_ingest.id
  backend {
    group = google_compute_region_network_endpoint_group.collector_neg.id
  }
}

resource "google_compute_url_map" "ingest_url_map" {
  name            = "brightcone-ingest-url-map"
  default_service = google_compute_backend_service.collector_backend.id
}

resource "google_compute_target_https_proxy" "ingest_https_proxy" {
  name             = "brightcone-ingest-https-proxy"
  url_map          = google_compute_url_map.ingest_url_map.id
  ssl_certificates = [google_compute_managed_ssl_certificate.ingest_cert.id]
  ssl_policy       = google_compute_ssl_policy.modern_tls.id
}

resource "google_compute_global_forwarding_rule" "ingest_https" {
  name       = "brightcone-ingest-https-forwarding"
  target     = google_compute_target_https_proxy.ingest_https_proxy.id
  port_range = "443"
  ip_address = google_compute_global_address.ingest_ip.address
}

resource "cloudflare_record" "ingest_a" {
  zone_id = var.cloudflare_zone_id
  name    = "ingest"
  content = google_compute_global_address.ingest_ip.address
  type    = "A"
  proxied = true
}
