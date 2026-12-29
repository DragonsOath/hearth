CREATE TABLE `season_follow_sync` (
	`service_id` text PRIMARY KEY NOT NULL,
	`cursor` text,
	`last_tried_at` text,
	`last_sync_at` text,
	`error` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `season_follows` (
	`service_id` text NOT NULL,
	`app` text NOT NULL,
	`account_id` text NOT NULL,
	`account_name` text NOT NULL,
	`show_key` text NOT NULL,
	`server_show_id` text NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`tvdb` integer,
	`tmdb` integer,
	`imdb` text,
	`season` integer NOT NULL,
	`state` text NOT NULL,
	`finished_by` text,
	`finished_at` text,
	`last_played_at` text NOT NULL,
	`plays` text NOT NULL,
	`watched` integer NOT NULL,
	`total` integer NOT NULL,
	`source` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`service_id`, `account_id`, `show_key`, `season`)
);
--> statement-breakpoint
CREATE INDEX `season_follows_show_idx` ON `season_follows` (`show_key`,`state`);--> statement-breakpoint
CREATE INDEX `season_follows_server_show_idx` ON `season_follows` (`service_id`,`server_show_id`);