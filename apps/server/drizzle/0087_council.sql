CREATE TABLE `council_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`council_id` text NOT NULL,
	`at` text NOT NULL,
	`author` text NOT NULL,
	`kind` text NOT NULL,
	`round` integer DEFAULT 0 NOT NULL,
	`body` text NOT NULL,
	`devil` integer DEFAULT 0 NOT NULL,
	`step` integer
);
--> statement-breakpoint
CREATE INDEX `council_messages_council` ON `council_messages` (`council_id`,`id`);--> statement-breakpoint
CREATE TABLE `councils` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`task` text NOT NULL,
	`background` text DEFAULT '' NOT NULL,
	`project` text NOT NULL,
	`phase` text DEFAULT 'draft' NOT NULL,
	`round` integer DEFAULT 0 NOT NULL,
	`max_rounds` integer DEFAULT 3 NOT NULL,
	`attempt` integer DEFAULT 0 NOT NULL,
	`drafted_by` text,
	`running` integer DEFAULT 0 NOT NULL,
	`stopped` text,
	`seats` text DEFAULT '{}' NOT NULL,
	`steps` text DEFAULT '[]' NOT NULL,
	`actions` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
