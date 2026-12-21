CREATE TABLE `account_icons` (
	`account_id` text PRIMARY KEY NOT NULL,
	`bytes` blob,
	`mime` text,
	`digest` text,
	`source` text,
	`checked_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "account_icons_mime" CHECK("mime" IS NULL OR "mime" IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/x-icon')),
	CONSTRAINT "account_icons_source" CHECK("source" IS NULL OR "source" IN ('server', 'site')),
	CONSTRAINT "account_icons_whole" CHECK(("bytes" IS NULL) = ("mime" IS NULL))
);
