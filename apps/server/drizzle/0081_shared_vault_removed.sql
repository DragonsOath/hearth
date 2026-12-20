CREATE TABLE `vault_removed` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`checksum` text,
	`owner_id` text,
	`bytes` integer,
	`removed_at` text NOT NULL,
	`noted_at` text
);
--> statement-breakpoint
CREATE INDEX `vault_removed_checksum` ON `vault_removed` (`checksum`);--> statement-breakpoint
CREATE INDEX `vault_removed_owner` ON `vault_removed` (`owner_id`);