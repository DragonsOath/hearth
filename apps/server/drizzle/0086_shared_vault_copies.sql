CREATE TABLE `vault_copies` (
	`folder_id` text PRIMARY KEY NOT NULL,
	`root_id` text NOT NULL,
	`path` text NOT NULL,
	`created_at` text NOT NULL,
	`last_sync_at` text,
	`problem` text
);
--> statement-breakpoint
CREATE TABLE `vault_copy_files` (
	`folder_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`file` text NOT NULL,
	`bytes` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vault_copy_files_pk` ON `vault_copy_files` (`folder_id`,`asset_id`);