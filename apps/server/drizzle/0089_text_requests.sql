CREATE TABLE `text_message_pictures` (
	`message_id` integer PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `text_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`direction` text NOT NULL,
	`phone` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`request_id` text,
	`relay_ref` text,
	`sent_at` text
);
--> statement-breakpoint
CREATE INDEX `text_messages_phone` ON `text_messages` (`phone`,`at`);--> statement-breakpoint
CREATE INDEX `text_messages_status` ON `text_messages` (`direction`,`status`);--> statement-breakpoint
CREATE INDEX `text_messages_ref` ON `text_messages` (`relay_ref`);--> statement-breakpoint
CREATE TABLE `text_people` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`phone` text NOT NULL,
	`status` text NOT NULL,
	`vault_person_id` text,
	`created_at` text NOT NULL,
	`last_text_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `text_people_phone` ON `text_people` (`phone`);--> statement-breakpoint
CREATE TABLE `text_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`at` text NOT NULL,
	`person_id` text,
	`phone` text NOT NULL,
	`text` text NOT NULL,
	`state` text NOT NULL,
	`title` text,
	`seasons` text,
	`service_id` text,
	`job_id` text,
	`have` text,
	`told` integer DEFAULT false NOT NULL,
	`question` text,
	`candidates` text,
	`note` text,
	`test` integer DEFAULT false NOT NULL,
	`decided_via` text,
	`announced_at` text,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `text_requests_state` ON `text_requests` (`state`);--> statement-breakpoint
CREATE INDEX `text_requests_job` ON `text_requests` (`job_id`);--> statement-breakpoint
CREATE INDEX `text_requests_phone` ON `text_requests` (`phone`,`at`);