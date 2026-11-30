CREATE TABLE `retired_agent_names` (
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`agent_id` text NOT NULL,
	`retired_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `orgs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `retired_agent_names_org_name` ON `retired_agent_names` (`org_id`,`name`);