CREATE TABLE `hidden_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`account_id` text NOT NULL,
	`entry_file` text NOT NULL,
	`entry_key` text NOT NULL,
	`entry_line` integer,
	`verdict` text NOT NULL,
	`message_id` text,
	`sealed` blob,
	`hidden_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "hidden_messages_verdict" CHECK("verdict" IN ('matched', 'uncertain'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `hidden_messages_once` ON `hidden_messages` (`account_id`,`message_id`,`entry_file`,`entry_key`);--> statement-breakpoint
CREATE INDEX `hidden_messages_owner_at` ON `hidden_messages` (`owner_id`,`hidden_at`);--> statement-breakpoint
CREATE INDEX `hidden_messages_at` ON `hidden_messages` (`hidden_at`);