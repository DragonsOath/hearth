CREATE TABLE `importer_entries` (
	`source_id` text NOT NULL,
	`track_id` text NOT NULL,
	`position` integer NOT NULL,
	`removed_at` text,
	PRIMARY KEY(`source_id`, `track_id`)
);
--> statement-breakpoint
CREATE INDEX `importer_entries_track` ON `importer_entries` (`track_id`);--> statement-breakpoint
CREATE TABLE `importer_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`subscribed` integer DEFAULT false NOT NULL,
	`interval` text DEFAULT '1d' NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`last_sync` text,
	`next_sync` text,
	`plex_playlist` text,
	`plex_synced` text,
	`error` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `importer_tracks` (
	`id` text PRIMARY KEY NOT NULL,
	`source_key` text NOT NULL,
	`source_url` text NOT NULL,
	`source_title` text NOT NULL,
	`channel` text,
	`duration` integer,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_try` text,
	`error` text,
	`tags` text,
	`confidence` integer,
	`review` text,
	`candidates` text,
	`staged` text,
	`path` text,
	`bytes` integer,
	`sha256` text,
	`plex_key` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `importer_tracks_source_key` ON `importer_tracks` (`source_key`);--> statement-breakpoint
CREATE INDEX `importer_tracks_status` ON `importer_tracks` (`status`);