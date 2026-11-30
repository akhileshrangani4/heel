PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_agent_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`owner_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`kind` text NOT NULL,
	`details` text NOT NULL,
	`why` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`account_id` text,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "agent_requests_kind" CHECK("kind" IN ('connection', 'rename')),
	CONSTRAINT "agent_requests_status" CHECK("status" IN ('pending', 'approved', 'rejected', 'superseded', 'expired', 'connected'))
);
--> statement-breakpoint
INSERT INTO `__new_agent_requests`("id", "org_id", "owner_id", "agent_id", "kind", "details", "why", "status", "created_at", "expires_at", "decided_by", "decided_at", "account_id") SELECT "id", "org_id", "owner_id", "agent_id", "kind", "details", "why", "status", "created_at", "expires_at", "decided_by", "decided_at", "account_id" FROM `agent_requests`;--> statement-breakpoint
DROP TABLE `agent_requests`;--> statement-breakpoint
ALTER TABLE `__new_agent_requests` RENAME TO `agent_requests`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `agent_requests_owner_status` ON `agent_requests` (`owner_id`,`status`);--> statement-breakpoint
CREATE INDEX `agent_requests_agent_status` ON `agent_requests` (`agent_id`,`status`);