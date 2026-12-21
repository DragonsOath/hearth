CREATE TABLE `drive_health_samples` (
	`drive_key` text NOT NULL,
	`at` text NOT NULL,
	`verdict` text NOT NULL,
	`temperature_c` integer,
	`power_on_hours` integer,
	`power_cycles` integer,
	`reallocated` integer,
	`pending` integer,
	`uncorrectable` integer,
	`crc_errors` integer,
	`media_errors` integer,
	`wear_percent` integer,
	`kernel_errors` integer,
	PRIMARY KEY(`drive_key`, `at`)
);
