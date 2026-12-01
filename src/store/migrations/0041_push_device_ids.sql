ALTER TABLE `push_subscriptions` ADD `device_id` text;--> statement-breakpoint
ALTER TABLE `push_subscriptions` ADD `origin` text;--> statement-breakpoint
CREATE INDEX `push_subscriptions_device` ON `push_subscriptions` (`user_id`,`device_id`);