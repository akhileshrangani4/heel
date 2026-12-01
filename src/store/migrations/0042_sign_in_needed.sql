-- An account that signs in (Google, Microsoft, a remote MCP server with OAuth) and has never stored a credential was approved but never signed in to: it needs a first sign-in, not a reconnect.
UPDATE `accounts` SET `status` = 'sign_in_needed'
WHERE `status` = 'reconnect_required'
  AND NOT EXISTS (SELECT 1 FROM `credentials` WHERE `credentials`.`account_id` = `accounts`.`id`)
  AND (`provider` IN ('gmail', 'google-calendar', 'outlook') OR json_extract(`settings`, '$.oauth') = 1);
