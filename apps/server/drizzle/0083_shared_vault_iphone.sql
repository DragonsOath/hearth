CREATE TABLE `vault_iphone_sent` (
	`asset_id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`album_id` text NOT NULL,
	`sent_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `vault_iphone_sent_person` ON `vault_iphone_sent` (`person_id`);--> statement-breakpoint
CREATE TABLE `vault_iphones` (
	`person_id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`secret_id` text NOT NULL,
	`album_id` text NOT NULL,
	`created_at` text NOT NULL,
	`last_sync_at` text,
	`problem` text
);
