# Pro features in this fork

This fork enables Ryot features marked Pro for all users without requiring a Pro key
or contacting Unkey. Existing `SERVER_PRO_KEY` configuration is accepted for
compatibility but has no effect. The `isServerKeyValidated` API field remains available
and reports `true` so existing clients and server-side feature checks stay compatible.

Integrations and other features may still require their own configuration, credentials,
and external services. This behavior applies to this fork, not upstream Ryot.
