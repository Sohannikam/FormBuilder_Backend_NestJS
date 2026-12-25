-- Run this migration on an existing database created before embed-usage tracking
ALTER TABLE `ab_form_config`
  ADD COLUMN `is_embedded` tinyint(1) NOT NULL DEFAULT 0 AFTER `is_lead_form`,
  ADD COLUMN `embed_count` int(11) NOT NULL DEFAULT 0 AFTER `is_embedded`,
  ADD COLUMN `last_embedded_url` varchar(500) DEFAULT NULL AFTER `embed_count`,
  ADD COLUMN `last_embedded_at` datetime DEFAULT NULL AFTER `last_embedded_url`;
