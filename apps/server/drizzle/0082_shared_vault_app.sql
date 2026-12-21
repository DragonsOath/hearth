CREATE TABLE `vault_app_keys` (
	`key_hash` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `vault_app_keys_person` ON `vault_app_keys` (`person_id`);--> statement-breakpoint
ALTER TABLE `vault_folders` ADD `created_by` text;