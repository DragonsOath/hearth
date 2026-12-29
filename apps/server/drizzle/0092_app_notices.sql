CREATE TABLE `app_notices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`channel_id` text NOT NULL,
	`category` text NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`severity` text NOT NULL,
	`path` text DEFAULT '/' NOT NULL,
	`at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `app_notices_channel` ON `app_notices` (`channel_id`,`id`);