CREATE TABLE `tv_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_code` text NOT NULL,
	`status` text NOT NULL,
	`user_agent` text,
	`label` text,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`decided_at` text,
	`used_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tv_links_user_code_unique` ON `tv_links` (`user_code`);--> statement-breakpoint
ALTER TABLE `sessions` ADD `label` text;