CREATE TABLE `season_news` (
	`show_key` text NOT NULL,
	`season` integer NOT NULL,
	`title` text NOT NULL,
	`year` integer,
	`tvdb` integer,
	`tmdb` integer,
	`last_followed` integer NOT NULL,
	`status` text NOT NULL,
	`phase` text,
	`air_date` text,
	`in_sonarr` integer DEFAULT false NOT NULL,
	`job_id` text,
	`asked_at` text,
	`asked_phase` text,
	`card` text,
	`decided_at` text,
	`missing_at` text,
	`arrived_at` text,
	`note` text,
	`checked_at` text NOT NULL,
	`next_check_at` text,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`show_key`, `season`)
);
--> statement-breakpoint
CREATE INDEX `season_news_job_idx` ON `season_news` (`job_id`);--> statement-breakpoint
CREATE TABLE `season_rows` (
	`service_id` text PRIMARY KEY NOT NULL,
	`enabled` integer,
	`tiles` text NOT NULL,
	`placed` text,
	`last_run_at` text,
	`last_result` text,
	`ok` integer,
	`updated_at` text NOT NULL
);
