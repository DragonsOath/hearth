CREATE TABLE `vault_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`service_id` text NOT NULL,
	`album_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT 'plain' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`done_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vault_folders_album` ON `vault_folders` (`service_id`,`album_id`);--> statement-breakpoint
CREATE TABLE `vault_invites` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`folder_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`used_at` text,
	`cancelled_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vault_invites_token` ON `vault_invites` (`token_hash`);--> statement-breakpoint
CREATE INDEX `vault_invites_person` ON `vault_invites` (`person_id`);--> statement-breakpoint
CREATE TABLE `vault_people` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text DEFAULT 'invited' NOT NULL,
	`user_id` text,
	`quota_gb` integer NOT NULL,
	`created_at` text NOT NULL,
	`removed_at` text
);
--> statement-breakpoint
CREATE INDEX `vault_people_user` ON `vault_people` (`user_id`);